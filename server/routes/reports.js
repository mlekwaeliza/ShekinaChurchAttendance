const express = require('express');
const router = express.Router();
const { all, get } = require('../database');
const { yearMonth, dayOfWeek } = require('../utils/sqlDialect');
const { isAuthenticated, requireRole, validateDateRange } = require('../middleware/auth');

router.use(isAuthenticated, requireRole(['admin']), validateDateRange());

const isPostgres = () => String(process.env.DB_CLIENT || '').toLowerCase() === 'postgres';

const MONTH_LABELS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec'
];

const numberOrZero = (value) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

const round1 = (value) => Math.round(value * 10) / 10;

const percentage = (part, total) => (total > 0 ? round1((part / total) * 100) : 0);

// Dates arrive as strings from SQLite and as Date objects from Postgres. Keep
// the calendar day the database stored instead of shifting it through UTC.
const toDayString = (value) => {
  if (!value) return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    const year = value.getFullYear();
    const month = String(value.getMonth() + 1).padStart(2, '0');
    const day = String(value.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }
  const match = String(value).match(/^(\d{4})-(\d{2})-(\d{2})/);
  return match ? match[0] : null;
};

const parseDbTimestamp = (value) => {
  if (!value) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  const text = String(value).trim();
  if (!text) return null;
  const normalized = text.includes('T') ? text : text.replace(' ', 'T');
  const withZone = /(?:Z|[+-]\d{2}:?\d{2})$/.test(normalized) ? normalized : `${normalized}Z`;
  const parsed = new Date(withZone);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
};

// The attendance screen tells leaders to submit within 24 hours of the service
// date, so the annual review uses the same window for "on time".
const isSubmissionOnTime = (serviceDate, submittedAt) => {
  const day = toDayString(serviceDate);
  const submitted = parseDbTimestamp(submittedAt);
  if (!day || !submitted) return false;
  const cutoff = new Date(`${day}T00:00:00`);
  cutoff.setDate(cutoff.getDate() + 1);
  return submitted.getTime() <= cutoff.getTime();
};

const REPORT_TYPES = {
  annual: {
    label: 'Annual Review',
    description: 'Year-end membership, attendance trend, and leadership accountability'
  },
  attendance: {
    label: 'Attendance Report',
    description: 'Comprehensive attendance data with trends and analysis'
  },
  membership: {
    label: 'Membership Report',
    description: 'Member demographics, growth, and retention metrics'
  },
  leadership: {
    label: 'Leadership Report',
    description: 'Leader performance, rankings, and workload analysis'
  },
  finance: {
    label: 'Finance Report',
    description: 'Contributions, expenses, and financial trends'
  },
  evangelism: {
    label: 'Evangelism Report',
    description: 'Outreach events, souls won, and baptism tracking'
  },
  newMembers: {
    label: 'New Members Report',
    description: 'New member pipeline, stages, and conversion rates'
  },
  homeCells: {
    label: 'Home Cells Report',
    description: 'Home cell attendance, growth, and engagement'
  },
  children: {
    label: 'Children Ministry Report',
    description: 'Classes, enrollment, attendance, and promotions'
  }
};

// GET /api/admin/reports/types
router.get('/types', async (req, res) => {
  res.json(REPORT_TYPES);
});

// GET /api/admin/reports/attendance
router.get('/attendance', async (req, res) => {
  try {
    const { start_date, end_date } = req.query;
    const start =
      start_date || new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
    const end = end_date || new Date().toISOString().split('T')[0];

    const [overall, bySection, byDate, byDayOfWeek, topPerformers, riskMembers] = await Promise.all(
      [
        get(
          `
        SELECT 
          COUNT(DISTINCT member_id) as total_attendees,
          COUNT(CASE WHEN status = 'present' THEN 1 END) as present_count,
          COUNT(CASE WHEN status = 'absent' THEN 1 END) as absent_count,
          COUNT(CASE WHEN status = 'excused' THEN 1 END) as excused_count,
          COUNT(DISTINCT date) as service_days,
          ROUND(CAST(COUNT(CASE WHEN status = 'present' THEN 1 END) * 100.0 / NULLIF(COUNT(*), 0) AS NUMERIC), 1) as attendance_rate
        FROM attendance WHERE date BETWEEN ? AND ?
      `,
          [start, end]
        ),
        all(
          `
        SELECT s.name as section_name,
          COUNT(DISTINCT a.member_id) as total_attendees,
          COUNT(CASE WHEN a.status = 'present' THEN 1 END) as present_count,
          ROUND(CAST(COUNT(CASE WHEN a.status = 'present' THEN 1 END) * 100.0 / NULLIF(COUNT(*), 0) AS NUMERIC), 1) as attendance_rate
        FROM attendance a JOIN members m ON a.member_id = m.id JOIN sections s ON m.section_id = s.id
        WHERE a.date BETWEEN ? AND ? AND m.is_active = 1
        GROUP BY s.id, s.name ORDER BY attendance_rate DESC
      `,
          [start, end]
        ),
        all(
          `
        SELECT date, 
          COUNT(CASE WHEN status = 'present' THEN 1 END) as present,
          COUNT(CASE WHEN status = 'absent' THEN 1 END) as absent,
          COUNT(CASE WHEN status = 'excused' THEN 1 END) as excused
        FROM attendance WHERE date BETWEEN ? AND ?
        GROUP BY date ORDER BY date
      `,
          [start, end]
        ),
        all(
          `
        SELECT CASE ${dayOfWeek('date')}
          WHEN 0 THEN 'Sunday' WHEN 1 THEN 'Monday' WHEN 2 THEN 'Tuesday'
          WHEN 3 THEN 'Wednesday' WHEN 4 THEN 'Thursday' WHEN 5 THEN 'Friday'
          WHEN 6 THEN 'Saturday' END as day_name,
          COUNT(CASE WHEN status = 'present' THEN 1 END) as present,
          COUNT(*) as total
        FROM attendance WHERE date BETWEEN ? AND ?
        GROUP BY ${dayOfWeek('date')} ORDER BY ${dayOfWeek('date')}
      `,
          [start, end]
        ),
        all(
          `
        SELECT m.id, m.full_name as name, s.name as section_name,
          COUNT(CASE WHEN a.status = 'present' THEN 1 END) as attended,
          COUNT(*) as total,
          ROUND(CAST(COUNT(CASE WHEN a.status = 'present' THEN 1 END) * 100.0 / NULLIF(COUNT(*), 0) AS NUMERIC), 1) as rate
        FROM members m JOIN attendance a ON m.id = a.member_id JOIN sections s ON m.section_id = s.id
        WHERE a.date BETWEEN ? AND ? AND m.is_active = 1
        GROUP BY m.id, m.full_name, s.name
        ORDER BY rate DESC LIMIT 20
      `,
          [start, end]
        ),
        all(
          `
        SELECT m.id, m.full_name as name, s.name as section_name,
          COUNT(CASE WHEN a.status = 'present' THEN 1 END) as attended,
          COUNT(*) as total,
          ROUND(CAST(COUNT(CASE WHEN a.status = 'present' THEN 1 END) * 100.0 / NULLIF(COUNT(*), 0) AS NUMERIC), 1) as rate
        FROM members m JOIN attendance a ON m.id = a.member_id JOIN sections s ON m.section_id = s.id
        WHERE a.date BETWEEN ? AND ? AND m.is_active = 1
        GROUP BY m.id, m.full_name, s.name
        HAVING COUNT(CASE WHEN a.status = 'present' THEN 1 END) * 100.0
          / NULLIF(COUNT(*), 0) < 30
        ORDER BY rate ASC LIMIT 20
      `,
          [start, end]
        )
      ]
    );

    res.json({
      reportType: 'attendance',
      period: { start, end },
      overall: overall || {},
      bySection,
      byDate,
      byDayOfWeek,
      topPerformers,
      riskMembers,
      generatedAt: new Date().toISOString()
    });
  } catch (error) {
    console.error('Attendance report error:', error);
    res.status(500).json({ error: 'Failed to generate attendance report' });
  }
});

