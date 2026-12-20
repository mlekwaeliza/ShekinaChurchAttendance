const express = require('express');
const multer = require('multer');
const csv = require('csv-parser');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { v4: uuidv4 } = require('uuid');
const { queries, run, get, all, db, transaction } = require('../database');
const { isAuthenticated, requireRole } = require('../middleware/auth');
const { formatLocalDate } = require('../utils/date');
const { escapeCsvValue, toCsvRow } = require('../utils/csv');
const { monthsAgo } = require('../utils/sqlDialect');
const { withCache, invalidate } = require('../utils/cache');
const { validateImageContent } = require('../utils/imageValidator');

// Normalize phone: treat empty, whitespace-only, or incomplete TZ prefix (+255/255/0) as null
// so members without a real phone don't hit "Invalid phone format" on edit.
function normalizePhone(value) {
  if (value === null || value === undefined) return null;
  const s = String(value).trim();
  if (s === '') return null;
  if (s === '255' || s === '+255' || s === '0') return null;
  // single prefix with trailing space already trimmed, but handle "255 " etc.
  const digits = s.replace(/\D/g, '');
  // If after stripping it's only the country code with no subscriber number, treat as empty
  if (digits === '255' && /^\+?\s*255\s*$/.test(s)) return null;
  if (digits === '0' && /^0\s*$/.test(s)) return null;
  return s;
}
const phoneRegex = /^[\d+\-\s()]{7,20}$/;

const router = express.Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (file.mimetype !== 'text/csv' && !file.originalname.toLowerCase().endsWith('.csv')) {
      return cb(new Error('Only CSV files are allowed'));
    }
    cb(null, true);
  }
});

router.use(isAuthenticated);
router.use(requireRole(['admin']));

async function syncChurchMemberHomeCell(memberId, cellId, userId) {
  const parsedMemberId = Number(memberId);
  const parsedCellId = cellId ? Number(cellId) : null;
  if (!Number.isInteger(parsedMemberId)) return;

  if (!Number.isInteger(parsedCellId)) {
    await run(
      'UPDATE home_cell_members SET is_active = 0, updated_at = CURRENT_TIMESTAMP WHERE church_member_id = ? AND is_active = 1',
      [parsedMemberId]
    );
    return;
  }

  const member = await get(
    'SELECT id, membership_id, full_name, phone, email, address FROM members WHERE id = ? AND is_active = 1',
    [parsedMemberId]
  );
  if (!member) return;

  const cell = await get('SELECT id FROM home_cells WHERE id = ? AND is_active = 1', [
    parsedCellId
  ]);
  if (!cell) {
    const error = new Error('Selected home cell does not exist');
    error.statusCode = 400;
    throw error;
  }

  const active = await get(
    'SELECT id FROM home_cell_members WHERE church_member_id = ? AND is_active = 1',
    [parsedMemberId]
  );
  const duplicateKey = `member:${parsedMemberId}`;
  if (active) {
    await run(
      `
      UPDATE home_cell_members
      SET cell_id = ?, full_name = ?, phone = ?, email = ?, address = ?, duplicate_key = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `,
      [
        parsedCellId,
        member.full_name,
        member.phone || null,
        member.email || null,
        member.address || null,
        duplicateKey,
        active.id
      ]
    );
    return;
  }

  await run(
    `
    INSERT INTO home_cell_members
      (cell_id, church_member_id, full_name, phone, email, address, duplicate_key, added_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `,
    [
      parsedCellId,
      parsedMemberId,
      member.full_name,
      member.phone || null,
      member.email || null,
      member.address || null,
      duplicateKey,
      userId || null
    ]
  );
}

function subtractDays(dateValue, days) {
  const date = new Date(`${dateValue}T00:00:00`);
  date.setDate(date.getDate() - days);
  return formatLocalDate(date);
}

function dateOnly(value) {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  const match = String(value).match(/^\d{4}-\d{2}-\d{2}/);
  return match ? match[0] : null;
}

async function getActingUserMemberId(req) {
  const user = await get('SELECT member_id FROM users WHERE id = ?', [req.session.userId]);
  return user?.member_id ? Number(user.member_id) : null;
}

// GET all sections
router.get('/sections', async (req, res) => {
  try {
    const sections = await withCache('admin-sections', 600000, () => queries.getAllSections());
    res.json(sections);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch sections' });
  }
});

// GET member attendance summaries used by the directory's absence and at-risk filters.
router.get('/members/attendance-insights', async (req, res) => {
  try {
    const today = formatLocalDate();
    const currentPeriodStart = subtractDays(today, 89);
    const previousPeriodStart = subtractDays(today, 179);
    const previousPeriodEnd = subtractDays(today, 90);

    const [summaries, expectedDays, recentStatuses] = await Promise.all([
      all(
        `SELECT m.id AS member_id,
                m.section_id,
                m.created_at,
                MAX(CASE WHEN LOWER(a.status) = 'present' THEN a.date END) AS last_attendance_date,
                SUM(CASE WHEN LOWER(a.status) = 'present' THEN 1 ELSE 0 END) AS total_attendance_count,
                SUM(CASE WHEN LOWER(a.status) = 'present' AND a.date >= ? AND a.date <= ? THEN 1 ELSE 0 END) AS current_90_day_count,
                SUM(CASE WHEN LOWER(a.status) = 'present' AND a.date >= ? AND a.date <= ? THEN 1 ELSE 0 END) AS previous_90_day_count
         FROM members m
         LEFT JOIN attendance a ON a.member_id = m.id
         WHERE m.is_active = 1 AND m.soft_deleted_at IS NULL
         GROUP BY m.id, m.section_id, m.created_at`,
        [currentPeriodStart, today, previousPeriodStart, previousPeriodEnd]
      ),
      all(
        `SELECT section_id, service_date
         FROM (
           SELECT section_id, date AS service_date
           FROM submission_log
           WHERE date >= ? AND date <= ?
           UNION
           SELECT m.section_id, a.date AS service_date
           FROM attendance a
           JOIN members m ON m.id = a.member_id
           WHERE a.date >= ? AND a.date <= ?
         ) expected
         WHERE section_id IS NOT NULL
         ORDER BY section_id, service_date DESC`,
        [previousPeriodStart, today, previousPeriodStart, today]
      ),
      all(
        `SELECT member_id, date, LOWER(status) AS status
         FROM attendance
         WHERE date >= ? AND date <= ?`,
        [previousPeriodStart, today]
      )
    ]);

    const datesBySection = new Map();
    for (const row of expectedDays) {
      const sectionId = String(row.section_id);
      const serviceDate = dateOnly(row.service_date);
      if (!serviceDate) continue;
      const dates = datesBySection.get(sectionId) || [];
      if (!dates.includes(serviceDate)) dates.push(serviceDate);
      datesBySection.set(sectionId, dates);
    }

    const satisfiedDaysByMember = new Map();
    for (const row of recentStatuses) {
      if (row.status === 'present' || row.status === 'excused') {
        const memberId = String(row.member_id);
        const dates = satisfiedDaysByMember.get(memberId) || new Set();
        const serviceDate = dateOnly(row.date);
        if (serviceDate) dates.add(serviceDate);
        satisfiedDaysByMember.set(memberId, dates);
      }
    }

    const attendanceByMember = {};
    for (const row of summaries) {
      attendanceByMember[row.member_id] = {
        last_attendance_date: dateOnly(row.last_attendance_date),
        total_attendance_count: Number(row.total_attendance_count) || 0,
        current_90_day_count: Number(row.current_90_day_count) || 0,
        previous_90_day_count: Number(row.previous_90_day_count) || 0,
        missed_last_three_expected_days: false
      };
    }

    for (const member of summaries) {
      const stats = attendanceByMember[member.member_id];
      const joinedDate = dateOnly(member.created_at);
      const expected = (datesBySection.get(String(member.section_id)) || [])
        .filter((serviceDate) => !joinedDate || serviceDate >= joinedDate)
        .slice(0, 3);
      const satisfied = satisfiedDaysByMember.get(String(member.member_id)) || new Set();
      stats.missed_last_three_expected_days =
        expected.length === 3 && expected.every((serviceDate) => !satisfied.has(serviceDate));
    }

    res.json({ as_of_date: today, members: attendanceByMember });
  } catch (error) {
    console.error('Member attendance insights error:', error);
    res.status(500).json({ error: 'Failed to load member attendance insights' });
  }
});

// POST create section
router.post('/sections', async (req, res) => {
  try {
    const { name } = req.body;
    if (!name) {
      return res.status(400).json({ error: 'Section name required' });
    }
    await queries.createSection(name);
    invalidate('admin-');
    res.json({ message: 'Section created' });
  } catch (error) {
    if (error.message.includes('UNIQUE')) {
      return res.status(400).json({ error: 'Section already exists' });
    }
    res.status(500).json({ error: 'Failed to create section' });
  }
});

// PUT update section
router.put('/sections/:id', async (req, res) => {
  try {
    const { name } = req.body;
    const { id } = req.params;
    if (!name) {
      return res.status(400).json({ error: 'Section name required' });
    }
    await queries.updateSection(id, name);
    invalidate('admin-');
    res.json({ message: 'Section updated successfully' });
  } catch (error) {
    if (error.message.includes('UNIQUE')) {
      return res.status(400).json({ error: 'Section name already exists' });
    }
    res.status(500).json({ error: 'Failed to update section' });
  }
});

// DELETE section
router.delete('/sections/:id', async (req, res) => {
  try {
    // H2-fix: require typed confirmation for cascading destructive delete.
    // Deleting a section cascades to leaders, members, attendance, follow-ups.
    if (String(req.body?.confirm || '').toUpperCase() !== 'DELETE') {
      return res.status(400).json({
        error: 'Confirmation required',
        details:
          'Send { "confirm": "DELETE" } in the request body to delete a section. This action cascades to all leaders, members, attendance, and follow-ups.'
      });
    }
    await queries.deleteSection(req.params.id);
    invalidate('admin-');
    res.json({ message: 'Section deleted' });
  } catch (error) {
    res.status(500).json({ error: 'Failed to delete section' });
  }
});

// GET all members (with optional filters)
router.get('/members', async (req, res) => {
  try {
    const { section_id, leader_id, membership_id, age_group } = req.query;

    if (membership_id) {
      const member = await queries.getMemberByMembershipId(membership_id);
      return res.json(member ? [member] : []);
    }

    let members;
    if (age_group) {
      members = await withCache(`admin-members-agegroup:${age_group}`, 120000, () =>
        queries.getMembersByAgeGroup(age_group)
      );
    } else if (section_id) {
      members = await withCache(`admin-members-section:${section_id}`, 30000, () =>
        queries.getMembersBySection(section_id)
      );
    } else if (leader_id) {
      const membersByLeader = await withCache(`admin-members-leader:${leader_id}`, 30000, () =>
        queries.getMembersByLeader(leader_id)
      );
      members = membersByLeader.map((m) => ({
        ...m,
        section_name: m.section_name || 'Unknown'
      }));
    } else {
      members = await withCache('admin-members-all', 120000, () => queries.getAllMembers());
    }
    res.json(members);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch members' });
  }
});

