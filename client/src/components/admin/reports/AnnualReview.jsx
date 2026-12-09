import React from 'react';
import {
  ArrowDownRight,
  ArrowUpRight,
  Minus,
  ClipboardCheck,
  Clock3,
  UserMinus,
  UserPlus,
  Users
} from 'lucide-react';
import Badge from '../../ui/Badge';

const tileTone = {
  neutral: 'text-label',
  green: 'text-emerald-700 dark:text-emerald-300',
  red: 'text-rose-700 dark:text-rose-300',
  blue: 'text-blue-700 dark:text-blue-300',
  amber: 'text-amber-700 dark:text-amber-300',
  violet: 'text-violet-700 dark:text-violet-300'
};

const trendMeta = {
  increasing: {
    label: 'Increasing',
    icon: ArrowUpRight,
    className: 'text-emerald-700 dark:text-emerald-300',
    badge: 'success'
  },
  declining: {
    label: 'Declining',
    icon: ArrowDownRight,
    className: 'text-rose-700 dark:text-rose-300',
    badge: 'danger'
  },
  steady: {
    label: 'Holding steady',
    icon: Minus,
    className: 'text-amber-700 dark:text-amber-300',
    badge: 'warning'
  },
  insufficient: {
    label: 'Not enough data',
    icon: Minus,
    className: 'text-secondary-label',
    badge: 'neutral'
  }
};

const count = (value) => Number(value || 0).toLocaleString();
const oneDecimal = (value) => Number(value || 0).toFixed(1);

const formatDay = (value) => {
  if (!value) return '—';
  const parsed = new Date(`${value}T12:00:00`);
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric'
  });
};

function SummaryTile({ icon: Icon, label, value, note, tone = 'neutral' }) {
  return (
    <div className="product-surface p-4">
      <div className="flex items-center gap-2">
        {Icon ? <Icon className="h-4 w-4 text-tertiary-label" aria-hidden="true" /> : null}
        <p className="text-footnote text-secondary-label">{label}</p>
      </div>
      <p className={`mt-1.5 text-title-1 font-semibold tabular-nums ${tileTone[tone]}`}>{value}</p>
      {note ? <p className="mt-1 text-caption-1 text-tertiary-label">{note}</p> : null}
    </div>
  );
}

function EmptyNote({ children }) {
  return (
    <p className="rounded-lg bg-system-fill/60 px-3 py-3 text-footnote text-secondary-label">
      {children}
    </p>
  );
}

