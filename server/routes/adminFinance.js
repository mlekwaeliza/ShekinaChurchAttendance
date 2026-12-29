const express = require('express');
const { queries, run, get, all, transaction } = require('../database');
const {
  saveFinanceRecord,
  calcFinance,
  EXPENSE_CATEGORIES
} = require('../services/financeRecordService');
const usePostgres = String(process.env.DB_CLIENT || '').toLowerCase() === 'postgres';
const { isAuthenticated, requireRole } = require('../middleware/auth');
const multer = require('multer');
const path = require('path');
const crypto = require('crypto');
const fs = require('fs');

const router = express.Router();
router.use(isAuthenticated);
router.use(requireRole(['admin', 'accountant']));

// ── Member search for tithe entry ─────────────────────────────────────────
router.get('/finance/members/search', async (req, res) => {
  try {
    const q = (req.query.q || '').trim();
    if (!q) return res.json([]);
    const like = `%${q}%`;
    const members = await all(
      `SELECT m.id, m.full_name, m.membership_id, s.name as section_name
       FROM members m
       LEFT JOIN sections s ON s.id = m.section_id
       WHERE m.is_active = 1 AND (m.full_name ILIKE $1 OR m.membership_id ILIKE $1)
       ORDER BY m.full_name ASC
       LIMIT 20`,
      [like]
    ).catch(() =>
      // SQLite fallback (ILIKE not supported)
      all(
        `SELECT m.id, m.full_name, m.membership_id, s.name as section_name
         FROM members m
         LEFT JOIN sections s ON s.id = m.section_id
         WHERE m.is_active = 1 AND (LOWER(m.full_name) LIKE LOWER(?) OR LOWER(m.membership_id) LIKE LOWER(?))
         ORDER BY m.full_name ASC
         LIMIT 20`,
        [like, like]
      )
    );
    res.json(members);
  } catch (err) {
    console.error('Member search error:', err);
    res.status(500).json({ error: 'Failed to search members' });
  }
});

const { validateImageContent } = require('../utils/imageValidator');
const ALLOWED_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.pdf']);
const uploadsDir = path.join(__dirname, '../uploads/finance');
if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadsDir),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(ext)) return cb(new Error('Invalid file type'));
    cb(null, `receipt-${Date.now()}-${crypto.randomBytes(8).toString('hex')}${ext}`);
  }
});
const upload = multer({ storage, limits: { fileSize: 10 * 1024 * 1024 } });
router.post('/finance/records', async (req, res) => {
  try {
    const result = await saveFinanceRecord({
      transaction,
      usePostgres,
      userId: req.session.userId,
      body: req.body
    });
    res.status(result.existing ? 200 : 201).json({
      message: result.existing ? 'Record updated' : 'Record created',
      record: result.record
    });
  } catch (err) {
    if (err.statusCode) return res.status(err.statusCode).json({ error: err.message });
    if (/unique|duplicate key/i.test(err.message || ''))
      return res
        .status(409)
        .json({ error: 'A record for this date already exists. Reload and retry.' });
    console.error('Error creating finance record:', err);
    res.status(500).json({ error: 'Failed to save record; changes were rolled back' });
  }
});

router.get('/finance/records', async (req, res) => {
  try {
    const records = await queries.getFinanceRecords(req.query);
    for (const r of records) {
      const tithes = await get(
        `SELECT COALESCE(SUM(amount), 0) as total FROM contributions c JOIN contribution_types ct ON c.contribution_type_id = ct.id WHERE ct.name = 'Tithes' AND c.payment_date = ? AND c.reference_number LIKE 'finance-%'`,
        [r.record_date]
      );
      r.auto_tithes = tithes?.total || 0;
      r.expenses = await queries.getFinanceExpenses(r.id);
    }
    res.json(records);
  } catch (err) {
    console.error('Error fetching finance records:', err);
    res.status(500).json({ error: 'Failed to fetch records' });
  }
});

router.get('/finance/records/:id', async (req, res) => {
  try {
    const record = await queries.getFinanceRecordById(req.params.id);
    if (!record) return res.status(404).json({ error: 'Record not found' });
    const expenses = await queries.getFinanceExpenses(req.params.id);
    const tithes = await get(
      `SELECT COALESCE(SUM(amount), 0) as total FROM contributions c JOIN contribution_types ct ON c.contribution_type_id = ct.id WHERE ct.name = 'Tithes' AND c.payment_date = ? AND c.reference_number LIKE 'finance-%'`,
      [record.record_date]
    );
    record.auto_tithes = tithes?.total || 0;
    // Return individual tithe entries entered via the finance workspace
    const tithe_entries = await all(
      `SELECT c.member_id, m.full_name, c.amount
       FROM contributions c
       JOIN members m ON m.id = c.member_id
       JOIN contribution_types ct ON ct.id = c.contribution_type_id
       WHERE ct.name = 'Tithes' AND c.payment_date = ? AND c.reference_number LIKE 'finance-%'
       ORDER BY m.full_name`,
      [record.record_date]
    );
    res.json({ ...record, expenses, tithe_entries });
  } catch (err) {
    console.error('Error fetching finance record:', err);
    res.status(500).json({ error: 'Failed to fetch record', details: err.message });
  }
});