// GET /api/admin/reports/membership
router.get('/membership', async (req, res) => {
  try {
    const { start_date, end_date } = req.query;
    const start =
      start_date || new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
    const end = end_date || new Date().toISOString().split('T')[0];

    const ageCaseSql = isPostgres()
      ? `CASE 
          WHEN EXTRACT(YEAR FROM age(date_of_birth::date)) < 13 THEN 'Children (0-12)'
          WHEN EXTRACT(YEAR FROM age(date_of_birth::date)) < 18 THEN 'Youth (13-17)'
          WHEN EXTRACT(YEAR FROM age(date_of_birth::date)) < 30 THEN 'Young Adult (18-29)'
          WHEN EXTRACT(YEAR FROM age(date_of_birth::date)) < 50 THEN 'Adult (30-49)'
          WHEN EXTRACT(YEAR FROM age(date_of_birth::date)) < 65 THEN 'Senior (50-64)'
          ELSE 'Elder (65+)'
        END`
      : `CASE 
          WHEN CAST((julianday('now') - julianday(date_of_birth)) / 365.25 AS INTEGER) < 13 THEN 'Children (0-12)'
          WHEN CAST((julianday('now') - julianday(date_of_birth)) / 365.25 AS INTEGER) < 18 THEN 'Youth (13-17)'
          WHEN CAST((julianday('now') - julianday(date_of_birth)) / 365.25 AS INTEGER) < 30 THEN 'Young Adult (18-29)'
          WHEN CAST((julianday('now') - julianday(date_of_birth)) / 365.25 AS INTEGER) < 50 THEN 'Adult (30-49)'
          WHEN CAST((julianday('now') - julianday(date_of_birth)) / 365.25 AS INTEGER) < 65 THEN 'Senior (50-64)'
          ELSE 'Elder (65+)'
        END`;

    const [overview, bySection, byGender, byAgeGroup, recentJoins, topSections] = await Promise.all(
      [
        get(
          `
        SELECT 
          COUNT(*) as total_members,
          COUNT(CASE WHEN is_active = 1 THEN 1 END) as active_members,
          COUNT(CASE WHEN is_active = 0 THEN 1 END) as inactive_members,
          COUNT(CASE WHEN created_at BETWEEN ? AND ? THEN 1 END) as new_joins,
          COUNT(CASE WHEN gender = 'Male' THEN 1 END) as male_count,
          COUNT(CASE WHEN gender = 'Female' THEN 1 END) as female_count
        FROM members
      `,
          [start, end]
        ),
        all(
          `
        SELECT s.name as section_name,
          COUNT(*) as total,
          COUNT(CASE WHEN m.is_active = 1 THEN 1 END) as active,
          COUNT(CASE WHEN m.created_at BETWEEN ? AND ? THEN 1 END) as new_joins
        FROM members m JOIN sections s ON m.section_id = s.id
        GROUP BY s.id, s.name ORDER BY active DESC
      `,
          [start, end]
        ),
        all(`
        SELECT COALESCE(gender, 'Unknown') as gender, COUNT(*) as count
        FROM members WHERE is_active = 1 GROUP BY gender
      `),
        all(`
        SELECT ${ageCaseSql} as age_group, COUNT(*) as count
        FROM members WHERE is_active = 1 AND date_of_birth IS NOT NULL
        GROUP BY age_group ORDER BY age_group
      `),
        all(
          `
        SELECT m.id, m.full_name as name, s.name as section_name, m.created_at as join_date
        FROM members m JOIN sections s ON m.section_id = s.id
        WHERE m.created_at BETWEEN ? AND ? AND m.is_active = 1
        ORDER BY m.created_at DESC LIMIT 20
      `,
          [start, end]
        ),
        all(`
        SELECT s.name as section_name,
          COUNT(CASE WHEN m.is_active = 1 THEN 1 END) as active_members,
          ROUND(CAST(COUNT(CASE WHEN m.is_active = 1 THEN 1 END) * 100.0 / NULLIF(COUNT(*), 0) AS NUMERIC), 1) as retention_rate
        FROM members m JOIN sections s ON m.section_id = s.id
        GROUP BY s.id, s.name ORDER BY active_members DESC LIMIT 10
      `)
      ]
    );

    res.json({
      reportType: 'membership',
      period: { start, end },
      overview: overview || {},
      bySection,
      byGender,
      byAgeGroup,
      recentJoins,
      topSections,
      generatedAt: new Date().toISOString()
    });
  } catch (error) {
    console.error('Membership report error:', error);
    res.status(500).json({ error: 'Failed to generate membership report' });
  }
});