// PUT bulk-update members. This must be registered before /members/:id.
router.put('/members/bulk-update', async (req, res) => {
  try {
    const { member_ids, section_id, leader_id } = req.body;
    if (!Array.isArray(member_ids) || member_ids.length === 0) {
      return res.status(400).json({ error: 'member_ids array required' });
    }
    if (member_ids.length > 500) {
      return res.status(400).json({ error: 'Cannot update more than 500 members at once' });
    }

    const sectionId = Number(section_id);
    const leaderId = Number(leader_id);
    const memberIds = member_ids.map((id) => Number(id));
    if (
      !Number.isInteger(sectionId) ||
      !Number.isInteger(leaderId) ||
      memberIds.some((id) => !Number.isInteger(id))
    ) {
      return res.status(400).json({ error: 'Invalid section, leader, or member selection' });
    }

    const leader = await get('SELECT id, section_id, user_id FROM leaders WHERE id = ?', [
      leaderId
    ]);
    if (!leader || Number(leader.section_id) !== sectionId) {
      return res.status(400).json({ error: 'Leader does not belong to the selected section' });
    }

    const placeholders = memberIds.map(() => '?').join(',');
    const params = [sectionId, leaderId, ...memberIds];
    let updatedCount = 0;
    await new Promise((resolve, reject) => {
      db.run(
        `UPDATE members SET section_id = ?, leader_id = ? WHERE id IN (${placeholders})`,
        params,
        function (err) {
          if (err) reject(err);
          else {
            updatedCount = this.changes || 0;
            resolve();
          }
        }
      );
    });

    const userId = req.session?.userId;
    const auditPromises = [];
    for (const memberId of memberIds) {
      auditPromises.push(
        queries
          .createAuditEntry(
            userId,
            'update',
            'member',
            memberId,
            null,
            { section_id: sectionId, leader_id: leaderId },
            req.ip,
            req.headers['user-agent']
          )
          .catch((e) => console.error('bulk-update audit error:', e.message))
      );
    }
    await Promise.allSettled(auditPromises);

    invalidate('admin-');
    res.json({ message: `${updatedCount} member(s) updated` });
  } catch (error) {
    console.error('Bulk update error:', error);
    res.status(500).json({ error: 'Failed to bulk update members' });
  }
});

// POST upload member photo
const photoStorage = multer.diskStorage({
  destination: function (req, file, cb) {
    const dir = path.join(__dirname, '../uploads/profiles/');
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },
  filename: function (req, file, cb) {
    const uniqueSuffix = crypto.randomBytes(16).toString('hex');
    const ext = path.extname(file.originalname).toLowerCase() || '.jpg';
    cb(null, 'member-' + (req.params.id || Date.now()) + '-' + uniqueSuffix + ext);
  }
});
const uploadPhoto = multer({
  storage: photoStorage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (file.mimetype && file.mimetype.startsWith('image/')) cb(null, true);
    else cb(new Error('Only image files are allowed'));
  }
});

router.post('/members/:id/photo', uploadPhoto.single('photo'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'Image file is required' });
    }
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
    const photoUrl = `/uploads/profiles/${req.file.filename}`;
    await queries.updateMemberPhoto(req.params.id, photoUrl);
    invalidate('admin-');
    res.json({ message: 'Profile photo updated successfully', profile_picture: photoUrl });
  } catch (error) {
    console.error('Member photo upload error:', error);
    res.status(500).json({ error: error.message || 'Failed to upload member photo' });
  }
});

// PUT update member
router.get('/members/:id/relationships', async (req, res) => {
  try {
    const memberId = Number(req.params.id);
    if (!Number.isInteger(memberId) || memberId <= 0) {
      return res.status(400).json({ error: 'Valid member ID required' });
    }

    const member = await get('SELECT id FROM members WHERE id = ?', [memberId]);
    if (!member) return res.status(404).json({ error: 'Member not found' });

    const rows = await all(
      'SELECT relationship_type, related_member_id FROM member_relationships WHERE member_id = ?',
      [memberId]
    );
    const relationships = { mother_id: null, father_id: null, spouse_id: null };
    rows.forEach((row) => {
      relationships[`${row.relationship_type}_id`] = row.related_member_id;
    });
    res.json(relationships);
  } catch (error) {
    console.error('Fetch member relationships error:', error);
    res.status(500).json({ error: 'Failed to fetch member relationships' });
  }
});

router.put('/members/:id/relationships', async (req, res) => {
  try {
    const memberId = Number(req.params.id);
    if (!Number.isInteger(memberId) || memberId <= 0) {
      return res.status(400).json({ error: 'Valid member ID required' });
    }

    const member = await get('SELECT id FROM members WHERE id = ? AND is_active = 1', [memberId]);
    if (!member) return res.status(404).json({ error: 'Active member not found' });

    const parseRelatedId = (value, field) => {
      if (value === null || value === undefined || value === '') return null;
      const id = Number(value);
      if (!Number.isInteger(id) || id <= 0 || id === memberId) {
        const error = new Error(`Invalid ${field} selection`);
        error.statusCode = 400;
        throw error;
      }
      return id;
    };
    const motherId = parseRelatedId(req.body.mother_id, 'mother');
    const fatherId = parseRelatedId(req.body.father_id, 'father');
    const spouseId = parseRelatedId(req.body.spouse_id, 'spouse');
    if (motherId && motherId === fatherId) {
      return res.status(400).json({ error: 'Mother and father must be different members' });
    }

    const relatedIds = [...new Set([motherId, fatherId, spouseId].filter(Boolean))];
    if (relatedIds.length) {
      const placeholders = relatedIds.map(() => '?').join(', ');
      const activeRelatedMembers = await all(
        `SELECT id FROM members WHERE is_active = 1 AND id IN (${placeholders})`,
        relatedIds
      );
      if (activeRelatedMembers.length !== relatedIds.length) {
        return res
          .status(400)
          .json({ error: 'Selected family member must be active in the directory' });
      }
    }

    await transaction(async ({ run }) => {
      await run(
        "DELETE FROM member_relationships WHERE member_id = ? AND relationship_type IN ('mother', 'father')",
        [memberId]
      );
      for (const [relationshipType, relatedMemberId] of [
        ['mother', motherId],
        ['father', fatherId]
      ]) {
        if (relatedMemberId) {
          await run(
            'INSERT INTO member_relationships (member_id, related_member_id, relationship_type) VALUES (?, ?, ?)',
            [memberId, relatedMemberId, relationshipType]
          );
        }
      }

      if (spouseId) {
        await run(
          "DELETE FROM member_relationships WHERE relationship_type = 'spouse' AND (member_id IN (?, ?) OR related_member_id IN (?, ?))",
          [memberId, spouseId, memberId, spouseId]
        );
        await run(
          "INSERT INTO member_relationships (member_id, related_member_id, relationship_type) VALUES (?, ?, 'spouse'), (?, ?, 'spouse')",
          [memberId, spouseId, spouseId, memberId]
        );
      } else {
        await run(
          "DELETE FROM member_relationships WHERE relationship_type = 'spouse' AND (member_id = ? OR related_member_id = ?)",
          [memberId, memberId]
        );
      }
    });

    invalidate('admin-');
    res.json({ message: 'Member relationships updated' });
  } catch (error) {
    console.error('Update member relationships error:', error);
    res
      .status(error.statusCode || 500)
      .json({ error: error.message || 'Failed to update relationships' });
  }
});

router.put('/members/:id', async (req, res) => {
  try {
    const {
      full_name,
      phone,
      email,
      gender,
      marital_status,
      occupation,
      age_group,
      date_of_birth,
      show_age_to_leaders,
      hide_from_birthday_list,
      opt_out_services,
      section_id,
      leader_id,
      profile_picture,
      education_level,
      secondary_phone
    } = req.body;
    const { id } = req.params;

    if (!full_name || !section_id || !leader_id) {
      return res.status(400).json({ error: 'Name, Section, and Leader are required' });
    }

    const duplicateName = await queries.findActiveMemberByName(full_name, id);
    if (duplicateName) {
      return res.status(400).json({
        error: `A member named "${duplicateName.full_name}" already exists (${duplicateName.membership_id})`
      });
    }

    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ error: 'Invalid email format' });
    }
    const normalizedPhone = normalizePhone(phone);
    const normalizedSecondaryPhone = normalizePhone(secondary_phone);
    if (normalizedPhone && !phoneRegex.test(normalizedPhone)) {
      return res.status(400).json({ error: 'Invalid phone format' });
    }
    if (normalizedSecondaryPhone && !phoneRegex.test(normalizedSecondaryPhone)) {
      return res.status(400).json({ error: 'Invalid secondary phone format' });
    }
    if (date_of_birth && Number.isNaN(Date.parse(date_of_birth))) {
      return res.status(400).json({ error: 'Invalid date of birth' });
    }
    if (gender && !['Male', 'Female', 'Other', ''].includes(gender)) {
      return res.status(400).json({ error: 'Invalid gender' });
    }

    const sectionId = Number(section_id);
    const leaderId = Number(leader_id);
    if (!Number.isInteger(sectionId) || !Number.isInteger(leaderId)) {
      return res.status(400).json({ error: 'Invalid section or leader selection' });
    }

    const leader = await get('SELECT id, section_id FROM leaders WHERE id = ?', [leaderId]);
    if (!leader || Number(leader.section_id) !== sectionId) {
      return res.status(400).json({ error: 'Leader does not belong to the selected section' });
    }

    await queries.updateMember(
      full_name,
      normalizedPhone,
      email,
      gender,
      marital_status || null,
      occupation || null,
      age_group,
      date_of_birth || null,
      show_age_to_leaders ? 1 : 0,
      hide_from_birthday_list ? 1 : 0,
      JSON.stringify(opt_out_services || []),
      req.body.address || null,
      sectionId,
      leaderId,
      id,
      profile_picture || null,
      education_level || null,
      normalizedSecondaryPhone
    );

    await syncChurchMemberHomeCell(id, req.body.home_cell_id || null, req.session.userId);

    invalidate('admin-');
    res.json({ message: 'Member updated' });
  } catch (error) {
    console.error('Update member error:', error);
    res.status(error.statusCode || 500).json({ error: error.message || 'Failed to update member' });
  }
});