router.put('/finance/records/:id', async (req, res) => {
  try {
    const result = await saveFinanceRecord({
      transaction,
      usePostgres,
      userId: req.session.userId,
      recordId: req.params.id,
      body: req.body
    });
    res.json({ message: 'Record updated', record: result.record });
  } catch (err) {
    if (err.statusCode) return res.status(err.statusCode).json({ error: err.message });
    console.error('Error updating finance record:', err);
    res.status(500).json({ error: 'Failed to save record; changes were rolled back' });
  }
});

router.delete('/finance/records/:id', async (req, res) => {
  try {
    const existing = await queries.getFinanceRecordById(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Record not found' });
    if (!['draft', 'rejected'].includes(existing.status))
      return res.status(400).json({ error: 'Only draft or rejected records can be deleted' });
    // A separate finance contribution may still reference this date. Do not
    // silently leave a daily record's tithe entries orphaned or erase giving history.
    const removed = await run(
      "DELETE FROM finance_daily_records WHERE id=? AND status IN ('draft','rejected') AND NOT EXISTS (SELECT 1 FROM contributions c JOIN contribution_types ct ON ct.id=c.contribution_type_id WHERE ct.name='Tithes' AND c.payment_date=finance_daily_records.record_date AND c.reference_number LIKE 'finance-%')",
      [req.params.id]
    );
    if (!removed.changes)
      return res
        .status(409)
        .json({
          error:
            'Record changed or has linked tithes. Review and reconcile the tithes before deleting.'
        });
    res.json({ message: 'Record deleted' });
  } catch (err) {
    console.error('Error deleting finance record:', err);
    res.status(500).json({ error: 'Failed to delete record' });
  }
});

router.post('/finance/records/:id/submit', async (req, res) => {
  try {
    const existing = await queries.getFinanceRecordById(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Record not found' });
    if (!['draft', 'rejected'].includes(existing.status))
      return res.status(400).json({ error: 'Only draft or rejected records can be submitted' });
    const changed = await run(
      "UPDATE finance_daily_records SET status='submitted', submitted_at=CURRENT_TIMESTAMP, submitted_by=?, updated_at=CURRENT_TIMESTAMP WHERE id=? AND status IN ('draft','rejected')",
      [req.session.userId, req.params.id]
    );
    if (!changed.changes)
      return res.status(409).json({ error: 'Record changed. Refresh and try again.' });
    res.json({ message: 'Record submitted for approval' });
  } catch (err) {
    console.error('Error submitting finance record:', err);
    res.status(500).json({ error: 'Failed to submit record' });
  }
});

router.post('/finance/records/:id/expenses', async (req, res) => {
  try {
    const { category, amount, description } = req.body;
    if (
      !EXPENSE_CATEGORIES.has(category) ||
      !Number.isFinite(Number(amount)) ||
      Number(amount) <= 0
    )
      return res
        .status(400)
        .json({ error: 'A valid expense category and positive amount are required' });
    const existing = await queries.getFinanceRecordById(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Record not found' });
    if (!['draft', 'rejected'].includes(existing.status))
      return res.status(400).json({ error: 'Only draft or rejected records can be edited' });
    await queries.createFinanceExpense({ record_id: req.params.id, category, amount, description });
    res.status(201).json({ message: 'Expense added' });
  } catch (err) {
    console.error('Error adding expense:', err);
    res.status(500).json({ error: 'Failed to add expense' });
  }
});

router.put('/finance/expenses/:id', async (req, res) => {
  try {
    const { category, amount, description } = req.body;
    if (
      !EXPENSE_CATEGORIES.has(category) ||
      !Number.isFinite(Number(amount)) ||
      Number(amount) <= 0
    )
      return res
        .status(400)
        .json({ error: 'A valid expense category and positive amount are required' });
    const updated = await run(
      "UPDATE finance_expenses SET category=?, amount=?, description=? WHERE id=? AND EXISTS (SELECT 1 FROM finance_daily_records f WHERE f.id=finance_expenses.record_id AND f.status IN ('draft','rejected'))",
      [category, Number(amount), description || '', req.params.id]
    );
    if (!updated.changes)
      return res.status(409).json({ error: 'Expense not found or record is not editable' });
    res.json({ message: 'Expense updated' });
  } catch (err) {
    console.error('Error updating expense:', err);
    res.status(500).json({ error: 'Failed to update expense' });
  }
});

router.delete('/finance/expenses/:id', async (req, res) => {
  try {
    const removed = await run(
      "DELETE FROM finance_expenses WHERE id=? AND EXISTS (SELECT 1 FROM finance_daily_records f WHERE f.id=finance_expenses.record_id AND f.status IN ('draft','rejected'))",
      [req.params.id]
    );
    if (!removed.changes)
      return res.status(409).json({ error: 'Expense not found or record is not editable' });
    res.json({ message: 'Expense deleted' });
  } catch (err) {
    console.error('Error deleting expense:', err);
    res.status(500).json({ error: 'Failed to delete expense' });
  }
});

router.post('/finance/expenses/:id/receipt', upload.single('receipt'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'Receipt file is required' });
    const ext = path.extname(req.file.originalname).toLowerCase();
    if (ext !== '.pdf') {
      try {
        await validateImageContent(req.file.path);
      } catch (imgErr) {
        try {
          fs.unlinkSync(req.file.path);
        } catch (_e) {} // eslint-disable-line no-empty
        return res
          .status(400)
          .json({ error: 'Invalid image file. File content does not match image type.' });
      }
    } else {
      const header = fs.readFileSync(req.file.path, { encoding: 'utf8', flag: 'r' }).slice(0, 4);
      if (!header.startsWith('%PDF')) {
        try {
          fs.unlinkSync(req.file.path);
        } catch (_e) {} // eslint-disable-line no-empty
        return res.status(400).json({ error: 'Invalid PDF file.' });
      }
    }
    const receiptPath = '/uploads/finance/' + req.file.filename;
    await queries.updateFinanceExpenseReceipt(req.params.id, receiptPath);
    res.json({ message: 'Receipt uploaded', path: receiptPath });
  } catch (err) {
    console.error('Error uploading receipt:', err);
    res.status(500).json({ error: 'Failed to upload receipt' });
  }
});