// GET /api/admin/reports/leadership
router.get('/leadership', async (req, res) => {
  try {
    const { start_date, end_date } = req.query;
    const start =
      start_date || new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
    const end = end_date || new Date().toISOString().split('T')[0];

    const [overview, rankings, workload, submissionRates] = await Promise.all([
      get(`
        SELECT 
          COUNT(*) as total_leaders,
          COUNT(CASE WHEN l.is_head = 1 THEN 1 END) as head_leaders,
          COUNT(*) as active_leaders
        FROM leaders l
      `),
      all(
        `
        SELECT l.id, u.username,
          COALESCE(u.full_name, u.username) as name,
          s.name as section_name,
          COUNT(DISTINCT sl.date) as submissions,
          COUNT(DISTINCT CASE WHEN a.status = 'present' THEN a.member_id END) as members_present,
          COUNT(DISTINCT a.member_id) as total_members
        FROM leaders l
        JOIN users u ON l.user_id = u.id
        LEFT JOIN sections s ON l.section_id = s.id
        LEFT JOIN submission_log sl ON l.id = sl.leader_id AND sl.date BETWEEN ? AND ?
        LEFT JOIN attendance a ON sl.date = a.date AND a.member_id IN (
          SELECT id FROM members WHERE section_id = l.section_id AND is_active = 1
        )
        GROUP BY l.id, u.username, u.full_name, s.name
        ORDER BY submissions DESC
      `,
        [start, end]
      ),
      all(`
        SELECT l.id, u.username,
          COALESCE(u.full_name, u.username) as name,
          s.name as section_name,
          (SELECT COUNT(*) FROM members WHERE section_id = l.section_id AND is_active = 1) as member_count,
          (SELECT COUNT(*) FROM home_cell_leaders WHERE leader_id = l.id) as home_cells,
          (SELECT COUNT(*) FROM leaders WHERE section_id = l.section_id) as peers
        FROM leaders l
        JOIN users u ON l.user_id = u.id
        LEFT JOIN sections s ON l.section_id = s.id
        ORDER BY member_count DESC
      `),
      all(
        `
        SELECT l.id, u.username,
          COALESCE(u.full_name, u.username) as name,
          COUNT(DISTINCT sl.date) as total_submissions,
          COUNT(DISTINCT CASE WHEN a.status = 'present' THEN sl.date END) as days_with_attendance
        FROM leaders l
        JOIN users u ON l.user_id = u.id
        LEFT JOIN submission_log sl ON l.id = sl.leader_id AND sl.date BETWEEN ? AND ?
        LEFT JOIN attendance a ON a.date = sl.date
          AND a.member_id IN (
            SELECT id FROM members WHERE section_id = l.section_id AND is_active = 1
          )
        GROUP BY l.id, u.username, u.full_name
        ORDER BY total_submissions DESC
      `,
        [start, end]
      )
    ]);

    res.json({
      reportType: 'leadership',
      period: { start, end },
      overview: overview || {},
      rankings,
      workload,
      submissionRates,
      generatedAt: new Date().toISOString()
    });
  } catch (error) {
    console.error('Leadership report error:', error);
    res.status(500).json({ error: 'Failed to generate leadership report' });
  }
});

// GET /api/admin/reports/finance
router.get('/finance', async (req, res) => {
  try {
    const { start_date, end_date } = req.query;
    const start =
      start_date || new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
    const end = end_date || new Date().toISOString().split('T')[0];

    const ymExpr = yearMonth('c.payment_date');

    const [overview, byType, byMonth, expenses, topContributors] = await Promise.all([
      get(
        `
        SELECT 
          COALESCE(SUM(amount), 0) as total_contributions,
          COUNT(DISTINCT member_id) as unique_contributors,
          COUNT(DISTINCT payment_date) as contribution_days,
          ROUND(COALESCE(SUM(amount), 0) / NULLIF(COUNT(DISTINCT payment_date), 0), 2) as avg_per_day
        FROM contributions WHERE payment_date BETWEEN ? AND ?
      `,
        [start, end]
      ),
      all(
        `
        SELECT ct.name as type_name, 
          COALESCE(SUM(c.amount), 0) as total,
          COUNT(*) as count
        FROM contribution_types ct
        LEFT JOIN contributions c ON ct.id = c.contribution_type_id AND c.payment_date BETWEEN ? AND ?
        WHERE ct.is_active = 1
        GROUP BY ct.id, ct.name ORDER BY total DESC
      `,
        [start, end]
      ),
      all(
        `
        SELECT ${ymExpr} as month,
          COALESCE(SUM(c.amount), 0) as total
        FROM contributions c WHERE c.payment_date BETWEEN ? AND ?
        GROUP BY month ORDER BY month
      `,
        [start, end]
      ),
      all(
        `
        SELECT COALESCE(fe.description, fe.category) as description,
          fe.amount, fdr.record_date as date, fe.category
        FROM finance_daily_records fdr
        JOIN finance_expenses fe ON fe.record_id = fdr.id
        WHERE fdr.record_date BETWEEN ? AND ?
        ORDER BY fe.amount DESC LIMIT 20
      `,
        [start, end]
      ),
      all(
        `
        SELECT m.id, m.full_name as name,
          COALESCE(SUM(c.amount), 0) as total_contributed,
          COUNT(*) as contribution_count
        FROM members m JOIN contributions c ON m.id = c.member_id
        WHERE c.payment_date BETWEEN ? AND ? AND m.is_active = 1
        GROUP BY m.id, m.full_name
        ORDER BY total_contributed DESC LIMIT 20
      `,
        [start, end]
      )
    ]);

    res.json({
      reportType: 'finance',
      period: { start, end },
      overview: overview || {},
      byType,
      byMonth,
      expenses,
      topContributors,
      generatedAt: new Date().toISOString()
    });
  } catch (error) {
    console.error('Finance report error:', error);
    res.status(500).json({ error: 'Failed to generate finance report' });
  }
});