// Soft-delete a member — will be flagged for permanent deletion after 6 months.
async function softDeleteMember(req, res) {
  try {
    // H2-fix: defense-in-depth — require typed confirmation even for soft
    // delete. The member is recoverable via the restore endpoint, but a
    // typo or stuck UI button should not silently deactivate a member.
    if (String(req.body?.confirm || '').toUpperCase() !== 'SOFT-DELETE') {
      return res.status(400).json({
        error: 'Confirmation required',
        details:
          'Send { "confirm": "SOFT-DELETE" } in the request body to soft-delete a member. This sets is_active=0 and is recoverable via the restore endpoint.'
      });
    }
    const memberId = Number(req.params.id);
    if (!Number.isInteger(memberId) || memberId <= 0) {
      return res.status(400).json({ error: 'Valid member ID required' });
    }
    const currentMemberId = await getActingUserMemberId(req);
    if (currentMemberId === memberId) {
      return res.status(400).json({ error: 'You cannot delete your own member profile' });
    }
    const archive = Boolean(req.body?.archive);
    const result = await run(
      `UPDATE members
       SET is_active = 0,
           status = CASE WHEN ? = 1 THEN 'Archived:' || COALESCE(NULLIF(status, ''), 'Active') ELSE status END,
           soft_deleted_at = CURRENT_TIMESTAMP,
           pending_deletion_at = NULL,
           deletion_confirmed_at = NULL,
           deletion_confirmed_by = NULL,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND is_active = 1`,
      [archive ? 1 : 0, memberId]
    );
    if (!result.changes) return res.status(404).json({ error: 'Active member not found' });
    invalidate('admin-');
    res.json({
      message: archive
        ? 'Member archived and retained in Trash'
        : 'Member moved to Trash; it can be permanently deleted after 6 months'
    });
  } catch (error) {
    console.error('Member soft-delete error:', error);
    res.status(500).json({ error: 'Failed to delete member', details: error.message });
  }
}

router.post('/members/:id/soft-delete', softDeleteMember);
// Keep the DELETE route for older clients; new clients use POST so confirmation
// data is not dependent on intermediaries preserving a DELETE request body.
router.delete('/members/:id', softDeleteMember);

// POST bulk soft-delete (selected members) — they will be flagged for permanent deletion after 6 months
router.post('/members/bulk-soft-delete', async (req, res) => {
  const { member_ids, archive = false } = req.body || {};
  if (!Array.isArray(member_ids) || member_ids.length === 0) {
    return res.status(400).json({ error: 'member_ids array required' });
  }
  const ids = member_ids.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0);
  if (ids.length === 0) {
    return res.status(400).json({ error: 'No valid member ids' });
  }
  try {
    if (ids.length > 500)
      return res.status(400).json({ error: 'Cannot delete more than 500 members at once' });
    const currentMemberId = await getActingUserMemberId(req);
    if (currentMemberId && ids.includes(currentMemberId)) {
      return res
        .status(400)
        .json({ error: 'Remove your own member profile from the selection first' });
    }
    const placeholders = ids.map(() => '?').join(',');
    const result = await run(
      `UPDATE members
       SET is_active = 0,
           status = CASE WHEN ? = 1 THEN 'Archived:' || COALESCE(NULLIF(status, ''), 'Active') ELSE status END,
           soft_deleted_at = CURRENT_TIMESTAMP,
           pending_deletion_at = NULL,
           deletion_confirmed_at = NULL,
           deletion_confirmed_by = NULL,
           updated_at = CURRENT_TIMESTAMP
      WHERE id IN (${placeholders})
         AND is_active = 1`,
      [archive ? 1 : 0, ...ids]
    );
    invalidate('admin-');
    res.json({
      message: archive
        ? `${result.changes || 0} member(s) archived and retained in Trash`
        : `${result.changes || 0} member(s) moved to Trash; they can be permanently deleted after 6 months`,
      deactivated: result.changes || 0
    });
  } catch (error) {
    res.status(500).json({ error: 'Failed to bulk soft-delete members', details: error.message });
  }
});

// GET members pending permanent deletion (is_active=0 AND soft_deleted_at > 6 months ago)
router.get('/members/pending-deletion', async (req, res) => {
  try {
    const rows = await all(`
      SELECT m.id, m.membership_id, m.full_name, m.phone, m.email, m.soft_deleted_at,
             m.pending_deletion_at, m.deletion_confirmed_at, m.deletion_confirmed_by,
             s.name AS section_name, l.id AS leader_id, u.full_name AS leader_name,
             (SELECT COUNT(*) FROM attendance WHERE member_id = m.id) AS attendance_count,
             CAST(EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP - m.soft_deleted_at)) / 86400 AS INTEGER) AS days_inactive
      FROM members m
      JOIN sections s ON m.section_id = s.id
      JOIN leaders l ON m.leader_id = l.id
      LEFT JOIN users u ON l.user_id = u.id
      WHERE m.is_active = 0
        AND m.soft_deleted_at IS NOT NULL
        AND LOWER(COALESCE(m.status, '')) NOT LIKE 'archived%'
        AND m.deletion_confirmed_at IS NULL
        AND m.soft_deleted_at <= ${monthsAgo(6)}
      ORDER BY m.soft_deleted_at ASC
    `);
    res.json({ count: rows.length, members: rows });
  } catch (error) {
    res
      .status(500)
      .json({ error: 'Failed to fetch pending-deletion members', details: error.message });
  }
});

// POST confirm permanent deletion of one or more members (admin confirmation)
router.post('/members/confirm-deletion', async (req, res) => {
  const { member_ids, confirm } = req.body || {};
  if (!confirm) {
    return res
      .status(400)
      .json({ error: 'Confirmation required; send { confirm: true, member_ids: [...] }' });
  }
  if (!Array.isArray(member_ids) || member_ids.length === 0) {
    return res.status(400).json({ error: 'member_ids array required' });
  }
  const ids = member_ids.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0);
  if (ids.length === 0) {
    return res.status(400).json({ error: 'No valid member ids' });
  }
  try {
    const currentMemberId = await getActingUserMemberId(req);
    if (currentMemberId && ids.includes(currentMemberId)) {
      return res
        .status(400)
        .json({ error: 'Remove your own member profile from the selection first' });
    }
    // Verify each member is actually pending deletion
    const placeholders = ids.map(() => '?').join(',');
    const pending = await all(
      `SELECT id, full_name FROM members
       WHERE id IN (${placeholders})
         AND is_active = 0
         AND soft_deleted_at IS NOT NULL
         AND LOWER(COALESCE(status, '')) NOT LIKE 'archived%'
         AND deletion_confirmed_at IS NULL
         AND soft_deleted_at <= ${monthsAgo(6)}`,
      ids
    );
    if (pending.length === 0) {
      return res.status(404).json({ error: 'No members match the pending-deletion criteria' });
    }

    const auditEntries = [];
    let deletedCount = 0;
    await transaction(async (tx) => {
      for (const m of pending) {
        // Audit BEFORE deleting
        auditEntries.push({
          user_id: req.session.userId,
          action: 'permanent_delete_member',
          entity_type: 'member',
          entity_id: m.id,
          details: JSON.stringify({
            full_name: m.full_name,
            confirmed_by: req.session.user.username
          })
        });
        await tx.run('DELETE FROM members WHERE id = ?', [m.id]);
        deletedCount += 1;
      }
      for (const a of auditEntries) {
        await tx.run(
          'INSERT INTO audit_log (user_id, action, entity_type, entity_id, new_value, created_at) VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)',
          [a.user_id, a.action, a.entity_type, a.entity_id, a.details]
        );
      }
    });

    res.json({ message: `Permanently deleted ${deletedCount} member(s)`, deleted: deletedCount });
  } catch (error) {
    res.status(500).json({ error: 'Failed to confirm deletion', details: error.message });
  }
});

// POST restore a soft-deleted member (cancel pending deletion)
router.post('/members/restore', async (req, res) => {
  const { member_ids } = req.body || {};
  if (!Array.isArray(member_ids) || member_ids.length === 0) {
    return res.status(400).json({ error: 'member_ids array required' });
  }
  const ids = member_ids.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0);
  if (ids.length === 0) {
    return res.status(400).json({ error: 'No valid member ids' });
  }
  try {
    const placeholders = ids.map(() => '?').join(',');
    const result = await run(
      `UPDATE members
       SET is_active = 1,
           status = CASE
             WHEN LOWER(COALESCE(status, '')) LIKE 'archived:%' THEN SUBSTR(status, 10)
             WHEN LOWER(COALESCE(status, '')) = 'archived' THEN 'Active'
             ELSE status
           END,
           soft_deleted_at = NULL,
           pending_deletion_at = NULL,
           deletion_confirmed_at = NULL,
           deletion_confirmed_by = NULL,
           updated_at = CURRENT_TIMESTAMP
       WHERE id IN (${placeholders})
         AND is_active = 0`,
      ids
    );
    // Audit
    try {
      const { auditLog } = require('../middleware/audit');
      await auditLog(req, 'restore_member', 'member', null, JSON.stringify({ member_ids: ids }));
    } catch (_) {
      /* noop */
    }
    res.json({
      message: `Restored ${result.changes || 0} member(s)`,
      restored: result.changes || 0
    });
  } catch (error) {
    res.status(500).json({ error: 'Failed to restore members', details: error.message });
  }
});

// ── Trash (Google-style recycle bin) ─────────────────────────────────────
// GET all soft-deleted members (regardless of age)
router.get('/members/trash', async (req, res) => {
  try {
    const usePg = String(process.env.DB_CLIENT || '').toLowerCase() === 'postgres';
    const daysExpr = usePg
      ? `CAST(EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP - m.soft_deleted_at)) / 86400 AS INTEGER)`
      : `CAST(JULIANDAY(CURRENT_TIMESTAMP) - JULIANDAY(m.soft_deleted_at) AS INTEGER)`;
    const rows = await all(`
      SELECT m.id, m.membership_id, m.full_name, m.phone, m.email, m.gender,
             m.age_group, m.status, m.soft_deleted_at, m.created_at,
             s.name AS section_name,
             u.full_name AS leader_name,
             (SELECT COUNT(*) FROM attendance WHERE member_id = m.id) AS attendance_count,
             ${daysExpr} AS days_inactive
      FROM members m
      LEFT JOIN sections s ON m.section_id = s.id
      LEFT JOIN leaders l ON m.leader_id = l.id
      LEFT JOIN users u ON l.user_id = u.id
      WHERE m.is_active = 0
        AND m.soft_deleted_at IS NOT NULL
      ORDER BY m.soft_deleted_at DESC
    `);
    res.json({ count: rows.length, members: rows });
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch trash members', details: error.message });
  }
});

// DELETE permanently delete a single member (immediate, no 6-month wait)
router.delete('/members/:id/permanent', async (req, res) => {
  try {
    const memberId = Number(req.params.id);
    if (!Number.isInteger(memberId) || memberId <= 0) {
      return res.status(400).json({ error: 'Valid member ID required' });
    }
    const currentMemberId = await getActingUserMemberId(req);
    if (currentMemberId === memberId) {
      return res
        .status(400)
        .json({ error: 'You cannot permanently delete your own member profile' });
    }
    const member = await get(
      "SELECT id, full_name FROM members WHERE id = ? AND is_active = 0 AND soft_deleted_at IS NOT NULL AND LOWER(COALESCE(status, '')) NOT LIKE 'archived%'",
      [memberId]
    );
    if (!member) {
      return res.status(404).json({ error: 'Member not found in trash' });
    }
    try {
      const { auditLog } = require('../middleware/audit');
      await auditLog(
        req,
        'permanent_delete_member',
        'member',
        memberId,
        JSON.stringify({ full_name: member.full_name })
      );
    } catch (_) {
      /* noop */
    }
    await run('DELETE FROM members WHERE id = ?', [memberId]);
    res.json({ message: `${member.full_name} permanently deleted`, deleted: 1 });
  } catch (error) {
    res.status(500).json({ error: 'Failed to permanently delete member', details: error.message });
  }
});

