const express = require('express');
const { db, queries, get, all, run, transaction } = require('../database');
const { isAuthenticated, validateDate } = require('../middleware/auth');
const { addDays, formatLocalDate, getWeekStartString } = require('../utils/date');
const { upsertAttendanceSql } = require('../utils/sqlDialect');
const realtimeBus = require('../realtime/bus');
const { invalidate: invalidateCache } = require('../utils/cache');

const router = express.Router();
router.use(isAuthenticated);

// Idempotency-Key cache: 5 min TTL, max 1000 entries (FIFO eviction)
const idemCache = new Map();
const IDEM_MAX = 1000;
function idemCacheSet(key, status, body) {
  if (idemCache.size >= IDEM_MAX) {
    const firstKey = idemCache.keys().next().value;
    idemCache.delete(firstKey);
  }
  idemCache.set(key, { ts: Date.now(), status, body });
}
setInterval(() => {
  const cutoff = Date.now() - 5 * 60 * 1000;
  for (const [k, v] of idemCache.entries()) {
    if (v.ts < cutoff) idemCache.delete(k);
  }
}, 60 * 1000).unref?.();

const normalizePersonKey = (name, phone = '') => {
  const normalizedName = String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const normalizedPhone = String(phone || '').replace(/\D/g, '');
  return `${normalizedName}|${normalizedPhone}`;
};

async function getTargetLeaderRecord(currentLeader, targetLeaderId) {
  if (!targetLeaderId || Number(targetLeaderId) === Number(currentLeader.id)) {
    return currentLeader;
  }

  if (!currentLeader.is_head) {
    const error = new Error('Only head leaders can submit for another leader');
    error.statusCode = 403;
    throw error;
  }

  const target = await queries.getLeaderById(targetLeaderId);

  if (!target || Number(target.section_id) !== Number(currentLeader.section_id)) {
    const error = new Error('Selected leader does not belong to your section');
    error.statusCode = 403;
    throw error;
  }

  return target;
}

// GET members assigned to this leader
router.get('/members', async (req, res) => {
  try {
    const { target_leader_id, date, service_id = 1 } = req.query;
    const leaderRecord = await queries.getLeaderByUserId(req.session.userId);
    if (!leaderRecord) {
      return res.status(404).json({ error: 'Leader record not found' });
    }

    const targetLeader = await getTargetLeaderRecord(leaderRecord, target_leader_id);
    const members = await queries.getMembersByLeader(targetLeader.id);
    let sectionLeaders = leaderRecord.is_head
      ? await queries.getLeadersBySection(leaderRecord.section_id)
      : [];

    // Annotate each section leader with their submission status for the
    // given date+service so the frontend can hide already-submitted leaders
    // from the dropdown after a head leader submits on their behalf.
    if (leaderRecord.is_head && date) {
      const submittedIds = new Set();
      const submissions = await all(
        'SELECT leader_id FROM submission_log WHERE section_id = ? AND date = ? AND service_id = ?',
        [leaderRecord.section_id, date, Number(service_id)]
      );
      for (const row of submissions) {
        submittedIds.add(Number(row.leader_id));
      }
      sectionLeaders = sectionLeaders.map(l => ({
        ...l,
        has_submitted: submittedIds.has(Number(l.id))
      }));
    }

    res.json({
      section_id: leaderRecord.section_id,
      section_name: leaderRecord.section_name,
      leader_id: leaderRecord.id,
      leader_name: req.session.user.full_name,
      attendance_leader_id: targetLeader.id,
      attendance_leader_name: targetLeader.full_name || req.session.user.full_name,
      acting_on_behalf: Number(targetLeader.id) !== Number(leaderRecord.id),
      section_leaders: sectionLeaders,
      is_head: Boolean(leaderRecord.is_head),
      members
    });
  } catch (error) {
    res.status(error.statusCode || 500).json({ error: error.message || 'Failed to fetch members' });
  }
});

// Create a new member for this leader
router.post('/members', async (req, res) => {
  try {
    const leaderRecord = await queries.getLeaderByUserId(req.session.userId);
    if (!leaderRecord) return res.status(404).json({ error: 'Leader not found' });
    
    if (!leaderRecord.is_head) {
      return res.status(403).json({ error: 'Access denied: Only head leaders can add members' });
    }

    const { membership_id, full_name, phone, email, gender, age_group, address } = req.body;
    if (!membership_id || !full_name) {
      return res.status(400).json({ error: 'Membership ID and Full Name are required' });
    }

    const existingMember = await queries.getMemberByMembershipId(membership_id);
    if (existingMember) {
      return res.status(400).json({ error: 'Membership ID already exists' });
    }

    const duplicateName = await queries.findActiveMemberByName(full_name);
    if (duplicateName) {
      return res.status(400).json({ error: `A member named "${duplicateName.full_name}" already exists (${duplicateName.membership_id})` });
    }

    await queries.createMember(
      membership_id, full_name, leaderRecord.section_id, leaderRecord.id,
      phone || null, email || null, gender || null, age_group || null,
      null, 0, 0, '[]', address || null
    );

    res.json({ message: 'Member created successfully' });
  } catch (error) {
    console.error('Create member error:', error);
    res.status(500).json({ error: 'Failed to create member' });
  }
});

// Update a member
router.put('/members/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { full_name, phone, email, gender, age_group, address } = req.body;

    const leaderRecord = await queries.getLeaderByUserId(req.session.userId);
    if (!leaderRecord) return res.status(404).json({ error: 'Leader not found' });

    if (!leaderRecord.is_head) {
      return res.status(403).json({ error: 'Access denied: Only head leaders can edit members' });
    }

    const member = await new Promise((resolve, reject) => {
      db.get('SELECT * FROM members WHERE id = ? AND leader_id = ?', [id, leaderRecord.id], (err, row) => {
        if (err) reject(err); else resolve(row);
      });
    });

    if (!member) return res.status(404).json({ error: 'Member not found' });

    const duplicateName = await queries.findActiveMemberByName(full_name, id);
    if (duplicateName) {
      return res.status(400).json({ error: `A member named "${duplicateName.full_name}" already exists (${duplicateName.membership_id})` });
    }

    await queries.updateMember(
      full_name, phone, email, gender, age_group,
      member.date_of_birth, member.show_age_to_leaders, member.hide_from_birthday_list,
      member.opt_out_services || '[]',
      address || member.address,
      member.section_id,
      member.leader_id,
      id
    );
    res.json({ message: 'Member updated successfully' });
  } catch (error) {
    console.error('Update member error:', error);
    res.status(500).json({ error: 'Failed to update member' });
  }
});

// Delete a member
router.delete('/members/:id', async (req, res) => {
  try {
    const { id } = req.params;
    
    const leaderRecord = await queries.getLeaderByUserId(req.session.userId);
    if (!leaderRecord) return res.status(404).json({ error: 'Leader not found' });

    if (!leaderRecord.is_head) {
      return res.status(403).json({ error: 'Access denied: Only head leaders can delete members' });
    }

    const member = await new Promise((resolve, reject) => {
      db.get('SELECT * FROM members WHERE id = ? AND leader_id = ?', [id, leaderRecord.id], (err, row) => {
        if (err) reject(err); else resolve(row);
      });
    });

    if (!member) return res.status(404).json({ error: 'Member not found' });

    await queries.deleteMember(id);
    res.json({ message: 'Member deleted successfully' });
  } catch (error) {
    console.error('Delete member error:', error);
    res.status(500).json({ error: 'Failed to delete member' });
  }
});

