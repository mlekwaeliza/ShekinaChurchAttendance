import React, { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { adminAPI, analyticsAPI } from '../../services/api';
import { fdate } from '../../utils/date';
import {
  ArrowLeft,
  Phone,
  Mail,
  Users,
  Calendar,
  TrendingUp,
  Award,
  Clock,
  UserCheck,
  Activity,
  Loader2,
  AlertTriangle,
  Crown,
  ClipboardList,
  Flame,
  CheckCircle2,
  Layers,
  Download
} from 'lucide-react';

import WeeklyAttendanceMatrix from './WeeklyAttendanceMatrix';

const asArray = (v) => (Array.isArray(v) ? v : []);
const R = (v) => Math.round(Number(v) || 0);

const SUBTABS = [
  { key: 'overview', label: 'Overview', icon: UserCheck },
  { key: 'members', label: 'Members', icon: Users },
  { key: 'matrix', label: 'Weekly Matrix', icon: Calendar },
  { key: 'roster', label: 'Roster', icon: ClipboardList },
  { key: 'missed', label: 'Missed Days', icon: AlertTriangle },
  { key: 'analytics', label: 'Analytics', icon: TrendingUp },
  { key: 'performance', label: 'Performance', icon: Award }
];

// ── KPI Box ──────────────────────────────────────────────────────────────
const KpiBox = ({ label, value }) => (
  <div className="rounded-xl bg-system-grouped-background/70 px-3 py-2 dark:bg-white/[0.03]">
    <p className="text-caption-2 font-semibold text-tertiary-label">{label}</p>
    <p className="mt-0.5 text-headline font-semibold tabular-nums text-label">{value}</p>
  </div>
);

// ── Overview Tab ─────────────────────────────────────────────────────────

const InfoRow = ({ label, value }) => (
  <div className="flex items-center justify-between py-1">
    <span className="text-footnote text-tertiary-label">{label}</span>
    <span className="text-footnote font-semibold text-label">{value || '—'}</span>
  </div>
);

const StatBar = ({ label, value, max = 100, suffix = '', color = 'indigo' }) => {
  const colors = { emerald: 'bg-emerald-500', blue: 'bg-blue-500', indigo: 'bg-primary-600' };
  return (
    <div>
      <div className="flex items-center justify-between mb-1">
        <span className="text-footnote font-semibold text-secondary-label">{label}</span>
        <span className="text-footnote font-semibold text-label">
          {value}
          {suffix}
        </span>
      </div>
      <div className="h-2 rounded-full bg-system-fill overflow-hidden">
        <div
          className={`h-full ${colors[color] || colors.indigo} rounded-full transition-[width]`}
          style={{ width: `${(value / max) * 100}%` }}
        />
      </div>
    </div>
  );
};

const MiniStat = ({ icon: Icon, label, value }) => (
  <div className="rounded-xl bg-system-grouped-background/70 dark:bg-white/[0.03] p-2.5">
    <div className="flex items-center gap-2">
      <Icon className="w-4 h-4 text-tertiary-label" />
      <span className="text-caption-2 font-semibold text-tertiary-label">{label}</span>
    </div>
    <p className="text-lg font-semibold text-label mt-1">{value}</p>
  </div>
);

const EmptyState = ({ icon: Icon, message }) => (
  <div className="text-center py-12">
    <Icon className="w-12 h-12 mx-auto mb-3 text-tertiary-label" />
    <p className="text-sm text-tertiary-label">{message}</p>
  </div>
);

const OverviewTab = ({
  leader,
  performance,
  activeMembers,
  attendanceRate,
  submissionRate,
  leadershipScore,
  historyCount
}) => (
  <div className="space-y-4">
    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
      <div className="card p-4">
        <h3 className="text-headline font-semibold text-label mb-3">Leader Information</h3>
        <div className="space-y-2">
          <InfoRow label="Full Name" value={leader.full_name} />
          <InfoRow label="Username" value={leader.username} />
          <InfoRow label="Section" value={leader.section_name} />
          <InfoRow label="Is Head Leader" value={leader.is_head ? 'Yes' : 'No'} />
          <InfoRow label="Is Active" value={leader.is_active ? 'Active' : 'Inactive'} />
          {leader.phone && <InfoRow label="Phone" value={leader.phone} />}
          {leader.email && <InfoRow label="Email" value={leader.email} />}
        </div>
      </div>
      <div className="card p-4">
        <h3 className="text-headline font-semibold text-label mb-3">Performance Summary</h3>
        <div className="space-y-3">
          <StatBar
            label="Attendance Rate"
            value={R(attendanceRate)}
            max={100}
            suffix="%"
            color="emerald"
          />
          <StatBar
            label="Submission Rate"
            value={R(submissionRate)}
            max={100}
            suffix="%"
            color="blue"
          />
          <StatBar
            label="Leadership Score"
            value={R(leadershipScore)}
            max={100}
            suffix="/100"
            color="indigo"
          />
          <div className="grid grid-cols-2 gap-2 pt-2">
            <MiniStat icon={Users} label="Active Members" value={activeMembers} />
            <MiniStat icon={ClipboardList} label="Submissions" value={historyCount} />
          </div>
        </div>
      </div>
    </div>
    {performance?.breakdown && (
      <div className="card p-4">
        <h3 className="text-headline font-semibold text-label mb-3">Score Breakdown</h3>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          {Object.entries(performance.breakdown).map(([key, val]) => (
            <div
              key={key}
              className="rounded-xl bg-system-grouped-background/70 dark:bg-white/[0.03] p-3"
            >
              <p className="text-caption-2 font-semibold  text-tertiary-label">
                {key.replace(/_/g, ' ')}
              </p>
              <p className="text-lg font-semibold text-label mt-1">{R(val.score || val)}</p>
              {val.max && <p className="text-caption-2 text-tertiary-label">/ {val.max}</p>}
            </div>
          ))}
        </div>
      </div>
    )}
  </div>
);

// ── Members Tab ──────────────────────────────────────────────────────────
const MembersTab = ({ roster }) => {
  const members = asArray(roster);
  if (members.length === 0) {
    return <EmptyState icon={Users} message="No members assigned to this leader." />;
  }
  return (
    <div className="card overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full text-footnote">
          <thead>
            <tr className="border-b border-separator/60 dark:border-white/[0.08] bg-system-grouped-background/70 dark:bg-white/[0.03]">
              <th className="text-left py-2.5 px-3 font-semibold text-secondary-label">#</th>
              <th className="text-left py-2.5 px-3 font-semibold text-secondary-label">Member</th>
              <th className="text-left py-2.5 px-3 font-semibold text-secondary-label">Phone</th>
              <th className="text-left py-2.5 px-3 font-semibold text-secondary-label">Status</th>
              <th className="text-right py-2.5 px-3 font-semibold text-secondary-label">
                Hall of Fame
              </th>
            </tr>
          </thead>
          <tbody>
            {members.map((m, i) => (
              <tr
                key={m.id}
                className="border-b border-separator/40 dark:border-white/[0.05] hover:bg-system-grouped-background/60 dark:hover:bg-white/[0.03]"
              >
                <td className="py-2.5 px-3 text-tertiary-label font-medium">{i + 1}</td>
                <td className="py-2.5 px-3 font-semibold text-label">{m.full_name}</td>
                <td className="py-2.5 px-3 text-secondary-label">{m.phone || '—'}</td>
                <td className="py-2.5 px-3">
                  <span className={m.is_active ? 'badge-success' : 'badge-neutral'}>
                    {m.is_active ? 'Active' : 'Inactive'}
                  </span>
                </td>
                <td className="py-2.5 px-3 text-right font-semibold tabular-nums text-amber-700 dark:text-system-orange">
                  {R(m.hall_of_fame_points || 0)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};

// ── Roster Tab ───────────────────────────────────────────────────────────
const RosterTab = ({ roster, trends }) => {
  const members = asArray(roster).filter((m) => m.is_active);
  const trendData = asArray(trends);
  const memberAttendance = {};
  trendData.forEach((t) => {
    const date =
      t.date instanceof Date ? t.date.toISOString().slice(0, 10) : String(t.date).slice(0, 10);
    if (!memberAttendance[date]) memberAttendance[date] = { present: 0, absent: 0, excused: 0 };
    memberAttendance[date].present += Number(t.present_count) || 0;
    memberAttendance[date].absent += Number(t.absent_count) || 0;
    memberAttendance[date].excused += Number(t.excused_count) || 0;
  });
  const dates = Object.keys(memberAttendance).sort().slice(-12);

  return (
    <div className="space-y-4">
      <div className="card p-4">
        <h3 className="text-headline font-semibold text-label mb-3">
          Active Roster ({members.length} members)
        </h3>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2">
          {members.map((m, i) => (
            <div
              key={m.id}
              className="rounded-xl bg-system-grouped-background/70 dark:bg-white/[0.03] p-3 flex items-center gap-3"
            >
              <div className="w-8 h-8 rounded-lg bg-primary-500/15 text-primary-700 flex items-center justify-center text-footnote font-semibold">
                {i + 1}
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-footnote font-semibold text-label truncate">{m.full_name}</p>
                <p className="text-caption-2 text-tertiary-label">{m.phone || 'No phone'}</p>
              </div>
              <span className="text-caption-2 font-semibold text-amber-600">
                {R(m.hall_of_fame_points || 0)} pts
              </span>
            </div>
          ))}
        </div>
      </div>
      <div className="card p-4">
        <h3 className="text-headline font-semibold text-label mb-3">Recent Attendance Summary</h3>
        {dates.length === 0 ? (
          <p className="text-footnote text-tertiary-label text-center py-6">
            No attendance data available.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-footnote">
              <thead>
                <tr className="border-b border-separator/60 dark:border-white/[0.08]">
                  <th className="text-left py-2 px-3 font-semibold text-secondary-label">Date</th>
                  <th className="text-right py-2 px-3 font-semibold text-emerald-600">Present</th>
                  <th className="text-right py-2 px-3 font-semibold text-rose-600">Absent</th>
                  <th className="text-right py-2 px-3 font-semibold text-amber-600">Excused</th>
                  <th className="text-right py-2 px-3 font-semibold text-secondary-label">Rate</th>
                </tr>
              </thead>
              <tbody>
                {dates.map((d) => {
                  const a = memberAttendance[d];
                  const total = a.present + a.absent + a.excused;
                  const rate = total > 0 ? Math.round((a.present / total) * 100) : 0;
                  return (
                    <tr key={d} className="border-b border-separator/40 dark:border-white/[0.05]">
                      <td className="py-2 px-3 font-medium text-secondary-label">{fdate(d)}</td>
                      <td className="py-2 px-3 text-right font-semibold text-emerald-600">
                        {a.present}
                      </td>
                      <td className="py-2 px-3 text-right font-semibold text-rose-600">
                        {a.absent}
                      </td>
                      <td className="py-2 px-3 text-right font-semibold text-amber-600">
                        {a.excused}
                      </td>
                      <td className="py-2 px-3 text-right font-semibold">{rate}%</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};

// ── Analytics Tab ────────────────────────────────────────────────────────
const AnalyticsTab = ({ trends, history }) => {
  const trendData = asArray(trends);
  const historyData = asArray(history);

  return (
    <div className="space-y-4">
      <div className="card p-4">
        <h3 className="text-headline font-semibold text-label mb-3 flex items-center gap-2">
          <Activity className="w-4 h-4 text-primary-600" /> Attendance Trends (90 Days)
        </h3>
        {trendData.length === 0 ? (
          <p className="text-footnote text-tertiary-label text-center py-6">
            No trend data available.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-footnote">
              <thead>
                <tr className="border-b border-separator/60 dark:border-white/[0.08]">
                  <th className="text-left py-2 px-3 font-semibold text-secondary-label">Date</th>
                  <th className="text-right py-2 px-3 font-semibold text-emerald-600">Present</th>
                  <th className="text-right py-2 px-3 font-semibold text-rose-600">Absent</th>
                  <th className="text-right py-2 px-3 font-semibold text-amber-600">Excused</th>
                  <th className="text-right py-2 px-3 font-semibold text-secondary-label">Rate</th>
                </tr>
              </thead>
              <tbody>
                {trendData.slice(-20).map((t, i) => {
                  const date =
                    t.date instanceof Date
                      ? t.date.toISOString().slice(0, 10)
                      : String(t.date).slice(0, 10);
                  const present = Number(t.present_count) || 0;
                  const absent = Number(t.absent_count) || 0;
                  const excused = Number(t.excused_count) || 0;
                  const total = present + absent + excused;
                  const rate = total > 0 ? Math.round((present / total) * 100) : 0;
                  return (
                    <tr key={i} className="border-b border-separator/40 dark:border-white/[0.05]">
                      <td className="py-2 px-3 font-medium text-secondary-label">{fdate(date)}</td>
                      <td className="py-2 px-3 text-right font-semibold text-emerald-600">
                        {present}
                      </td>
                      <td className="py-2 px-3 text-right font-semibold text-rose-600">{absent}</td>
                      <td className="py-2 px-3 text-right font-semibold text-amber-600">
                        {excused}
                      </td>
                      <td className="py-2 px-3 text-right font-semibold">{rate}%</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <div className="card p-4">
        <h3 className="text-headline font-semibold text-label mb-3 flex items-center gap-2">
          <Clock className="w-4 h-4 text-primary-600" /> Submission History
        </h3>
        {historyData.length === 0 ? (
          <p className="text-footnote text-tertiary-label text-center py-6">No submissions yet.</p>
        ) : (
          <div className="space-y-2">
            {historyData.slice(0, 15).map((h, i) => {
              const date =
                h.date instanceof Date
                  ? h.date.toISOString().slice(0, 10)
                  : String(h.date).slice(0, 10);
              return (
                <div
                  key={i}
                  className="flex items-center justify-between rounded-xl border border-separator/50 dark:border-white/[0.06] p-2.5"
                >
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-emerald-500" />
                    <span className="text-footnote font-semibold text-secondary-label">
                      {fdate(date)}
                    </span>
                  </div>
                  <span className="text-caption-2 text-tertiary-label">
                    {R(h.records_count) || 0} records
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};

const MissedSubmissionsTab = ({ missedSubmissions }) => {
  const missed = asArray(missedSubmissions);

  return (
    <div className="card p-4">
      <div className="flex items-start justify-between gap-3 mb-3">
        <div>
          <h3 className="text-headline font-semibold text-label">Missed Attendance Submissions</h3>
          <p className="text-footnote text-tertiary-label mt-1">
            Sunday Main Service dates in church service history from the last 90 days that this
            leader has not submitted.
          </p>
        </div>
        <span className="rounded-full bg-rose-100 px-2.5 py-1 text-footnote font-semibold text-rose-700 dark:bg-rose-900/30 dark:text-rose-300">
          {missed.length} missed
        </span>
      </div>
      {missed.length === 0 ? (
        <p className="text-footnote text-tertiary-label text-center py-8">
          No missed submission days found in the last 90 days.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-footnote">
            <thead>
              <tr className="border-b border-separator/60 dark:border-white/[0.08]">
                <th className="text-left py-2 px-3 font-semibold text-secondary-label">Date</th>
                <th className="text-left py-2 px-3 font-semibold text-secondary-label">Service</th>
                <th className="text-left py-2 px-3 font-semibold text-secondary-label">Status</th>
              </tr>
            </thead>
            <tbody>
              {missed.map((entry, index) => {
                const date =
                  entry.date instanceof Date
                    ? entry.date.toISOString().slice(0, 10)
                    : String(entry.date).slice(0, 10);
                return (
                  <tr
                    key={`${date}-${entry.service_id || 'service'}-${index}`}
                    className="border-b border-separator/40 dark:border-white/[0.05]"
                  >
                    <td className="py-2.5 px-3 font-semibold text-secondary-label">
                      {fdate(date)}
                    </td>
                    <td className="py-2.5 px-3 text-secondary-label">
                      {entry.service_name || 'Service'}
                    </td>
                    <td className="py-2.5 px-3">
                      <span className="rounded-full bg-amber-100 px-2 py-0.5 text-caption-2 font-semibold text-amber-700 dark:bg-amber-900/30 dark:text-amber-300">
                        Pending submission
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};

// ── Performance Tab ──────────────────────────────────────────────────────
const PerformanceTab = ({ performance, ranking }) => {
  if (!performance && !ranking) {
    return <EmptyState icon={Award} message="No performance data available yet." />;
  }

  const score =
    performance?.entity?.overallScore ??
    performance?.overallScore ??
    performance?.score ??
    ranking?.leadership_score ??
    0;
  const breakdown = performance?.breakdown || [];
  const achievements = performance?.achievements || performance?.entity?.badges || [];

  const breakdownItems = Array.isArray(breakdown)
    ? breakdown.map((item) => ({
        key: item.key,
        label: item.label || (item.key ? item.key.replace(/_/g, ' ') : ''),
        score: item.score ?? item.points ?? 0,
        max: item.max || 100
      }))
    : Object.entries(breakdown).map(([k, v]) => ({
        key: k,
        label: k.replace(/_/g, ' '),
        score: typeof v === 'object' ? (v.score ?? 0) : Number(v) || 0,
        max: typeof v === 'object' ? v.max : 100
      }));

  return (
    <div className="space-y-4">
      {performance && (
        <>
          <div className="card p-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-caption-2 font-semibold  text-primary-400">
                  Overall Leadership Score
                </p>
                <p className="text-3xl font-semibold text-label mt-1">
                  {R(score)}
                  <span className="text-base text-tertiary-label">/100</span>
                </p>
              </div>
              <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-system-fill">
                <Award className="w-8 h-8 text-primary-600" />
              </div>
            </div>
          </div>
          {breakdownItems.length > 0 && (
            <div className="card p-4">
              <h3 className="text-headline font-semibold text-label mb-3">Score Breakdown</h3>
              <div className="space-y-3">
                {breakdownItems.map((item, idx) => {
                  const itemScore = R(item.score || 0);
                  const max = item.max || 100;
                  return (
                    <div key={item.key || idx}>
                      <div className="flex items-center justify-between mb-1">
                        <span className="text-footnote font-semibold text-secondary-label capitalize">
                          {item.label}
                        </span>
                        <span className="text-footnote font-semibold text-label">
                          {itemScore}
                          {max ? `/${max}` : ''}
                        </span>
                      </div>
                      <div className="h-2 rounded-full bg-system-fill overflow-hidden">
                        <div
                          className="h-full bg-primary-500 rounded-full"
                          style={{
                            width: `${max ? Math.min(100, (itemScore / max) * 100) : itemScore}%`
                          }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
          {asArray(achievements).length > 0 && (
            <div className="card p-4">
              <h3 className="text-headline font-semibold text-label mb-3 flex items-center gap-2">
                <Flame className="w-4 h-4 text-amber-500" /> Achievements
              </h3>
              <div className="flex flex-wrap gap-2">
                {asArray(achievements).map((a, i) => (
                  <span
                    key={i}
                    className="inline-flex items-center gap-1 text-footnote font-semibold px-3 py-1.5 rounded-xl bg-amber-50 text-amber-700 border border-amber-200 dark:bg-amber-900/30 dark:text-amber-300 dark:border-amber-800"
                  >
                    <Award className="w-3 h-3" />
                    {a.name || a.key || a}
                  </span>
                ))}
              </div>
            </div>
          )}
        </>
      )}
      {ranking && (
        <div className="card p-4">
          <h3 className="text-headline font-semibold text-label mb-3">Ranking Details</h3>
          <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
            <InfoRow label="Rank" value={`#${ranking.rank || '—'}`} />
            <InfoRow
              label="Attendance Rate"
              value={`${R(ranking.attendance_rate || ranking.attendanceRate)}%`}
            />
            <InfoRow
              label="Submission Rate"
              value={`${R(ranking.submissionRate || ranking.leader_submission_rate)}%`}
            />
            <InfoRow
              label="Active Members"
              value={ranking.members || ranking.assigned_members || 0}
            />
            <InfoRow label="Retention Rate" value={`${R(ranking.retention_rate)}%`} />
            <InfoRow label="Status" value={ranking.status?.label || '—'} />
          </div>
        </div>
      )}
    </div>
  );
};

// ── Helpers ──────────────────────────────────────────────────────────────

const LeaderProfile = ({ leaderId, onBack }) => {
  const navigate = useNavigate();
  const [tab, setTab] = useState('overview');
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState(null);
  const [performance, setPerformance] = useState(null);
  const [leaderRankings, setLeaderRankings] = useState([]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [dashRes, rankingsRes] = await Promise.all([
        adminAPI.getLeaderDashboard(leaderId),
        analyticsAPI.getLeaderRankings(90).catch(() => ({ data: [] }))
      ]);
      setData(dashRes.data);
      setLeaderRankings(asArray(rankingsRes.data));
      try {
        const perfRes = await adminAPI.getPerformanceProfile('leader', leaderId, 'month');
        setPerformance(perfRes.data);
      } catch (e) {
        /* performance may not exist yet */
      }
    } catch (e) {
      console.error('Leader profile load failed:', e);
    } finally {
      setLoading(false);
    }
  }, [leaderId]);

  useEffect(() => {
    load();
  }, [load]);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="w-8 h-8 animate-spin text-primary-600" />
      </div>
    );
  }

  if (!data || !data.leader) {
    return (
      <div className="text-center py-20">
        <AlertTriangle className="w-12 h-12 mx-auto mb-3 text-amber-400" />
        <p className="text-sm font-semibold text-secondary-label">Leader not found</p>
        <button
          onClick={onBack}
          className="mt-4 text-footnote font-semibold text-primary-700 hover:text-primary-700"
        >
          Back to Leaders
        </button>
      </div>
    );
  }

  const { leader, roster, trends, history, missedSubmissions } = data;
  const ranking = leaderRankings.find(
    (l) => Number(l.id) === Number(leaderId) || Number(l.leader_id) === Number(leaderId)
  );
  const rank = ranking ? leaderRankings.indexOf(ranking) + 1 : null;
  const totalTrendRecords = asArray(trends).reduce(
    (sum, t) =>
      sum +
      (Number(t.present_count || 0) + Number(t.absent_count || 0) + Number(t.excused_count || 0)),
    0
  );
  const totalTrendPresent = asArray(trends).reduce(
    (sum, t) => sum + Number(t.present_count || 0),
    0
  );
  const calculatedAttendanceRate =
    totalTrendRecords > 0 ? Math.round((totalTrendPresent / totalTrendRecords) * 100) : 0;
  const attendanceRate =
    ranking?.attendance_rate ?? ranking?.attendanceRate ?? calculatedAttendanceRate;
  const submissionRate =
    ranking?.submissionRate ??
    ranking?.leader_submission_rate ??
    (asArray(history).length > 0
      ? Math.min(100, Math.round((asArray(history).length / 12) * 100))
      : 0);
  const leadershipScore =
    performance?.score ||
    ranking?.leadership_score ||
    ranking?.efficiency_score ||
    ranking?.performance_score ||
    Math.round(attendanceRate * 0.6 + submissionRate * 0.4);
  const activeMembers = asArray(roster).filter(
    (m) => m.is_active === 1 || m.is_active === true
  ).length;

  const exportLeaderPDF = async () => {
    const [{ default: jsPDF }, autoTableMod] = await Promise.all([
      import('jspdf'),
      import('jspdf-autotable')
    ]);

    let matrixData = [];
    let weeksList = [];
    try {
      const matrixRes = await analyticsAPI.getMemberWeeklyMatrix({ leaderId, weeks: 12 });
      matrixData = asArray(matrixRes.data?.matrix);
      weeksList = asArray(matrixRes.data?.weeks);
    } catch (_) {
      /* matrix may not load */
    }

    const doc = new jsPDF({ orientation: weeksList.length > 8 ? 'landscape' : 'portrait' });
    const pw = doc.internal.pageSize.getWidth();
    const m = 15;
    let y = 20;

    const leaderName = leader.full_name || 'Leader Report';
    const today = new Date().toLocaleDateString();

    const addSectionHeader = (title) => {
      if (y > 250) {
        doc.addPage();
        y = 20;
      }
      doc.setFontSize(13);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(99, 102, 241);
      doc.text(title, m, y);
      y += 2;
      doc.setDrawColor(99, 102, 241);
      doc.setLineWidth(0.5);
      doc.line(m, y, pw - m, y);
      y += 6;
      doc.setTextColor(51, 51, 51);
    };

    const tableDefaults = {
      margin: { left: m, right: m },
      styles: { fontSize: 8, cellPadding: 2.5 },
      headStyles: { fillColor: [99, 102, 241], textColor: 255, fontStyle: 'bold' },
      alternateRowStyles: { fillColor: [248, 250, 252] }
    };

    doc.setFillColor(99, 102, 241);
    doc.rect(0, 0, pw, 38, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFontSize(18);
    doc.setFont('helvetica', 'bold');
    doc.text(leaderName, m, 18);
    doc.setFontSize(10);
    doc.setFont('helvetica', 'normal');
    doc.text(`Shekina Church · ${today} · ${leader.section_name || ''}`, m, 28);
    doc.setFontSize(9);
    doc.text(
      `Attendance: ${R(attendanceRate)}% · Score: ${R(leadershipScore)}/100 · Rank: ${rank ? '#' + rank : 'N/A'}`,
      m,
      34
    );
    y = 48;

    addSectionHeader('Leader Information');
    autoTableMod.default(doc, {
      startY: y,
      head: [['Field', 'Value']],
      body: [
        ['Full Name', leader.full_name || 'N/A'],
        ['Username', leader.username || 'N/A'],
        ['Section', leader.section_name || 'N/A'],
        ['Head Leader', leader.is_head ? 'Yes' : 'No'],
        ['Status', leader.is_active ? 'Active' : 'Inactive'],
        ['Phone', leader.phone || 'N/A'],
        ['Email', leader.email || 'N/A']
      ],
      ...tableDefaults
    });
    y = doc.lastAutoTable.finalY + 12;

    addSectionHeader('Performance Summary');
    autoTableMod.default(doc, {
      startY: y,
      head: [['Metric', 'Value']],
      body: [
        ['Attendance Rate', `${R(attendanceRate)}%`],
        ['Submission Rate', `${R(submissionRate)}%`],
        ['Leadership Score', `${R(leadershipScore)}/100`],
        ['Active Members', String(activeMembers)],
        ['Submissions (90d)', String(asArray(history).length)],
        ['Rank', rank ? `#${rank}` : 'N/A']
      ],
      ...tableDefaults
    });
    y = doc.lastAutoTable.finalY + 12;

    const breakdownItems = performance?.breakdown
      ? Array.isArray(performance.breakdown)
        ? performance.breakdown.map((item) => ({
            label: item.label || item.key?.replace(/_/g, ' '),
            score: item.score ?? item.points ?? 0,
            max: item.max || 100
          }))
        : Object.entries(performance.breakdown).map(([k, v]) => ({
            label: k.replace(/_/g, ' '),
            score: typeof v === 'object' ? (v.score ?? 0) : Number(v) || 0,
            max: typeof v === 'object' ? v.max : 100
          }))
      : [];

    if (breakdownItems.length > 0) {
      addSectionHeader('Score Breakdown');
      autoTableMod.default(doc, {
        startY: y,
        head: [['Category', 'Score', 'Max']],
        body: breakdownItems.map((item) => [item.label, String(R(item.score)), String(item.max)]),
        ...tableDefaults
      });
      y = doc.lastAutoTable.finalY + 12;
    }

    const achievements = performance?.achievements || performance?.entity?.badges || [];
    if (asArray(achievements).length > 0) {
      addSectionHeader('Achievements');
      autoTableMod.default(doc, {
        startY: y,
        head: [['Badge']],
        body: asArray(achievements).map((a) => [a.name || a.key || String(a)]),
        ...tableDefaults
      });
      y = doc.lastAutoTable.finalY + 12;
    }

    if (asArray(roster).length > 0) {
      addSectionHeader('Members');
      autoTableMod.default(doc, {
        startY: y,
        head: [['#', 'Name', 'Phone', 'Status', 'Points']],
        body: asArray(roster).map((mb, i) => [
          String(i + 1),
          mb.full_name || 'N/A',
          mb.phone || 'N/A',
          mb.is_active ? 'Active' : 'Inactive',
          String(R(mb.hall_of_fame_points || 0))
        ]),
        ...tableDefaults
      });
      y = doc.lastAutoTable.finalY + 12;
    }

    if (asArray(trends).length > 0) {
      addSectionHeader('Attendance Trends (90 Days)');
      const trendsSorted = [...asArray(trends)].reverse();
      autoTableMod.default(doc, {
        startY: y,
        head: [['Date', 'Present', 'Absent', 'Excused', 'Total', 'Rate']],
        body: trendsSorted.map((t) => {
          const tot = R(t.present_count) + R(t.absent_count) + R(t.excused_count);
          const pct = tot > 0 ? Math.round((R(t.present_count) / tot) * 100) : 0;
          const date =
            t.date instanceof Date
              ? t.date.toISOString().slice(0, 10)
              : String(t.date).slice(0, 10);
          return [
            fdate(date),
            String(R(t.present_count)),
            String(R(t.absent_count)),
            String(R(t.excused_count)),
            String(tot),
            `${pct}%`
          ];
        }),
        ...tableDefaults,
        styles: { fontSize: 8, cellPadding: 2 }
      });
      y = doc.lastAutoTable.finalY + 12;
    }

    if (asArray(history).length > 0) {
      addSectionHeader('Submission History');
      autoTableMod.default(doc, {
        startY: y,
        head: [['Date', 'Records']],
        body: asArray(history).map((h) => {
          const date =
            h.date instanceof Date
              ? h.date.toISOString().slice(0, 10)
              : String(h.date).slice(0, 10);
          return [fdate(date), String(R(h.records_count) || 0)];
        }),
        ...tableDefaults
      });
      y = doc.lastAutoTable.finalY + 12;
    }

    addSectionHeader('Missed Attendance Submissions (90 Days)');
    autoTableMod.default(doc, {
      startY: y,
      head: [['Date', 'Service', 'Status']],
      body:
        asArray(missedSubmissions).length > 0
          ? asArray(missedSubmissions).map((entry) => {
              const date =
                entry.date instanceof Date
                  ? entry.date.toISOString().slice(0, 10)
                  : String(entry.date).slice(0, 10);
              return [fdate(date), entry.service_name || 'Service', 'Not submitted'];
            })
          : [['—', '—', 'No missed days found']],
      ...tableDefaults
    });
    y = doc.lastAutoTable.finalY + 12;

    const STATUS_SHORT = { present: 'P', absent: 'A', excused: 'E' };
    if (matrixData.length > 0 && weeksList.length > 0) {
      addSectionHeader('Weekly Attendance Matrix (12 Weeks)');
      const weekHeaders = weeksList.map((w) => {
        const [, wk] = String(w).split('-W').map(Number);
        return wk ? `W${wk}` : w;
      });
      const nameW = 30;
      const weekW = Math.floor((pw - m * 2 - nameW) / weeksList.length);
      const rowH = 5.5;
      const headerH = 6;
      const headerY = y;

      doc.setFillColor(99, 102, 241);
      doc.rect(m, headerY, pw - m * 2, headerH, 'F');
      doc.setFontSize(5.5);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(255, 255, 255);
      doc.text('Member', m + 1, headerY + 4.2);
      weekHeaders.forEach((wh, i) => {
        doc.text(wh, m + nameW + i * weekW + weekW / 2, headerY + 4.2, { align: 'center' });
      });
      y = headerY + headerH + 1;

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(5.5);
      matrixData.forEach((row, ri) => {
        if (y + rowH > doc.internal.pageSize.getHeight() - 15) {
          doc.addPage();
          y = 20;
          doc.setFillColor(99, 102, 241);
          doc.rect(m, y, pw - m * 2, headerH, 'F');
          doc.setFont('helvetica', 'bold');
          doc.setTextColor(255, 255, 255);
          doc.setFontSize(5.5);
          doc.text('Member', m + 1, y + 4.2);
          weekHeaders.forEach((wh, i) => {
            doc.text(wh, m + nameW + i * weekW + weekW / 2, y + 4.2, { align: 'center' });
          });
          y += headerH + 1;
          doc.setFont('helvetica', 'normal');
        }
        if (ri % 2 === 0) {
          doc.setFillColor(248, 250, 252);
          doc.rect(m, y, pw - m * 2, rowH, 'F');
        }
        doc.setTextColor(51, 51, 51);
        doc.setFontSize(5.5);
        const name =
          (row.full_name || 'N/A').length > 20
            ? (row.full_name || 'N/A').slice(0, 18) + '..'
            : row.full_name || 'N/A';
        doc.text(name, m + 1, y + 4);
        const weekly = asArray(row.weekly);
        weeksList.forEach((_, i) => {
          const status = STATUS_SHORT[weekly[i]] || '·';
          if (status === 'P') doc.setTextColor(16, 185, 129);
          else if (status === 'A') doc.setTextColor(239, 68, 68);
          else if (status === 'E') doc.setTextColor(245, 158, 11);
          else doc.setTextColor(148, 163, 184);
          doc.setFont('helvetica', 'bold');
          doc.text(status, m + nameW + i * weekW + weekW / 2, y + 4, { align: 'center' });
        });
        doc.setFont('helvetica', 'normal');
        y += rowH;
      });
      y += 8;
    }

    if (ranking) {
      addSectionHeader('Ranking Details');
      autoTableMod.default(doc, {
        startY: y,
        head: [['Metric', 'Value']],
        body: [
          ['Rank', ranking.rank ? `#${ranking.rank}` : 'N/A'],
          ['Attendance Rate', `${R(ranking.attendance_rate || ranking.attendanceRate)}%`],
          ['Submission Rate', `${R(ranking.submissionRate || ranking.leader_submission_rate)}%`],
          ['Active Members', String(ranking.members || ranking.assigned_members || 0)],
          ['Retention Rate', `${R(ranking.retention_rate)}%`],
          ['Status', ranking.status?.label || '—']
        ],
        ...tableDefaults
      });
    }

    const pc = doc.internal.getNumberOfPages();
    for (let i = 1; i <= pc; i++) {
      doc.setPage(i);
      doc.setFontSize(8);
      doc.setTextColor(148, 163, 184);
      doc.text(
        `Page ${i} of ${pc} · ${leaderName} · Shekina Church Management System`,
        m,
        doc.internal.pageSize.getHeight() - 10
      );
    }

    doc.save(
      `${leaderName.replace(/\s+/g, '_')}_report_${new Date().toISOString().split('T')[0]}.pdf`
    );
  };

  return (
    <div className="space-y-4">
      {/* Back button */}
      <button
        onClick={onBack}
        className="inline-flex items-center gap-1.5 text-footnote font-medium text-secondary-label transition-colors hover:text-label"
      >
        <ArrowLeft className="w-3.5 h-3.5" /> Back to Leaders
      </button>

      {/* Header */}
      <div className="card p-5 sm:p-6">
        <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-start">
          <div className="flex items-start gap-4">
            <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-primary-500/[0.12] text-primary-700 dark:text-primary-300">
              <Crown className="w-7 h-7" />
            </div>
            <div className="min-w-0">
              <h1 className="truncate text-title-1 font-semibold text-label">{leader.full_name}</h1>
              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-footnote text-secondary-label">
                <button
                  type="button"
                  onClick={() =>
                    leader.section_id && navigate(`/admin/sections?profile=${leader.section_id}`)
                  }
                  className="inline-flex items-center gap-1 rounded-full bg-primary-500/[0.08] px-2.5 py-0.5 font-medium text-primary-700 transition-colors hover:bg-primary-500/[0.14] dark:text-primary-300"
                  title="View Section Profile"
                >
                  <Layers className="w-3.5 h-3.5" /> {leader.section_name}
                </button>
                {leader.phone && (
                  <span className="inline-flex items-center gap-1">
                    <Phone className="w-3.5 h-3.5" /> {leader.phone}
                  </span>
                )}
                {leader.email && (
                  <span className="inline-flex items-center gap-1 truncate">
                    <Mail className="w-3.5 h-3.5" /> {leader.email}
                  </span>
                )}
              </div>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-3">
            <button onClick={exportLeaderPDF} className="btn-secondary btn-sm gap-1.5">
              <Download className="w-3.5 h-3.5" /> PDF
            </button>
            {rank && (
              <div className="text-right">
                <p className="text-caption-2 font-semibold text-tertiary-label">Rank</p>
                <p className="text-title-2 font-semibold tabular-nums text-label">#{rank}</p>
              </div>
            )}
          </div>
        </div>
        {/* Quick KPIs */}
        <div className="mt-5 grid grid-cols-2 gap-3 border-t border-separator/60 pt-4 dark:border-white/[0.08] md:grid-cols-5">
          <KpiBox label="Active Members" value={activeMembers} />
          <KpiBox label="Attendance Rate" value={`${R(attendanceRate)}%`} />
          <KpiBox label="Submission Rate" value={`${R(submissionRate)}%`} />
          <KpiBox label="Leadership Score" value={`${R(leadershipScore)}/100`} />
          <KpiBox label="Submission Count" value={asArray(history).length} />
        </div>
      </div>

      {/* Subtabs */}
      <div className="tab-pills max-w-full overflow-x-auto">
        {SUBTABS.map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={`tab-pill whitespace-nowrap ${tab === t.key ? 'active' : ''}`}
          >
            <t.icon className="w-3.5 h-3.5" />
            {t.label}
          </button>
        ))}
      </div>

      {/* Tab Content */}
      {tab === 'overview' && (
        <OverviewTab
          leader={leader}
          roster={roster}
          ranking={ranking}
          performance={performance}
          activeMembers={activeMembers}
          attendanceRate={attendanceRate}
          submissionRate={submissionRate}
          leadershipScore={leadershipScore}
          historyCount={asArray(history).length}
        />
      )}
      {tab === 'members' && <MembersTab roster={roster} />}
      {tab === 'matrix' && (
        <WeeklyAttendanceMatrix
          leaderId={leaderId}
          title={`Weekly Attendance Matrix - ${leader.full_name}`}
        />
      )}
      {tab === 'roster' && <RosterTab roster={roster} trends={trends} />}
      {tab === 'missed' && <MissedSubmissionsTab missedSubmissions={missedSubmissions} />}
      {tab === 'analytics' && <AnalyticsTab trends={trends} history={history} />}
      {tab === 'performance' && <PerformanceTab performance={performance} ranking={ranking} />}
    </div>
  );
};
export default LeaderProfile;