export default function AnnualReview({ data }) {
  if (!data) return null;

  const members = data.members || {};
  const attendance = data.attendance || {};
  const leaders = data.leaders || {};
  const expectedLeaders = Number(leaders.expected_leaders ?? leaders.active) || 0;
  const trend = attendance.trend || {};
  const monthly = data.monthly || [];
  const leaderBreakdown = data.leaderBreakdown || [];
  const leadersWithExpected = leaderBreakdown.filter((leader) => Number(leader.expected) > 0);
  const sections = data.sections || [];
  const deletedMembers = data.deletedMembers || [];

  const meta = trendMeta[trend.direction] || trendMeta.insufficient;
  const TrendIcon = meta.icon;
  const maxMonthlyRate = Math.max(1, ...monthly.map((month) => Number(month.rate) || 0));
  const monthlyTotals = monthly.reduce(
    (acc, month) => ({
      new_members: acc.new_members + (Number(month.new_members) || 0),
      deleted_members: acc.deleted_members + (Number(month.deleted_members) || 0),
      services: acc.services + (Number(month.services) || 0),
      present: acc.present + (Number(month.present) || 0),
      total: acc.total + (Number(month.total) || 0)
    }),
    { new_members: 0, deleted_members: 0, services: 0, present: 0, total: 0 }
  );
  const yearRate = monthlyTotals.total
    ? ((monthlyTotals.present / monthlyTotals.total) * 100).toFixed(1)
    : '0.0';
  const changeLabel =
    trend.change === null || trend.change === undefined
      ? null
      : `${trend.change > 0 ? '+' : ''}${oneDecimal(trend.change)} pts`;

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <SummaryTile
          icon={Users}
          label="Members on roll"
          value={count(members.on_roll_year_end)}
          note={`${count(members.active)} active now`}
          tone="blue"
        />
        <SummaryTile
          icon={UserPlus}
          label="New members"
          value={count(members.new_members)}
          note={`Joined in ${data.year}`}
          tone="green"
        />
        <SummaryTile
          icon={UserMinus}
          label="Removed from roll"
          value={count(members.deleted_members)}
          note={
            members.archived_members
              ? `${count(members.archived_members)} archived`
              : `Deleted in ${data.year}`
          }
          tone="red"
        />
        <SummaryTile
          icon={ClipboardCheck}
          label="Net growth"
          value={`${members.net_growth > 0 ? '+' : ''}${count(members.net_growth)}`}
          note={`${count(members.in_trash)} in trash now`}
          tone={members.net_growth < 0 ? 'red' : 'green'}
        />
      </div>

      <section className="product-surface p-5">
        <div className="flex flex-col gap-5 lg:flex-row lg:items-start lg:justify-between">
          <div>
            <p className="section-eyebrow">Attendance trend</p>
            <div className="mt-2 flex flex-wrap items-center gap-3">
              <span
                className={`inline-flex items-center gap-2 text-title-2 font-semibold ${meta.className}`}
              >
                <TrendIcon className="h-6 w-6" aria-hidden="true" />
                {meta.label}
              </span>
              <Badge variant={meta.badge}>
                {trend.direction === 'insufficient'
                  ? 'Needs more recorded services'
                  : `${oneDecimal(trend.first_half_rate)}% → ${oneDecimal(trend.second_half_rate)}%`}
              </Badge>
            </div>
            <p className="mt-2 max-w-xl text-footnote leading-relaxed text-secondary-label">
              {trend.direction === 'insufficient'
                ? 'A trend appears once the year has recorded attendance in both halves.'
                : `Attendance moved ${changeLabel} between the first and second half of ${data.year}.`}
            </p>
          </div>
          <div className="grid grid-cols-3 gap-4 lg:min-w-[320px]">
            <div>
              <p className="text-caption-1 text-tertiary-label">Overall rate</p>
              <p className="mt-1 text-title-2 font-semibold tabular-nums text-label">
                {oneDecimal(attendance.rate)}%
              </p>
            </div>
            <div>
              <p className="text-caption-1 text-tertiary-label">Services held</p>
              <p className="mt-1 text-title-2 font-semibold tabular-nums text-label">
                {count(attendance.services_held)}
              </p>
            </div>
            <div>
              <p className="text-caption-1 text-tertiary-label">Avg present</p>
              <p className="mt-1 text-title-2 font-semibold tabular-nums text-label">
                {oneDecimal(attendance.avg_present_per_service)}
              </p>
            </div>
          </div>
        </div>

        <div className="mt-6">
          <div className="flex h-40 items-end gap-1.5 sm:gap-2">
            {monthly.map((month) => {
              const rate = Number(month.rate) || 0;
              const height = Math.max(2, rate);
              return (
                <div
                  key={month.month}
                  className="group flex h-full min-w-0 flex-1 flex-col items-center justify-end"
                >
                  <div className="flex w-full flex-1 items-end">
                    <div
                      className={`w-full rounded-t-[4px] transition-colors ${
                        month.total > 0
                          ? 'bg-primary-500/80 group-hover:bg-primary-500'
                          : 'bg-system-fill'
                      }`}
                      style={{ height: `${(height / maxMonthlyRate) * 100}%` }}
                      title={`${month.label}: ${oneDecimal(rate)}% (${count(month.present)}/${count(month.total)})`}
                    />
                  </div>
                  <span className="mt-2 text-caption-2 text-tertiary-label">{month.label}</span>
                </div>
              );
            })}
          </div>
          {attendance.total_records === 0 && (
            <p className="mt-4 text-footnote text-secondary-label">
              No attendance records were submitted for {data.year}. The trend will fill in as
              services are recorded.
            </p>
          )}
        </div>
      </section>

      <section className="product-surface p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <p className="section-eyebrow">Leadership accountability</p>
            <h2 className="mt-1 text-title-2 font-semibold text-label">Submission timeliness</h2>
            <p className="mt-1 max-w-2xl text-footnote leading-relaxed text-secondary-label">
              On time means submitted within 24 hours of the service date. Expected submissions use
              the {leaders.main_service || 'main service'} calendar, matching the
              missing-submissions view.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="info">{count(leaders.active)} active leaders</Badge>
            <Badge variant="neutral">{count(expectedLeaders)} with expected files</Badge>
          </div>
        </div>

        <div className="mt-5 grid grid-cols-2 gap-4 lg:grid-cols-4">
          <SummaryTile
            icon={Clock3}
            label="On-time rate"
            value={leaders.submitted > 0 ? `${oneDecimal(leaders.on_time_rate)}%` : '—'}
            note={
              leaders.submitted > 0
                ? `${count(leaders.on_time)} of ${count(leaders.submitted)} submissions`
                : 'No submissions recorded'
            }
            tone="green"
          />
          <SummaryTile
            icon={ClipboardCheck}
            label="Leaders fully on time"
            value={count(leaders.timely_leaders)}
            note={
              expectedLeaders > 0
                ? `${count(Math.max(0, expectedLeaders - leaders.timely_leaders))} with late or missing files`
                : 'No expected files this year'
            }
            tone="blue"
          />
          <SummaryTile
            icon={UserMinus}
            label="Leaders with pending"
            value={count(leaders.pending_leaders)}
            note={
              leaders.pending > 0
                ? `${count(leaders.pending)} pending submissions`
                : 'Nothing waiting'
            }
            tone="amber"
          />
          <SummaryTile
            icon={Clock3}
            label="Late submissions"
            value={count(leaders.late)}
            note={`${count(leaders.late_leaders)} ${
              leaders.late_leaders === 1 ? 'leader' : 'leaders'
            } affected`}
            tone="red"
          />
        </div>

        <div className="mt-5 overflow-x-auto">
          {leadersWithExpected.length === 0 ? (
            <EmptyNote>No leaders had expected main-service files in {data.year}.</EmptyNote>
          ) : (
            <table className="w-full min-w-[640px] text-left">
              <caption className="sr-only">Leader submission timeliness for {data.year}</caption>
              <thead>
                <tr className="border-b border-black/[0.06] text-caption-1 text-tertiary-label dark:border-white/[0.08]">
                  <th scope="col" className="pb-2 pr-3 font-semibold">
                    Leader
                  </th>
                  <th scope="col" className="pb-2 pr-3 font-semibold">
                    Section
                  </th>
                  <th scope="col" className="pb-2 pr-3 text-right font-semibold">
                    Expected
                  </th>
                  <th scope="col" className="pb-2 pr-3 text-right font-semibold">
                    Submitted
                  </th>
                  <th scope="col" className="pb-2 pr-3 text-right font-semibold">
                    On time
                  </th>
                  <th scope="col" className="pb-2 pr-3 text-right font-semibold">
                    Late
                  </th>
                  <th scope="col" className="pb-2 pr-3 text-right font-semibold">
                    Pending
                  </th>
                  <th scope="col" className="pb-2 text-right font-semibold">
                    On-time rate
                  </th>
                </tr>
              </thead>
              <tbody>
                {leadersWithExpected.map((leader) => (
                  <tr
                    key={leader.leader_id}
                    className="border-b border-black/[0.04] last:border-0 dark:border-white/[0.06]"
                  >
                    <th scope="row" className="py-2 pr-3 text-footnote font-medium text-label">
                      {leader.name}
                    </th>
                    <td className="py-2 pr-3 text-footnote text-secondary-label">
                      {leader.section_name}
                    </td>
                    <td className="py-2 pr-3 text-right text-footnote tabular-nums text-secondary-label">
                      {count(leader.expected)}
                    </td>
                    <td className="py-2 pr-3 text-right text-footnote tabular-nums text-secondary-label">
                      {count(leader.submitted)}
                    </td>
                    <td className="py-2 pr-3 text-right text-footnote tabular-nums text-emerald-700 dark:text-emerald-300">
                      {count(leader.on_time)}
                    </td>
                    <td className="py-2 pr-3 text-right text-footnote tabular-nums text-rose-700 dark:text-rose-300">
                      {count(leader.late)}
                    </td>
                    <td className="py-2 pr-3 text-right text-footnote tabular-nums">
                      <span
                        className={
                          leader.pending > 0
                            ? 'font-semibold text-amber-700 dark:text-amber-300'
                            : 'text-secondary-label'
                        }
                      >
                        {count(leader.pending)}
                      </span>
                    </td>
                    <td className="py-2 text-right text-footnote font-semibold tabular-nums text-label">
                      {leader.submitted > 0 ? `${oneDecimal(leader.on_time_rate)}%` : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>

      <div className="grid gap-6 lg:grid-cols-2">
        <section className="product-surface p-5">
          <p className="section-eyebrow">Membership</p>
          <h2 className="mt-1 text-title-3 font-semibold text-label">Movement by month</h2>
          <div className="mt-4 overflow-x-auto">
            <table className="w-full min-w-[420px] text-left">
              <caption className="sr-only">Monthly membership movement for {data.year}</caption>
              <thead>
                <tr className="border-b border-black/[0.06] text-caption-1 text-tertiary-label dark:border-white/[0.08]">
                  <th scope="col" className="pb-2 pr-3 font-semibold">
                    Month
                  </th>
                  <th scope="col" className="pb-2 pr-3 text-right font-semibold">
                    On roll
                  </th>
                  <th scope="col" className="pb-2 pr-3 text-right font-semibold">
                    Joined
                  </th>
                  <th scope="col" className="pb-2 pr-3 text-right font-semibold">
                    Removed
                  </th>
                  <th scope="col" className="pb-2 text-right font-semibold">
                    Rate
                  </th>
                </tr>
              </thead>
              <tbody>
                {monthly.map((month) => (
                  <tr
                    key={month.month}
                    className="border-b border-black/[0.04] last:border-0 dark:border-white/[0.06]"
                  >
                    <th scope="row" className="py-2 pr-3 text-footnote font-medium text-label">
                      {month.label}
                    </th>
                    <td className="py-2 pr-3 text-right text-footnote tabular-nums text-secondary-label">
                      {count(month.on_roll)}
                    </td>
                    <td className="py-2 pr-3 text-right text-footnote tabular-nums text-emerald-700 dark:text-emerald-300">
                      {month.new_members > 0 ? `+${count(month.new_members)}` : '—'}
                    </td>
                    <td className="py-2 pr-3 text-right text-footnote tabular-nums text-rose-700 dark:text-rose-300">
                      {month.deleted_members > 0 ? `−${count(month.deleted_members)}` : '—'}
                    </td>
                    <td className="py-2 text-right text-footnote tabular-nums text-secondary-label">
                      {month.total > 0 ? `${oneDecimal(month.rate)}%` : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="text-footnote font-semibold text-label">
                  <th scope="row" className="pt-3 pr-3 text-left">
                    Year
                  </th>
                  <td className="pt-3 pr-3 text-right tabular-nums">
                    {count(members.on_roll_year_end)}
                  </td>
                  <td className="pt-3 pr-3 text-right tabular-nums text-emerald-700 dark:text-emerald-300">
                    +{count(monthlyTotals.new_members)}
                  </td>
                  <td className="pt-3 pr-3 text-right tabular-nums text-rose-700 dark:text-rose-300">
                    −{count(monthlyTotals.deleted_members)}
                  </td>
                  <td className="pt-3 text-right tabular-nums">{yearRate}%</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </section>

        <section className="product-surface p-5">
          <p className="section-eyebrow">Sections</p>
          <h2 className="mt-1 text-title-3 font-semibold text-label">Year at a glance</h2>
          <div className="mt-4 overflow-x-auto">
            {sections.length === 0 ? (
              <EmptyNote>No section activity was recorded for {data.year}.</EmptyNote>
            ) : (
              <table className="w-full min-w-[360px] text-left">
                <caption className="sr-only">Section attendance for {data.year}</caption>
                <thead>
                  <tr className="border-b border-black/[0.06] text-caption-1 text-tertiary-label dark:border-white/[0.08]">
                    <th scope="col" className="pb-2 pr-3 font-semibold">
                      Section
                    </th>
                    <th scope="col" className="pb-2 pr-3 text-right font-semibold">
                      On roll
                    </th>
                    <th scope="col" className="pb-2 text-right font-semibold">
                      Attendance
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {sections.map((section) => (
                    <tr
                      key={section.section_id}
                      className="border-b border-black/[0.04] last:border-0 dark:border-white/[0.06]"
                    >
                      <th scope="row" className="py-2 pr-3 text-footnote font-medium text-label">
                        {section.section_name}
                      </th>
                      <td className="py-2 pr-3 text-right text-footnote tabular-nums text-secondary-label">
                        {count(section.on_roll)}
                      </td>
                      <td className="py-2 text-right text-footnote tabular-nums text-secondary-label">
                        {section.total > 0 ? `${oneDecimal(section.rate)}%` : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </section>
      </div>

      <section className="product-surface p-5">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <p className="section-eyebrow">Membership changes</p>
            <h2 className="mt-1 text-title-3 font-semibold text-label">Removed from the roll</h2>
            <p className="mt-1 text-footnote text-secondary-label">
              {count(members.deleted_members)} removed in {data.year}
              {members.archived_members
                ? ` · ${count(members.archived_members)} archived and retained`
                : ''}
              {members.pending_permanent_deletion
                ? ` · ${count(members.pending_permanent_deletion)} awaiting permanent deletion`
                : ''}
            </p>
          </div>
        </div>

        <div className="mt-4">
          {deletedMembers.length === 0 ? (
            <EmptyNote>No members were deleted or archived in {data.year}.</EmptyNote>
          ) : (
            <>
              <ul className="divide-y divide-black/[0.04] dark:divide-white/[0.06]">
                {deletedMembers.slice(0, 10).map((member) => (
                  <li
                    key={member.id}
                    className="flex flex-wrap items-center justify-between gap-2 py-2.5"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="truncate text-footnote font-medium text-label">
                        {member.name}
                      </span>
                      <Badge variant="neutral">{member.section_name || 'Unassigned'}</Badge>
                      {member.archived ? <Badge variant="info">Archived</Badge> : null}
                    </div>
                    <span className="text-caption-1 text-tertiary-label">
                      {formatDay(member.deleted_at)}
                    </span>
                  </li>
                ))}
              </ul>
              {deletedMembers.length > 10 ? (
                <p className="mt-3 text-caption-1 text-tertiary-label">
                  Showing the 10 most recent of {count(deletedMembers.length)}. The PDF includes the
                  full list.
                </p>
              ) : null}
            </>
          )}
        </div>
      </section>
    </div>
  );
}