// GET home cells assigned to this leader
router.get('/home-cells', async (req, res) => {
  try {
    const userRecord = await get('SELECT member_id FROM users WHERE id = ?', [req.session.userId]);
    const memberId = userRecord?.member_id || 0;

    const cells = await all(`
      SELECT hc.*
      FROM home_cells hc
      JOIN home_cell_leaders hcl ON hcl.cell_id = hc.id
      WHERE hcl.leader_id = ? AND hc.is_active = 1
      ORDER BY hc.cell_number
    `, [memberId]);

    const members = await all(`
      SELECT hcm.*, hc.name AS cell_name, m.membership_id AS church_membership_id
      FROM home_cell_members hcm
      JOIN home_cells hc ON hc.id = hcm.cell_id
      JOIN home_cell_leaders hcl ON hcl.cell_id = hc.id
      LEFT JOIN members m ON m.id = hcm.church_member_id
      WHERE hcl.leader_id = ? AND hcm.is_active = 1
      ORDER BY hc.cell_number, hcm.full_name
    `, [memberId]);

    res.json({ cells, members });
  } catch (error) {
    console.error('Fetch leader home cells error:', error);
    res.status(500).json({ error: 'Failed to fetch home cells' });
  }
});

router.post('/home-cell-members', async (req, res) => {
  try {
    const userRecord = await get('SELECT member_id FROM users WHERE id = ?', [req.session.userId]);
    const memberId = userRecord?.member_id || 0;

    const cellId = Number(req.body.cell_id);
    const fullName = String(req.body.full_name || '').trim();
    const phone = req.body.phone || null;
    const churchMembershipId = String(req.body.membership_id || '').trim();

    if (!Number.isInteger(cellId) || !fullName) {
      return res.status(400).json({ error: 'Home cell and full name are required' });
    }

    const assignment = await get(
      'SELECT id FROM home_cell_leaders WHERE cell_id = ? AND leader_id = ?',
      [cellId, memberId]
    );
    if (!assignment) {
      return res.status(403).json({ error: 'You are not assigned to this home cell' });
    }

    let churchMember = null;
    if (churchMembershipId) {
      churchMember = await queries.getMemberByMembershipId(churchMembershipId);
      if (!churchMember) {
        return res.status(400).json({ error: 'Church member ID was not found' });
      }
    }

    const duplicateKey = churchMember
      ? `member:${churchMember.id}`
      : `person:${normalizePersonKey(fullName, phone)}`;

    const duplicate = await get(
      'SELECT id, full_name FROM home_cell_members WHERE duplicate_key = ? AND is_active = 1',
      [duplicateKey]
    );
    if (duplicate) {
      return res.status(400).json({ error: `${duplicate.full_name} is already registered in a home cell` });
    }

    await run(`
      INSERT INTO home_cell_members
        (cell_id, church_member_id, full_name, phone, email, address, duplicate_key, added_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `, [
      cellId,
      churchMember?.id || null,
      fullName,
      phone,
      req.body.email || null,
      req.body.address || null,
      duplicateKey,
      req.session.userId
    ]);

    res.status(201).json({ message: 'Home cell member added' });
  } catch (error) {
    console.error('Create home cell member error:', error);
    if (String(error.message || '').includes('UNIQUE')) {
      return res.status(400).json({ error: 'This person is already registered in a home cell' });
    }
    res.status(500).json({ error: 'Failed to add home cell member' });
  }
});