// POST empty trash (permanently delete ALL soft-deleted members)
router.post('/members/empty-trash', async (req, res) => {
  try {
    if (
      String(req.body?.confirm || '')
        .trim()
        .toUpperCase() !== 'EMPTY'
    ) {
      return res.status(400).json({
        error: 'Confirmation required',
        details: 'Send { "confirm": "EMPTY" } to permanently delete members in Trash.'
      });
    }
    const currentMemberId = await getActingUserMemberId(req);
    const rows = (
      await all(
        "SELECT id, full_name FROM members WHERE is_active = 0 AND soft_deleted_at IS NOT NULL AND LOWER(COALESCE(status, '')) NOT LIKE 'archived%'"
      )
    ).filter((member) => Number(member.id) !== currentMemberId);
    if (rows.length === 0) {
      return res.json({
        message: 'No removable members in Trash; archived members are retained',
        deleted: 0
      });
    }
    const ids = rows.map((r) => r.id);
    const placeholders = ids.map(() => '?').join(',');
    try {
      const { auditLog } = require('../middleware/audit');
      await auditLog(
        req,
        'empty_trash',
        'member',
        null,
        JSON.stringify({ count: ids.length, member_ids: ids })
      );
    } catch (_) {
      /* noop */
    }
    await run(`DELETE FROM members WHERE id IN (${placeholders})`, ids);
    res.json({
      message: `Trash emptied: ${rows.length} member(s) permanently deleted; archived members were retained`,
      deleted: rows.length
    });
  } catch (error) {
    res.status(500).json({ error: 'Failed to empty trash', details: error.message });
  }
});

