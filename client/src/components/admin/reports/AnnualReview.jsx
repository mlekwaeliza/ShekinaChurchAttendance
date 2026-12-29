import { ReportMetrics, ReportTable, reportNumber, reportPercent } from './ReportOverview';
const txt = (value) => value ?? '—';
const col = (label, key, format = txt, align = 'left') => ({ label, key, format, align });
const n = (label, key) => col(label, key, reportNumber, 'right');
const pct = (label, key) => col(label, key, reportPercent, 'right');
const m = (label, value, format = reportNumber) => ({ label, value: format(value) });

export default function AnnualReview({ data }) {
  if (!data) return null;
  const members = data.members || {};
  const attendance = data.attendance || {};
  const leaders = data.leaders || {};
  const trend = attendance.trend || {};
  const months = (data.monthly || []).map((month) => ({
    ...month,
    rate: Number(month.total) > 0 ? month.rate : null
  }));
  const sections = (data.sections || []).map((section) => ({
    ...section,
    rate: Number(section.total) > 0 ? section.rate : null
  }));
  const leaderRows = (data.leaderBreakdown || [])
    .filter((leader) => Number(leader.expected) > 0)
    .map((leader) => ({
      ...leader,
      on_time_rate: Number(leader.submitted) > 0 ? leader.on_time_rate : null
    }));
  return (
    <div className="space-y-4">
      <ReportMetrics
        metrics={[
          m('Members on roll', members.on_roll_year_end),
          m('New members', members.new_members),
          m('Removed from roll', members.deleted_members),
          m('Net growth', members.net_growth),
          m(
            'Attendance rate',
            attendance.total_records > 0 ? attendance.rate : null,
            reportPercent
          ),
          m('Services held', attendance.services_held)
        ]}
      />
      <ReportTable
        title="Monthly attendance and membership"
        rows={months}
        note={
          trend.direction === 'insufficient'
            ? 'Attendance trend needs records in both halves of the year.'
            : trend.change == null
              ? undefined
              : `First half: ${reportPercent(trend.first_half_rate)} · second half: ${reportPercent(trend.second_half_rate)} · change: ${reportNumber(trend.change)} percentage points.`
        }
        columns={[
          col('Month', 'label'),
          n('New members', 'new_members'),
          n('Removed', 'deleted_members'),
          n('Services', 'services'),
          n('Present', 'present'),
          n('Total marks', 'total'),
          pct('Rate', 'rate')
        ]}
      />
      <section aria-label="Leader submissions" className="product-surface overflow-hidden">
        <div className="border-b border-separator px-4 py-4">
          <h2 className="text-title-3 font-bold">Submission timeliness</h2>
          <p className="mt-1 text-xs text-secondary-label">
            On time: submitted within 24 hours of the service date. Expected:{' '}
            {leaders.main_service || 'main service'} calendar.
          </p>
        </div>
        <div className="p-3">
          <ReportMetrics
            metrics={[
              m('Expected', leaders.expected_submissions),
              m('Submitted', leaders.submitted),
              m('On time', leaders.on_time),
              m('Late', leaders.late),
              m('Pending', leaders.pending),
              m('On-time rate', leaders.submitted > 0 ? leaders.on_time_rate : null, reportPercent)
            ]}
          />
        </div>
      </section>
      <section aria-label="Supporting detail" className="space-y-2">
        <h2 className="text-headline font-bold px-1">Details</h2>
        <ReportTable
          optional
          title="Leader submission records"
          rows={leaderRows}
          columns={[
            col('Leader', 'name'),
            col('Section', 'section_name'),
            n('Expected', 'expected'),
            n('Submitted', 'submitted'),
            n('On time', 'on_time'),
            n('Late', 'late'),
            n('Pending', 'pending'),
            pct('On-time rate', 'on_time_rate')
          ]}
        />
        <ReportTable
          optional
          title="Sections at year end"
          rows={sections}
          columns={[
            col('Section', 'section_name'),
            n('Members on roll', 'on_roll'),
            pct('Attendance rate', 'rate')
          ]}
        />
        <ReportTable
          optional
          title="Removed or archived members"
          rows={data.deletedMembers}
          columns={[
            col('Name', 'name'),
            col('Section', 'section_name'),
            col('Date', 'deleted_at', (v) => String(v || '—').slice(0, 10)),
            col('Archived', 'archived', (v) => (v ? 'Yes' : 'No'))
          ]}
        />
      </section>
    </div>
  );
}