router.delete('/home-cell-members/:id', async (req, res) => {
  try {
    const userRecord = await get('SELECT member_id FROM users WHERE id = ?', [req.session.userId]);
    const memberId = userRecord?.member_id || 0;

    const member = await get(`
      SELECT hcm.id
      FROM home_cell_members hcm
      JOIN home_cell_leaders hcl ON hcl.cell_id = hcm.cell_id
      WHERE hcm.id = ? AND hcl.leader_id = ?
    `, [req.params.id, memberId]);
    if (!member) {
      return res.status(404).json({ error: 'Home cell member not found' });
    }

    await run('UPDATE home_cell_members SET is_active = 0, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [req.params.id]);
    res.json({ message: 'Home cell member removed' });
  } catch (error) {
    console.error('Delete home cell member error:', error);
    res.status(500).json({ error: 'Failed to remove home cell member' });
  }
});

// GET attendance status for a date + service
router.get('/attendance/:date', validateDate('date'), async (req, res) => {
  try {
    const { date } = req.params;
    const { service_id = 1, target_leader_id } = req.query;
    const leaderRecord = await queries.getLeaderByUserId(req.session.userId);
    if (!leaderRecord) return res.status(404).json({ error: 'Leader not found' });
    const targetLeader = await getTargetLeaderRecord(leaderRecord, target_leader_id);
    
    // --- AUTHORIZATION CHECK ---
    if (String(service_id) !== '1') {
      const instance = await queries.getServiceInstance(service_id, date);
      if (instance) {
        const assignedIds = (JSON.parse(instance.assigned_leader_ids || '[]') || []).map(Number);
        if (!assignedIds.includes(Number(leaderRecord.id)) && !assignedIds.includes(Number(targetLeader.id))) {
           return res.json({ unauthorized: true, submitted: false, attendance: [] });
        }
      } else {
         return res.json({ unauthorized: true, submitted: false, attendance: [] });
      }
    } else {
      const instance = await queries.getServiceInstance(service_id, date);
      if (instance) {
        const assignedIds = (JSON.parse(instance.assigned_leader_ids || '[]') || []).map(Number);
        if (!assignedIds.includes(Number(leaderRecord.id)) && !assignedIds.includes(Number(targetLeader.id))) {
           return res.json({ unauthorized: true, submitted: false, attendance: [] });
        }
      }
    }
    
    const submission = await new Promise((resolve, reject) => {
      db.get('SELECT id FROM submission_log WHERE leader_id = ? AND date = ? AND service_id = ?', 
        [targetLeader.id, date, service_id], (err, row) => {
          if (err) reject(err); else resolve(row);
        });
    });

    const attendance = await new Promise((resolve, reject) => {
      db.all(`
        SELECT a.member_id, a.status, submitter.full_name as submitted_by_name
        FROM attendance a
        JOIN members m ON m.id = a.member_id
        JOIN users submitter ON submitter.id = a.submitted_by
        WHERE m.leader_id = ? AND a.date = ? AND a.service_type_id = ?
      `, [targetLeader.id, date, service_id], (err, rows) => {
          if (err) reject(err); else resolve(rows);
        });
    });

    res.json({
      submitted: !!submission,
      attendance,
      attendance_leader_id: targetLeader.id,
      attendance_leader_name: targetLeader.full_name || leaderRecord.section_name,
      submitted_by_name: attendance[0]?.submitted_by_name || null
    });
  } catch (error) {
    res.status(error.statusCode || 500).json({ error: error.message || 'Failed to check attendance status' });
  }
});

// GET all assignments for leader
router.get('/assignments', async (req, res) => {
  try {
    const leaderRecord = await queries.getLeaderByUserId(req.session.userId);
    if (!leaderRecord) return res.status(404).json({ error: 'Leader not found' });
    const assignments = await queries.getAssignedInstancesByLeader(leaderRecord.id);
    res.json(assignments);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch assignments' });
  }
});

// GET all service types (public info for eligibility checking)
router.get('/service-types', async (req, res) => {
  try {
    const services = await queries.getAllServiceTypes();
    res.json(services.map(s => ({
      ...s,
      eligibility_rules: JSON.parse(s.eligibility_rules || '{}'),
      points_config: JSON.parse(s.points_config || '{}')
    })));
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch service types' });
  }
});

// Get section overview for head leaders
router.get('/section-overview/:date', validateDate('date'), async (req, res) => {
  try {
    const { date } = req.params;
    const leaderRecord = await queries.getLeaderByUserId(req.session.userId);
    
    if (!leaderRecord || !leaderRecord.is_head) {
      return res.status(403).json({ error: 'Access denied. Not a head leader.' });
    }

    const { service_id = 1 } = req.query;
    const allLeaders = await queries.getLeadersBySection(leaderRecord.section_id);
    const attendance = await queries.getAttendanceByDateAndSection(date, leaderRecord.section_id, service_id);

    const logs = await new Promise((resolve, reject) => {
      db.all('SELECT leader_id FROM submission_log WHERE section_id = ? AND date = ? AND service_id = ?', 
        [leaderRecord.section_id, date, service_id], (err, rows) => {
          if (err) reject(err); else resolve(rows);
        });
    });
    
    const submittedLeaderIds = new Set(logs.map(l => l.leader_id));
    const stats = { present: 0, absent: 0, excused: 0, total_submitted_leaders: submittedLeaderIds.size, total_leaders: allLeaders.length };
    
    const subleaderReport = allLeaders.map(l => {
      const leaderAttendance = attendance.filter(a => a.leader_name === l.full_name);
      const lStats = { present: 0, absent: 0, excused: 0 };
      leaderAttendance.forEach(a => {
        if (a.status === 'present') { lStats.present++; stats.present++; }
        if (a.status === 'absent') { lStats.absent++; stats.absent++; }
        if (a.status === 'excused') { lStats.excused++; stats.excused++; }
      });
      const submittedByNames = [...new Set(leaderAttendance.map(a => a.submitted_by_name).filter(Boolean))];

      return {
        leader_id: l.id,
        leader_name: l.full_name,
        phone: l.phone,
        submitted: submittedLeaderIds.has(l.id),
        submitted_by_name: submittedByNames[0] || null,
        submitted_on_behalf: submittedByNames.length > 0 && !submittedByNames.includes(l.full_name),
        stats: lStats
      };
    });

    res.json({
      section_name: leaderRecord.section_name,
      date,
      stats,
      subleaders: subleaderReport
    });
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch section overview' });
  }
});

// Submit attendance for a service
router.post('/attendance', async (req, res) => {
  try {
    const { date, attendance, service_id = 1, target_leader_id } = req.body;

    if (!date || !Array.isArray(attendance) || attendance.length === 0) {
      return res.status(400).json({ error: 'Date and attendance array required' });
    }

    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return res.status(400).json({ error: 'Invalid date format. Use YYYY-MM-DD' });
    }
    // Block future-dated submissions (1-day grace covers timezone skew
    // between leader devices and the server clock). Past backfills stay allowed.
    if (date > formatLocalDate(addDays(new Date(), 1))) {
      return res.status(400).json({ error: 'Attendance date cannot be in the future' });
    }

    // Idempotency-Key: if the client retries with the same key within 5
    // minutes, return the cached response instead of inserting again.
    const idemKey = req.get('Idempotency-Key');
    if (idemKey && /^[A-Za-z0-9_-]{1,128}$/.test(idemKey)) {
      const cached = idemCache.get(idemKey);
      if (cached && Date.now() - cached.ts < 5 * 60 * 1000) {
        return res.status(cached.status).json(cached.body);
      }
    }

    const leaderRecord = await queries.getLeaderByUserId(req.session.userId);
    if (!leaderRecord) {
      return res.status(404).json({ error: 'Leader record not found' });
    }
    const targetLeader = await getTargetLeaderRecord(leaderRecord, target_leader_id);

    // --- AUTHORIZATION CHECK ---
    if (String(service_id) !== '1') {
      const instance = await queries.getServiceInstance(service_id, date);
      if (instance) {
        const assignedIds = (JSON.parse(instance.assigned_leader_ids || '[]') || []).map(Number);
        if (!assignedIds.includes(Number(leaderRecord.id)) && !assignedIds.includes(Number(targetLeader.id))) {
           return res.status(403).json({ error: 'You are not assigned to take attendance for this service.' });
        }
      } else {
         return res.status(403).json({ error: 'You are not assigned to take attendance for this service.' });
      }
    } else {
      const instance = await queries.getServiceInstance(service_id, date);
      if (instance) {
        const assignedIds = (JSON.parse(instance.assigned_leader_ids || '[]') || []).map(Number);
        if (!assignedIds.includes(Number(leaderRecord.id)) && !assignedIds.includes(Number(targetLeader.id))) {
           return res.status(403).json({ error: 'You are not assigned to this Main Service instance.' });
        }
      }
    }

    // Check if already submitted for this date + service
    const existingSubmission = await new Promise((resolve, reject) => {
      db.get('SELECT id FROM submission_log WHERE leader_id = ? AND date = ? AND service_id = ?', 
        [targetLeader.id, date, service_id], (err, row) => {
          if (err) reject(err); else resolve(row);
        });
    });
    
    if (existingSubmission) {
      return res.status(400).json({ error: 'Attendance already submitted for this service today' });
    }

    const leaderMembers = await new Promise((resolve, reject) => {
      db.all(
        'SELECT id FROM members WHERE leader_id = ?',
        [targetLeader.id],
        (err, rows) => {
          if (err) reject(err); else resolve(rows || []);
        }
      );
    });

    const validMemberIds = new Set(leaderMembers.map((m) => Number(m.id)));

    // Filter submitted attendance to only include members that belong to this leader
    const filteredAttendance = attendance.filter((record) =>
      validMemberIds.has(Number(record.member_id))
    );

    if (filteredAttendance.length === 0) {
      return res.status(400).json({ error: 'Attendance contains no valid members for the selected leader roster' });
    }

    if (filteredAttendance.length !== attendance.length) {
      console.warn(
        `[Attendance] Filtered out ${attendance.length - filteredAttendance.length} member IDs from submission that do not belong to leader ${targetLeader.id}`
      );
    }

    // Begin transaction
    const serviceRow = await get('SELECT points_config FROM service_types WHERE id = ?', [service_id]);
    if (!serviceRow) {
      return res.status(400).json({ error: 'Service type not found' });
    }
    const pointsConfig = JSON.parse(serviceRow.points_config || '{"present":10,"excused":3}');

    for (const record of filteredAttendance) {
      if (!['present', 'absent', 'excused'].includes(record.status)) {
        return res.status(400).json({ error: `Invalid status for member ${record.member_id}` });
      }
    }

    await transaction(async (tx) => {
      for (const record of filteredAttendance) {
        await tx.run(
          upsertAttendanceSql({ includeServiceType: true }),
          [record.member_id, date, record.status, service_id, req.session.userId]
        );
        if (record.status === 'present' && pointsConfig.present > 0) {
          await tx.run(
            'UPDATE members SET hall_of_fame_points = hall_of_fame_points + ? WHERE id = ?',
            [pointsConfig.present, record.member_id]
          );
        } else if (record.status === 'excused' && pointsConfig.excused > 0) {
          await tx.run(
            'UPDATE members SET hall_of_fame_points = hall_of_fame_points + ? WHERE id = ?',
            [pointsConfig.excused, record.member_id]
          );
        }
      }
      await tx.run(
        'INSERT INTO submission_log (leader_id, section_id, date, service_id) VALUES (?, ?, ?, ?)',
        [targetLeader.id, targetLeader.section_id, date, service_id]
      );
    });

    const responseBody = {
      message: Number(targetLeader.id) === Number(leaderRecord.id)
        ? 'Attendance submitted successfully'
        : `Attendance submitted on behalf of ${targetLeader.full_name}`
    };
    invalidateCache(); // Invalidate dashboard/analytics cache on database mutation
    if (idemKey) idemCacheSet(idemKey, 200, responseBody);
    res.json(responseBody);

    // Real-time: broadcast to admins/pastors so their dashboards update
    // without polling. Best-effort — a publish failure does not affect
    // the submission that just succeeded.
    try {
      const present = filteredAttendance.filter(r => r.status === 'present').length;
      const absent = filteredAttendance.filter(r => r.status === 'absent').length;
      const excused = filteredAttendance.filter(r => r.status === 'excused').length;
      realtimeBus.broadcast('attendance-submitted', {
        leader_id: targetLeader.id,
        leader_name: targetLeader.full_name,
        section_id: targetLeader.section_id,
        section_name: targetLeader.section_name,
        date,
        service_id,
        counts: { present, absent, excused, total: filteredAttendance.length },
        submitted_by: req.session.userId,
        ts: Date.now()
      });
    } catch (e) { /* publish is best-effort */ }
  } catch (error) {
    res.status(error.statusCode || 500).json({ error: 'Failed to submit attendance', details: error.message });
  }
});

