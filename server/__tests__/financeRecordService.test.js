const sqlite3 = require('sqlite3');
const fs = require('fs');
const path = require('path');
const { saveFinanceRecord } = require('../services/financeRecordService');

let db;
let tx;
const source = fs.readFileSync(path.join(__dirname, '../database.js'), 'utf8');
const schema = source.match(/db\.exec\(`([\s\S]*?)`\);/)[1];
const execute = (sql) =>
  new Promise((resolve, reject) => db.exec(sql, (err) => (err ? reject(err) : resolve())));
const transaction = async (callback) => {
  await execute('BEGIN');
  try {
    const result = await callback(tx);
    await execute('COMMIT');
    return result;
  } catch (err) {
    await execute('ROLLBACK');
    throw err;
  }
};
const save = (body, recordId = null) =>
  saveFinanceRecord({ transaction, usePostgres: false, userId: 1, recordId, body });

beforeEach(async () => {
  db = new sqlite3.Database(':memory:');
  tx = {
    run: (sql, params = []) =>
      new Promise((resolve, reject) =>
        db.run(sql, params, function (err) {
          if (err) reject(err);
          else resolve({ lastID: this.lastID, changes: this.changes });
        })
      ),
    get: (sql, params = []) =>
      new Promise((resolve, reject) =>
        db.get(sql, params, (err, row) => (err ? reject(err) : resolve(row)))
      ),
    all: (sql, params = []) =>
      new Promise((resolve, reject) =>
        db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows)))
      )
  };
  await execute('PRAGMA foreign_keys=ON;' + schema);
  // Current SQLite schema is migrated by database.js at application boot.
  const cols = await tx.all('PRAGMA table_info(finance_daily_records)');
  if (!cols.some((c) => c.name === 'evangelism_offering'))
    await execute(
      'ALTER TABLE finance_daily_records ADD COLUMN evangelism_offering REAL DEFAULT 0'
    );
  await execute(
    "INSERT INTO users(id,username,password_hash,role,full_name) VALUES(1,'demo','fake','admin','Demo'); INSERT INTO sections(id,name) VALUES(1,'Demo'); INSERT INTO leaders(id,user_id,section_id) VALUES(1,1,1); INSERT INTO members(id,membership_id,full_name,section_id,leader_id) VALUES(1,'ID-1','Test member',1,1); INSERT INTO contribution_types(id,name) VALUES(1,'Tithes');"
  );
});
afterEach(() => new Promise((resolve) => db.close(() => resolve())));
const fixture = {
  record_date: '2026-12-27',
  morning_offering: 10000,
  afternoon_offering: 5000,
  tithe_entries: [{ member_id: 1, amount: 1000 }],
  expenses: [{ category: 'Food', amount: 200, description: 'Lunch' }]
};
test('creates all finance data and totals in a single save', async () => {
  const { record } = await save(fixture);
  expect(record.total_income).toBe(16000);
  expect(record.total_tithes).toBe(1000);
  expect(record.expenses).toHaveLength(1);
  expect((await tx.get('SELECT COUNT(*) AS n FROM contributions')).n).toBe(1);
});
test('invalid member prevents replacing previously saved entries', async () => {
  const { record } = await save(fixture);
  await expect(
    save({ tithe_entries: [{ member_id: 999, amount: 100 }] }, record.id)
  ).rejects.toThrow('Tithe member was not found');
  expect((await tx.get('SELECT SUM(amount) AS total FROM contributions')).total).toBe(1000);
  expect(await tx.get('SELECT amount FROM finance_expenses')).toEqual({ amount: 200 });
});
test('an injected failure during expense insert rolls back tithes and record totals', async () => {
  const { record } = await save(fixture);
  await execute(
    "CREATE TRIGGER fail_expense BEFORE INSERT ON finance_expenses WHEN NEW.amount=999 BEGIN SELECT RAISE(ABORT,'test write failure'); END;"
  );
  await expect(
    save(
      {
        morning_offering: 4000,
        tithe_entries: [{ member_id: 1, amount: 2000 }],
        expenses: [{ category: 'Food', amount: 999 }]
      },
      record.id
    )
  ).rejects.toThrow('test write failure');
  expect((await tx.get('SELECT SUM(amount) AS total FROM contributions')).total).toBe(1000);
  expect((await tx.get('SELECT total_income FROM finance_daily_records')).total_income).toBe(16000);
  expect((await tx.get('SELECT amount FROM finance_expenses')).amount).toBe(200);
});
test('keeps expense identity and receipt when updating existing row; omitted arrays preserve entries', async () => {
  const { record } = await save(fixture);
  const expense = record.expenses[0];
  await tx.run('UPDATE finance_expenses SET receipt_path=? WHERE id=?', [
    '/test-receipt',
    expense.id
  ]);
  const result = await save(
    { expenses: [{ id: expense.id, category: 'Food', amount: 400, description: 'Updated' }] },
    record.id
  );
  expect(result.record.expenses[0]).toMatchObject({
    id: expense.id,
    amount: 400,
    receipt_path: '/test-receipt'
  });
  expect(result.record.total_tithes).toBe(1000);
  const omitted = await save({ notes: 'Note only' }, record.id);
  expect(omitted.record.expenses[0].amount).toBe(400);
});
test('re-saving a date without expense array does not erase expenses', async () => {
  await save(fixture);
  const result = await save({ record_date: fixture.record_date, notes: 'Updated' });
  expect(result.existing).toBe(true);
  expect(result.record.expenses).toHaveLength(1);
});
test('blocks edits to approved records and rejects expense IDs from another record', async () => {
  const { record } = await save(fixture);
  const second = await save({ ...fixture, record_date: '2026-12-28' });
  await expect(
    save(
      { expenses: [{ id: record.expenses[0].id, category: 'Food', amount: 20 }] },
      second.record.id
    )
  ).rejects.toThrow('does not belong');
  await tx.run("UPDATE finance_daily_records SET status='approved' WHERE id=?", [record.id]);
  await expect(save({ notes: 'Change' }, record.id)).rejects.toMatchObject({ statusCode: 409 });
});
