import { ChevronDown } from 'lucide-react';

// Shared report UI: one summary, one primary table, and optional supporting data.
// Keep raw report data available to the existing PDF/CSV/slide generators.
export const reportNumber = (value) =>
  value === null || value === undefined || value === '' || !Number.isFinite(Number(value))
    ? '—'
    : Number(value).toLocaleString('en-TZ', { maximumFractionDigits: 2 });
export const reportPercent = (value) =>
  reportNumber(value) === '—' ? '—' : `${reportNumber(value)}%`;
export const reportMoney = (value) =>
  reportNumber(value) === '—' ? '—' : `TZS ${reportNumber(value)}`;
const titleCase = (value) =>
  String(value || '—')
    .replace(/_/g, ' ')
    .replace(/^./, (c) => c.toUpperCase());
const text = (value) =>
  value === null || value === undefined || value === '' ? '—' : String(value);
const date = (value) => (value ? String(value).slice(0, 10) : '—');
const col = (label, key, format = text, align = 'left') => ({ label, key, format, align });
const n = (label, key) => col(label, key, reportNumber, 'right');
const pct = (label, key) => col(label, key, reportPercent, 'right');
const money = (label, key) => col(label, key, reportMoney, 'right');
const metric = (label, value, format = reportNumber) => ({ label, value: format(value) });