// ═══════════════════════════════════════════════════════════════════
// HEAD LEADER ATTENDANCE EDITING (post-submission corrections)
// Head leaders can edit attendance for their own roster AND for any
// leader in their section, after submission. All edits are audited.
// ═══════════════════════════════════════════════════════════════════

const EDIT_VALID_STATUSES = new Set(['present', 'absent', 'excused']);
const EDIT_REASON_MAX_LENGTH = 500;
const EDIT_VALID_REASONS = ['Correction', 'Member arrived late', 'Member notified late', 'Paper attendance', 'Other'];

// Helper: verify head leader and that a target leader belongs to their section
async function requireHeadLeaderWithTarget(req, targetLeaderId) {
  const leaderRecord = await queries.getLeaderByUserId(req.session.userId);
  if (!leaderRecord) {
    const err = new Error('Leader record not found'); err.statusCode = 404; throw err;
  }
  if (!leaderRecord.is_head) {
    const err = new Error('Only head leaders can edit attendance after submission'); err.statusCode = 403; throw err;
  }
  if (!targetLeaderId || Number(targetLeaderId) === Number(leaderRecord.id)) {
    return { headLeader: leaderRecord, target: leaderRecord };
  }
  const target = await queries.getLeaderById(targetLeaderId);
  if (!target || Number(target.section_id) !== Number(leaderRecord.section_id)) {
    const err = new Error('Selected leader does not belong to your section'); err.statusCode = 403; throw err;
  }
  return { headLeader: leaderRecord, target };
}

// Helper: verify an attendance record belongs to a member in the head leader's section
async function verifyAttendanceInSection(req, attendanceId) {
  const leaderRecord = await queries.getLeaderByUserId(req.session.userId);
  if (!leaderRecord) {
    const err = new Error('Leader record not found'); err.statusCode = 404; throw err;
  }
  if (!leaderRecord.is_head) {
    const err = new Error('Only head leaders can edit attendance'); err.statusCode = 403; throw err;
  }
  const record = await get(
    `SELECT a.id, a.member_id, a.date, a.status, a.service_type_id, m.section_id
     FROM attendance a
     JOIN members m ON a.member_id = m.id
     WHERE a.id = ?`,
    [attendanceId]
  );
  if (!record) {
    const err = new Error('Attendance record not found'); err.statusCode = 404; throw err;
  }
  if (Number(record.section_id) !== Number(leaderRecord.section_id)) {
    const err = new Error('Attendance record does not belong to your section'); err.statusCode = 403; throw err;
  }
  return { leaderRecord, record };
}

// GET members for a leader with current attendance (for edit mode)
router.get('/attendance/edit-members/:leaderId', async (req, res) => {
  try {
    const leaderId = parseInt(req.params.leaderId, 10);
    if (!Number.isInteger(leaderId) || leaderId <= 0) {
      return res.status(400).json({ error: 'Invalid leader id' });
    }
    const { date, service_id = 1 } = req.query;
    if (!date) return res.status(400).json({ error: 'Date query parameter required' });

    const { target } = await requireHeadLeaderWithTarget(req, leaderId);

    const leader = await get(
      'SELECT l.id, u.full_name AS leader_name, s.name AS section_name FROM leaders l JOIN users u ON l.user_id = u.id JOIN sections s ON l.section_id = s.id WHERE l.id = ?',
      [target.id]
    );
    if (!leader) return res.status(404).json({ error: 'Leader not found' });

    const members = await all(
      `SELECT m.id AS member_id, m.full_name, m.membership_id,
              a.id AS attendance_id, a.status, a.submitted_at
       FROM members m
       LEFT JOIN attendance a ON a.member_id = m.id AND a.date = ? AND a.service_type_id = ?
       WHERE m.leader_id = ? AND m.is_active = 1
       ORDER BY m.full_name`,
      [date, Number(service_id), target.id]
    );

    const submittedRow = await get(
      'SELECT created_at FROM submission_log WHERE leader_id = ? AND date = ? AND service_id = ?',
      [target.id, date, Number(service_id)]
    );

    res.json({
      leader: { id: target.id, name: leader.leader_name, section_name: leader.section_name },
      date,
      service_id: Number(service_id),
      members,
      previously_submitted: !!submittedRow,
      submitted_at: submittedRow?.created_at || null,
    });
  } catch (error) {
    res.status(error.statusCode || 500).json({ error: error.message || 'Failed to fetch leader members' });
  }
});

