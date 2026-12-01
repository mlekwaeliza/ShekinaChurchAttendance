import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { financeAPI, contributionAPI, adminAPI } from '../../services/api';
import {
  DollarSign,
  Calendar,
  CheckCircle2,
  XCircle,
  Clock,
  Loader2,
  Eye,
  Edit3,
  Send,
  PieChart,
  Plus,
  FileText,
  ArrowUpCircle,
  HandCoins,
  Download,
  AlertCircle,
  LayoutDashboard,
  Users,
  Building2,
  Receipt,
  TrendingUp,
  TrendingDown
} from 'lucide-react';
import { fdate, fdatetime } from '../../utils/date';
import {
  PieChart as RePie,
  Pie,
  Cell,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer
} from 'recharts';
import FinanceWorkspace from './FinanceWorkspace';
import ContributionsView from './ContributionsView';

const fmt = (v) => `TZS ${Number(v || 0).toLocaleString()}`;
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const STATUS_COLORS = {
  draft: 'bg-system-fill text-secondary-label dark:bg-white/[0.06] dark:text-tertiary-label',
  submitted: 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400',
  approved: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400',
  rejected: 'bg-rose-100 text-rose-700 dark:bg-rose-900/30 dark:text-rose-400'
};
const STATUS_ICONS = { draft: Clock, submitted: Send, approved: CheckCircle2, rejected: XCircle };

// Literal class strings so Tailwind can compile every tone (dynamic names are invisible to the compiler).
const CARD_TONE = {
  emerald: { icon: 'text-emerald-500', value: 'text-emerald-600 dark:text-emerald-400' },
  amber: { icon: 'text-amber-500', value: 'text-amber-600 dark:text-amber-400' },
  indigo: { icon: 'text-primary-500', value: 'text-primary-600 dark:text-primary-400' },
  rose: { icon: 'text-rose-500', value: 'text-rose-600 dark:text-rose-400' },
  slate: { icon: 'text-system-gray', value: 'text-secondary-label' }
};
const cardTone = (color) => CARD_TONE[color] || CARD_TONE.slate;