// GET /api/admin/reports/evangelism
router.get('/evangelism', async (req, res) => {
  try {
    const { start_date, end_date } = req.query;
    const start =
      start_date || new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
    const end = end_date || new Date().toISOString().split('T')[0];

    const ymExpr = yearMonth('date_saved');

    const [overview, byMonth, followUps, baptisms, teamStats] = await Promise.all([
      get(
        `
        SELECT 
          COUNT(*) as total_souls_won,
          COUNT(CASE WHEN follow_up_status IN ('joined_cell', 'joined_church', 'baptized', 'active_member') THEN 1 END) as follow_ups_completed,
          COUNT(CASE WHEN follow_up_status = 'new_convert' THEN 1 END) as follow_ups_pending,
          COUNT(CASE WHEN follow_up_status = 'under_follow_up' THEN 1 END) as follow_ups_in_progress
        FROM souls_won WHERE date_saved BETWEEN ? AND ?
      `,
        [start, end]
      ),
      all(
        `
        SELECT ${ymExpr} as month,
          COUNT(*) as souls_won
        FROM souls_won WHERE date_saved BETWEEN ? AND ?
        GROUP BY month ORDER BY month
      `,
        [start, end]
      ),
      all(
        `
        SELECT COUNT(*) as total,
          COUNT(CASE WHEN last_contact_date IS NOT NULL THEN 1 END) as completed,
          COUNT(CASE WHEN last_contact_date IS NULL THEN 1 END) as pending
        FROM follow_ups WHERE created_at BETWEEN ? AND ?
      `,
        [start, end]
      ),
      all(`
        SELECT 
          COUNT(*) as total_baptisms,
          COUNT(CASE WHEN status = 'completed' THEN 1 END) as completed,
          COUNT(CASE WHEN status = 'scheduled' THEN 1 END) as scheduled,
          COUNT(CASE WHEN status = 'candidate' THEN 1 END) as candidates
        FROM baptism_tracking
      `),
      all(`
        SELECT role as team_name, COUNT(*) as member_count,
          COALESCE(SUM(souls_won), 0) as souls_won
        FROM evangelism_team
        WHERE is_active = 1
        GROUP BY role
        ORDER BY member_count DESC
      `)
    ]);

    res.json({
      reportType: 'evangelism',
      period: { start, end },
      overview: overview || {},
      byMonth,
      followUps: followUps || {},
      baptisms: baptisms || {},
      teamStats,
      generatedAt: new Date().toISOString()
    });
  } catch (error) {
    console.error('Evangelism report error:', error);
    res.status(500).json({ error: 'Failed to generate evangelism report' });
  }
});

// GET /api/admin/reports/new-members
router.get('/new-members', async (req, res) => {
  try {
    const { start_date, end_date } = req.query;
    const start =
      start_date || new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
    const end = end_date || new Date().toISOString().split('T')[0];

    const ymExpr = yearMonth('created_at');

    const [overview, byStage, byMonth, recentMembers, conversionRates] = await Promise.all([
      get(
        `
        SELECT 
          COUNT(*) as total_new_members,
          COUNT(CASE WHEN status IN ('graduated', 'permanent') THEN 1 END) as active,
          COUNT(CASE WHEN status = 'probation' THEN 1 END) as inactive
        FROM new_members WHERE created_at BETWEEN ? AND ?
      `,
        [start, end]
      ),
      all(
        `
        SELECT COALESCE(pipeline_stage, 'received') as stage, COUNT(*) as count
        FROM new_members WHERE created_at BETWEEN ? AND ?
        GROUP BY COALESCE(pipeline_stage, 'received') ORDER BY
          CASE COALESCE(pipeline_stage, 'received')
            WHEN 'received' THEN 1 WHEN 'orientation_scheduled' THEN 2
            WHEN 'orientation_in_progress' THEN 3 WHEN 'orientation_completed' THEN 4
            WHEN 'home_cell_assigned' THEN 5 WHEN 'section_assigned' THEN 6
            WHEN 'mentor_assigned' THEN 7 WHEN 'ministry_placement' THEN 8
            WHEN 'graduation_review' THEN 9 WHEN 'permanent' THEN 10 ELSE 11
          END
      `,
        [start, end]
      ),
      all(
        `
        SELECT ${ymExpr} as month,
          COUNT(*) as count
        FROM new_members WHERE created_at BETWEEN ? AND ?
        GROUP BY month ORDER BY month
      `,
        [start, end]
      ),
      all(
        `
        SELECT nm.id, nm.full_name as name,
          COALESCE(nm.pipeline_stage, 'received') as stage,
          nm.created_at as join_date,
          nm.phone, nm.email
        FROM new_members nm
        WHERE nm.created_at BETWEEN ? AND ?
        ORDER BY nm.created_at DESC LIMIT 20
      `,
        [start, end]
      ),
      all(
        `
        SELECT 
          COUNT(CASE WHEN pipeline_stage = 'permanent' THEN 1 END) * 100.0 /
          NULLIF(COUNT(*), 0) as conversion_rate
        FROM new_members WHERE created_at BETWEEN ? AND ?
      `,
        [start, end]
      )
    ]);

    res.json({
      reportType: 'newMembers',
      period: { start, end },
      overview: overview || {},
      byStage,
      byMonth,
      recentMembers,
      conversionRates: conversionRates || {},
      generatedAt: new Date().toISOString()
    });
  } catch (error) {
    console.error('New members report error:', error);
    res.status(500).json({ error: 'Failed to generate new members report' });
  }
});