// PUT update single attendance record (head leader edit)
router.put('/attendance/:id', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'Invalid attendance id' });
    }

    const { status, reason } = req.body || {};
    if (!EDIT_VALID_STATUSES.has(status)) {
      return res.status(400).json({ error: 'Invalid status. Must be present, absent, or excused.' });
    }
    const trimmedReason = typeof reason === 'string' ? reason.trim().slice(0, EDIT_REASON_MAX_LENGTH) : '';

    const { record } = await verifyAttendanceInSection(req, id);

    if (record.status === status && !trimmedReason) {
      return res.status(400).json({ error: 'Status is already set to that value. No changes to save.' });
    }

    await run(
      'UPDATE attendance SET status = ?, submitted_by = ?, submitted_at = CURRENT_TIMESTAMP WHERE id = ?',
      [status, req.session.userId, id]
    );

    const ipAddress = req.ip || req.connection?.remoteAddress || req.socket?.remoteAddress || null;
    const userAgent = req.headers['user-agent'] || null;
    queries.logAttendanceCorrection({
      userId: req.session.userId,
      action: 'update',
      attendanceId: id,
      oldStatus: record.status,
      newStatus: status,
      reason: trimmedReason,
      correctedBy: 'head_leader',
      editorName: req.session.user?.full_name,
      ipAddress,
      userAgent
    }).catch((err) => console.error('Head leader edit audit log failed:', err.message));

    invalidateCache(); // Invalidate dashboard/analytics cache on database mutation
    res.json({ message: 'Attendance updated', id, status, reason: trimmedReason || null });
  } catch (error) {
    console.error('Head leader attendance update error:', error);
    res.status(error.statusCode || 500).json({ error: error.message || 'Failed to update attendance' });
  }
});

// POST bulk edit attendance for a leader's roster (head leader edit)
router.post('/attendance/bulk-edit', async (req, res) => {
  try {
    const { date, service_id = 1, leader_id, reason, records } = req.body;

    if (!date || !leader_id || !Array.isArray(records) || records.length === 0) {
      return res.status(400).json({ error: 'date, leader_id, and records array required' });
    }

    const trimmedReason = typeof reason === 'string' && EDIT_VALID_REASONS.includes(reason) ? reason : 'Other';

    for (const record of records) {
      if (!record.member_id || !EDIT_VALID_STATUSES.has(record.status)) {
        return res.status(400).json({ error: 'Invalid member_id or status for record' });
      }
    }

    const { target } = await requireHeadLeaderWithTarget(req, leader_id);

    const leader = await get(
      'SELECT l.id, l.section_id, u.full_name AS leader_name FROM leaders l JOIN users u ON l.user_id = u.id WHERE l.id = ?',
      [target.id]
    );
    if (!leader) return res.status(404).json({ error: 'Leader not found' });

    const ipAddress = req.ip || req.connection?.remoteAddress || req.socket?.remoteAddress || null;
    const userAgent = req.headers['user-agent'] || null;

    await transaction(async (tx) => {
      for (const record of records) {
        const existing = await tx.get(
          'SELECT id, status FROM attendance WHERE member_id = ? AND date = ? AND service_type_id = ?',
          [record.member_id, date, Number(service_id)]
        );

        if (existing) {
          if (existing.status !== record.status) {
            await tx.run(
              'UPDATE attendance SET status = ?, submitted_by = ?, submitted_at = CURRENT_TIMESTAMP WHERE id = ?',
              [record.status, req.session.userId, existing.id]
            );
            queries.logAttendanceCorrection({
              userId: req.session.userId,
              action: 'update',
              attendanceId: existing.id,
              oldStatus: existing.status,
              newStatus: record.status,
              reason: trimmedReason,
              leaderName: leader.leader_name,
              correctedBy: 'head_leader',
              editorName: req.session.user?.full_name,
              ipAddress,
              userAgent
            }).catch(e => console.error('Audit write failed:', e.message));
          }
        } else {
          const insertResult = await tx.run(
            'INSERT INTO attendance (member_id, date, status, submitted_by, service_type_id) VALUES (?, ?, ?, ?, ?)',
            [record.member_id, date, record.status, req.session.userId, Number(service_id)]
          );
          queries.logAttendanceCorrection({
            userId: req.session.userId,
            action: 'create',
            attendanceId: insertResult?.lastID || 0,
            newStatus: record.status,
            reason: trimmedReason,
            leaderName: leader.leader_name,
            correctedBy: 'head_leader',
            editorName: req.session.user?.full_name,
            ipAddress,
            userAgent
          }).catch(e => console.error('Audit write failed:', e.message));
        }
      }

      // Create submission_log if not exists
      const existingSubmission = await tx.get(
        'SELECT id FROM submission_log WHERE leader_id = ? AND date = ? AND service_id = ?',
        [target.id, date, Number(service_id)]
      );
      if (!existingSubmission) {
        await tx.run(
          'INSERT INTO submission_log (leader_id, section_id, date, service_id) VALUES (?, ?, ?, ?)',
          [target.id, leader.section_id, date, Number(service_id)]
        );
      }
    });

    invalidateCache(); // Invalidate dashboard/analytics cache on database mutation
    res.json({
      message: 'Attendance edited successfully',
      leader: leader.leader_name,
      records_saved: records.length,
      reason: trimmedReason,
    });
  } catch (error) {
    console.error('Head leader bulk edit error:', error);
    res.status(error.statusCode || 500).json({ error: error.message || 'Failed to save attendance edits' });
  }
});

// GET audit history for a single attendance record (head leader)
router.get('/attendance/:id/audit', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'Invalid attendance id' });
    }
    // Verify the record belongs to the head leader's section
    await verifyAttendanceInSection(req, id);

    const history = await all(
      `SELECT al.id, al.action, al.old_value, al.new_value, al.ip_address, al.user_agent, al.created_at,
              u.id AS editor_id, u.username AS editor_username, u.full_name AS editor_name
       FROM audit_log al
       LEFT JOIN users u ON al.user_id = u.id
       WHERE al.entity_type = 'attendance' AND al.entity_id = ?
       ORDER BY al.created_at DESC
       LIMIT 50`,
      [id]
    );
    res.json(history);
  } catch (error) {
    res.status(error.statusCode || 500).json({ error: error.message || 'Failed to fetch audit history' });
  }
});

// Get leader's submission history
router.get('/history', async (req, res) => {
  try {
    const leaderRecord = await queries.getLeaderByUserId(req.session.userId);
    if (!leaderRecord) {
      return res.status(404).json({ error: 'Leader record not found' });
    }

    const history = await new Promise((resolve, reject) => {
      const isHead = Boolean(leaderRecord.is_head);
      const whereClause = isHead ? 'sl.section_id = ?' : 'sl.leader_id = ?';
      const filterParam = isHead ? leaderRecord.section_id : leaderRecord.id;
      const limit = isHead ? 100 : 20;
      const safeLimit = Number.isInteger(limit) && limit > 0 && limit <= 1000 ? limit : 100;

      db.all(`
        SELECT sl.date, sl.created_at as submitted_at, sl.service_id, sl.leader_id,
               st.name as service_name,
               u.full_name as leader_name,
               submitter.full_name as submitted_by_name,
               COUNT(a.id) as records_count
        FROM submission_log sl
        JOIN leaders l ON sl.leader_id = l.id
        JOIN users u ON l.user_id = u.id
        LEFT JOIN service_types st ON sl.service_id = st.id
        LEFT JOIN members m ON m.leader_id = l.id
        LEFT JOIN attendance a ON a.member_id = m.id AND sl.date = a.date AND a.service_type_id = sl.service_id
        LEFT JOIN users submitter ON submitter.id = a.submitted_by
        WHERE ${whereClause}
        GROUP BY sl.date, sl.leader_id, sl.service_id, st.name, u.full_name, submitter.full_name, sl.created_at
        ORDER BY sl.date DESC, sl.created_at DESC
        LIMIT ${safeLimit}
      `, [filterParam], (err, rows) => {
        if (err) reject(err);
        else resolve(rows);
      });
    });

    res.json(history);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch history' });
  }
});

