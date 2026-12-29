'use strict';
const { createQueries } = require('../db/queries');

const EXPENSE_CATEGORIES = new Set([
  'Food',
  'Water',
  'Fruits',
  'Sugar',
  'Media',
  'Visitors',
  'Transport',
  'Other'
]);
const httpError = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });
const amount = (value, name, { positive = false } = {}) => {
  const number = Number(value);
  if (
    value === null ||
    value === '' ||
    typeof value === 'boolean' ||
    !Number.isFinite(number) ||
    number < 0 ||
    (positive && number === 0)
  )
    throw httpError(`Invalid ${name}`);
  return number;
};
function calcFinance(morning, afternoon, tithes) {
  const total = (Number(morning) || 0) + (Number(afternoon) || 0) + (Number(tithes) || 0);
  const mission = Math.round(total * 0.1 * 100) / 100;
  const remaining = Math.round((total - mission) * 100) / 100;
  const bishop = Math.round(remaining * 0.1 * 100) / 100;
  const usable = Math.round((remaining - bishop) * 100) / 100;
  return { total, mission, remaining, bishop, usable };
}

// The entire save uses one bound connection. Child entries are validated before
// replacement, existing expense IDs (including receipt paths) retain their identity,
// and omitted arrays are not treated as a request to wipe stored data.
async function saveFinanceRecord({ transaction, usePostgres, userId, recordId = null, body }) {
  const payload = body || {};
  if (recordId !== null && (!Number.isSafeInteger(Number(recordId)) || Number(recordId) <= 0))
    throw httpError('Invalid record ID');
  if (
    recordId === null &&
    (!/^\d{4}-\d{2}-\d{2}$/.test(payload.record_date || '') ||
      Number.isNaN(Date.parse(payload.record_date)) ||
      new Date(payload.record_date).toISOString().slice(0, 10) !== payload.record_date)
  )
    throw httpError('Valid record date required');
  const offering = {};
  for (const field of ['morning_offering', 'afternoon_offering', 'evangelism_offering']) {
    if (payload[field] !== undefined) offering[field] = amount(payload[field], field);
  }
  if (payload.tithe_entries !== undefined && !Array.isArray(payload.tithe_entries))
    throw httpError('Tithes must be an array');
  if (payload.expenses !== undefined && !Array.isArray(payload.expenses))
    throw httpError('Expenses must be an array');
  const titheEntries = payload.tithe_entries?.map((entry) => {
    const memberId = Number(entry.member_id);
    if (!Number.isSafeInteger(memberId) || memberId <= 0)
      throw httpError('Invalid member for tithe');
    return { memberId, amount: amount(entry.amount, 'tithe amount', { positive: true }) };
  });
  const expenseIds = new Set();
  const expenses = payload.expenses?.map((entry) => {
    if (!EXPENSE_CATEGORIES.has(entry.category)) throw httpError('Invalid expense category');
    const id = entry.id == null ? null : Number(entry.id);
    if (id !== null && (!Number.isSafeInteger(id) || id <= 0 || expenseIds.has(id)))
      throw httpError('Invalid or duplicated expense');
    if (id !== null) expenseIds.add(id);
    return {
      id,
      category: entry.category,
      amount: amount(entry.amount, 'expense amount', { positive: true }),
      description: entry.description || ''
    };
  });
  return transaction(async (tx) => {
    const queries = createQueries({ ...tx, usePostgres });
    const existing = await tx.get(
      `SELECT * FROM finance_daily_records WHERE ${recordId === null ? 'record_date' : 'id'} = ?${usePostgres ? ' FOR UPDATE' : ''}`,
      [recordId === null ? payload.record_date : recordId]
    );
    if (recordId !== null && !existing) throw httpError('Record not found', 404);
    if (existing?.status === 'approved')
      throw httpError('Approved records must be sent back before editing', 409);
    const recordDate = existing?.record_date || payload.record_date;
    // Validate each supplied ID against the record before touching saved entries.
    if (expenses)
      for (const expense of expenses) {
        if (
          expense.id !== null &&
          (!existing ||
            !(await tx.get('SELECT id FROM finance_expenses WHERE id = ? AND record_id = ?', [
              expense.id,
              existing.id
            ])))
        )
          throw httpError('Expense does not belong to this record');
      }
    if (titheEntries) {
      const type = await tx.get("SELECT id FROM contribution_types WHERE name = 'Tithes'");
      if (!type && titheEntries.length) throw httpError('Tithes contribution type is missing', 409);
      for (const entry of titheEntries)
        if (!(await tx.get('SELECT id FROM members WHERE id = ?', [entry.memberId])))
          throw httpError('Tithe member was not found');
      if (type) {
        await tx.run(
          "DELETE FROM contributions WHERE contribution_type_id = ? AND payment_date = ? AND reference_number LIKE 'finance-%'",
          [type.id, recordDate]
        );
        for (const entry of titheEntries)
          await tx.run(
            "INSERT INTO contributions (member_id, contribution_type_id, amount, payment_date, payment_method, reference_number, recorded_by) VALUES (?, ?, ?, ?, 'Cash', ?, ?)",
            [
              entry.memberId,
              type.id,
              entry.amount,
              recordDate,
              `finance-${typeof recordDate === 'string' ? recordDate : recordDate.toISOString().slice(0, 10)}`,
              userId
            ]
          );
      }
    }
    const total = await tx.get(
      "SELECT COALESCE(SUM(c.amount),0) AS total FROM contributions c JOIN contribution_types ct ON c.contribution_type_id=ct.id WHERE ct.name='Tithes' AND c.payment_date=? AND c.reference_number LIKE 'finance-%'",
      [recordDate]
    );
    const morning = offering.morning_offering ?? Number(existing?.morning_offering || 0);
    const afternoon = offering.afternoon_offering ?? Number(existing?.afternoon_offering || 0);
    const evangelism = offering.evangelism_offering ?? Number(existing?.evangelism_offering || 0);
    const tithes = Number(total?.total || 0);
    const calculated = calcFinance(morning, afternoon, tithes);
    const data = {
      record_date: recordDate,
      morning_offering: morning,
      afternoon_offering: afternoon,
      evangelism_offering: evangelism,
      total_tithes: tithes,
      total_income: calculated.total,
      mission_fund: calculated.mission,
      remaining_after_mission: calculated.remaining,
      bishop_fund: calculated.bishop,
      usable_church_funds: calculated.usable,
      notes: payload.notes ?? existing?.notes ?? null
    };
    const result = existing
      ? await queries.updateFinanceRecord(existing.id, {
          ...data,
          status: 'draft',
          rejection_reason: null
        })
      : await queries.createFinanceRecord({ ...data, created_by: userId });
    const id = existing?.id || result.lastID;
    if (!id) throw new Error('Finance record insert returned no ID');
    if (expenses) {
      const current = await tx.all('SELECT id FROM finance_expenses WHERE record_id = ?', [id]);
      for (const row of current)
        if (!expenseIds.has(Number(row.id)))
          await tx.run('DELETE FROM finance_expenses WHERE id = ? AND record_id = ?', [row.id, id]);
      for (const expense of expenses) {
        if (expense.id !== null)
          await tx.run(
            'UPDATE finance_expenses SET category=?, amount=?, description=? WHERE id=? AND record_id=?',
            [expense.category, expense.amount, expense.description, expense.id, id]
          );
        else await queries.createFinanceExpense({ record_id: id, ...expense });
      }
    }
    const record = await tx.get('SELECT * FROM finance_daily_records WHERE id = ?', [id]);
    if (!record) throw new Error('Finance record could not be reloaded');
    const savedExpenses = await queries.getFinanceExpenses(id);
    return { existing: Boolean(existing), record: { ...record, expenses: savedExpenses } };
  });
}
module.exports = { saveFinanceRecord, calcFinance, EXPENSE_CATEGORIES };