// GET /api/admin/reports/home-cells
router.get('/home-cells', async (req, res) => {
  try {
    const { start_date, end_date } = req.query;
    const start =
      start_date || new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
    const end = end_date || new Date().toISOString().split('T')[0];

    const leadersAgg = isPostgres()
      ? `(SELECT STRING_AGG(COALESCE(u.full_name, u.username), ', ')
          FROM home_cell_leaders hcl
          JOIN leaders l ON hcl.leader_id = l.id
          JOIN users u ON l.user_id = u.id
          WHERE hcl.cell_id = hc.id)`
      : `(SELECT GROUP_CONCAT(COALESCE(u.full_name, u.username), ', ')
          FROM home_cell_leaders hcl
          JOIN leaders l ON hcl.leader_id = l.id
          JOIN users u ON l.user_id = u.id
          WHERE hcl.cell_id = hc.id)`;

    const [overview, byCell, topCells] = await Promise.all([
      get(`
        SELECT 
          COUNT(DISTINCT hc.id) as total_cells,
          COUNT(DISTINCT hcm.id) as total_members,
          COUNT(DISTINCT hcl.leader_id) as total_leaders
        FROM home_cells hc
        LEFT JOIN home_cell_members hcm ON hc.id = hcm.cell_id AND hcm.is_active = 1
        LEFT JOIN home_cell_leaders hcl ON hc.id = hcl.cell_id
        WHERE hc.is_active = 1
      `),
      all(`
        SELECT hc.name as cell_name, hc.cell_number,
          (SELECT COUNT(*) FROM home_cell_members WHERE cell_id = hc.id AND is_active = 1) as member_count,
          ${leadersAgg} as leaders
        FROM home_cells hc WHERE hc.is_active = 1 ORDER BY member_count DESC
      `),
      all(`
        SELECT hc.name as cell_name,
          (SELECT COUNT(*) FROM home_cell_members WHERE cell_id = hc.id AND is_active = 1) as member_count
        FROM home_cells hc WHERE hc.is_active = 1
        ORDER BY member_count DESC LIMIT 10
      `)
    ]);

    res.json({
      reportType: 'homeCells',
      period: { start, end },
      overview: overview || {},
      byCell,
      topCells,
      generatedAt: new Date().toISOString()
    });
  } catch (error) {
    console.error('Home cells report error:', error);
    res.status(500).json({ error: 'Failed to generate home cells report' });
  }
});

// GET /api/admin/reports/children
router.get('/children', async (req, res) => {
  try {
    const { start_date, end_date } = req.query;
    const start =
      start_date || new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
    const end = end_date || new Date().toISOString().split('T')[0];

    const [overview, byClass, attendanceTrends, recentPromotions, medicalAlerts] =
      await Promise.all([
        get(`
        SELECT 
          (SELECT COUNT(*) FROM children WHERE is_active = 1) as total_children,
          (SELECT COUNT(*) FROM children_classes WHERE is_active = 1) as total_classes,
          (SELECT COUNT(*) FROM children_teachers WHERE is_active = 1) as total_teachers
      `),
        all(
          `
        SELECT cc.name as class_name, cc.age_group,
          (SELECT COUNT(*) FROM children WHERE class_id = cc.id AND is_active = 1) as enrolled,
          cc.max_capacity,
          (SELECT COUNT(*) FROM children_attendance ca WHERE ca.class_id = cc.id AND ca.date BETWEEN ? AND ? AND ca.status = 'present') as attendance_count
        FROM children_classes cc WHERE cc.is_active = 1 ORDER BY enrolled DESC
      `,
          [start, end]
        ),
        all(
          `
        SELECT ca.date,
          COUNT(CASE WHEN ca.status = 'present' THEN 1 END) as present,
          COUNT(*) as total
        FROM children_attendance ca WHERE ca.date BETWEEN ? AND ?
        GROUP BY ca.date ORDER BY ca.date
      `,
          [start, end]
        ),
        all(
          `
        SELECT cp.promotion_date, ch.full_name as child_name, 
          fc.name as from_class, tc.name as to_class
        FROM children_promotions cp
        JOIN children ch ON cp.child_id = ch.id
        LEFT JOIN children_classes fc ON cp.from_class_id = fc.id
        JOIN children_classes tc ON cp.to_class_id = tc.id
        WHERE cp.promotion_date BETWEEN ? AND ?
        ORDER BY cp.promotion_date DESC LIMIT 10
      `,
          [start, end]
        ),
        all(`
        SELECT full_name, medical_notes, allergies
        FROM children WHERE is_active = 1 
        AND (medical_notes IS NOT NULL AND medical_notes != '' OR allergies IS NOT NULL AND allergies != '')
      `)
      ]);

    res.json({
      reportType: 'children',
      period: { start, end },
      overview: overview || {},
      byClass,
      attendanceTrends,
      recentPromotions,
      medicalAlerts,
      generatedAt: new Date().toISOString()
    });
  } catch (error) {
    console.error('Children report error:', error);
    res.status(500).json({ error: 'Failed to generate children ministry report' });
  }
});