// Get the recorded member statuses for a history date and service.
router.get('/history/:date/attendance', validateDate('date'), async (req, res) => {
  try {
    const leaderRecord = await queries.getLeaderByUserId(req.session.userId);
    if (!leaderRecord) return res.status(404).json({ error: 'Leader record not found' });

    const { date } = req.params;
    const serviceId = Number(req.query.service_id) || 1;
    const requestedLeaderId = Number(req.query.leader_id);
    const canViewSection = Boolean(leaderRecord.is_head);
    const leaderId = canViewSection && requestedLeaderId ? requestedLeaderId : leaderRecord.id;

    if (canViewSection && requestedLeaderId) {
      const target = await queries.getLeaderById(leaderId);
      if (!target || Number(target.section_id) !== Number(leaderRecord.section_id)) {
        return res.status(403).json({ error: 'Access denied for this leader history' });
      }
    }

    const records = await all(
      `SELECT m.id as member_id, m.full_name, m.membership_id, a.status,
              submitter.full_name as submitted_by_name
       FROM attendance a
       JOIN members m ON m.id = a.member_id
       LEFT JOIN users submitter ON submitter.id = a.submitted_by
       WHERE m.leader_id = ? AND a.date = ? AND a.service_type_id = ?
       ORDER BY m.full_name`,
      [leaderId, date, serviceId]
    );

    res.json(records);
  } catch (error) {
    res.status(error.statusCode || 500).json({ error: error.message || 'Failed to fetch attendance history' });
  }
});

// Get attendance trends data for charts
// Compare church-wide Main Service dates with this leader's submissions.
router.get('/missed-submissions', async (req, res) => {
  try {
    const leaderRecord = await queries.getLeaderByUserId(req.session.userId);
    if (!leaderRecord) return res.status(404).json({ error: 'Leader record not found' });

    const startDate = formatLocalDate(addDays(new Date(), -90));
    const endDate = formatLocalDate(new Date());
    const missedSubmissions = await all(
      `SELECT DISTINCT expected.date, expected.service_id, st.name as service_name
       FROM (
         SELECT date, service_id FROM submission_log
         WHERE service_id = (SELECT id FROM service_types WHERE LOWER(TRIM(name)) = 'main service' LIMIT 1)
         UNION
         SELECT date, service_type_id as service_id FROM attendance
         WHERE service_type_id = (SELECT id FROM service_types WHERE LOWER(TRIM(name)) = 'main service' LIMIT 1)
       ) expected
       LEFT JOIN submission_log submitted
         ON submitted.leader_id = ?
        AND submitted.date = expected.date
        AND COALESCE(submitted.service_id, 0) = COALESCE(expected.service_id, 0)
       LEFT JOIN service_types st ON st.id = expected.service_id
       WHERE expected.service_id = (SELECT id FROM service_types WHERE LOWER(TRIM(name)) = 'main service' LIMIT 1)
         AND expected.date >= ?
         AND expected.date < ?
         AND submitted.id IS NULL
       ORDER BY expected.date DESC, st.name ASC`,
      [leaderRecord.id, startDate, endDate]
    );

    res.json(missedSubmissions);
  } catch (error) {
    console.error('Failed to fetch missed leader submissions:', error);
    res.status(500).json({ error: 'Failed to fetch missed attendance submissions' });
  }
});

// List missing Main Service submissions by section leader and service date.
router.get('/section-pending-submissions', async (req, res) => {
  try {
    const leaderRecord = await queries.getLeaderByUserId(req.session.userId);
    if (!leaderRecord || !leaderRecord.is_head) {
      return res.status(403).json({ error: 'Access denied. Not a head leader.' });
    }

    const startDate = formatLocalDate(addDays(new Date(), -90));
    const endDate = formatLocalDate(new Date());
    const pendingSubmissions = await all(
      `SELECT DISTINCT l.id AS leader_id, u.full_name AS leader_name,
              expected.date, expected.service_id, st.name AS service_name
       FROM (
         SELECT date, service_id FROM submission_log
         WHERE service_id = (SELECT id FROM service_types WHERE LOWER(TRIM(name)) = 'main service' LIMIT 1)
         UNION
         SELECT date, service_type_id AS service_id FROM attendance
         WHERE service_type_id = (SELECT id FROM service_types WHERE LOWER(TRIM(name)) = 'main service' LIMIT 1)
       ) expected
       JOIN leaders l ON l.section_id = ? AND l.is_active = 1 AND COALESCE(l.is_head, 0) = 0
       JOIN users u ON u.id = l.user_id
       LEFT JOIN submission_log submitted
         ON submitted.leader_id = l.id
        AND submitted.date = expected.date
        AND submitted.service_id = expected.service_id
       LEFT JOIN service_types st ON st.id = expected.service_id
       WHERE expected.service_id = (SELECT id FROM service_types WHERE LOWER(TRIM(name)) = 'main service' LIMIT 1)
         AND expected.date >= ?
         AND expected.date < ?
         AND submitted.id IS NULL
       ORDER BY expected.date DESC, u.full_name ASC`,
      [leaderRecord.section_id, startDate, endDate]
    );

    res.json(pendingSubmissions);
  } catch (error) {
    console.error('Failed to fetch section pending submissions:', error);
    res.status(500).json({ error: 'Failed to fetch section pending submissions' });
  }
});

router.get('/attendance-trends', async (req, res) => {
  try {
    const leaderRecord = await queries.getLeaderByUserId(req.session.userId);
    if (!leaderRecord) {
      return res.status(404).json({ error: 'Leader record not found' });
    }

    const { days = 90 } = req.query; // Default to last 90 days (approx 12 Sundays)
    const parsedDays = parseInt(days, 10);
    const endDate = formatLocalDate();
    const startDateStr = formatLocalDate(addDays(new Date(), -parsedDays));

    const trends = await queries.getLeaderSectionAttendanceStats(leaderRecord.id, startDateStr, endDate);
    res.json({ trends, date_range: { start: startDateStr, end: endDate } });
  } catch (error) {
    console.error('Trends error:', error);
    res.status(500).json({ error: 'Failed to fetch attendance trends' });
  }
});

router.get('/consecutive-absences', async (req, res) => {
  try {
    const leaderRecord = await queries.getLeaderByUserId(req.session.userId);
    if (!leaderRecord) return res.status(404).json({ error: 'Leader not found' });
    const members = await queries.getConsecutiveAbsentMembers(leaderRecord.id, 2);
    res.json(members);
  } catch (error) {
    console.error('Consecutive absences error:', error);
    res.status(500).json({ error: 'Failed to fetch consecutive absences' });
  }
});