router.post('/finance/records/:id/receipt/:type', upload.single('receipt'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'Receipt file is required' });
    const { type } = req.params;
    if (!['bishop', 'evangelism', 'remaining'].includes(type))
      return res.status(400).json({ error: 'Invalid receipt type' });
    const ext2 = path.extname(req.file.originalname).toLowerCase();
    if (ext2 !== '.pdf') {
      try {
        await validateImageContent(req.file.path);
      } catch (imgErr) {
        try {
          fs.unlinkSync(req.file.path);
        } catch (_e) {} // eslint-disable-line no-empty
        return res
          .status(400)
          .json({ error: 'Invalid image file. File content does not match image type.' });
      }
    } else {
      const hdr = fs.readFileSync(req.file.path, { encoding: 'utf8', flag: 'r' }).slice(0, 4);
      if (!hdr.startsWith('%PDF')) {
        try {
          fs.unlinkSync(req.file.path);
        } catch (_e) {} // eslint-disable-line no-empty
        return res.status(400).json({ error: 'Invalid PDF file.' });
      }
    }
    const receiptPath = `/uploads/finance/${req.file.filename}`;
    const fieldMap = {
      bishop: 'bishop_receipt',
      evangelism: 'evangelism_receipt',
      remaining: 'remaining_receipt'
    };
    await queries.updateFinanceRecord(req.params.id, { [fieldMap[type]]: receiptPath });
    res.json({ message: `${type} receipt uploaded`, path: receiptPath });
  } catch (err) {
    console.error('Error uploading receipt:', err);
    res.status(500).json({ error: 'Failed to upload receipt' });
  }
});