// GET /api/admin/reports/annual?year=2026
// Year-end hub: membership movement, attendance trend, and leadership timeliness.
router.get('/annual', async (req, res) => {
  try {
    const currentYear = new Date().getFullYear();
    const requestedYear = Number.parseInt(req.query.year, 10);
    const year =
      Number.isInteger(requestedYear) && requestedYear >= 2000 && requestedYear <= 2100
        ? requestedYear
        : currentYear;

    const start = `${year}-01-01`;
    const end = `${year}-12-31`;

    const serviceTypeRows = await all(
      `SELECT id, name, default_day FROM service_types WHERE COALESCE(is_active, 1) = 1`
    );
    const normalize = (value) =>
      String(value || '')
        .trim()
        .toLowerCase();
    const mainService =
      serviceTypeRows.find((service) => normalize(service.name) === 'main service') ||
      serviceTypeRows.find((service) => normalize(service.default_day) === 'sunday') ||
      serviceTypeRows[0] ||
      null;
    const mainServiceId = mainService ? Number(mainService.id) : null;

    const [
      memberRows,
      attendanceTotals,
      attendanceByMonth,
      sectionRows,
      sectionAttendance,
      leaderRows,
      submissionRows,
      servicePairs,
      mainDateRows
    ] = await Promise.all([
      all(`
        SELECT id, full_name, section_id, is_active, status, created_at, soft_deleted_at,
               deletion_confirmed_at
        FROM members
      `),
      get(
        `
        SELECT
          COUNT(*) AS total,
          SUM(CASE WHEN status = 'present' THEN 1 ELSE 0 END) AS present,
          SUM(CASE WHEN status = 'absent' THEN 1 ELSE 0 END) AS absent,
          SUM(CASE WHEN status = 'excused' THEN 1 ELSE 0 END) AS excused,
          COUNT(DISTINCT date) AS service_days
        FROM attendance
        WHERE date BETWEEN ? AND ?
      `,
        [start, end]
      ),
      all(
        `
        SELECT
          ${yearMonth('date')} AS month,
          COUNT(*) AS total,
          SUM(CASE WHEN status = 'present' THEN 1 ELSE 0 END) AS present,
          SUM(CASE WHEN status = 'absent' THEN 1 ELSE 0 END) AS absent,
          SUM(CASE WHEN status = 'excused' THEN 1 ELSE 0 END) AS excused
        FROM attendance
        WHERE date BETWEEN ? AND ?
        GROUP BY ${yearMonth('date')}
        ORDER BY month
      `,
        [start, end]
      ),
      all(`SELECT id, name FROM sections ORDER BY name`),
      all(
        `
        SELECT s.id AS section_id, s.name AS section_name,
               COUNT(*) AS total,
               SUM(CASE WHEN a.status = 'present' THEN 1 ELSE 0 END) AS present,
               COUNT(DISTINCT a.member_id) AS attendees
        FROM attendance a
        JOIN members m ON m.id = a.member_id
        JOIN sections s ON s.id = m.section_id
        WHERE a.date BETWEEN ? AND ?
        GROUP BY s.id, s.name
      `,
        [start, end]
      ),
      all(`
        SELECT l.id, COALESCE(u.full_name, u.username) AS name, l.section_id,
               s.name AS section_name, COALESCE(l.is_active, 1) AS is_active,
               l.created_at
        FROM leaders l
        LEFT JOIN users u ON u.id = l.user_id
        LEFT JOIN sections s ON s.id = l.section_id
        ORDER BY s.name, name
      `),
      all(
        `
        SELECT leader_id, section_id, date, service_id, created_at
        FROM submission_log
        WHERE date BETWEEN ? AND ?
      `,
        [start, end]
      ),
      all(
        `
        SELECT date, service_id FROM submission_log
        WHERE date BETWEEN ? AND ? AND service_id IS NOT NULL
        UNION
        SELECT date, service_type_id AS service_id FROM attendance
        WHERE date BETWEEN ? AND ? AND service_type_id IS NOT NULL
      `,
        [start, end, start, end]
      ),
      mainServiceId
        ? all(
            `
            SELECT DISTINCT date FROM submission_log
            WHERE service_id = ? AND date BETWEEN ? AND ?
            UNION
            SELECT DISTINCT date FROM attendance
            WHERE service_type_id = ? AND date BETWEEN ? AND ?
          `,
            [mainServiceId, start, end, mainServiceId, start, end]
          )
        : Promise.resolve([])
    ]);

    const sectionNameById = new Map(
      sectionRows.map((section) => [Number(section.id), section.name])
    );
    const memberDays = memberRows.map((member) => ({
      ...member,
      createdDay: toDayString(member.created_at),
      deletedDay: toDayString(member.soft_deleted_at),
      archived: /^archived/i.test(String(member.status || ''))
    }));

    const inYear = (day) => Boolean(day && day >= start && day <= end);
    const newMemberRows = memberDays.filter((member) => inYear(member.createdDay));
    const deletedMemberRows = memberDays
      .filter((member) => inYear(member.deletedDay))
      .sort((a, b) => String(b.deletedDay).localeCompare(String(a.deletedDay)));
    const activeMembers = memberDays.filter(
      (member) => Number(member.is_active) === 1 && !member.deletedDay
    );
    const trashMembers = memberDays.filter(
      (member) => Number(member.is_active) === 0 && Boolean(member.deletedDay)
    );

    const monthEnds = Array.from({ length: 12 }, (_, index) =>
      new Date(Date.UTC(year, index + 1, 0)).toISOString().slice(0, 10)
    );
    const onRollAt = (day) =>
      memberDays.filter(
        (member) =>
          (!member.createdDay || member.createdDay <= day) &&
          (!member.deletedDay || member.deletedDay > day)
      ).length;

    const sixMonthsAgo = new Date();
    sixMonthsAgo.setMonth(sixMonthsAgo.getMonth() - 6);
    const pendingCutoffDay = toDayString(sixMonthsAgo);
    const pendingPermanentDeletion = trashMembers.filter(
      (member) =>
        !member.archived &&
        !member.deletion_confirmed_at &&
        member.deletedDay &&
        pendingCutoffDay &&
        member.deletedDay <= pendingCutoffDay
    ).length;

    const totalsRow = attendanceTotals || {};
    const totalRecords = numberOrZero(totalsRow.total);
    const presentCount = numberOrZero(totalsRow.present);
    const attendanceDays = numberOrZero(totalsRow.service_days);

    const serviceMonthCounts = new Map();
    const servicePairKeys = new Set();
    for (const pair of servicePairs) {
      const day = toDayString(pair.date);
      if (!day) continue;
      servicePairKeys.add(`${day}|${numberOrZero(pair.service_id)}`);
      const key = day.slice(0, 7);
      serviceMonthCounts.set(key, (serviceMonthCounts.get(key) || 0) + 1);
    }
    const servicesHeld = servicePairKeys.size || attendanceDays;

    const attendanceByMonthMap = new Map(attendanceByMonth.map((row) => [String(row.month), row]));
    const monthly = Array.from({ length: 12 }, (_, index) => {
      const month = `${year}-${String(index + 1).padStart(2, '0')}`;
      const row = attendanceByMonthMap.get(month) || {};
      const total = numberOrZero(row.total);
      const present = numberOrZero(row.present);
      return {
        month,
        label: MONTH_LABELS[index],
        on_roll: onRollAt(monthEnds[index]),
        new_members: newMemberRows.filter((member) => member.createdDay.startsWith(month)).length,
        deleted_members: deletedMemberRows.filter((member) => member.deletedDay.startsWith(month))
          .length,
        services: serviceMonthCounts.get(month) || 0,
        present,
        absent: numberOrZero(row.absent),
        excused: numberOrZero(row.excused),
        total,
        rate: percentage(present, total)
      };
    });

    const sumHalf = (rows) =>
      rows.reduce(
        (acc, row) => ({ present: acc.present + row.present, total: acc.total + row.total }),
        { present: 0, total: 0 }
      );
    const firstHalf = sumHalf(monthly.slice(0, 6));
    const secondHalf = sumHalf(monthly.slice(6));
    const firstHalfRate = percentage(firstHalf.present, firstHalf.total);
    const secondHalfRate = percentage(secondHalf.present, secondHalf.total);
    let trendDirection = 'insufficient';
    let trendChange = null;
    if (firstHalf.total > 0 && secondHalf.total > 0) {
      trendChange = round1(secondHalfRate - firstHalfRate);
      if (trendChange >= 2) trendDirection = 'increasing';
      else if (trendChange <= -2) trendDirection = 'declining';
      else trendDirection = 'steady';
    }

    const todayDay = toDayString(new Date());
    const expectedDays = [
      ...new Set(mainDateRows.map((row) => toDayString(row.date)).filter(Boolean))
    ]
      .filter((day) => !todayDay || day <= todayDay)
      .filter((day) => new Date(`${day}T00:00:00`).getDay() === 0)
      .sort();

    const mainSubmissions = new Map();
    for (const row of submissionRows) {
      if (mainServiceId && Number(row.service_id) !== Number(mainServiceId)) continue;
      const day = toDayString(row.date);
      const leaderId = numberOrZero(row.leader_id);
      if (!day || !leaderId) continue;
      if (!mainSubmissions.has(leaderId)) mainSubmissions.set(leaderId, new Map());
      mainSubmissions.get(leaderId).set(day, row);
    }

    const leaderBreakdown = leaderRows
      .filter((leader) => Number(leader.is_active) === 1)
      .filter((leader) => {
        const createdDay = toDayString(leader.created_at);
        return !createdDay || createdDay <= end;
      })
      .map((leader) => {
        const leaderId = Number(leader.id);
        const startDay = toDayString(leader.created_at);
        const expectedDates = expectedDays.filter((day) => !startDay || day >= startDay);
        const submissions = mainSubmissions.get(leaderId) || new Map();
        let submitted = 0;
        let onTime = 0;
        let late = 0;
        let pending = 0;
        for (const day of expectedDates) {
          const submission = submissions.get(day);
          if (!submission) {
            pending += 1;
          } else {
            submitted += 1;
            if (isSubmissionOnTime(day, submission.created_at)) onTime += 1;
            else late += 1;
          }
        }
        return {
          leader_id: leaderId,
          name: leader.name || 'Unassigned leader',
          section_name: leader.section_name || 'Unassigned',
          expected: expectedDates.length,
          submitted,
          on_time: onTime,
          late,
          pending,
          on_time_rate: percentage(onTime, submitted)
        };
      })
      .sort((a, b) => b.pending - a.pending || b.late - a.late || a.name.localeCompare(b.name));

    const leaderTotals = leaderBreakdown.reduce(
      (acc, leader) => ({
        expected: acc.expected + leader.expected,
        submitted: acc.submitted + leader.submitted,
        on_time: acc.on_time + leader.on_time,
        late: acc.late + leader.late,
        pending: acc.pending + leader.pending
      }),
      { expected: 0, submitted: 0, on_time: 0, late: 0, pending: 0 }
    );
    const leadersWithExpected = leaderBreakdown.filter((leader) => leader.expected > 0);

    const sectionAttendanceMap = new Map(
      sectionAttendance.map((row) => [Number(row.section_id), row])
    );
    const onRollBySection = new Map();
    for (const member of memberDays) {
      if (
        (!member.createdDay || member.createdDay <= end) &&
        (!member.deletedDay || member.deletedDay > end)
      ) {
        const sectionId = Number(member.section_id);
        onRollBySection.set(sectionId, (onRollBySection.get(sectionId) || 0) + 1);
      }
    }
    const sectionIds = new Set([
      ...sectionRows.map((section) => Number(section.id)),
      ...sectionAttendanceMap.keys()
    ]);
    const sections = [...sectionIds]
      .map((sectionId) => {
        const attendance = sectionAttendanceMap.get(sectionId) || {};
        const total = numberOrZero(attendance.total);
        const present = numberOrZero(attendance.present);
        return {
          section_id: sectionId,
          section_name: sectionNameById.get(sectionId) || attendance.section_name || 'Unassigned',
          on_roll: onRollBySection.get(sectionId) || 0,
          attendees: numberOrZero(attendance.attendees),
          total,
          present,
          rate: percentage(present, total)
        };
      })
      .filter((section) => section.on_roll > 0 || section.total > 0)
      .sort((a, b) => b.rate - a.rate || b.on_roll - a.on_roll);

    res.json({
      reportType: 'annual',
      year,
      period: { start, end },
      generatedAt: new Date().toISOString(),
      members: {
        active: activeMembers.length,
        on_roll_year_end: onRollAt(end),
        new_members: newMemberRows.length,
        deleted_members: deletedMemberRows.length,
        archived_members: deletedMemberRows.filter((member) => member.archived).length,
        net_growth: newMemberRows.length - deletedMemberRows.length,
        in_trash: trashMembers.length,
        pending_permanent_deletion: pendingPermanentDeletion
      },
      attendance: {
        total_records: totalRecords,
        present: presentCount,
        absent: numberOrZero(totalsRow.absent),
        excused: numberOrZero(totalsRow.excused),
        service_days: attendanceDays,
        services_held: servicesHeld,
        rate: percentage(presentCount, totalRecords),
        avg_present_per_service: servicesHeld > 0 ? round1(presentCount / servicesHeld) : 0,
        trend: {
          direction: trendDirection,
          change: trendChange,
          first_half_rate: firstHalfRate,
          second_half_rate: secondHalfRate
        }
      },
      leaders: {
        active: leaderBreakdown.length,
        expected_leaders: leadersWithExpected.length,
        main_service: mainService ? mainService.name : null,
        expected_service_dates: expectedDays.length,
        expected_submissions: leaderTotals.expected,
        submitted: leaderTotals.submitted,
        on_time: leaderTotals.on_time,
        late: leaderTotals.late,
        pending: leaderTotals.pending,
        on_time_rate: percentage(leaderTotals.on_time, leaderTotals.submitted),
        completion_rate: percentage(leaderTotals.submitted, leaderTotals.expected),
        timely_leaders: leaderBreakdown.filter(
          (leader) => leader.submitted > 0 && leader.late === 0 && leader.pending === 0
        ).length,
        pending_leaders: leaderBreakdown.filter((leader) => leader.pending > 0).length,
        late_leaders: leaderBreakdown.filter((leader) => leader.late > 0).length
      },
      monthly,
      leaderBreakdown,
      sections,
      deletedMembers: deletedMemberRows.map((member) => ({
        id: member.id,
        name: member.full_name,
        section_name: sectionNameById.get(Number(member.section_id)) || 'Unassigned',
        deleted_at: member.deletedDay,
        status: member.status || '',
        archived: member.archived
      }))
    });
  } catch (error) {
    console.error('Annual report error:', error);
    res.status(500).json({ error: 'Failed to generate annual report' });
  }
});