router.get('/follow-ups', async (req, res) => {
  try {
    const leaderRecord = await queries.getLeaderByUserId(req.session.userId);
    if (!leaderRecord) return res.status(404).json({ error: 'Leader not found' });
    const followUps = await queries.getFollowUpsByLeader(leaderRecord.id);
    res.json(followUps);
  } catch (error) {
    console.error('Follow-ups error:', error);
    res.status(500).json({ error: 'Failed to fetch follow-ups' });
  }
});

router.put('/follow-ups/:memberId', async (req, res) => {
  try {
    const leaderRecord = await queries.getLeaderByUserId(req.session.userId);
    if (!leaderRecord) return res.status(404).json({ error: 'Leader not found' });

    if (!leaderRecord.is_head) {
      return res.status(403).json({ error: 'Access denied: Only head leaders can update follow-ups' });
    }

    // C4-fix: IDOR — verify the target member is in this leader's section.
    const memberId = parseInt(req.params.memberId, 10);
    if (!Number.isInteger(memberId) || memberId <= 0) {
      return res.status(400).json({ error: 'Invalid memberId' });
    }
    const member = await get('SELECT id, section_id, soft_deleted_at FROM members WHERE id = ?', [memberId]);
    if (!member) return res.status(404).json({ error: 'Member not found' });
    if (member.soft_deleted_at) return res.status(410).json({ error: 'Member has been deleted' });
    if (Number(member.section_id) !== Number(leaderRecord.section_id)) {
      return res.status(403).json({ error: 'Member is not in your section' });
    }

    const { contacted, contact_method, notes } = req.body;
    const existing = await new Promise((resolve, reject) => {
      db.get('SELECT id, absence_date FROM absent_followups WHERE member_id = ? AND leader_id = ? ORDER BY absence_date DESC LIMIT 1',
        [memberId, leaderRecord.id], (err, row) => {
          if (err) reject(err); else resolve(row);
        });
    });

    if (existing) {
      await queries.updateFollowUp(existing.id, contacted ? 1 : 0, contact_method || null, notes || null);
    } else {
      await queries.createFollowUp(memberId, leaderRecord.id, formatLocalDate());
    }

    res.json({ message: 'Follow-up saved' });
  } catch (error) {
    console.error('Save follow-up error:', error);
    res.status(500).json({ error: 'Failed to save follow-up' });
  }
});

// POST outreach log — leader logs a contact with a member
router.post('/outreach', async (req, res) => {
  try {
    const leaderRecord = await queries.getLeaderByUserId(req.session.userId);
    if (!leaderRecord) {
      return res.status(404).json({ error: 'Leader record not found' });
    }

    const { member_id, contact_method, message } = req.body;
    if (!member_id || !contact_method) {
      return res.status(400).json({ error: 'member_id and contact_method are required' });
    }

    const weekStart = getWeekStartString();
    await queries.createOutreachLog(leaderRecord.id, member_id, contact_method, message || null, weekStart);
    res.json({ message: 'Outreach logged' });
  } catch (error) {
    console.error('Outreach log error:', error);
    res.status(500).json({ error: 'Failed to log outreach' });
  }
});

// GET outreach history for this leader
router.get('/outreach', async (req, res) => {
  try {
    const leaderRecord = await queries.getLeaderByUserId(req.session.userId);
    if (!leaderRecord) {
      return res.status(404).json({ error: 'Leader record not found' });
    }

    const { week } = req.query;
    if (week) {
      const logs = await queries.getOutreachByLeaderAndWeek(leaderRecord.id, week);
      return res.json({ logs, week_start: week });
    }

    const logs = await queries.getOutreachByLeader(leaderRecord.id, 100);
    const stats = await queries.getLeaderOutreachStats(leaderRecord.id, 8);
    res.json({ logs, stats });
  } catch (error) {
    console.error('Outreach fetch error:', error);
    res.status(500).json({ error: 'Failed to fetch outreach' });
  }
});

// GET members not yet contacted this week
router.get('/outreach/not-contacted', async (req, res) => {
  try {
    const leaderRecord = await queries.getLeaderByUserId(req.session.userId);
    if (!leaderRecord) {
      return res.status(404).json({ error: 'Leader record not found' });
    }

    const weekStart = getWeekStartString();
    const members = await queries.getLeaderOutreachMembersNotContacted(leaderRecord.id, weekStart);
    res.json({ members, week_start: weekStart });
  } catch (error) {
    console.error('Not contacted fetch error:', error);
    res.status(500).json({ error: 'Failed to fetch members' });
  }
});

// GET consecutive absences for this leader
router.get('/absences/consecutive', async (req, res) => {
  try {
    const leaderRecord = await queries.getLeaderByUserId(req.session.userId);
    if (!leaderRecord) {
      return res.status(404).json({ error: 'Leader record not found' });
    }

    const absences = await queries.getConsecutiveAbsentMembers(leaderRecord.id);
    res.json(absences);
  } catch (error) {
    console.error('Fetch consecutive absences error:', error);
    res.status(500).json({ error: 'Failed to fetch absences' });
  }
});

// GET follow-ups for this leader
router.get('/follow-ups', async (req, res) => {
  try {
    const leaderRecord = await queries.getLeaderByUserId(req.session.userId);
    if (!leaderRecord) {
      return res.status(404).json({ error: 'Leader record not found' });
    }

    const followUps = await queries.getFollowUpsByLeader(leaderRecord.id);
    res.json(followUps);
  } catch (error) {
    console.error('Fetch follow-ups error:', error);
    res.status(500).json({ error: 'Failed to fetch follow-ups' });
  }
});

// GET leader trends (personal attendance over time)
router.get('/trends', async (req, res) => {
  try {
    const leaderRecord = await queries.getLeaderByUserId(req.session.userId);
    if (!leaderRecord) {
      return res.status(404).json({ error: 'Leader record not found' });
    }

    const endDate = new Date();
    const startDate = new Date();
    startDate.setMonth(startDate.getMonth() - 3);

    const trends = await queries.getLeaderSectionAttendanceStats(
      leaderRecord.id,
      formatLocalDate(startDate),
      formatLocalDate(endDate)
    );

    res.json(trends);
  } catch (error) {
    console.error('Fetch trends error:', error);
    res.status(500).json({ error: 'Failed to fetch trends' });
  }
});

// --- Leadership Roles & Assignments ---
// GET active congregation titles (for assignment UI)
router.get('/titles', async (req, res) => {
  try {
    const titles = await queries.getActiveTitles();
    res.json(titles);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch titles' });
  }
});

// GET member titles
router.get('/members/:id/titles', async (req, res) => {
  try {
    const leaderRecord = await queries.getLeaderByUserId(req.session.userId);
    if (!leaderRecord) return res.status(404).json({ error: 'Leader not found' });

    const member = await get('SELECT id, section_id, leader_id FROM members WHERE id = ?', [req.params.id]);
    if (!member) return res.status(404).json({ error: 'Member not found' });
    if (Number(member.section_id) !== Number(leaderRecord.section_id)) {
      return res.status(403).json({ error: 'Member is not in your section' });
    }

    const titles = await queries.getMemberTitles(req.params.id);
    res.json(titles);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch member titles' });
  }
});