router.put('/finance/records/:id/approve', requireRole(['admin']), async (req, res) => {
  try {
    const existing = await queries.getFinanceRecordById(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Record not found' });
    if (existing.status !== 'submitted')
      return res.status(400).json({ error: 'Only submitted records can be approved' });
    const changed = await run(
      "UPDATE finance_daily_records SET status='approved', approved_at=CURRENT_TIMESTAMP, approved_by=?, rejection_reason=NULL, updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='submitted'",
      [req.session.userId, req.params.id]
    );
    if (!changed.changes)
      return res.status(409).json({ error: 'Record changed. Refresh and try again.' });
    res.json({ message: 'Record approved' });
  } catch (err) {
    console.error('Error approving record:', err);
    res.status(500).json({ error: 'Failed to approve record' });
  }
});

router.put('/finance/records/:id/reject', requireRole(['admin']), async (req, res) => {
  try {
    const { reason } = req.body;
    if (!reason) return res.status(400).json({ error: 'Rejection reason is required' });
    const existing = await queries.getFinanceRecordById(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Record not found' });
    if (existing.status !== 'submitted')
      return res.status(400).json({ error: 'Only submitted records can be rejected' });
    const changed = await run(
      "UPDATE finance_daily_records SET status='rejected', approved_at=CURRENT_TIMESTAMP, approved_by=?, rejection_reason=?, updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='submitted'",
      [req.session.userId, reason, req.params.id]
    );
    if (!changed.changes)
      return res.status(409).json({ error: 'Record changed. Refresh and try again.' });
    res.json({ message: 'Record rejected' });
  } catch (err) {
    console.error('Error rejecting record:', err);
    res.status(500).json({ error: 'Failed to reject record' });
  }
});

router.put('/finance/records/:id/send-back', requireRole(['admin']), async (req, res) => {
  try {
    const existing = await queries.getFinanceRecordById(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Record not found' });
    if (!['submitted', 'rejected', 'approved'].includes(existing.status))
      return res
        .status(400)
        .json({ error: 'Only submitted, rejected, or approved records can be sent back' });
    await run(
      `UPDATE finance_daily_records SET status='draft', rejection_reason=NULL, updated_at=CURRENT_TIMESTAMP WHERE id=?`,
      [req.params.id]
    );
    res.json({ message: 'Record sent back for correction' });
  } catch (err) {
    console.error('Error sending back record:', err);
    res.status(500).json({ error: 'Failed to send back record' });
  }
});

router.put('/finance/records/:id/recalculate', async (req, res) => {
  try {
    const existing = await queries.getFinanceRecordById(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Record not found' });
    const tithesResult = await get(
      `SELECT COALESCE(SUM(amount), 0) as total FROM contributions c JOIN contribution_types ct ON c.contribution_type_id = ct.id WHERE ct.name = 'Tithes' AND c.payment_date = ? AND c.reference_number LIKE 'finance-%'`,
      [existing.record_date]
    );
    const auto_tithes = tithesResult?.total || 0;
    const c = calcFinance(existing.morning_offering, existing.afternoon_offering, auto_tithes);
    const updated = await run(
      "UPDATE finance_daily_records SET total_tithes=?,total_income=?,mission_fund=?,remaining_after_mission=?,bishop_fund=?,usable_church_funds=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status IN ('draft','rejected')",
      [auto_tithes, c.total, c.mission, c.remaining, c.bishop, c.usable, req.params.id]
    );
    if (!updated.changes)
      return res.status(409).json({ error: 'Send the record back to draft before recalculating.' });
    res.json({ message: 'Tithes recalculated', total_tithes: auto_tithes, ...c });
  } catch (err) {
    console.error('Error recalculating tithes:', err);
    res.status(500).json({ error: 'Failed to recalculate tithes' });
  }
});

router.get('/finance/submissions', async (req, res) => {
  try {
    const { status } = req.query;
    const records = await queries.getFinanceSubmissions(status || null);
    for (const r of records) {
      r.expenses = await queries.getFinanceExpenses(r.id);
    }
    res.json(records);
  } catch (err) {
    console.error('Error fetching submissions:', err);
    res.status(500).json({ error: 'Failed to fetch submissions' });
  }
});

router.get('/finance/reports/summary', async (req, res) => {
  try {
    const { date_from, date_to } = req.query;
    if (!date_from || !date_to)
      return res.status(400).json({ error: 'date_from and date_to are required' });
    const summary = await queries.getFinanceSummary(date_from, date_to);
    res.json(summary);
  } catch (err) {
    console.error('Error fetching finance summary:', err);
    res.status(500).json({ error: 'Failed to fetch summary' });
  }
});

router.get('/finance/reports/trend', async (req, res) => {
  try {
    const year = req.query.year || new Date().getFullYear();
    const trend = await queries.getFinanceYearTrend(year);
    res.json(trend);
  } catch (err) {
    console.error('Error fetching finance trend:', err);
    res.status(500).json({ error: 'Failed to fetch trend' });
  }
});

router.get('/finance/reports/export', async (req, res) => {
  try {
    const { date_from, date_to } = req.query;
    if (!date_from || !date_to)
      return res.status(400).json({ error: 'date_from and date_to are required' });
    const records = await queries.getFinanceRecords({ date_from, date_to });
    for (const r of records) {
      r.expenses = await queries.getFinanceExpenses(r.id);
    }
    res.json(records);
  } catch (err) {
    console.error('Error exporting finance data:', err);
    res.status(500).json({ error: 'Failed to export data' });
  }
});

module.exports = router;