// POST restore a single member from trash
router.post('/members/:id/restore', async (req, res) => {
  try {
    const memberId = Number(req.params.id);
    if (!Number.isInteger(memberId) || memberId <= 0) {
      return res.status(400).json({ error: 'Valid member ID required' });
    }
    const member = await get(
      'SELECT id, full_name FROM members WHERE id = ? AND is_active = 0 AND soft_deleted_at IS NOT NULL',
      [memberId]
    );
    if (!member) {
      return res.status(404).json({ error: 'Member not found in trash' });
    }
    await run(
      `UPDATE members
       SET is_active = 1,
           status = CASE
             WHEN LOWER(COALESCE(status, '')) LIKE 'archived:%' THEN SUBSTR(status, 10)
             WHEN LOWER(COALESCE(status, '')) = 'archived' THEN 'Active'
             ELSE status
           END,
           soft_deleted_at = NULL,
           pending_deletion_at = NULL,
           deletion_confirmed_at = NULL,
           deletion_confirmed_by = NULL,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [memberId]
    );
    try {
      const { auditLog } = require('../middleware/audit');
      await auditLog(
        req,
        'restore_member',
        'member',
        memberId,
        JSON.stringify({ full_name: member.full_name })
      );
    } catch (_) {
      /* noop */
    }
    res.json({ message: `${member.full_name} restored`, restored: 1 });
  } catch (error) {
    res.status(500).json({ error: 'Failed to restore member', details: error.message });
  }
});

// --- Leader CRUD ---
// POST create leader
router.post('/leaders', async (req, res) => {
  try {
    const { username, full_name, section_id, phone, email, is_head } = req.body;
    if (!username || !full_name || !section_id) {
      return res.status(400).json({ error: 'Username, full name, and section are required' });
    }
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ error: 'Invalid email format' });
    }
    const normalizedLeaderPhone = normalizePhone(phone);
    if (normalizedLeaderPhone && !phoneRegex.test(normalizedLeaderPhone)) {
      return res.status(400).json({ error: 'Invalid phone format' });
    }
    const existingUser = await queries.findUserByUsername(username);
    if (existingUser) {
      return res.status(400).json({ error: 'Username already taken' });
    }
    // Generate a password-set token; the leader sets their own password via emailed link.
    // C3-fix: placeholder is now a bcrypt random hash, and the response only
    // includes the set URL when the admin explicitly opts in via ?include_url=true
    // (default: token must be sent out-of-band via email only).
    const setToken = crypto.randomBytes(24).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(setToken).digest('hex');
    const expiresAt = new Date(Date.now() + 72 * 60 * 60 * 1000).toISOString(); // 72h
    const placeholderHash = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 10);
    // DBA P1-#5: wrap the 3 writes (INSERT users, INSERT leaders, UPDATE
    // users with reset token) in a single transaction so a failure
    // between them cannot leave a leader with no reset token. We use
    // tx.run directly rather than queries.* because the queries
    // helpers capture the module-level run, not the active
    // transaction's bound client.
    const userId = await transaction(async (tx) => {
      const userResult = await tx.run(
        'INSERT INTO users (username, password_hash, role, full_name, profile_picture) VALUES (?, ?, ?, ?, ?)',
        [username, placeholderHash, 'leader', full_name, null]
      );
      let insertedUserId = userResult?.lastID || userResult?.insertId || userResult?.id;
      if (!insertedUserId) {
        const uRow = await tx.get('SELECT id FROM users WHERE username = ?', [username]);
        insertedUserId = uRow?.id;
      }
      await tx.run(
        'INSERT INTO leaders (user_id, section_id, phone, email, is_head) VALUES (?, ?, ?, ?, ?)',
        [insertedUserId, section_id, normalizedLeaderPhone, email, is_head ? 1 : 0]
      );
      await tx.run(
        'UPDATE users SET password_reset_token = ?, password_reset_expires = ? WHERE id = ?',
        [tokenHash, expiresAt, insertedUserId]
      );
      return insertedUserId;
    });
    const setUrl = `${String(process.env.CLIENT_URL || 'http://localhost:3000').replace(/\/$/, '')}/set-password?token=${setToken}`;
    const responseBody = {
      message: 'Leader created. A password-set link has been queued for email delivery.',
      userId,
      expires_at: expiresAt
    };
    if (String(req.query.include_url) === 'true' || (req.body && req.body.include_url === true)) {
      responseBody.set_url = setUrl;
    }
    invalidate('admin-');
    res.json(responseBody);
  } catch (error) {
    if (error.message.includes('UNIQUE')) {
      return res.status(400).json({ error: 'Username already taken' });
    }
    res.status(500).json({ error: 'Failed to create leader' });
  }
});

// PUT update leader
router.put('/leaders/:id', async (req, res) => {
  try {
    const { full_name, section_id, phone, email, is_head } = req.body;
    const { id } = req.params; // this is the leader id

    // First, get the leader to find the user_id
    const db = require('../database').get;
    const leader = await db('SELECT user_id FROM leaders WHERE id = ?', [id]);
    if (!leader) return res.status(404).json({ error: 'Leader not found' });

    // DBA P1-#5: update the users.full_name and leaders row atomically
    // so a failure cannot leave the two tables out of sync.
    await transaction(async (tx) => {
      if (full_name) {
        await tx.run(
          'UPDATE users SET full_name = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
          [full_name, leader.user_id]
        );
      }
      await tx.run(
        'UPDATE leaders SET section_id = ?, phone = ?, email = ?, is_head = ? WHERE id = ?',
        [section_id, phone, email, is_head ? 1 : 0, id]
      );
    });
    invalidate('admin-');
    res.json({ message: 'Leader updated successfully' });
  } catch (error) {
    res.status(500).json({ error: 'Failed to update leader' });
  }
});

// DELETE leader
router.delete('/leaders/:id', async (req, res) => {
  try {
    const { id } = req.params;
    let leader = await get('SELECT id, user_id FROM leaders WHERE id = ?', [id]);

    // If not found in main leaders table, check children_leaders table
    if (!leader) {
      const childLeader = await get('SELECT id, user_id FROM children_leaders WHERE id = ?', [id]);
      if (childLeader) {
        await run('DELETE FROM children_leaders WHERE id = ?', [id]);
        if (childLeader.user_id) {
          await run('UPDATE users SET disabled = 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [
            childLeader.user_id
          ]);
        }
        invalidate('admin-');
        return res.json({ message: 'Leader removed successfully' });
      }
      return res.status(404).json({ error: 'Leader not found' });
    }

    await run('DELETE FROM leaders WHERE id = ?', [id]);
    if (leader.user_id) {
      await run('UPDATE users SET disabled = 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [
        leader.user_id
      ]);
    }
    invalidate('admin-');
    res.json({ message: 'Leader removed successfully' });
  } catch (error) {
    console.error('Delete leader error:', error);
    res.status(500).json({ error: 'Failed to delete leader: ' + error.message });
  }
});

// POST upload CSV
router.post('/upload-csv', upload.single('csv'), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'CSV file required' });
  }

  const results = {
    sectionsCreated: 0,
    leadersCreated: 0,
    membersCreated: 0,
    errors: []
  };

  const tempDir = path.join(__dirname, '..', 'temp');
  if (!fs.existsSync(tempDir)) {
    fs.mkdirSync(tempDir, { recursive: true });
  }

  const tempPath = path.join(tempDir, `${uuidv4()}.csv`);

  try {
    fs.writeFileSync(tempPath, req.file.buffer);

    const rows = await new Promise((resolve, reject) => {
      const data = [];
      fs.createReadStream(tempPath)
        .pipe(
          csv({
            mapHeaders: ({ header }) =>
              header
                .trim()
                .toLowerCase()
                .replace(/^\ufeff/, '')
          })
        )
        .on('data', (row) => data.push(row))
        .on('end', () => resolve(data))
        .on('error', reject);
    });

    const sectionsMap = new Map();
    const userPasswords = new Map();

    // Pre-populate existing sections
    const existingSections = await queries.getAllSections();
    existingSections.forEach((s) => sectionsMap.set(s.name.toLowerCase().trim(), s.id));

    const getValue = (row, keys) => {
      for (const key of keys) {
        const lowerKey = key.toLowerCase();
        if (row[lowerKey] !== undefined && row[lowerKey] !== null) {
          const val = String(row[lowerKey]).trim();
          if (val) return val;
        }
      }
      return null;
    };

    // Wrap all row processing in a single transaction for atomicity
    await transaction(async (_tx) => {
      for (const row of rows) {
        try {
          const fullName = getValue(row, ['fullname', 'full_name', 'name']);
          const membershipId = getValue(row, ['membershipid', 'membership_id', 'id']);
          const sectionNameOrId = getValue(row, [
            'section',
            'section_id',
            'section_name',
            'sectionname'
          ]);
          const leaderNameOrId = getValue(row, [
            'leadername',
            'leader_id',
            'leader_name',
            'leader'
          ]);

          if (!membershipId || !fullName || !sectionNameOrId || !leaderNameOrId) {
            const missing = [];
            if (!fullName) missing.push('FullName');
            if (!membershipId) missing.push('MembershipID');
            if (!sectionNameOrId) missing.push('Section');
            if (!leaderNameOrId) missing.push('Leader');

            results.errors.push(
              `Row skipped: missing [${missing.join(', ')}] for ${fullName || 'unknown member'}`
            );
            continue;
          }

          // Resolve Section
          let sectionId;
          if (/^\d+$/.test(sectionNameOrId)) {
            sectionId = parseInt(sectionNameOrId);
          } else {
            sectionId = sectionsMap.get(sectionNameOrId.toLowerCase());
            if (!sectionId) {
              try {
                await queries.createSection(sectionNameOrId);
                const section = await queries.getSectionByName(sectionNameOrId);
                sectionId = section.id;
                sectionsMap.set(sectionNameOrId.toLowerCase(), sectionId);
                results.sectionsCreated++;
              } catch (error) {
                if (error.message.includes('UNIQUE')) {
                  const section = await queries.getSectionByName(sectionNameOrId);
                  sectionId = section.id;
                  sectionsMap.set(sectionNameOrId.toLowerCase(), sectionId);
                } else {
                  results.errors.push(
                    `Failed to create section "${sectionNameOrId}": ${error.message}`
                  );
                  continue;
                }
              }
            }
          }

          // Resolve Leader
          let leaderId;
          if (/^\d+$/.test(leaderNameOrId)) {
            leaderId = parseInt(leaderNameOrId);
          } else {
            const leaderUsername = leaderNameOrId.toLowerCase().replace(/\s+/g, '_');
            let leaderUser = await queries.findUserByUsername(leaderUsername);

            if (!leaderUser) {
              // C3-fix: bcrypt placeholder + opt-in URL.
              const setToken = crypto.randomBytes(24).toString('hex');
              const tokenHash = crypto.createHash('sha256').update(setToken).digest('hex');
              const placeholderHash = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 10);
              const expiresAt = new Date(Date.now() + 72 * 60 * 60 * 1000).toISOString();
              try {
                await queries.createUser(leaderUsername, placeholderHash, 'leader', leaderNameOrId);
                leaderUser = await queries.findUserByUsername(leaderUsername);
                await run(
                  'UPDATE users SET password_reset_token = ?, password_reset_expires = ? WHERE id = ?',
                  [tokenHash, expiresAt, leaderUser.id]
                );
                const setUrl = `${String(process.env.CLIENT_URL || 'http://localhost:3000').replace(/\/$/, '')}/set-password?token=${setToken}`;
                if (
                  String(req.query.include_url) === 'true' ||
                  (req.body && req.body.include_url === true)
                ) {
                  userPasswords.set(leaderUsername, { url: setUrl, expires_at: expiresAt });
                } else {
                  userPasswords.set(leaderUsername, { expires_at: expiresAt });
                }
                results.leadersCreated++;
              } catch (error) {
                results.errors.push(
                  `Failed to create leader user "${leaderUsername}": ${error.message}`
                );
                continue;
              }
            }

            let leaderRecord = await queries.getLeaderByUserId(leaderUser.id);
            if (!leaderRecord) {
              try {
                const leaderPhone = getValue(row, [
                  'leaderphone',
                  'leader_phone',
                  'leader_contact'
                ]);
                const leaderEmail = getValue(row, ['leaderemail', 'leader_email']);
                await queries.createLeader(leaderUser.id, sectionId, leaderPhone, leaderEmail);
                leaderRecord = await queries.getLeaderByUserId(leaderUser.id);
              } catch (error) {
                results.errors.push(
                  `Failed to create leader record for ${leaderNameOrId}: ${error.message}`
                );
                continue;
              }
            }
            leaderId = leaderRecord.id;
          }

          // Check if member exists
          const existingMember = await queries.getMemberByMembershipId(membershipId);
          const memberPhone = getValue(row, ['phone', 'member_phone', 'mobile']);
          const memberEmail = getValue(row, ['email', 'member_email']);
          const memberGender = getValue(row, ['gender']);
          const memberAgeGroup = getValue(row, ['agegroup', 'age_group', 'age']);
          const address = getValue(row, ['address', 'addressline1']);

          if (existingMember) {
            const duplicateName = await queries.findActiveMemberByName(fullName, existingMember.id);
            if (duplicateName) {
              results.errors.push(
                `Row skipped: member name "${fullName}" already exists as ${duplicateName.membership_id}`
              );
              continue;
            }

            await queries.updateMember(
              fullName,
              memberPhone,
              memberEmail,
              memberGender,
              memberAgeGroup,
              existingMember.date_of_birth,
              existingMember.show_age_to_leaders,
              existingMember.hide_from_birthday_list,
              existingMember.opt_out_services,
              address || existingMember.address,
              sectionId,
              leaderId,
              existingMember.id
            );
            continue;
          }

          const duplicateName = await queries.findActiveMemberByName(fullName);
          if (duplicateName) {
            results.errors.push(
              `Row skipped: member name "${fullName}" already exists as ${duplicateName.membership_id}`
            );
            continue;
          }

          // Create new member
          try {
            const dob = getValue(row, ['dateofbirth', 'date_of_birth', 'dob']);
            await queries.createMember(
              membershipId,
              fullName,
              sectionId,
              leaderId,
              memberPhone,
              memberEmail,
              memberGender,
              memberAgeGroup,
              dob,
              0,
              0,
              '[]',
              address
            );
            results.membersCreated++;
          } catch (error) {
            results.errors.push(`Failed to create member ${membershipId}: ${error.message}`);
          }
        } catch (error) {
          results.errors.push(`Unexpected error: ${error.message}`);
        }
      }
    });

    // Cleanup temp file
    fs.unlinkSync(tempPath);

    res.json({
      message: 'CSV uploaded successfully',
      results,
      leaderInviteLinks:
        userPasswords.size > 0
          ? Array.from(userPasswords.entries()).map(([username, info]) => ({ username, ...info }))
          : null
    });
  } catch (error) {
    if (fs.existsSync(tempPath)) {
      fs.unlinkSync(tempPath);
    }
    res.status(500).json({ error: 'Server error', details: error.message });
  }
});

// GET children's ministry leaders list (for admin management)
// GET children's ministry leaders list (for admin management)
router.get('/children-leaders', async (req, res) => {
  try {
    // Diagnostic: first check raw children_leaders count
    const rawCount = await all(`SELECT COUNT(*) as cnt FROM children_leaders`);
    const rawRows = await all(
      `SELECT cl.id, cl.user_id, cl.is_head, cl.is_active FROM children_leaders cl LIMIT 10`
    );
    if (process.env.DEBUG)
      console.log(
        `[children-leaders-diag] Raw count: ${rawCount?.[0]?.cnt || 0}, rows:`,
        JSON.stringify(rawRows)
      );

    // Diagnostic: check users table
    const userCount = await all(`SELECT COUNT(*) as cnt FROM users WHERE role = 'children_leader'`);
    if (process.env.DEBUG)
      console.log(
        `[children-leaders-diag] Users with role children_leader: ${userCount?.[0]?.cnt || 0}`
      );

    // Auto-repair: users with role='children_leader' but no children_leaders row
    const missingLeaders = await all(`
      SELECT u.id, u.username, u.full_name
      FROM users u
      LEFT JOIN children_leaders cl ON cl.user_id = u.id
      WHERE u.role = 'children_leader' AND cl.id IS NULL
    `);
    if (missingLeaders && missingLeaders.length > 0) {
      if (process.env.DEBUG)
        console.log(
          `[children-leaders-diag] Found ${missingLeaders.length} users with role children_leader but no children_leaders row — auto-creating`
        );
      for (const user of missingLeaders) {
        try {
          await run(
            'INSERT INTO children_leaders (user_id, phone, email, is_head) VALUES (?, ?, ?, 0)',
            [user.id, null, null]
          );
          if (process.env.DEBUG)
            console.log(
              `[children-leaders-diag] Auto-created children_leaders row for user_id=${user.id} (${user.username})`
            );
        } catch (insErr) {
          console.warn(
            `[children-leaders-diag] Failed to auto-create for user_id=${user.id}:`,
            insErr.message
          );
        }
      }
    }

    const childrenLeaders = await all(`
      SELECT cl.id, cl.user_id, u.username, u.full_name, u.profile_picture, cl.phone, cl.email as leader_email, cl.is_head, cl.is_active
      FROM children_leaders cl
      JOIN users u ON cl.user_id = u.id
      ORDER BY u.full_name
    `);
    if (process.env.DEBUG)
      console.log(`[children-leaders-diag] JOIN result count: ${childrenLeaders?.length || 0}`);

    // If JOIN returned empty but raw data exists, include diagnostic in response
    const rawCnt = rawCount?.[0]?.cnt || 0;
    if (rawCnt > 0 && (!childrenLeaders || childrenLeaders.length === 0)) {
      // Orphaned or mislinked records — try a LEFT JOIN to see what's there
      const orphaned = await all(`
        SELECT cl.id, cl.user_id, cl.is_head, cl.is_active, u.id as matched_user_id
        FROM children_leaders cl
        LEFT JOIN users u ON cl.user_id = u.id
        ORDER BY cl.id
      `);
      if (process.env.DEBUG)
        console.log(`[children-leaders-diag] Orphaned diagnostic:`, JSON.stringify(orphaned));
      // Auto-repair: delete orphaned records (user_id has no matching user)
      for (const row of orphaned) {
        if (!row.matched_user_id) {
          await run('DELETE FROM children_leaders WHERE id = ?', [row.id]);
          if (process.env.DEBUG)
            console.log(
              `[children-leaders-diag] Auto-deleted orphaned children_leaders id=${row.id} user_id=${row.user_id}`
            );
        }
      }
      // Re-query after cleanup
      const cleanLeaders = await all(`
        SELECT cl.id, cl.user_id, u.username, u.full_name, u.profile_picture, cl.phone, cl.email as leader_email, cl.is_head, cl.is_active
        FROM children_leaders cl
        JOIN users u ON cl.user_id = u.id
        ORDER BY u.full_name
      `);
      if (process.env.DEBUG)
        console.log(
          `[children-leaders-diag] After cleanup JOIN result count: ${cleanLeaders?.length || 0}`
        );
      return res.json(cleanLeaders);
    }

    res.json(childrenLeaders);
  } catch (error) {
    console.error('Fetch children leaders error:', error);
    res.status(500).json({ error: 'Failed to fetch children leaders' });
  }
});

// GET members available to be assigned as children leaders
router.get('/members-for-children-leader', async (req, res) => {
  try {
    const { q } = req.query;
    const usedUserIds = `(SELECT user_id FROM children_leaders)`;
    let sql = `
      SELECT u.id, u.username, u.full_name, u.profile_picture, m.phone
      FROM users u
      LEFT JOIN members m ON m.user_id = u.id
      WHERE u.id NOT IN ${usedUserIds}
        AND u.role != 'admin'
    `;
    const params = [];
    if (q && q.trim()) {
      const useIlike = String(process.env.DB_CLIENT || '').toLowerCase() === 'postgres';
      const op = useIlike ? 'ILIKE' : 'LIKE';
      sql += ` AND (u.full_name ${op} ? OR u.username ${op} ?)`;
      const term = `%${q.trim()}%`;
      params.push(term, term);
    }
    sql += ` ORDER BY u.full_name LIMIT 50`;
    const rows = await new Promise((resolve, reject) => {
      db.all(sql, params, (err, rows) => {
        if (err) reject(err);
        else resolve(rows);
      });
    });
    res.json(rows);
  } catch (error) {
    console.error('Fetch available members error:', error);
    res.status(500).json({ error: 'Failed to fetch available members' });
  }
});

// POST create children's ministry leader
router.post('/children-leaders', async (req, res) => {
  try {
    const { username, full_name, phone, email, is_head } = req.body;
    if (!full_name) {
      return res.status(400).json({ error: 'Full name is required' });
    }
    if (!username) {
      return res.status(400).json({ error: 'Username is required' });
    }
    const existingUser = await queries.findUserByUsername(username);
    if (existingUser) {
      if (existingUser.children_leader_id) {
        return res.status(400).json({ error: 'This user is already a children leader' });
      }
      // User exists but is not yet a children leader — reassign them
      await transaction(async (tx) => {
        await tx.run('UPDATE users SET role = ? WHERE id = ?', [
          'children_leader',
          existingUser.id
        ]);
        await tx.run(
          'INSERT INTO children_leaders (user_id, phone, email, is_head) VALUES (?, ?, ?, ?)',
          [existingUser.id, phone || null, email || null, is_head ? 1 : 0]
        );
      });
      invalidate('admin-');
      invalidate('admin-children-');
      invalidate('admin-children-leaders');
      return res.json({
        message: 'Children leader created successfully (reassigned existing user)',
        userId: existingUser.id,
        username,
        password: 'Use the password they already set or reset it below'
      });
    }

    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789!@#$';
    let rawPassword = '';
    const randomBytes = crypto.randomBytes(12);
    for (let i = 0; i < 12; i++) {
      rawPassword += chars[randomBytes[i] % chars.length];
    }
    const passwordHash = await bcrypt.hash(rawPassword, 10);

    const userId = await transaction(async (tx) => {
      const userResult = await tx.run(
        'INSERT INTO users (username, password_hash, role, full_name, profile_picture) VALUES (?, ?, ?, ?, ?)',
        [username, passwordHash, 'children_leader', full_name, null]
      );
      let insertedUserId = userResult?.lastID || userResult?.insertId || userResult?.id;
      if (!insertedUserId) {
        const uRow = await tx.get('SELECT id FROM users WHERE username = ?', [username]);
        insertedUserId = uRow?.id;
      }
      await tx.run(
        'INSERT INTO children_leaders (user_id, phone, email, is_head) VALUES (?, ?, ?, ?)',
        [insertedUserId, phone || null, email || null, is_head ? 1 : 0]
      );
      return insertedUserId;
    });

    invalidate('admin-');
    invalidate('admin-children-');
    invalidate('admin-children-leaders');
    res.json({
      message: 'Children leader created successfully',
      userId,
      username,
      password: rawPassword
    });
  } catch (error) {
    console.error('Create children leader error details:', error.message, error.stack);
    if (error.message.includes('UNIQUE') || error.message.includes('unique')) {
      return res.status(400).json({ error: 'Username already taken' });
    }
    res.status(500).json({ error: error.message });
  }
});

// PUT update children's ministry leader
router.put('/children-leaders/:id', async (req, res) => {
  try {
    const { full_name, phone, email, is_head, is_active } = req.body;
    const { id } = req.params;
    const leader = await get('SELECT user_id FROM children_leaders WHERE id = ?', [id]);
    if (!leader) return res.status(404).json({ error: 'Children leader not found' });

    await transaction(async (tx) => {
      await tx.run('UPDATE users SET full_name = ? WHERE id = ?', [full_name, leader.user_id]);
      await tx.run(
        'UPDATE children_leaders SET phone = ?, email = ?, is_head = ?, is_active = ? WHERE id = ?',
        [phone, email, is_head ? 1 : 0, is_active ? 1 : 0, id]
      );
    });
    invalidate('admin-');
    invalidate('admin-children-');
    res.json({ message: 'Children leader updated' });
  } catch (error) {
    console.error('Update children leader error:', error);
    res.status(500).json({ error: 'Failed to update children leader' });
  }
});

// DELETE children's ministry leader
router.delete('/children-leaders/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const leader = await get('SELECT user_id FROM children_leaders WHERE id = ?', [id]);
    if (!leader) return res.status(404).json({ error: 'Children leader not found' });

    // Remove the children_leaders row and disable the login account so the
    // former leader keeps history but immediately loses access.
    await run('DELETE FROM children_leaders WHERE id = ?', [id]);
    await run('UPDATE users SET disabled = 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [
      leader.user_id
    ]);

    invalidate('admin-');
    invalidate('admin-children-');
    res.json({ message: 'Children leader removed successfully.' });
  } catch (error) {
    console.error('Delete children leader error:', error);
    res.status(500).json({ error: 'Failed to delete children leader: ' + error.message });
  }
});

// POST reset children leader password
router.post('/children-leaders/:id/reset-password', async (req, res) => {
  try {
    const { id } = req.params;
    const leader = await get(
      'SELECT cl.user_id, u.username FROM children_leaders cl JOIN users u ON cl.user_id = u.id WHERE cl.id = ?',
      [id]
    );
    if (!leader) return res.status(404).json({ error: 'Children leader not found' });

    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789!@#$';
    let rawPassword = '';
    const randomBytes = crypto.randomBytes(12);
    for (let i = 0; i < 12; i++) {
      rawPassword += chars[randomBytes[i] % chars.length];
    }
    const passwordHash = await bcrypt.hash(rawPassword, 10);

    await run('UPDATE users SET password_hash = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [
      passwordHash,
      leader.user_id
    ]);

    res.json({
      message: 'Password reset successfully',
      username: leader.username,
      password: rawPassword
    });
  } catch (error) {
    console.error('Reset children leader password error:', error);
    res.status(500).json({ error: 'Failed to reset password' });
  }
});

// GET children's ministry leaders list (for admin management)
router.get('/leaders', async (req, res) => {
  try {
    // Auto-repair users with role='leader' missing a row in leaders table
    const missingLeaders = await all(`
      SELECT u.id, u.username, u.full_name
      FROM users u
      LEFT JOIN leaders l ON l.user_id = u.id
      WHERE u.role = 'leader' AND COALESCE(u.is_new_member_leader, 0) = 0 AND l.id IS NULL
    `);
    if (missingLeaders && missingLeaders.length > 0) {
      const defaultSection = await get('SELECT id FROM sections ORDER BY id ASC LIMIT 1');
      const sectionId = defaultSection?.id || 1;
      for (const user of missingLeaders) {
        try {
          await run(
            'INSERT INTO leaders (user_id, section_id, is_head, is_active) VALUES (?, ?, 0, 1)',
            [user.id, sectionId]
          );
        } catch (_) {
          void 0;
        }
      }
    }

    const leaders = await withCache(
      'admin-leaders',
      300000,
      () =>
        new Promise((resolve, reject) => {
          db.all(
            `
        SELECT l.id, l.section_id, u.username, u.full_name, u.profile_picture, COALESCE(s.name, 'Unassigned') as section_name, l.phone, l.email, l.is_head
        FROM leaders l
        JOIN users u ON l.user_id = u.id
        LEFT JOIN sections s ON l.section_id = s.id
        ORDER BY s.name, u.full_name
      `,
            (err, rows) => {
              if (err) reject(err);
              else resolve(rows);
            }
          );
        })
    );
    res.json(leaders);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch leaders' });
  }
});

// POST reset leader password
router.post('/leaders/:id/reset-password', async (req, res) => {
  try {
    const { id } = req.params;

    const leader = await new Promise((resolve, reject) => {
      db.get(
        `
        SELECT l.user_id, u.username
        FROM leaders l
        JOIN users u ON l.user_id = u.id
        WHERE l.id = ?
      `,
        [id],
        (err, row) => {
          if (err) reject(err);
          else resolve(row);
        }
      );
    });

    if (!leader) {
      return res.status(404).json({ error: 'Leader not found' });
    }

    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789!@#$';
    let tempPassword = '';
    const randomBytes = crypto.randomBytes(12);
    for (let i = 0; i < 12; i++) {
      tempPassword += chars[randomBytes[i] % chars.length];
    }
    const passwordHash = await bcrypt.hash(tempPassword, 10);

    await run(
      `UPDATE users
       SET password_hash = ?,
           password_reset_token = NULL,
           password_reset_expires = NULL,
           password_reset_used = 1,
           failed_login_attempts = 0,
           locked_until = NULL,
           lockout_count = 0,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [passwordHash, leader.user_id]
    );

    res.json({
      message: 'Password reset successfully',
      username: leader.username,
      temp_password: tempPassword
    });
  } catch (error) {
    console.error('Reset password error:', error);
    res.status(500).json({ error: 'Failed to reset password' });
  }
});