// POST assign title to member (with appointment_date, notes)
router.post('/members/:id/titles', async (req, res) => {
  try {
    const leaderRecord = await queries.getLeaderByUserId(req.session.userId);
    if (!leaderRecord) return res.status(404).json({ error: 'Leader not found' });

    const member = await get('SELECT id, section_id FROM members WHERE id = ?', [req.params.id]);
    if (!member) return res.status(404).json({ error: 'Member not found' });
    if (Number(member.section_id) !== Number(leaderRecord.section_id)) {
      return res.status(403).json({ error: 'Member is not in your section' });
    }

    const { title_id, appointment_date, notes } = req.body;
    if (!title_id) {
      return res.status(400).json({ error: 'title_id is required' });
    }
    await queries.assignMemberTitle(req.params.id, title_id, req.session.userId, appointment_date || null, notes || null);
    await queries.addMemberTitleHistory(req.params.id, title_id, 'assigned', req.session.userId, null, 'active', null, notes || null, notes || null);
    res.json({ message: 'Title assigned' });
  } catch (error) {
    res.status(500).json({ error: 'Failed to assign title' });
  }
});

// PUT update member title status/notes
router.put('/members/:id/titles/:titleId', async (req, res) => {
  try {
    const leaderRecord = await queries.getLeaderByUserId(req.session.userId);
    if (!leaderRecord) return res.status(404).json({ error: 'Leader not found' });

    const member = await get('SELECT id, section_id FROM members WHERE id = ?', [req.params.id]);
    if (!member) return res.status(404).json({ error: 'Member not found' });
    if (Number(member.section_id) !== Number(leaderRecord.section_id)) {
      return res.status(403).json({ error: 'Member is not in your section' });
    }

    const { status, notes } = req.body;
    const { id, titleId } = req.params;

    const current = await get('SELECT status, notes FROM member_titles WHERE member_id = ? AND title_id = ?', [id, titleId]);
    if (!current) return res.status(404).json({ error: 'Assignment not found' });

    await queries.updateMemberTitle(id, titleId, status || current.status, notes !== undefined ? notes : current.notes);

    if (status && status !== current.status) {
      await queries.addMemberTitleHistory(id, titleId, 'status_changed', req.session.userId, current.status, status, current.notes, notes, `Status changed from ${current.status} to ${status}`);
    }
    if (notes !== undefined && notes !== current.notes && (!status || status === current.status)) {
      await queries.addMemberTitleHistory(id, titleId, 'notes_updated', req.session.userId, current.status, current.status, current.notes, notes, 'Notes updated');
    }

    res.json({ message: 'Assignment updated' });
  } catch (error) {
    res.status(500).json({ error: 'Failed to update assignment' });
  }
});

// DELETE remove title from member (with audit trail)
router.delete('/members/:id/titles/:titleId', async (req, res) => {
  try {
    const leaderRecord = await queries.getLeaderByUserId(req.session.userId);
    if (!leaderRecord) return res.status(404).json({ error: 'Leader not found' });

    const member = await get('SELECT id, section_id FROM members WHERE id = ?', [req.params.id]);
    if (!member) return res.status(404).json({ error: 'Member not found' });
    if (Number(member.section_id) !== Number(leaderRecord.section_id)) {
      return res.status(403).json({ error: 'Member is not in your section' });
    }

    const { id, titleId } = req.params;
    const current = await get('SELECT status, notes FROM member_titles WHERE member_id = ? AND title_id = ?', [id, titleId]);
    if (current) {
      await queries.addMemberTitleHistory(id, titleId, 'removed', req.session.userId, current.status, null, current.notes, null, 'Title removed');
    }
    await queries.removeMemberTitle(id, titleId);
    res.json({ message: 'Title removed' });
  } catch (error) {
    res.status(500).json({ error: 'Failed to remove title' });
  }
});

// GET member departments for a leader
router.get('/members/:id/departments', async (req, res) => {
  try {
    const leaderRecord = await queries.getLeaderByUserId(req.session.userId);
    if (!leaderRecord) return res.status(404).json({ error: 'Leader not found' });

    const member = await get('SELECT id, section_id FROM members WHERE id = ?', [req.params.id]);
    if (!member) return res.status(404).json({ error: 'Member not found' });
    if (Number(member.section_id) !== Number(leaderRecord.section_id)) {
      return res.status(403).json({ error: 'Member is not in your section' });
    }

    const departments = await queries.getMemberDepartments(req.params.id);
    res.json(departments);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch member departments' });
  }
});

// GET member attendance history for a leader
router.get('/members/:id/attendance', async (req, res) => {
  try {
    const leaderRecord = await queries.getLeaderByUserId(req.session.userId);
    if (!leaderRecord) return res.status(404).json({ error: 'Leader not found' });

    const member = await get('SELECT id, section_id FROM members WHERE id = ?', [req.params.id]);
    if (!member) return res.status(404).json({ error: 'Member not found' });
    if (Number(member.section_id) !== Number(leaderRecord.section_id)) {
      return res.status(403).json({ error: 'Member is not in your section' });
    }

    const memberId = Number(req.params.id);
    const days = Math.min(parseInt(req.query.days, 10) || 180, 365);
    const { service_id = 'all' } = req.query;
    const endDate = formatLocalDate(new Date());
    const startDate = formatLocalDate(addDays(endDate, -days));
    const serviceCondition = service_id === 'all' ? '' : ' AND a.service_type_id = ?';
    const serviceParams = service_id === 'all' ? [] : [service_id];

    const records = await all(`
      SELECT
        a.id,
        a.date,
        a.status,
        a.service_type_id,
        COALESCE(st.name, 'Service') as service_name,
        a.submitted_at,
        submitted_by.full_name as submitted_by_name
      FROM attendance a
      LEFT JOIN service_types st ON a.service_type_id = st.id
      LEFT JOIN users submitted_by ON a.submitted_by = submitted_by.id
      WHERE a.member_id = ?
        AND a.date BETWEEN ? AND ?
        ${serviceCondition}
      ORDER BY a.date DESC, a.submitted_at DESC
      LIMIT 200
    `, [memberId, startDate, endDate, ...serviceParams]);

    const stats = records.reduce((acc, record) => {
      const status = String(record.status || '').trim().toLowerCase();
      if (status === 'present') acc.present += 1;
      if (status === 'absent') acc.absent += 1;
      if (status === 'excused') acc.excused += 1;
      acc.total += 1;
      return acc;
    }, { present: 0, absent: 0, excused: 0, total: 0 });

    stats.attendance_rate = stats.total ? Math.round((stats.present / stats.total) * 100) : 0;

    res.json({
      records,
      stats,
      date_range: { start: startDate, end: endDate }
    });
  } catch (error) {
    console.error('Member attendance details error:', error);
    res.status(500).json({ error: 'Failed to fetch member attendance details' });
  }
});

module.exports = router;