const StatusBadge = ({ status }) => {
  const Icon = STATUS_ICONS[status] || Clock;
  return (
    <span
      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-caption-2 font-semibold ${STATUS_COLORS[status] || ''}`}
    >
      <Icon className="w-3 h-3" />
      {status?.charAt(0).toUpperCase() + status?.slice(1)}
    </span>
  );
};

const FinanceView = ({ showMessage, userRole = 'admin' }) => {
  const [view, setView] = useState('list');
  const [selectedId, setSelectedId] = useState(null);
  const [records, setRecords] = useState([]);
  const [loading, setLoading] = useState(true);
  const [filterStatus, setFilterStatus] = useState('');
  const [searchDate, setSearchDate] = useState('');
  const [summary, setSummary] = useState(null);
  const [, setTrend] = useState([]);
  const [rptFrom, setRptFrom] = useState(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
  });
  const [rptTo, setRptTo] = useState(today());
  const [activeTab, setActiveTab] = useState('dashboard');
  const [allMembers, setAllMembers] = useState([]);
  const [dbData, setDbData] = useState({
    contributions: [],
    finance: [],
    members: 0,
    memberContributions: []
  });
  const [dbLoading, setDbLoading] = useState(true);
  const YEAR = new Date().getFullYear();

  const loadDashboard = useCallback(async () => {
    setDbLoading(true);
    try {
      const todayVal = today();
      const firstDay = new Date();
      firstDay.setDate(1);
      const from = `${firstDay.getFullYear()}-${String(firstDay.getMonth() + 1).padStart(2, '0')}-01`;
      const [conRes, finRes, memRes, memberConRes] = await Promise.all([
        contributionAPI.getSummary({ date_from: from, date_to: todayVal }),
        financeAPI.getRecords({ date_from: from, date_to: todayVal }),
        adminAPI.getMembers({}),
        contributionAPI.getContributions({ date_from: from, date_to: todayVal })
      ]);
      const membersList = memRes.data || [];
      setAllMembers(membersList);
      setDbData({
        contributions: conRes.data?.rows || [],
        finance: finRes.data || [],
        members: membersList.length || 0,
        memberContributions: memberConRes.data || []
      });
    } catch (e) {
      console.error('Failed to load finance dashboard metrics:', e);
    } finally {
      setDbLoading(false);
    }
  }, []);

  const loadRecords = useCallback(async () => {
    setLoading(true);
    try {
      const params = {};
      if (filterStatus) params.status = filterStatus;
      if (searchDate) params.date = searchDate;
      const res = await financeAPI.getRecords(params);
      setRecords(res.data || []);
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  }, [filterStatus, searchDate]);

  const loadReport = useCallback(async () => {
    try {
      const [sumRes, trendRes] = await Promise.all([
        financeAPI.getSummary(rptFrom, rptTo),
        financeAPI.getTrend(YEAR)
      ]);
      setSummary(sumRes.data || null);
      setTrend(trendRes.data || []);
    } catch (e) {
      console.error(e);
    }
  }, [rptFrom, rptTo]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (activeTab === 'dashboard') loadDashboard();
  }, [activeTab, loadDashboard]);
  useEffect(() => {
    loadRecords();
  }, [loadRecords]);
  useEffect(() => {
    if (activeTab === 'reports') loadReport();
  }, [activeTab, loadReport]);

  const openRecord = (id) => {
    setSelectedId(id);
    setView('workspace');
  };
  const createNew = () => {
    setSelectedId(null);
    setView('workspace');
  };
  const backToList = () => {
    setView('list');
    setSelectedId(null);
    loadRecords();
  };

  const todayRecord = records.find((r) => r.record_date === today());
  const pendingRecords = records.filter((r) => r.status === 'submitted');
  const monthRecords = records.filter((r) => r.record_date?.startsWith(today().slice(0, 7)));
  const approvedMonth = monthRecords.filter((r) => r.status === 'approved');

  const filteredRecords = records.filter((r) => {
    if (filterStatus && r.status !== filterStatus) return false;
    if (searchDate && r.record_date !== searchDate) return false;
    return true;
  });
  const financeMemberContributions = dbData.memberContributions.filter((c) =>
    String(c.reference_number || '').startsWith('finance-')
  );
  const financeContributionTotal = financeMemberContributions.reduce(
    (sum, contribution) => sum + Number(contribution.amount || 0),
    0
  );
  const allContributionTotal = dbData.memberContributions.reduce(
    (sum, contribution) => sum + Number(contribution.amount || 0),
    0
  );
  const financeIncomeTotal = dbData.finance.reduce(
    (sum, record) => sum + Number(record.total_income || 0),
    0
  );
  const financeExpenseTotal = dbData.finance.reduce(
    (sum, record) => sum + Number(record.total_expenses || 0),
    0
  );
  const usableFundsTotal = dbData.finance.reduce(
    (sum, record) => sum + Number(record.usable_church_funds || 0),
    0
  );

  const allExpenses = useMemo(() => {
    const list = [];
    dbData.finance.forEach((record) => {
      if (Array.isArray(record.expenses)) {
        record.expenses.forEach((exp) => {
          list.push({
            id: exp.id,
            date: record.record_date,
            category: exp.category,
            amount: exp.amount,
            description: exp.description
          });
        });
      }
    });
    return list.sort((a, b) => b.date.localeCompare(a.date));
  }, [dbData.finance]);

  const exportCSV = () => {
    const rows = [
      ['Date', 'Status', 'Morning', 'Afternoon', 'Tithes', 'Income', 'Expenses', 'Usable']
    ];
    filteredRecords.forEach((r) =>
      rows.push([
        r.record_date,
        r.status,
        r.morning_offering || 0,
        r.afternoon_offering || 0,
        r.auto_tithes ?? r.total_tithes ?? 0,
        r.total_income || 0,
        r.total_expenses || 0,
        r.usable_church_funds || 0
      ])
    );
    const csv = rows.map((r) => r.join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `finance-${today()}.csv`;
    a.click();
  };

  const exportPDF = async () => {
    const [{ default: jsPDF }, autoTableModule] = await Promise.all([
      import('jspdf'),
      import('jspdf-autotable')
    ]);
    const doc = new jsPDF();
    const pw = doc.internal.pageSize.getWidth();
    const m = 20;
    let y = 20;

    doc.setFillColor(99, 102, 241);
    doc.rect(0, 0, pw, 35, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFontSize(18);
    doc.setFont('helvetica', 'bold');
    doc.text('Finance Report', m, 18);
    doc.setFontSize(10);
    doc.setFont('helvetica', 'normal');
    doc.text(`Shekina Church · ${rptFrom} to ${rptTo}`, m, 28);
    y = 45;

    if (summary) {
      doc.setTextColor(51, 51, 51);
      doc.setFontSize(12);
      doc.setFont('helvetica', 'bold');
      doc.text('Summary', m, y);
      y += 8;
      doc.setDrawColor(99, 102, 241);
      doc.setLineWidth(0.5);
      doc.line(m, y, pw - m, y);
      y += 10;

      const summaryData = [
        ['Days Recorded', String(summary.day_count || 0)],
        ['Total Income', fmt(summary.total_income)],
        ['Total Expenses', fmt(summary.total_expenses)],
        ['Usable Funds', fmt(summary.usable_funds)]
      ];
      autoTableModule.default(doc, {
        startY: y,
        head: [['Metric', 'Value']],
        body: summaryData,
        margin: { left: m, right: m },
        styles: { fontSize: 10, cellPadding: 4 },
        headStyles: { fillColor: [99, 102, 241], textColor: 255, fontStyle: 'bold' },
        alternateRowStyles: { fillColor: [248, 250, 252] }
      });
      y = doc.lastAutoTable.finalY + 12;
    }

    if (filteredRecords.length > 0) {
      if (y > 200) {
        doc.addPage();
        y = 20;
      }
      doc.setFontSize(12);
      doc.setFont('helvetica', 'bold');
      doc.text('Daily Records', m, y);
      y += 8;
      doc.line(m, y, pw - m, y);
      y += 5;

      const bodyData = filteredRecords.map((r) => [
        r.record_date || 'N/A',
        (r.status || 'draft').charAt(0).toUpperCase() + (r.status || 'draft').slice(1),
        fmt(r.morning_offering),
        fmt(r.afternoon_offering),
        fmt(r.auto_tithes ?? r.total_tithes ?? 0),
        fmt(r.total_income),
        fmt(r.total_expenses)
      ]);
      autoTableModule.default(doc, {
        startY: y,
        head: [['Date', 'Status', 'Morning', 'Afternoon', 'Tithes', 'Income', 'Expenses']],
        body: bodyData,
        margin: { left: m, right: m },
        styles: { fontSize: 8, cellPadding: 3 },
        headStyles: { fillColor: [99, 102, 241], textColor: 255, fontStyle: 'bold' },
        alternateRowStyles: { fillColor: [248, 250, 252] }
      });
    }

    const pc = doc.internal.getNumberOfPages();
    for (let i = 1; i <= pc; i++) {
      doc.setPage(i);
      doc.setFontSize(8);
      doc.setTextColor(148, 163, 184);
      doc.text(
        `Page ${i} of ${pc} | Shekina Church Management System`,
        m,
        doc.internal.pageSize.getHeight() - 10
      );
    }

    doc.save(`finance_report_${today()}.pdf`);
  };

  if (view === 'workspace') {
    return (
      <FinanceWorkspace
        recordId={selectedId}
        onBack={backToList}
        onNewRecord={createNew}
        showMessage={showMessage}
        userRole={userRole}
      />
    );
  }

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Header */}
      <div className="card flex flex-col gap-4 p-6 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-title-2 font-semibold text-label">Accountant Dashboard</h2>
          <p className="mt-0.5 text-footnote text-secondary-label">
            Daily records, tithes, expenses &amp; reports
          </p>
        </div>
        <button onClick={createNew} className="btn-primary shrink-0">
          <Plus className="h-4 w-4" /> New Daily Record
        </button>
      </div>

      {/* Tabs */}
      <div className="tab-pills overflow-x-auto">
        {[
          { key: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
          { key: 'records', label: 'Daily Records', icon: FileText },
          {
            key: 'approvals',
            label: 'Pending Approvals',
            icon: AlertCircle,
            badge: pendingRecords.length
          },
          { key: 'contributions', label: 'Contributions', icon: Receipt },
          { key: 'reports', label: 'Reports', icon: PieChart }
        ].map((t) => (
          <button
            key={t.key}
            onClick={() => setActiveTab(t.key)}
            className={`tab-pill whitespace-nowrap ${activeTab === t.key ? 'active' : ''}`}
          >
            <t.icon className="h-3.5 w-3.5" /> {t.label}
            {t.badge > 0 && (
              <span className="ml-1 bg-amber-500 text-white text-caption-2 font-semibold px-1.5 py-0.5 rounded-full">
                {t.badge}
              </span>
            )}
          </button>
        ))}
      </div>

      {/* Quick Stats */}
      {activeTab === 'records' && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          {[
            { label: 'This Month', value: monthRecords.length, icon: Calendar, color: 'slate' },
            {
              label: 'Approved',
              value: approvedMonth.length,
              icon: CheckCircle2,
              color: 'emerald'
            },
            { label: 'Pending', value: pendingRecords.length, icon: Send, color: 'amber' },
            {
              label: 'Today',
              value: todayRecord ? 'Recorded' : 'None',
              icon: DollarSign,
              color: todayRecord ? 'emerald' : 'slate'
            }
          ].map((card) => (
            <div
              key={card.label}
              className="rounded-xl border border-black/[0.06] dark:border-white/[0.08] bg-secondary-system-grouped-background p-4"
            >
              <div className="flex items-center justify-between mb-2">
                <span className="text-caption-2 font-semibold text-tertiary-label">
                  {card.label}
                </span>
                <card.icon className={`w-4 h-4 ${cardTone(card.color).icon}`} />
              </div>
              <p className="text-title-2 font-semibold text-label">{card.value}</p>
            </div>
          ))}
        </div>
      )}

      {/* Daily Records Tag */}
      {activeTab === 'records' && (
        <div className="space-y-3">
          <div className="flex items-center gap-2 flex-wrap">
            <select
              value={filterStatus}
              onChange={(e) => setFilterStatus(e.target.value)}
              className="px-3 py-1.5 rounded-xl border border-black/[0.06] dark:border-white/[0.08] bg-secondary-system-grouped-background text-caption-1"
            >
              <option value="">All Status</option>
              <option value="draft">Draft</option>
              <option value="submitted">Submitted</option>
              <option value="approved">Approved</option>
              <option value="rejected">Rejected</option>
            </select>
            <input
              type="date"
              value={searchDate}
              onChange={(e) => setSearchDate(e.target.value)}
              className="px-3 py-1.5 rounded-xl border border-black/[0.06] dark:border-white/[0.08] bg-secondary-system-grouped-background text-caption-1"
            />
            {(filterStatus || searchDate) && (
              <button
                onClick={() => {
                  setFilterStatus('');
                  setSearchDate('');
                }}
                className="text-caption-1 text-secondary-label hover:text-secondary-label px-2 py-1.5"
              >
                Clear
              </button>
            )}
            <div className="flex-1" />
            <button
              onClick={exportPDF}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-caption-1 font-medium bg-system-fill text-secondary-label hover:bg-system-gray-4 transition-colors"
            >
              <Download className="w-3 h-3" /> Download PDF
            </button>
            <button
              onClick={exportCSV}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-caption-1 font-medium bg-system-fill text-secondary-label hover:bg-system-gray-4 transition-colors"
            >
              <Download className="w-3 h-3" /> Export CSV
            </button>
          </div>

          <div className="rounded-2xl bg-secondary-system-grouped-background border border-black/[0.06] dark:border-white/[0.08] overflow-hidden shadow-card">
            <div className="overflow-x-auto">
              <table className="min-w-full text-footnote">
                <thead className="bg-system-fill">
                  <tr className="border-b border-black/[0.06] dark:border-white/[0.08]">
                    {[
                      'Date',
                      'Status',
                      'Morning',
                      'Afternoon',
                      'Tithes',
                      'Income',
                      'Expenses',
                      'Usable',
                      ''
                    ].map((h) => (
                      <th
                        key={h}
                        className={`py-3 px-4 text-caption-2 font-semibold text-tertiary-label ${h === '' ? 'text-right' : h === 'Date' ? 'text-left' : 'text-right'}`}
                      >
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {loading ? (
                    <tr>
                      <td colSpan={9} className="py-16 text-center">
                        <Loader2 className="w-5 h-5 animate-spin text-primary-600 mx-auto" />
                      </td>
                    </tr>
                  ) : filteredRecords.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="py-16 text-center">
                        <FileText className="w-10 h-10 mx-auto mb-3 text-tertiary-label" />
                        <p className="text-footnote text-tertiary-label">No records found</p>
                        <button
                          onClick={createNew}
                          className="mt-3 text-caption-1 text-primary-700 hover:underline font-medium"
                        >
                          Create your first daily record
                        </button>
                      </td>
                    </tr>
                  ) : (
                    filteredRecords.map((r) => (
                      <tr
                        key={r.id}
                        className="border-b border-separator/50 dark:border-white/[0.08] hover:bg-system-fill/30 cursor-pointer"
                        onClick={() => openRecord(r.id)}
                      >
                        <td className="py-3 px-4 text-left font-medium text-label">
                          {fdate(r.record_date)}
                        </td>
                        <td className="py-3 px-4 text-right">
                          <StatusBadge status={r.status} />
                        </td>
                        <td className="py-3 px-4 text-right text-emerald-600">
                          {fmt(r.morning_offering)}
                        </td>
                        <td className="py-3 px-4 text-right text-sky-600">
                          {fmt(r.afternoon_offering)}
                        </td>
                        <td className="py-3 px-4 text-right text-violet-600">
                          {fmt(r.auto_tithes ?? r.total_tithes)}
                        </td>
                        <td className="py-3 px-4 text-right font-semibold text-label">
                          {fmt(r.total_income)}
                        </td>
                        <td className="py-3 px-4 text-right text-rose-500">
                          {fmt(r.total_expenses || 0)}
                        </td>
                        <td className="py-3 px-4 text-right font-semibold text-emerald-600">
                          {fmt(r.usable_church_funds)}
                        </td>
                        <td className="py-3 px-4 text-right">
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              openRecord(r.id);
                            }}
                            className="p-1.5 rounded-lg hover:bg-primary-500/10 dark:hover:bg-primary-500/10 text-primary-600"
                            title="Open"
                          >
                            {r.status === 'draft' ? (
                              <Edit3 className="w-3.5 h-3.5" />
                            ) : (
                              <Eye className="w-3.5 h-3.5" />
                            )}
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Approvals Tag */}
      {activeTab === 'approvals' && (
        <div className="space-y-3">
          {pendingRecords.length === 0 ? (
            <div className="rounded-2xl bg-secondary-system-grouped-background border border-black/[0.06] dark:border-white/[0.08] p-12 text-center">
              <CheckCircle2 className="w-10 h-10 mx-auto mb-3 text-emerald-400" />
              <p className="text-footnote font-medium text-label">All caught up</p>
              <p className="text-caption-1 text-tertiary-label mt-1">No records pending approval</p>
            </div>
          ) : (
            <div className="space-y-2">
              {pendingRecords.map((r) => (
                <div
                  key={r.id}
                  className="rounded-xl bg-secondary-system-grouped-background border border-black/[0.06] dark:border-white/[0.08] p-4 hover:shadow-card transition-shadow cursor-pointer"
                  onClick={() => openRecord(r.id)}
                >
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-4">
                      <div className="w-10 h-10 rounded-xl bg-amber-50 dark:bg-amber-900/20 flex items-center justify-center">
                        <Send className="w-5 h-5 text-amber-500" />
                      </div>
                      <div>
                        <p className="text-footnote font-semibold text-label">
                          {fdate(r.record_date)}
                        </p>
                        <p className="text-caption-2 text-tertiary-label">
                          by {r.submitted_by_name || 'Unknown'} ·{' '}
                          {r.submitted_at ? fdatetime(r.submitted_at) : ''}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-4">
                      <p className="text-footnote font-semibold text-emerald-600">
                        {fmt(r.total_income)}
                      </p>
                      <Eye className="w-4 h-4 text-tertiary-label" />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Reports Tag */}
      {activeTab === 'reports' && (
        <div className="space-y-4">
          <div className="flex items-center gap-2 flex-wrap">
            <input
              type="date"
              value={rptFrom}
              onChange={(e) => setRptFrom(e.target.value)}
              className="px-3 py-1.5 rounded-xl border border-black/[0.06] dark:border-white/[0.08] bg-secondary-system-grouped-background text-caption-1"
            />
            <span className="text-caption-1 text-tertiary-label">to</span>
            <input
              type="date"
              value={rptTo}
              onChange={(e) => setRptTo(e.target.value)}
              className="px-3 py-1.5 rounded-xl border border-black/[0.06] dark:border-white/[0.08] bg-secondary-system-grouped-background text-caption-1"
            />
            <button
              onClick={exportPDF}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-caption-1 font-medium bg-system-fill text-secondary-label hover:bg-system-gray-4 transition-colors"
            >
              <Download className="w-3 h-3" /> PDF
            </button>
            <button
              onClick={exportCSV}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-caption-1 font-medium bg-system-fill text-secondary-label hover:bg-system-gray-4 transition-colors"
            >
              <Download className="w-3 h-3" /> CSV
            </button>
          </div>
          {summary ? (
            <>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                {[
                  { label: 'Days Recorded', value: summary.day_count, icon: Calendar },
                  {
                    label: 'Morning Total',
                    value: fmt(summary.total_morning),
                    icon: ArrowUpCircle
                  },
                  {
                    label: 'Afternoon Total',
                    value: fmt(summary.total_afternoon),
                    icon: ArrowUpCircle
                  },
                  { label: 'Tithes Total', value: fmt(summary.total_tithes), icon: HandCoins }
                ].map((card) => (
                  <div
                    key={card.label}
                    className="rounded-xl border border-black/[0.06] dark:border-white/[0.08] bg-secondary-system-grouped-background p-4"
                  >
                    <div className="flex items-center justify-between mb-1">
                      <span className="text-caption-2 font-semibold text-tertiary-label">
                        {card.label}
                      </span>
                      <card.icon className="w-4 h-4 text-tertiary-label" />
                    </div>
                    <p className="text-headline font-semibold text-label">{card.value}</p>
                  </div>
                ))}
              </div>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                {[
                  { label: 'Total Income', value: fmt(summary.total_income), color: 'indigo' },
                  {
                    label: 'Mission Fund (10%)',
                    value: fmt(summary.total_mission),
                    color: 'amber'
                  },
                  { label: 'Bishop Fund (10%)', value: fmt(summary.total_bishop), color: 'rose' },
                  { label: 'Total Expenses', value: fmt(summary.total_expenses), color: 'rose' }
                ].map((card) => (
                  <div
                    key={card.label}
                    className="rounded-xl border border-black/[0.06] dark:border-white/[0.08] bg-secondary-system-grouped-background p-4"
                  >
                    <span className="text-caption-2 font-semibold text-tertiary-label">
                      {card.label}
                    </span>
                    <p className={`text-headline font-semibold ${cardTone(card.color).value} mt-1`}>
                      {card.value}
                    </p>
                  </div>
                ))}
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="rounded-xl border border-black/[0.06] dark:border-white/[0.08] bg-secondary-system-grouped-background p-4">
                  <span className="text-caption-2 font-semibold text-tertiary-label">
                    Usable Church Funds
                  </span>
                  <p className="text-headline font-semibold text-emerald-600 mt-1">
                    {fmt(summary.total_usable)}
                  </p>
                </div>
                <div className="rounded-xl border border-black/[0.06] dark:border-white/[0.08] bg-secondary-system-grouped-background p-4">
                  <span className="text-caption-2 font-semibold text-tertiary-label">
                    Net Balance
                  </span>
                  <p className="text-headline font-semibold text-emerald-600 mt-1">
                    {fmt(summary.total_usable - summary.total_expenses)}
                  </p>
                </div>
              </div>
            </>
          ) : (
            <div className="flex items-center justify-center py-12">
              <Loader2 className="w-5 h-5 animate-spin text-primary-600" />
            </div>
          )}
        </div>
      )}

      {/* Contributions Tag */}
      {activeTab === 'contributions' && (
        <div className="rounded-2xl border border-black/[0.06] dark:border-white/[0.08] bg-secondary-system-grouped-background p-4">
          <ContributionsView allMembers={allMembers} showMessage={showMessage} />
        </div>
      )}

      {/* Dashboard Tag */}
      {activeTab === 'dashboard' &&
        (dbLoading ? (
          <div className="flex justify-center py-20">
            <Loader2 className="w-8 h-8 animate-spin text-tertiary-label" />
          </div>
        ) : (
          <div className="space-y-6">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-6">
              {[
                {
                  label: 'Finance Tithes',
                  value: `TZS ${financeContributionTotal.toLocaleString()}`,
                  icon: HandCoins,
                  border: 'border-emerald-200/70',
                  darkBorder: 'dark:border-emerald-700',
                  textColor: 'text-emerald-600',
                  darkText: 'dark:text-emerald-400',
                  iconColor: 'text-emerald-500'
                },
                {
                  label: 'All Contributions',
                  value: `TZS ${allContributionTotal.toLocaleString()}`,
                  icon: HandCoins,
                  border: 'border-violet-200/70',
                  darkBorder: 'dark:border-violet-700',
                  textColor: 'text-violet-600',
                  darkText: 'dark:text-violet-400',
                  iconColor: 'text-violet-500'
                },
                {
                  label: 'Finance Income',
                  value: `TZS ${financeIncomeTotal.toLocaleString()}`,
                  icon: DollarSign,
                  border: 'border-blue-200/70',
                  darkBorder: 'dark:border-blue-700',
                  textColor: 'text-blue-600',
                  darkText: 'dark:text-blue-400',
                  iconColor: 'text-blue-500'
                },
                {
                  label: 'Finance Expenses',
                  value: `TZS ${financeExpenseTotal.toLocaleString()}`,
                  icon: AlertCircle,
                  border: 'border-rose-200/70',
                  darkBorder: 'dark:border-rose-700',
                  textColor: 'text-rose-600',
                  darkText: 'dark:text-rose-400',
                  iconColor: 'text-rose-500'
                },
                {
                  label: 'Available Funds',
                  value: `TZS ${(usableFundsTotal - financeExpenseTotal).toLocaleString()}`,
                  icon: Building2,
                  border: 'border-teal-200/70',
                  darkBorder: 'dark:border-teal-700',
                  textColor: 'text-teal-600',
                  darkText: 'dark:text-teal-400',
                  iconColor: 'text-teal-500'
                },
                {
                  label: 'Finance Entries',
                  value: dbData.finance.length.toString(),
                  icon: Building2,
                  border: 'border-blue-200/70',
                  darkBorder: 'dark:border-blue-700',
                  textColor: 'text-blue-600',
                  darkText: 'dark:text-blue-400',
                  iconColor: 'text-blue-500'
                },
                {
                  label: 'Contributors (This Month)',
                  value: new Set(
                    financeMemberContributions.map((c) => c.member_id)
                  ).size.toString(),
                  icon: Users,
                  border: 'border-violet-200/70',
                  darkBorder: 'dark:border-violet-700',
                  textColor: 'text-violet-600',
                  darkText: 'dark:text-violet-400',
                  iconColor: 'text-violet-500'
                },
                {
                  label: 'Total Members',
                  value: dbData.members.toLocaleString(),
                  icon: Users,
                  border: 'border-amber-200/70',
                  darkBorder: 'dark:border-amber-700',
                  textColor: 'text-amber-600',
                  darkText: 'dark:text-amber-400',
                  iconColor: 'text-amber-500'
                }
              ].map((card, i) => (
                <div
                  key={i}
                  className={`rounded-2xl border ${card.border} bg-secondary-system-grouped-background dark:bg-white/[0.04] ${card.darkBorder} p-4 shadow-card`}
                >
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-caption-1 font-medium text-secondary-label ">
                      {card.label}
                    </span>
                    <card.icon className={`w-4 h-4 ${card.iconColor}`} />
                  </div>
                  <p className={`text-title-1 font-semibold ${card.textColor} ${card.darkText}`}>
                    {card.value}
                  </p>
                </div>
              ))}
            </div>

            {/* ── Charts ──────────────────────────────────────────────── */}
            {(() => {
              const monthly = {};
              dbData.finance.forEach((r) => {
                if (!r.record_date) return;
                const m = r.record_date.slice(0, 7);
                if (!monthly[m]) monthly[m] = { month: m, Income: 0, Tithes: 0, Usable: 0 };
                monthly[m].Income += Number(r.total_income || 0);
                monthly[m].Tithes += Number(r.total_tithes || 0);
                monthly[m].Usable += Number(r.usable_church_funds || 0);
              });
              const monthlyData = Object.values(monthly).sort((a, b) =>
                a.month.localeCompare(b.month)
              );
              const monthLabels = {
                '01': 'Jan',
                '02': 'Feb',
                '03': 'Mar',
                '04': 'Apr',
                '05': 'May',
                '06': 'Jun',
                '07': 'Jul',
                '08': 'Aug',
                '09': 'Sep',
                10: 'Oct',
                11: 'Nov',
                12: 'Dec'
              };
              monthlyData.forEach((d) => {
                const parts = d.month.split('-');
                d.name = monthLabels[parts[1]] || parts[1];
              });

              const expensesByCat = {};
              allExpenses.forEach((e) => {
                const cat = e.category || 'Other';
                expensesByCat[cat] = (expensesByCat[cat] || 0) + Number(e.amount);
              });
              const expenseData = Object.entries(expensesByCat).map(([name, total]) => ({
                name,
                total
              }));

              const contribByType = {};
              dbData.memberContributions.forEach((c) => {
                const t = c.contribution_type_name || 'Other';
                contribByType[t] = (contribByType[t] || 0) + Number(c.amount);
              });
              const contribTypeData = Object.entries(contribByType).map(([name, total]) => ({
                name,
                total
              }));
              const CHART_COLORS = [
                '#0f766e',
                '#14a896',
                '#5eead4',
                '#94a3b8',
                '#64748b',
                '#334155',
                '#f59e0b',
                '#e11d48'
              ];

              return (
                <div className="space-y-6">
                  {monthlyData.length > 0 && (
                    <div className="rounded-2xl border border-black/[0.06] bg-secondary-system-grouped-background dark:border-white/[0.08] p-5 shadow-card">
                      <h3 className="font-semibold text-label mb-4 flex items-center gap-2">
                        <TrendingUp className="w-4 h-4 text-secondary-label" />
                        Monthly income
                      </h3>
                      <ResponsiveContainer width="100%" height={260}>
                        <AreaChart
                          data={monthlyData}
                          margin={{ top: 5, right: 20, left: 0, bottom: 5 }}
                        >
                          <defs>
                            <linearGradient id="mi" x1="0" y1="0" x2="0" y2="1">
                              <stop offset="5%" stopColor="#14a896" stopOpacity={0.3} />
                              <stop offset="95%" stopColor="#14a896" stopOpacity={0} />
                            </linearGradient>
                            <linearGradient id="mt" x1="0" y1="0" x2="0" y2="1">
                              <stop offset="5%" stopColor="#94a3b8" stopOpacity={0.28} />
                              <stop offset="95%" stopColor="#94a3b8" stopOpacity={0} />
                            </linearGradient>
                            <linearGradient id="mu" x1="0" y1="0" x2="0" y2="1">
                              <stop offset="5%" stopColor="#10b981" stopOpacity={0.3} />
                              <stop offset="95%" stopColor="#10b981" stopOpacity={0} />
                            </linearGradient>
                          </defs>
                          <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--separator))" />
                          <XAxis
                            dataKey="name"
                            tick={{ fontSize: 11, fill: 'rgb(var(--secondary-label))' }}
                          />
                          <YAxis
                            tickFormatter={(v) =>
                              Number(v) >= 1e6
                                ? `${(v / 1e6).toFixed(1)}M`
                                : Number(v) >= 1e3
                                  ? `${(v / 1e3).toFixed(0)}K`
                                  : v
                            }
                            tick={{ fontSize: 10, fill: 'rgb(var(--secondary-label))' }}
                            width={55}
                          />
                          <Tooltip
                            formatter={(v) => [`TZS ${Number(v).toLocaleString()}`, undefined]}
                          />
                          <Legend />
                          <Area
                            type="monotone"
                            dataKey="Income"
                            stroke="#14a896"
                            fill="url(#mi)"
                            strokeWidth={2}
                            dot={{ r: 3 }}
                          />
                          <Area
                            type="monotone"
                            dataKey="Tithes"
                            stroke="#94a3b8"
                            fill="url(#mt)"
                            strokeWidth={2}
                            dot={{ r: 3 }}
                          />
                          <Area
                            type="monotone"
                            dataKey="Usable"
                            stroke="#10b981"
                            fill="url(#mu)"
                            strokeWidth={2}
                            dot={{ r: 3 }}
                          />
                        </AreaChart>
                      </ResponsiveContainer>
                    </div>
                  )}

                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                    {expenseData.length > 0 && (
                      <div className="rounded-2xl border border-black/[0.06] bg-secondary-system-grouped-background dark:border-white/[0.08] p-5 shadow-card">
                        <h3 className="font-semibold text-label mb-4 flex items-center gap-2">
                          <TrendingDown className="w-4 h-4 text-rose-500" />
                          Expense Breakdown
                        </h3>
                        <ResponsiveContainer width="100%" height={240}>
                          <RePie>
                            <Pie
                              data={expenseData}
                              dataKey="total"
                              nameKey="name"
                              cx="50%"
                              cy="50%"
                              innerRadius={55}
                              outerRadius={95}
                              paddingAngle={3}
                              label={({ name, percent }) =>
                                `${name} ${(percent * 100).toFixed(0)}%`
                              }
                              labelLine={false}
                            >
                              {expenseData.map((_, i) => (
                                <Cell key={i} fill={CHART_COLORS[i % CHART_COLORS.length]} />
                              ))}
                            </Pie>
                            <Tooltip formatter={(v) => `TZS ${Number(v).toLocaleString()}`} />
                            <Legend />
                          </RePie>
                        </ResponsiveContainer>
                      </div>
                    )}

                    {contribTypeData.length > 0 && (
                      <div className="rounded-2xl border border-black/[0.06] bg-secondary-system-grouped-background dark:border-white/[0.08] p-5 shadow-card">
                        <h3 className="font-semibold text-label mb-4 flex items-center gap-2">
                          <HandCoins className="w-4 h-4 text-violet-500" />
                          Contributions by Type
                        </h3>
                        <ResponsiveContainer width="100%" height={240}>
                          <RePie>
                            <Pie
                              data={contribTypeData}
                              dataKey="total"
                              nameKey="name"
                              cx="50%"
                              cy="50%"
                              innerRadius={55}
                              outerRadius={95}
                              paddingAngle={3}
                              label={({ name, percent }) =>
                                `${name} ${(percent * 100).toFixed(0)}%`
                              }
                              labelLine={false}
                            >
                              {contribTypeData.map((_, i) => (
                                <Cell key={i} fill={CHART_COLORS[i % CHART_COLORS.length]} />
                              ))}
                            </Pie>
                            <Tooltip formatter={(v) => `TZS ${Number(v).toLocaleString()}`} />
                            <Legend />
                          </RePie>
                        </ResponsiveContainer>
                      </div>
                    )}
                  </div>
                </div>
              );
            })()}

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {/* Recent Daily Records Card */}
              <div className="rounded-2xl border border-black/[0.06] bg-secondary-system-grouped-background dark:border-white/[0.08] p-5 shadow-card">
                <h3 className="font-semibold text-label mb-4">Recent Daily Finance Records</h3>
                <div className="overflow-x-auto">
                  <table className="min-w-[560px] text-footnote">
                    <thead>
                      <tr className="border-b border-black/[0.06] dark:border-white/[0.08] text-left">
                        <th className="py-2 px-2 font-semibold text-secondary-label">Date</th>
                        <th className="py-2 px-2 font-semibold text-secondary-label">Status</th>
                        <th className="py-2 px-2 text-right font-semibold text-secondary-label">
                          Income
                        </th>
                        <th className="py-2 px-2 text-right font-semibold text-secondary-label">
                          Expenses
                        </th>
                        <th className="py-2 px-2 text-right font-semibold text-secondary-label">
                          Net Usable
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {dbData.finance.slice(0, 5).map((r) => (
                        <tr
                          key={r.id}
                          className="border-b border-separator/60 dark:border-white/[0.08] hover:bg-system-fill/50 cursor-pointer"
                          onClick={() => openRecord(r.id)}
                        >
                          <td className="py-2.5 px-2 text-label font-medium">
                            {fdate(r.record_date)}
                          </td>
                          <td className="py-2.5 px-2">
                            <StatusBadge status={r.status} />
                          </td>
                          <td className="py-2.5 px-2 text-right font-semibold text-emerald-600">
                            TZS {Number(r.total_income || 0).toLocaleString()}
                          </td>
                          <td className="py-2.5 px-2 text-right text-rose-500">
                            TZS {Number(r.total_expenses || 0).toLocaleString()}
                          </td>
                          <td className="py-2.5 px-2 text-right font-semibold text-primary-700 dark:text-primary-300">
                            TZS {Number(r.usable_church_funds || 0).toLocaleString()}
                          </td>
                        </tr>
                      ))}
                      {dbData.finance.length === 0 && (
                        <tr>
                          <td colSpan={5} className="text-center py-8 text-tertiary-label">
                            No daily records yet this month
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Recent Expenses Card */}
              <div className="rounded-2xl border border-black/[0.06] bg-secondary-system-grouped-background dark:border-white/[0.08] p-5 shadow-card">
                <h3 className="font-semibold text-label mb-4">Recent Expenses</h3>
                <div className="overflow-x-auto">
                  <table className="min-w-[480px] text-footnote">
                    <thead>
                      <tr className="border-b border-black/[0.06] dark:border-white/[0.08] text-left">
                        <th className="py-2 px-2 font-semibold text-secondary-label">Date</th>
                        <th className="py-2 px-2 font-semibold text-secondary-label">Category</th>
                        <th className="py-2 px-2 font-semibold text-secondary-label">
                          Description
                        </th>
                        <th className="py-2 px-2 text-right font-semibold text-secondary-label">
                          Amount
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {allExpenses.slice(0, 5).map((e) => (
                        <tr
                          key={e.id}
                          className="border-b border-separator/60 dark:border-white/[0.08]"
                        >
                          <td className="py-2.5 px-2 text-secondary-label whitespace-nowrap">
                            {fdate(e.date)}
                          </td>
                          <td className="py-2.5 px-2">
                            <span className="text-caption-1 px-1.5 py-0.5 rounded-full bg-rose-100 text-rose-700 dark:bg-rose-900/30 dark:text-rose-400 font-semibold">
                              {e.category}
                            </span>
                          </td>
                          <td
                            className="py-2.5 px-2 text-secondary-label max-w-[150px] truncate"
                            title={e.description}
                          >
                            {e.description || '-'}
                          </td>
                          <td className="py-2.5 px-2 text-right font-semibold text-rose-600">
                            TZS {Number(e.amount || 0).toLocaleString()}
                          </td>
                        </tr>
                      ))}
                      {allExpenses.length === 0 && (
                        <tr>
                          <td colSpan={4} className="text-center py-8 text-tertiary-label">
                            No expenses yet this month
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <div className="rounded-2xl border border-black/[0.06] bg-secondary-system-grouped-background dark:border-white/[0.08] p-5 shadow-card">
                <h3 className="font-semibold text-label mb-4">
                  All Contributions by Type (This Month)
                </h3>
                {(() => {
                  const contributionsByType = {};
                  dbData.memberContributions.forEach((c) => {
                    const type = c.contribution_type_name || 'Other';
                    contributionsByType[type] = (contributionsByType[type] || 0) + Number(c.amount);
                  });
                  const totalContributions = allContributionTotal;

                  return Object.keys(contributionsByType).length === 0 ? (
                    <p className="text-tertiary-label text-footnote py-8 text-center">
                      No contributions this month
                    </p>
                  ) : (
                    <div className="space-y-3">
                      {Object.entries(contributionsByType).map(([type, total]) => (
                        <div
                          key={type}
                          className="flex items-center justify-between py-2 border-b border-separator/60 dark:border-white/[0.08] last:border-0"
                        >
                          <span className="text-footnote font-medium text-secondary-label">
                            {type}
                          </span>
                          <span className="text-footnote font-semibold text-emerald-600">
                            TZS {total.toLocaleString()}
                          </span>
                        </div>
                      ))}
                      <div className="flex items-center justify-between py-2 pt-3 border-t-2 border-black/[0.06] dark:border-white/[0.16]">
                        <span className="text-footnote font-semibold text-label">Total</span>
                        <span className="text-footnote font-semibold text-emerald-600">
                          TZS {totalContributions.toLocaleString()}
                        </span>
                      </div>
                    </div>
                  );
                })()}
              </div>

              <div className="rounded-2xl border border-black/[0.06] bg-secondary-system-grouped-background dark:border-white/[0.08] p-5 shadow-card">
                <h3 className="font-semibold text-label mb-4">Recent Contributions</h3>
                <div className="overflow-x-auto">
                  <table className="w-full text-footnote">
                    <thead>
                      <tr className="border-b border-black/[0.06] dark:border-white/[0.08]">
                        <th className="text-left py-2 px-2 font-semibold text-secondary-label">
                          Member
                        </th>
                        <th className="text-left py-2 px-2 font-semibold text-secondary-label">
                          Type
                        </th>
                        <th className="text-right py-2 px-2 font-semibold text-secondary-label">
                          Amount
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {dbData.memberContributions.slice(0, 10).map((c) => (
                        <tr
                          key={c.id}
                          className="border-b border-separator/60 dark:border-white/[0.08]"
                        >
                          <td className="py-2 px-2 text-label">{c.full_name || 'Unknown'}</td>
                          <td className="py-2 px-2">
                            <span className="text-caption-1 px-1.5 py-0.5 rounded-full bg-primary-500/15 text-primary-700">
                              {c.contribution_type_name}
                            </span>
                          </td>
                          <td className="py-2 px-2 text-right font-semibold text-emerald-600">
                            TZS {Number(c.amount).toLocaleString()}
                          </td>
                        </tr>
                      ))}
                      {dbData.memberContributions.length === 0 && (
                        <tr>
                          <td colSpan={3} className="text-center py-8 text-tertiary-label">
                            No contributions yet this month
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </div>
        ))}
    </div>
  );
};

export default FinanceView;