// GET next membership number
router.get('/members/next-id', async (req, res) => {
  try {
    const row = await get(
      `SELECT membership_id FROM members WHERE membership_id LIKE 'SHACM%' ORDER BY CAST(SUBSTR(membership_id, 6) AS INTEGER) DESC LIMIT 1`
    );
    const maxNum = row ? parseInt(row.membership_id.slice(5), 10) || 0 : 0;
    res.json({ next_id: `SHACM${String(maxNum + 1).padStart(4, '0')}` });
  } catch (error) {
    console.error('Next ID error:', error);
    res.status(500).json({ error: 'Failed to generate next ID' });
  }
});

// POST renumber all membership IDs to sequential SHACM numbers
router.post('/members/renumber-ids', async (req, res) => {
  try {
    const members = await all(`SELECT id, membership_id FROM members ORDER BY id ASC`);
    let counter = 1;
    for (const m of members) {
      const newId = `SHACM${String(counter).padStart(4, '0')}`;
      if (m.membership_id !== newId) {
        await run(`UPDATE members SET membership_id = ? WHERE id = ?`, [newId, m.id]);
      }
      counter++;
    }
    res.json({ message: `Renumbered ${members.length} members`, count: members.length });
  } catch (error) {
    console.error('Renumber IDs error:', error);
    res.status(500).json({ error: 'Failed to renumber membership IDs' });
  }
});

