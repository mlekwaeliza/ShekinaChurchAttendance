import React, { useState } from 'react';
import { Clock, CheckCircle2, Loader2, X } from 'lucide-react';
import DataTable from '../ui/DataTable';
import Badge from '../ui/Badge';
import { parseLocalDate } from '../../utils/date';
import { leaderAPI } from '../../services/api';

const historyDateKey = (value) =>
  value instanceof Date ? value.toISOString().slice(0, 10) : String(value || '').slice(0, 10);

const LeaderHistory = ({ history, historyLoading, isHead }) => {
  const [selectedDate, setSelectedDate] = useState(null);
  const [attendance, setAttendance] = useState([]);
  const [attendanceLoading, setAttendanceLoading] = useState(false);
  const [attendanceError, setAttendanceError] = useState('');

  const showAttendance = async (row) => {
    setSelectedDate(row);
    setAttendance([]);
    setAttendanceError('');
    setAttendanceLoading(true);
    try {
      const response = await leaderAPI.getHistoryAttendance(
        historyDateKey(row.date),
        row.service_id,
        isHead ? row.leader_id : undefined
      );
      setAttendance(Array.isArray(response.data) ? response.data : []);
    } catch (error) {
      setAttendanceError(error.response?.data?.error || 'Could not load attendance for this date.');
    } finally {
      setAttendanceLoading(false);
    }
  };

  const columns = [
    {
      accessor: 'date',
      header: 'Date',
      sortable: true,
      render: (row) => (
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            showAttendance(row);
          }}
          className="font-medium text-primary-700 underline decoration-primary-500/40 underline-offset-2 hover:text-primary-800 dark:text-primary-300 dark:hover:text-primary-200"
        >
          {parseLocalDate(historyDateKey(row.date)).toLocaleDateString(undefined, {
            weekday: 'short',
            year: 'numeric',
            month: 'short',
            day: 'numeric'
          })}
        </button>
      )
    },
    {
      accessor: 'service_name',
      header: 'Service',
      sortable: true,
      render: (row) => (
        <Badge variant={row.service_id === 1 ? 'info' : 'neutral'}>
          {row.service_name || 'Main Service'}
        </Badge>
      )
    },
    ...(isHead
      ? [
          {
            accessor: 'leader_name',
            header: 'Roster',
            sortable: true,
            render: (row) => (
              <div>
                <span className="font-semibold text-primary-700 dark:text-primary-300">
                  {row.leader_name}
                </span>
                {row.submitted_by_name && row.submitted_by_name !== row.leader_name && (
                  <p className="text-caption-2 font-medium text-secondary-label">
                    submitted by {row.submitted_by_name}
                  </p>
                )}
              </div>
            )
          }
        ]
      : []),
    {
      accessor: 'submitted_at',
      header: 'Time Submitted',
      render: (row) => (
        <span className="text-secondary-label">{new Date(row.submitted_at).toLocaleString()}</span>
      )
    },
    {
      accessor: 'records_count',
      header: 'Records',
      sortable: true,
      render: (row) => (
        <span className="font-semibold tabular-nums text-label">{row.records_count}</span>
      )
    },
    {
      id: 'status',
      header: 'Status',
      render: () => (
        <Badge variant="success">
          <CheckCircle2 className="w-3 h-3" />
          Recorded
        </Badge>
      )
    }
  ];

  if (historyLoading) {
    return (
      <div className="space-y-3 animate-fade-in">
        {[...Array(5)].map((_, i) => (
          <div key={i} className="skeleton h-14 rounded-xl" />
        ))}
      </div>
    );
  }

  return (
    <div className="animate-fade-in">
      <DataTable
        columns={columns}
        data={history}
        searchable={false}
        emptyIcon={Clock}
        emptyTitle="No records yet"
        emptyDescription="No attendance records submitted yet."
      />
      {selectedDate && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => setSelectedDate(null)}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="leader-history-attendance-title"
            className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl bg-secondary-system-grouped-background shadow-card"
            onClick={(event) => event.stopPropagation()}
          >
            <header className="flex items-start justify-between gap-4 border-b border-separator/60 p-5 dark:border-white/[0.08]">
              <div>
                <h2
                  id="leader-history-attendance-title"
                  className="text-headline font-semibold text-label"
                >
                  Attendance for{' '}
                  {parseLocalDate(historyDateKey(selectedDate.date)).toLocaleDateString(undefined, {
                    year: 'numeric',
                    month: 'long',
                    day: 'numeric'
                  })}
                </h2>
                <p className="mt-1 text-caption-1 text-secondary-label">
                  {selectedDate.service_name || 'Main Service'}
                  {isHead && selectedDate.leader_name ? ` · ${selectedDate.leader_name}` : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedDate(null)}
                aria-label="Close attendance history"
                className="rounded-lg p-2 text-secondary-label hover:bg-system-fill"
              >
                <X className="h-4 w-4" />
              </button>
            </header>
            <div className="overflow-y-auto p-5">
              {attendanceLoading ? (
                <div className="flex justify-center py-12">
                  <Loader2 className="h-7 w-7 animate-spin text-tertiary-label" />
                </div>
              ) : attendanceError ? (
                <p role="alert" className="py-8 text-center text-footnote text-rose-600">
                  {attendanceError}
                </p>
              ) : attendance.length === 0 ? (
                <p className="py-8 text-center text-footnote text-secondary-label">
                  No attendance records found for this date.
                </p>
              ) : (
                <div className="space-y-2">
                  {attendance.map((record) => (
                    <div
                      key={record.member_id}
                      className="flex items-center justify-between gap-3 rounded-xl border border-black/[0.06] p-3 dark:border-white/[0.08]"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-footnote font-semibold text-label">
                          {record.full_name}
                        </p>
                        <p className="text-caption-2 text-secondary-label">
                          ID: {record.membership_id}
                        </p>
                      </div>
                      <Badge
                        variant={
                          record.status === 'present'
                            ? 'success'
                            : record.status === 'absent'
                              ? 'danger'
                              : 'warning'
                        }
                      >
                        {record.status || 'Not recorded'}
                      </Badge>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>
        </div>
      )}
    </div>
  );
};

export default LeaderHistory;