// GET /api/admin/reports/export/:type - Export report as CSV
router.get('/export/:type', async (req, res) => {
  try {
    const { type } = req.params;
    const { start_date, end_date } = req.query;

    const start =
      start_date || new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
    const end = end_date || new Date().toISOString().split('T')[0];

    let csvData = [];
    let filename = `${type}_report_${start}_to_${end}.csv`;

    if (type === 'attendance') {
      csvData = await all(
        `
        SELECT a.date, m.full_name as member_name, s.name as section_name,
          COALESCE(st.name, 'Service') as service_name,
          a.status, a.submitted_at
        FROM attendance a
        JOIN members m ON a.member_id = m.id
        JOIN sections s ON m.section_id = s.id
        LEFT JOIN service_types st ON a.service_type_id = st.id
        WHERE a.date BETWEEN ? AND ?
        ORDER BY a.date, m.full_name
      `,
        [start, end]
      );
    } else if (type === 'membership') {
      csvData = await all(`
        SELECT m.full_name, m.email, m.phone, m.gender,
          s.name as section_name, m.created_at as join_date, m.is_active
        FROM members m JOIN sections s ON m.section_id = s.id
        ORDER BY m.full_name
      `);
    } else if (type === 'finance') {
      csvData = await all(
        `
        SELECT c.payment_date, m.full_name as contributor_name,
          ct.name as contribution_type, c.amount, c.notes
        FROM contributions c
        JOIN members m ON c.member_id = m.id
        JOIN contribution_types ct ON c.contribution_type_id = ct.id
        WHERE c.payment_date BETWEEN ? AND ?
        ORDER BY c.payment_date DESC
      `,
        [start, end]
      );
    }

    if (csvData.length === 0) {
      return res.status(404).json({ error: 'No data found for this report type' });
    }

    const headers = Object.keys(csvData[0]);
    const csvRows = [headers.join(',')];
    for (const row of csvData) {
      csvRows.push(
        headers.map((h) => `"${(row[h] || '').toString().replace(/"/g, '""')}"`).join(',')
      );
    }

    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(csvRows.join('\n'));
  } catch (error) {
    console.error('Export error:', error);
    res.status(500).json({ error: 'Failed to export report' });
  }
});

module.exports = router;