// GET suggest best section + leader for a new member (least members first)
router.get('/members/suggest-assignment', async (req, res) => {
  try {
    const sections = await all(`
      SELECT
        s.id   AS section_id,
        s.name AS section_name,
        COUNT(DISTINCT m.id) AS member_count
      FROM sections s
      LEFT JOIN members m
        ON m.section_id = s.id AND m.is_active = 1 AND m.soft_deleted_at IS NULL
      GROUP BY s.id, s.name
      ORDER BY member_count ASC, s.name ASC
    `);

    const leaders = await all(`
      SELECT
        l.id         AS leader_id,
        l.section_id,
        u.full_name  AS leader_name,
        s.name       AS section_name,
        COUNT(DISTINCT m.id) AS member_count
      FROM leaders l
      JOIN users u    ON l.user_id = u.id
      JOIN sections s ON l.section_id = s.id
      LEFT JOIN members m
        ON m.leader_id = l.id AND m.is_active = 1 AND m.soft_deleted_at IS NULL
      WHERE l.is_active = 1
      GROUP BY l.id, l.section_id, u.full_name, s.name
      ORDER BY member_count ASC, u.full_name ASC
    `);

    // Best section = fewest members
    const bestSection = sections[0] || null;

    // Best leader = fewest members within best section, otherwise global minimum
    let bestLeader = null;
    if (bestSection) {
      const inBest = leaders.filter((l) => Number(l.section_id) === Number(bestSection.section_id));
      bestLeader = inBest[0] || leaders[0] || null;
    } else {
      bestLeader = leaders[0] || null;
    }

    res.json({
      suggestion:
        bestSection && bestLeader
          ? {
              section_id: bestSection.section_id,
              section_name: bestSection.section_name,
              section_member_count: bestSection.member_count,
              leader_id: bestLeader.leader_id,
              leader_name: bestLeader.leader_name,
              leader_member_count: bestLeader.member_count
            }
          : null,
      sections,
      leaders
    });
  } catch (error) {
    console.error('Suggest assignment error:', error);
    res.status(500).json({ error: 'Failed to fetch assignment suggestion' });
  }
});

// POST create a member (Admin override)

router.post('/members', async (req, res) => {
  try {
    const {
      membership_id,
      full_name,
      section_id,
      leader_id,
      phone,
      email,
      gender,
      marital_status,
      occupation,
      age_group,
      date_of_birth,
      show_age_to_leaders,
      hide_from_birthday_list,
      address,
      education_level,
      secondary_phone
    } = req.body;

    if (!membership_id || !full_name || !section_id || !leader_id) {
      return res
        .status(400)
        .json({ error: 'Membership ID, Name, Section, and Leader are required' });
    }

    const existingMember = await queries.getMemberByMembershipId(membership_id);
    if (existingMember) {
      return res.status(400).json({ error: 'Membership ID already exists' });
    }

    const duplicateName = await queries.findActiveMemberByName(full_name);
    if (duplicateName) {
      return res.status(400).json({
        error: `A member named "${duplicateName.full_name}" already exists (${duplicateName.membership_id})`
      });
    }

    const sectionId = Number(section_id);
    const leaderId = Number(leader_id);
    if (!Number.isInteger(sectionId) || !Number.isInteger(leaderId)) {
      return res.status(400).json({ error: 'Invalid section or leader selection' });
    }

    const section = await new Promise((resolve, reject) => {
      db.get('SELECT id FROM sections WHERE id = ?', [sectionId], (err, row) => {
        if (err) reject(err);
        else resolve(row);
      });
    });
    if (!section) {
      return res.status(400).json({ error: 'Invalid section ID' });
    }

    const leader = await new Promise((resolve, reject) => {
      db.get('SELECT id, section_id FROM leaders WHERE id = ?', [leaderId], (err, row) => {
        if (err) reject(err);
        else resolve(row);
      });
    });
    if (!leader) {
      return res.status(400).json({ error: 'Invalid leader ID' });
    }
    if (Number(leader.section_id) !== sectionId) {
      return res.status(400).json({ error: 'Leader does not belong to the specified section' });
    }

    const normalizedPhoneCreate = normalizePhone(phone);
    const normalizedSecondaryCreate = normalizePhone(secondary_phone);
    if (normalizedPhoneCreate && !phoneRegex.test(normalizedPhoneCreate)) {
      return res.status(400).json({ error: 'Invalid phone format' });
    }
    if (normalizedSecondaryCreate && !phoneRegex.test(normalizedSecondaryCreate)) {
      return res.status(400).json({ error: 'Invalid secondary phone format' });
    }
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ error: 'Invalid email format' });
    }

    const created = await queries.createMember(
      membership_id,
      full_name,
      sectionId,
      leaderId,
      normalizedPhoneCreate,
      email || null,
      gender || null,
      marital_status || null,
      occupation || null,
      age_group || null,
      date_of_birth || null,
      show_age_to_leaders ? 1 : 0,
      hide_from_birthday_list ? 1 : 0,
      JSON.stringify(req.body.opt_out_services || []),
      address || null,
      req.body.profile_picture || null,
      education_level || null,
      normalizedSecondaryCreate
    );

    let memberId = created.lastID;
    if (!memberId) {
      const createdMember = await queries.getMemberByMembershipId(membership_id);
      memberId = createdMember?.id;
    }
    await syncChurchMemberHomeCell(memberId, req.body.home_cell_id || null, req.session.userId);

    invalidate('admin-');
    res.json({ message: 'Member created successfully', id: memberId });
  } catch (error) {
    console.error('Create member error:', error);
    res.status(error.statusCode || 500).json({ error: error.message || 'Failed to create member' });
  }
});