export function ReportMetrics({ metrics }) {
  return (
    <dl className="report-metrics">
      {metrics.map(({ label, value }) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function ReportTable({ title, columns, rows, optional = false, note }) {
  const items = Array.isArray(rows) ? rows : [];
  const table = items.length ? (
    <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={`${title} table`}>
      <table className="report-table">
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} scope="col" className={c.align === 'right' ? 'text-right' : ''}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {items.map((row, index) => (
            <tr key={`${row.id ?? row.section_id ?? row.month ?? index}-${index}`}>
              {columns.map((c) => (
                <td key={c.key} className={c.align === 'right' ? 'text-right tabular-nums' : ''}>
                  {c.format(row[c.key])}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  ) : (
    <p className="px-4 py-5 text-sm text-secondary-label">No records for this selection.</p>
  );
  if (optional)
    return (
      <details className="report-detail product-surface">
        <summary>
          <span>{title}</span>
          <span className="ml-auto text-xs text-secondary-label">{items.length} rows</span>
          <ChevronDown className="h-4 w-4 shrink-0 text-secondary-label" aria-hidden="true" />
        </summary>
        {note && <p className="px-4 py-2 text-xs text-secondary-label">{note}</p>}
        {table}
      </details>
    );
  return (
    <section className="product-surface overflow-hidden">
      <div className="flex items-center justify-between gap-3 border-b border-separator px-4 py-4">
        <div>
          <h2 className="text-title-3 font-bold">{title}</h2>
          {note && <p className="mt-1 text-xs text-secondary-label">{note}</p>}
        </div>
        <span className="text-xs text-secondary-label">{items.length} rows</span>
      </div>
      {table}
    </section>
  );
}

export function buildReportView(reportType, d) {
  const o = d.overview || {};
  const attendance = d.overall || {};
  switch (reportType) {
    case 'attendance':
      return {
        metrics: [
          metric('Members recorded', attendance.total_attendees),
          metric('Attendance rate', attendance.attendance_rate, reportPercent),
          metric('Present marks', attendance.present_count),
          metric('Absent marks', attendance.absent_count),
          metric('Excused marks', attendance.excused_count),
          metric('Service days', attendance.service_days)
        ],
        primary: {
          title: 'Attendance by section',
          rows: d.bySection,
          columns: [
            col('Section', 'section_name'),
            n('Members recorded', 'total_attendees'),
            n('Present', 'present_count'),
            pct('Rate', 'attendance_rate')
          ]
        },
        details: [
          {
            title: 'Daily attendance',
            rows: d.byDate,
            columns: [
              col('Date', 'date', date),
              n('Present', 'present'),
              n('Absent', 'absent'),
              n('Excused', 'excused')
            ]
          },
          {
            title: 'Members below 30% attendance',
            rows: d.riskMembers,
            columns: [
              col('Member', 'name'),
              col('Section', 'section_name'),
              n('Present', 'attended'),
              n('Records', 'total'),
              pct('Rate', 'rate')
            ]
          },
          {
            title: 'Consistent attendance',
            rows: d.topPerformers,
            columns: [
              col('Member', 'name'),
              col('Section', 'section_name'),
              n('Present', 'attended'),
              n('Records', 'total'),
              pct('Rate', 'rate')
            ]
          },
          {
            title: 'Attendance by day of week',
            rows: d.byDayOfWeek,
            columns: [col('Day', 'day_name'), n('Present', 'present'), n('Total marks', 'total')]
          }
        ]
      };
    case 'membership':
      return {
        metrics: [
          metric('Total members', o.total_members),
          metric('Active', o.active_members),
          metric('New joins', o.new_joins),
          metric('Inactive', o.inactive_members)
        ],
        primary: {
          title: 'Membership by section',
          rows: d.bySection,
          columns: [
            col('Section', 'section_name'),
            n('Total', 'total'),
            n('Active', 'active'),
            n('New joins', 'new_joins')
          ]
        },
        details: [
          {
            title: 'Gender distribution',
            rows: d.byGender,
            columns: [col('Gender', 'gender'), n('Members', 'count')]
          },
          {
            title: 'Age groups',
            rows: d.byAgeGroup,
            columns: [col('Age group', 'age_group'), n('Members', 'count')]
          },
          {
            title: 'Recent joins',
            rows: d.recentJoins,
            columns: [
              col('Name', 'name'),
              col('Section', 'section_name'),
              col('Join date', 'join_date', date)
            ]
          },
          {
            title: 'Section retention',
            rows: d.topSections,
            columns: [
              col('Section', 'section_name'),
              n('Active members', 'active_members'),
              pct('Retention', 'retention_rate')
            ]
          }
        ]
      };
    case 'leadership':
      return {
        metrics: [
          metric('Total leaders', o.total_leaders),
          metric('Head leaders', o.head_leaders),
          metric('Active leaders', o.active_leaders)
        ],
        primary: {
          title: 'Leader submissions',
          rows: d.rankings,
          columns: [
            col('Leader', 'name'),
            col('Section', 'section_name'),
            n('Submissions', 'submissions')
          ]
        },
        details: []
      };
    case 'finance':
      return {
        metrics: [
          metric('Contributions', o.total_contributions, reportMoney),
          metric('Contributors', o.unique_contributors),
          metric('Average per day', o.avg_per_day, reportMoney),
          metric('Contribution days', o.contribution_days)
        ],
        primary: {
          title: 'Contributions by type',
          rows: d.byType,
          columns: [col('Type', 'type_name'), money('Total', 'total'), n('Entries', 'count')]
        },
        details: [
          {
            title: 'Monthly contributions',
            rows: d.byMonth,
            columns: [col('Month', 'month'), money('Total', 'total')]
          },
          {
            title: 'Expenses',
            rows: d.expenses,
            columns: [
              col('Date', 'date', date),
              col('Category', 'category'),
              col('Description', 'description'),
              money('Amount', 'amount')
            ]
          },
          {
            title: 'Contributor totals',
            rows: d.topContributors,
            columns: [
              col('Member', 'name'),
              money('Total', 'total_contributed'),
              n('Entries', 'contribution_count')
            ]
          }
        ]
      };
    case 'evangelism':
      return {
        metrics: [
          metric('New believers', o.total_souls_won),
          metric('Follow-ups completed', o.follow_ups_completed),
          metric('Follow-ups open', o.follow_ups_pending),
          metric('Baptisms', d.baptisms?.completed)
        ],
        primary: {
          title: 'New believers by month',
          rows: d.byMonth,
          columns: [col('Month', 'month'), n('New believers', 'souls_won')]
        },
        details: []
      };
    case 'newMembers':
      return {
        metrics: [
          metric('New members', o.total_new_members),
          metric('Active in pipeline', o.active),
          metric('Conversion rate', d.conversionRates?.conversion_rate, reportPercent)
        ],
        primary: {
          title: 'Membership pipeline',
          rows: d.byStage,
          columns: [col('Stage', 'stage', titleCase), n('People', 'count')]
        },
        details: [
          {
            title: 'Recent new members',
            rows: d.recentMembers,
            columns: [
              col('Name', 'name'),
              col('Stage', 'stage', titleCase),
              col('Joined', 'join_date', date)
            ]
          }
        ]
      };
    case 'homeCells':
      return {
        metrics: [
          metric('Home cells', o.total_cells),
          metric('Members', o.total_members),
          metric('Leaders', o.total_leaders)
        ],
        primary: {
          title: 'Home cell membership',
          rows: d.byCell,
          columns: [col('Home cell', 'cell_name'), n('Members', 'member_count')]
        },
        details: []
      };
    case 'children':
      return {
        metrics: [
          metric('Children', o.total_children),
          metric('Active classes', o.total_classes),
          metric('Active teachers', o.total_teachers)
        ],
        primary: {
          title: 'Enrollment by class',
          rows: d.byClass,
          columns: [
            col('Class', 'class_name'),
            col('Age group', 'age_group'),
            n('Enrollment', 'enrolled'),
            n('Capacity', 'max_capacity'),
            n('Present marks', 'attendance_count')
          ]
        },
        details: [
          {
            title: 'Attendance by date',
            rows: d.attendanceTrends,
            columns: [col('Date', 'date', date), n('Present', 'present'), n('Records', 'total')]
          },
          {
            title: 'Recent promotions',
            rows: d.recentPromotions,
            columns: [
              col('Child', 'child_name'),
              col('From', 'from_class'),
              col('To', 'to_class'),
              col('Date', 'promotion_date', date)
            ]
          },
          {
            title: 'Medical alerts (authorized staff)',
            rows: d.medicalAlerts,
            columns: [
              col('Child', 'full_name'),
              col('Allergies', 'allergies'),
              col('Notes', 'medical_notes')
            ]
          }
        ]
      };
    default:
      return { metrics: [], primary: null, details: [] };
  }
}

export default function ReportOverview({ reportType, data }) {
  const view = buildReportView(reportType, data);
  return (
    <div className="space-y-4">
      <ReportMetrics metrics={view.metrics} />
      {view.primary && <ReportTable {...view.primary} />}
      {view.details.length > 0 && (
        <section aria-label="Supporting detail" className="space-y-2">
          <h2 className="text-headline font-bold px-1">Details</h2>
          {view.details.map((table) => (
            <ReportTable key={table.title} {...table} optional />
          ))}
        </section>
      )}
    </div>
  );
}