// Member CSV export
router.get('/members/export', async (req, res) => {
  try {
    const members = await all(`
      SELECT m.membership_id, m.full_name, m.phone, m.address, m.email, m.gender, m.age_group,
             s.name as section_name, u.full_name as leader_name
      FROM members m
      JOIN sections s ON m.section_id = s.id
      JOIN leaders l ON m.leader_id = l.id
      JOIN users u ON l.user_id = u.id
      WHERE m.is_active = 1
      ORDER BY s.name, m.full_name
      LIMIT 10000
    `);

    const headers = [
      'MembershipID',
      'FullName',
      'Phone',
      'Address',
      'Email',
      'Gender',
      'AgeGroup',
      'Section',
      'Leader'
    ];
    const csvRows = [headers.map(escapeCsvValue).join(',')];
    members.forEach((row) => {
      csvRows.push(
        toCsvRow([
          row.membership_id,
          row.full_name,
          row.phone,
          row.address,
          row.email,
          row.gender,
          row.age_group,
          row.section_name,
          row.leader_name
        ])
      );
    });

    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="members-${formatLocalDate()}.csv"`);
    res.send(csvRows.join('\n'));
  } catch (error) {
    console.error('Member export error:', error);
    res.status(500).json({ error: 'Failed to export members' });
  }
});

// --- Leadership Roles & Assignments ---
// GET all congregation titles (with category and hierarchy data)
router.get('/titles', async (req, res) => {
  try {
    const titles = await queries.getAllTitlesWithCategory();
    res.json(titles);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch titles' });
  }
});

// POST create congregation title (category-aware)
router.post('/titles', async (req, res) => {
  try {
    const { name, description, category, sort_order, reports_to_title_id, is_active } = req.body;
    if (!name || !name.trim()) {
      return res.status(400).json({ error: 'Title name is required' });
    }
    await queries.createTitleFull(
      name.trim(),
      description || null,
      category || 'General',
      sort_order || 0,
      reports_to_title_id || null,
      is_active !== undefined ? is_active : true
    );
    res.json({ message: 'Title created' });
  } catch (error) {
    if (error.message && error.message.includes('UNIQUE')) {
      return res.status(400).json({ error: 'A title with this name already exists' });
    }
    res.status(500).json({ error: 'Failed to create title' });
  }
});

// PUT update congregation title (category-aware)
router.put('/titles/:id', async (req, res) => {
  try {
    const { name, description, category, is_active, sort_order, reports_to_title_id } = req.body;
    const { id } = req.params;
    if (!name || !name.trim()) {
      return res.status(400).json({ error: 'Title name is required' });
    }
    await queries.updateTitleFull(
      id,
      name.trim(),
      description || null,
      category || 'General',
      sort_order || 0,
      reports_to_title_id || null,
      is_active !== undefined ? (is_active ? 1 : 0) : 1
    );
    res.json({ message: 'Title updated' });
  } catch (error) {
    if (error.message && error.message.includes('UNIQUE')) {
      return res.status(400).json({ error: 'A title with this name already exists' });
    }
    res.status(500).json({ error: 'Failed to update title' });
  }
});

// DELETE congregation title
router.delete('/titles/:id', async (req, res) => {
  try {
    await queries.deleteTitle(req.params.id);
    await queries.addMemberTitleHistory(
      null,
      req.params.id,
      'title_deleted',
      req.session.userId,
      null,
      null,
      null,
      null,
      'Title definition deleted'
    );
    res.json({ message: 'Title deleted' });
  } catch (error) {
    res.status(500).json({ error: 'Failed to delete title' });
  }
});

// GET member titles
router.get('/members/:id/titles', async (req, res) => {
  try {
    const titles = await queries.getMemberTitles(req.params.id);
    res.json(titles);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch member titles' });
  }
});

// POST assign title to member (with appointment_date, notes)
router.post('/members/:id/titles', async (req, res) => {
  try {
    const { title_id, appointment_date, notes } = req.body;
    if (!title_id) {
      return res.status(400).json({ error: 'title_id is required' });
    }
    await queries.assignMemberTitle(
      req.params.id,
      title_id,
      req.session.userId,
      appointment_date || null,
      notes || null
    );
    await queries.addMemberTitleHistory(
      req.params.id,
      title_id,
      'assigned',
      req.session.userId,
      null,
      'active',
      null,
      notes || null,
      notes || null
    );
    res.json({ message: 'Title assigned' });
  } catch (error) {
    res.status(500).json({ error: 'Failed to assign title' });
  }
});

// PUT update member title status/notes
router.put('/members/:id/titles/:titleId', async (req, res) => {
  try {
    const { status, notes } = req.body;
    const { id, titleId } = req.params;

    const current = await get(
      'SELECT status, notes FROM member_titles WHERE member_id = ? AND title_id = ?',
      [id, titleId]
    );
    if (!current) return res.status(404).json({ error: 'Assignment not found' });

    await queries.updateMemberTitle(
      id,
      titleId,
      status || current.status,
      notes !== undefined ? notes : current.notes
    );

    if (status && status !== current.status) {
      await queries.addMemberTitleHistory(
        id,
        titleId,
        'status_changed',
        req.session.userId,
        current.status,
        status,
        current.notes,
        notes,
        `Status changed from ${current.status} to ${status}`
      );
    }
    if (notes !== undefined && notes !== current.notes && (!status || status === current.status)) {
      await queries.addMemberTitleHistory(
        id,
        titleId,
        'notes_updated',
        req.session.userId,
        current.status,
        current.status,
        current.notes,
        notes,
        'Notes updated'
      );
    }

    res.json({ message: 'Assignment updated' });
  } catch (error) {
    res.status(500).json({ error: 'Failed to update assignment' });
  }
});

// DELETE remove title from member (with audit trail)
router.delete('/members/:id/titles/:titleId', async (req, res) => {
  try {
    const { id, titleId } = req.params;
    const current = await get(
      'SELECT status, notes FROM member_titles WHERE member_id = ? AND title_id = ?',
      [id, titleId]
    );
    if (current) {
      await queries.addMemberTitleHistory(
        id,
        titleId,
        'removed',
        req.session.userId,
        current.status,
        null,
        current.notes,
        null,
        'Title removed'
      );
    }
    await queries.removeMemberTitle(id, titleId);
    res.json({ message: 'Title removed' });
  } catch (error) {
    res.status(500).json({ error: 'Failed to remove title' });
  }
});

// GET member title history (audit trail)
router.get('/members/:id/titles/:titleId/history', async (req, res) => {
  try {
    const history = await queries.getMemberTitleHistory(req.params.id, req.params.titleId);
    res.json(history);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch history' });
  }
});

// Leadership Directory
router.get('/leadership-directory', async (req, res) => {
  try {
    const {
      title_id,
      status,
      search,
      section_id,
      appointment_from,
      appointment_to,
      page = 1,
      limit = 50
    } = req.query;
    const p = parseInt(page) || 1;
    const lim = parseInt(limit) || 50;
    const offset = (p - 1) * lim;

    const [directoryResult, titlesResult, sectionsResult, countResult] = await Promise.race([
      Promise.allSettled([
        queries.getLeadershipDirectory({
          titleId: title_id || null,
          status: status || null,
          search: search || null,
          sectionId: section_id || null,
          appointmentFrom: appointment_from || null,
          appointmentTo: appointment_to || null,
          limit: lim,
          offset
        }),
        queries.getAllTitles(),
        queries.getAllSections(),
        queries.getLeadershipDirectoryCount({
          titleId: title_id || null,
          status: status || null,
          search: search || null,
          sectionId: section_id || null,
          appointmentFrom: appointment_from || null,
          appointmentTo: appointment_to || null
        })
      ]),
      new Promise((_, reject) =>
        setTimeout(
          () => reject(new Error('Leadership directory queries timed out after 30s')),
          30000
        )
      )
    ]);

    const errors = [];

    if (directoryResult.status === 'rejected') {
      errors.push(`getLeadershipDirectory: ${directoryResult.reason?.message}`);
      console.error('getLeadershipDirectory error:', directoryResult.reason?.message);
    }
    if (titlesResult.status === 'rejected') {
      errors.push(`getAllTitles: ${titlesResult.reason?.message}`);
      console.error('getAllTitles error:', titlesResult.reason?.message);
    }
    if (sectionsResult.status === 'rejected') {
      errors.push(`getAllSections: ${sectionsResult.reason?.message}`);
      console.error('getAllSections error:', sectionsResult.reason?.message);
    }
    if (countResult.status === 'rejected') {
      errors.push(`getLeadershipDirectoryCount: ${countResult.reason?.message}`);
      console.error('getLeadershipDirectoryCount error:', countResult.reason?.message);
    }

    const directory = directoryResult.status === 'fulfilled' ? directoryResult.value : [];
    const titles = titlesResult.status === 'fulfilled' ? titlesResult.value : [];
    const sections = sectionsResult.status === 'fulfilled' ? sectionsResult.value : [];
    const total = countResult.status === 'fulfilled' ? countResult.value[0]?.total || 0 : 0;

    res.json({
      directory,
      titles,
      sections,
      total,
      errors: errors.length > 0 ? errors : undefined
    });
  } catch (error) {
    console.error('Leadership directory error:', error.message, error.stack?.split('\n')[1]);
    res.status(500).json({ error: error.message || 'Failed to fetch leadership directory' });
  }
});

// Leadership Statistics
router.get('/leadership-stats', async (req, res) => {
  try {
    const stats = await queries.getLeadershipStats();
    const totalLeaders = stats.reduce((sum, s) => sum + Number(s.active_count), 0);
    res.json({ stats, totalLeaders });
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch leadership stats' });
  }
});

// --- Member Departments ---
router.get('/members/:id/departments', async (req, res) => {
  try {
    const departments = await queries.getMemberDepartments(req.params.id);
    res.json(departments);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch member departments' });
  }
});

// --- Departments CRUD ---

// GET all departments
// GET all departments
router.get('/departments', async (req, res) => {
  try {
    const result = await withCache('admin-departments', 30000, async () => {
      const [departmentsResult, titlesResult] = await Promise.allSettled([
        queries.getAllDepartments(),
        queries.getAllTitlesWithCategory
          ? queries.getAllTitlesWithCategory()
          : queries.getAllTitles()
      ]);
      return {
        departments: departmentsResult.status === 'fulfilled' ? departmentsResult.value : [],
        titles: titlesResult.status === 'fulfilled' ? titlesResult.value : []
      };
    });
    res.json(result);
  } catch (error) {
    console.error('Departments error:', error.message);
    res.status(500).json({ error: error.message || 'Failed to fetch departments' });
  }
});

// GET single department with members and history
router.get('/departments/:id', async (req, res) => {
  try {
    const [deptResult, membersResult, historyResult] = await Promise.allSettled([
      queries.getDepartmentById(req.params.id),
      queries.getDepartmentMembers(req.params.id),
      queries.getDepartmentHistory(req.params.id)
    ]);
    const errors = [];
    if (deptResult.status === 'rejected') {
      errors.push(`getDepartmentById: ${deptResult.reason?.message}`);
      console.error('getDepartmentById error:', deptResult.reason?.message);
    }
    if (membersResult.status === 'rejected') {
      errors.push(`getDepartmentMembers: ${membersResult.reason?.message}`);
      console.error('getDepartmentMembers error:', membersResult.reason?.message);
    }
    if (historyResult.status === 'rejected') {
      errors.push(`getDepartmentHistory: ${historyResult.reason?.message}`);
      console.error('getDepartmentHistory error:', historyResult.reason?.message);
    }

    const dept = deptResult.status === 'fulfilled' ? deptResult.value : null;
    if (!dept) return res.status(404).json({ error: 'Department not found' });

    res.json({
      department: dept,
      members: membersResult.status === 'fulfilled' ? membersResult.value : [],
      history: historyResult.status === 'fulfilled' ? historyResult.value : [],
      errors: errors.length > 0 ? errors : undefined
    });
  } catch (error) {
    console.error('Department detail error:', error.message);
    res.status(500).json({ error: error.message || 'Failed to fetch department' });
  }
});

// POST create department
router.post('/departments', async (req, res) => {
  try {
    const { name, description, reports_to_title_id, leader_id, assistant_leader_id, secretary_id } =
      req.body;
    if (!name || !name.trim())
      return res.status(400).json({ error: 'Department name is required' });
    await queries.createDepartment(
      name.trim(),
      description || null,
      reports_to_title_id || null,
      leader_id || null,
      assistant_leader_id || null,
      secretary_id || null
    );
    const created = await get('SELECT id FROM departments WHERE name = ?', [name.trim()]);
    res.json({ message: 'Department created', id: created?.id });
  } catch (error) {
    if (error.message && error.message.includes('UNIQUE'))
      return res.status(400).json({ error: 'A department with this name already exists' });
    res.status(500).json({ error: 'Failed to create department' });
  }
});

// PUT update department
router.put('/departments/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const {
      name,
      description,
      reports_to_title_id,
      leader_id,
      assistant_leader_id,
      secretary_id,
      is_active
    } = req.body;
    if (!name || !name.trim())
      return res.status(400).json({ error: 'Department name is required' });
    const existing = await queries.getDepartmentById(id);
    if (!existing) return res.status(404).json({ error: 'Department not found' });
    await queries.updateDepartment(
      id,
      name.trim(),
      description || null,
      reports_to_title_id || null,
      leader_id || null,
      assistant_leader_id || null,
      secretary_id || null,
      is_active !== undefined ? (is_active ? 1 : 0) : 1
    );

    // Track leadership changes in history
    const changes = [];
    if (String(existing.leader_id) !== String(leader_id || ''))
      changes.push({
        role: 'leader',
        old_member_id: existing.leader_id,
        new_member_id: leader_id || null
      });
    if (String(existing.assistant_leader_id) !== String(assistant_leader_id || ''))
      changes.push({
        role: 'assistant_leader',
        old_member_id: existing.assistant_leader_id,
        new_member_id: assistant_leader_id || null
      });
    if (String(existing.secretary_id) !== String(secretary_id || ''))
      changes.push({
        role: 'secretary',
        old_member_id: existing.secretary_id,
        new_member_id: secretary_id || null
      });
    for (const ch of changes) {
      await run(
        'INSERT INTO department_leadership_history (department_id, role, old_member_id, new_member_id, changed_by) VALUES (?, ?, ?, ?, ?)',
        [
          id,
          ch.role,
          ch.old_member_id || null,
          ch.new_member_id || null,
          req.session?.userId || null
        ]
      );
    }

    res.json({ message: 'Department updated' });
  } catch (error) {
    res.status(500).json({ error: 'Failed to update department' });
  }
});

// DELETE department
router.delete('/departments/:id', async (req, res) => {
  try {
    await queries.deleteDepartment(req.params.id);
    res.json({ message: 'Department deleted' });
  } catch (error) {
    res.status(500).json({ error: 'Failed to delete department' });
  }
});

// GET department members
router.get('/departments/:id/members', async (req, res) => {
  try {
    const members = await queries.getDepartmentMembers(req.params.id);
    res.json(members);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch department members' });
  }
});

// POST add member to department
router.post('/departments/:id/members', async (req, res) => {
  try {
    const { member_id } = req.body;
    if (!member_id) return res.status(400).json({ error: 'member_id is required' });
    await queries.addDepartmentMember(req.params.id, member_id);
    res.json({ message: 'Member added to department' });
  } catch (error) {
    if (error.message && error.message.includes('UNIQUE'))
      return res.status(400).json({ error: 'Member already in this department' });
    res.status(500).json({ error: 'Failed to add member to department' });
  }
});

// DELETE member from department
router.delete('/departments/:id/members/:memberId', async (req, res) => {
  try {
    await queries.removeDepartmentMember(req.params.id, req.params.memberId);
    res.json({ message: 'Member removed from department' });
  } catch (error) {
    res.status(500).json({ error: 'Failed to remove member from department' });
  }
});

// GET department leadership history
router.get('/departments/:id/history', async (req, res) => {
  try {
    const history = await queries.getDepartmentHistory(req.params.id);
    res.json(history);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch department history' });
  }
});

module.exports = router;
