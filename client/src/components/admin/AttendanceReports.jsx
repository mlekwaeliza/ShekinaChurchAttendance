import React, { Suspense, lazy, useEffect, useState, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Download, Printer, RefreshCw } from 'lucide-react';
import { adminAPI, analyticsAPI } from '../../services/api';
import { asArray, TABS } from './reports/reportShared';
import { ReportMetrics, ReportTable, reportNumber, reportPercent } from './reports/ReportOverview';
import { formatLocalDate } from '../../utils/date';

// Tab modules split into separate chunks — each tab's code (and its
// data, fetched lazily in batch-4 work) loads only when first visited.
const ExecutiveComparison = lazy(() => import('./ExecutiveComparison'));
const DepartmentsTab = lazy(() => import('./reports/DepartmentsTab'));
const HistoryTab = lazy(() => import('./reports/HistoryTab'));
const MembersTab = lazy(() => import('./reports/MembersTab'));
const SectionsTab = lazy(() => import('./reports/SectionsTab'));

const TabFallback = () => (
  <div className="flex items-center justify-center py-16" aria-label="Loading tab">
    <div className="w-8 h-8 border-4 border-blue-500 border-t-transparent rounded-full animate-spin" />
  </div>
);

/* MetricCard, IntelligenceTable, InsightCard and shared helpers live in
   ./reports/reportShared.jsx — imported above. */

const AttendanceReports = ({
  filterType,
  setFilterType,
  filterValue,
  setFilterValue,
  overviewData,
  overviewLoading,
  serviceTypes = [],
  selectedServiceId,
  onServiceChange,
  loadOverview
}) => {
  const { t } = useTranslation();
  const [activeTab, setActiveTab] = useState('overview');
  const [analytics, setAnalytics] = useState({});
  const [analyticsLoading, setAnalyticsLoading] = useState(true);
  const [departmentsData, setDepartmentsData] = useState([]);
  const [, setDepartmentsLoading] = useState(false);
  const [historicalData, setHistoricalData] = useState({});
  const [comparisonMode] = useState('week');
  const [historicalPeriod, setHistoricalPeriod] = useState('monthly');
  const [secPeriod, setSecPeriod] = useState('month');
  const [secP1Start, setSecP1Start] = useState('');
  const [secP1End, setSecP1End] = useState('');
  const [secP2Start, setSecP2Start] = useState('');
  const [secP2End, setSecP2End] = useState('');
  const [secRankings, setSecRankings] = useState([]);
  const [secHeadLeaders, setSecHeadLeaders] = useState([]);
  const [secLeaderRankings, setSecLeaderRankings] = useState([]);
  const [absentStreaks, setAbsentStreaks] = useState([]);
  const [expandedSectionId, setExpandedSectionId] = useState(null);
  const [showExtraKPIs, setShowExtraKPIs] = useState(false);
  const [sectionSubTab, setSectionSubTab] = useState('overview');
  const [showAllColumns, setShowAllColumns] = useState(false);
  const [secLoading, setSecLoading] = useState(false);
  const [secError, setSecError] = useState(null);
  const [secSearch, setSecSearch] = useState('');
  const [secSortField, setSecSortField] = useState('performance_score');
  const [secSortOrder, setSecSortOrder] = useState('desc');
  const [leadSortField, setLeadSortField] = useState('performance_score');
  const [leadSortOrder, setLeadSortOrder] = useState('desc');
  const [memberSearch, setMemberSearch] = useState('');
  const [memberCategory, setMemberCategory] = useState('all');
  const [memberRiskFilter, setMemberRiskFilter] = useState('all');
  const [memberSectionFilter, setMemberSectionFilter] = useState('');
  const [memberLeaderFilter, setMemberLeaderFilter] = useState('');
  const [selectedMemberDetails, setSelectedMemberDetails] = useState(null);
  const [memberDetailsLoading, setMemberDetailsLoading] = useState(false);
  const [memberDetailsError, setMemberDetailsError] = useState(null);
  const [memberWeeklyMatrix, setMemberWeeklyMatrix] = useState(null);
  const [memberWeeklyMatrixWeeks, setMemberWeeklyMatrixWeeks] = useState([]);
  const [memberWeeklyLoading, setMemberWeeklyLoading] = useState(false);
  const [memberWeeksCount, setMemberWeeksCount] = useState(12);
  const [memberView, setMemberView] = useState('matrix');

  useEffect(() => {
    if (filterValue) loadOverview();
  }, [filterType, filterValue, selectedServiceId, loadOverview]);
  useEffect(() => {
    loadAnalytics();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    selectedServiceId,
    filterType,
    filterValue,
    overviewData?.filterValue,
    overviewData?.requestedFilterValue,
    overviewData?.service_id
  ]);

  const modeToDays = { today: 1, week: 7, month: 30, quarter: 90, year: 365, custom: 30 };
  const toDateStr = (d) => {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  };
  const loadDepartments = async (mode) => {
    setDepartmentsLoading(true);
    try {
      const days = modeToDays[mode] || 30;
      const res = await analyticsAPI.getDepartments(days);
      setDepartmentsData(asArray(res.data));
    } catch (e) {
      console.error('Failed to load departments:', e);
      setDepartmentsData([]);
    } finally {
      setDepartmentsLoading(false);
    }
  };

  // Departments feed the performance tab only — load on first visit, retry
  // on revisit while empty (e.g. after a failed load).
  useEffect(() => {
    if (activeTab === 'performance' && departmentsData.length === 0) {
      loadDepartments(comparisonMode);
    }
  }, [activeTab, comparisonMode, departmentsData.length]); // eslint-disable-line react-hooks/exhaustive-deps

  // NOTE: a legacy loadComparisonData fan-out (getComparison, leader
  // trends, service comparison ×2 each) was removed — it wrote only to
  // write-only state no tab reads, while toggling the page loading flag.
  // The compare tab renders ExecutiveComparison, which fetches its own data.

  const modeToMonths = { daily: 1, weekly: 3, monthly: 12, quarterly: 24, yearly: 60 };

  const loadHistoricalData = async (period) => {
    const months = modeToMonths[period] || 12;
    const end = new Date();
    const start = new Date(end.getFullYear(), end.getMonth() - months, 1);
    try {
      const res = await analyticsAPI.getHistorical({
        startDate: toDateStr(start),
        endDate: toDateStr(end)
      });
      const d = res.data || {};
      const s = d.stats || {};
      const daily = (d.daily || []).map((r) => ({
        date: r.date,
        present_count: r.present || 0,
        absent_count: r.absent || 0,
        excused_count: r.excused || 0,
        total_members: r.total || 0,
        rate: r.rate || 0
      }));
      setHistoricalData({
        highest: s.highest_attendance || 0,
        lowest: s.lowest_attendance || 0,
        average:
          s.total_records > 0 ? Math.round((s.highest_attendance + s.lowest_attendance) / 2) : 0,
        total_records: s.total_records || 0,
        avg_rate: s.avg_rate || 0,
        daily
      });
    } catch (e) {
      setHistoricalData({});
    }
  };

  useEffect(() => {
    loadHistoricalData(historicalPeriod);
  }, [historicalPeriod]); // eslint-disable-line react-hooks/exhaustive-deps

  const getSecDates = (period) => {
    const now = new Date();
    let cStart, cEnd, pStart, pEnd;
    switch (period) {
      case 'week': {
        const dow = now.getDay();
        const mon = new Date(now);
        mon.setDate(now.getDate() - (dow === 0 ? 6 : dow - 1));
        const sun = new Date(mon);
        sun.setDate(mon.getDate() + 6);
        const pMon = new Date(mon);
        pMon.setDate(mon.getDate() - 7);
        const pSun = new Date(sun);
        pSun.setDate(sun.getDate() - 7);
        cStart = toDateStr(mon);
        cEnd = toDateStr(sun);
        pStart = toDateStr(pMon);
        pEnd = toDateStr(pSun);
        break;
      }
      case 'month': {
        const y = now.getFullYear(),
          m = now.getMonth();
        cStart = toDateStr(new Date(y, m, 1));
        cEnd = toDateStr(new Date(y, m + 1, 0));
        pStart = toDateStr(new Date(y, m - 1, 1));
        pEnd = toDateStr(new Date(y, m, 0));
        break;
      }
      case 'quarter': {
        const q = Math.floor(now.getMonth() / 3);
        cStart = toDateStr(new Date(now.getFullYear(), q * 3, 1));
        cEnd = toDateStr(new Date(now.getFullYear(), q * 3 + 3, 0));
        pStart = toDateStr(new Date(now.getFullYear(), q * 3 - 3, 1));
        pEnd = toDateStr(new Date(now.getFullYear(), q * 3, 0));
        break;
      }
      case 'year': {
        cStart = `${now.getFullYear()}-01-01`;
        cEnd = `${now.getFullYear()}-12-31`;
        pStart = `${now.getFullYear() - 1}-01-01`;
        pEnd = `${now.getFullYear() - 1}-12-31`;
        break;
      }
      case 'custom': {
        if (secP1Start && secP1End && secP2Start && secP2End) {
          cStart = secP1Start;
          cEnd = secP1End;
          pStart = secP2Start;
          pEnd = secP2End;
        } else return null;
        break;
      }
      default:
        return null;
    }
    return { cStart, cEnd, pStart, pEnd };
  };

  const loadSectionIntelligence = async () => {
    const dates = getSecDates(secPeriod);
    if (!dates) return;
    setSecLoading(true);
    setSecError(null);
    try {
      const [rankingsRes, headLeadersRes, leaderRankingsRes, streaksRes] = await Promise.all([
        analyticsAPI.getSectionRankings(90, dates.cStart, dates.cEnd, dates.pStart, dates.pEnd),
        analyticsAPI.getHeadLeaderAnalytics(90, dates.cStart, dates.cEnd),
        analyticsAPI.getLeaderRankings(90, dates.cStart, dates.cEnd, dates.pStart, dates.pEnd),
        analyticsAPI.getAbsentStreaks(100)
      ]);
      setSecRankings(asArray(rankingsRes.data));
      setSecHeadLeaders(asArray(headLeadersRes.data));
      setSecLeaderRankings(asArray(leaderRankingsRes.data));
      setAbsentStreaks(asArray(streaksRes.data));
    } catch (e) {
      console.error('Failed to load section intelligence:', e);
      setSecError(e.message || 'Failed to load Section Intelligence data');
    } finally {
      setSecLoading(false);
    }
  };

  // Section intelligence feeds the performance tab only — fetch on first
  // visit and whenever its period inputs change while visiting.
  const secLoadedSigRef = useRef('');
  const secSig = [secPeriod, secP1Start, secP1End, secP2Start, secP2End].join('|');
  useEffect(() => {
    if (activeTab !== 'performance') return;
    if (secPeriod === 'custom' && !(secP1Start && secP1End && secP2Start && secP2End)) return;
    if (secLoadedSigRef.current === secSig) return;
    secLoadedSigRef.current = secSig;
    loadSectionIntelligence();
  }, [activeTab, secSig, secPeriod, secP1Start, secP1End, secP2Start, secP2End]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (secPeriod === 'custom' && !secP1Start) {
      const now = new Date();
      const y = now.getFullYear(),
        m = now.getMonth();
      const firstCur = toDateStr(new Date(y, m, 1));
      const lastCur = toDateStr(new Date(y, m + 1, 0));
      const firstPrev = toDateStr(new Date(y, m - 1, 1));
      const lastPrev = toDateStr(new Date(y, m, 0));
      setSecP1Start(firstCur);
      setSecP1End(lastCur);
      setSecP2Start(firstPrev);
      setSecP2End(lastPrev);
    }
  }, [secPeriod, secP1Start]);

  // Lazy extras (members/history tabs) load once per filter signature.
  // The signature mirrors the core reload triggers so a filter change
  // invalidates visited tabs and the next visit refetches.
  const lazySigRef = useRef('');
  const lazyLoadedRef = useRef({});
  const lazySignature = [filterType, filterValue, selectedServiceId].join('|');
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;

  const loadAnalytics = async () => {
    setAnalyticsLoading(true);
    try {
      const endDate = new Date().toISOString().split('T')[0];
      const startDate90 = new Date(Date.now() - 90 * 86400000).toISOString().split('T')[0];

      // Core set only — every key here is rendered (performance tab +
      // shared insights used by members/ai tabs). Dropped from the old
      // 20-request fan-out: 10 payloads no tab reads (trends, anomalies,
      // demographics, engagement scores, dashboard metrics, growth index,
      // head-leader analytics, risk, prev-period leader metrics/retention).
      // memberIntelligence + yearOverYear load lazily per tab below.
      const results = await Promise.allSettled([
        adminAPI.getLeaderPerformance(startDate90, endDate),
        analyticsAPI.getSectionRankings(90),
        analyticsAPI.getLeaderRankings(90)
      ]);
      const ok = (i) => (results[i].status === 'fulfilled' ? results[i].value?.data : null);
      const core = {
        leaderMetrics: asArray(ok(0)),
        sectionRankings: asArray(ok(1)),
        leaderRankings: asArray(ok(2))
      };
      const sigChanged = lazySigRef.current !== lazySignature;
      setAnalytics((prev) => ({
        ...core,
        // Keep visited-tab extras across identical-signature reloads so the
        // current tab doesn't blank while core refreshes.
        ...(prev && !sigChanged
          ? { memberIntelligence: prev.memberIntelligence, yearOverYear: prev.yearOverYear }
          : {})
      }));
      lazySigRef.current = lazySignature;
      // A filter change landing while visiting a lazy tab refreshes its extras.
      if (sigChanged) {
        if (activeTabRef.current === 'members') await loadMembersIntelligence();
        if (activeTabRef.current === 'history') await loadHistoryExtras();
      }
    } catch (e) {
      console.error('Failed to load analytics:', e);
    } finally {
      setAnalyticsLoading(false);
    }
  };

  const loadMembersIntelligence = async () => {
    try {
      const res = await analyticsAPI.getMemberIntelligence(180, null, null, selectedServiceId);
      setAnalytics((prev) => ({ ...prev, memberIntelligence: asArray(res.data) }));
    } catch (e) {
      console.error('Failed to load member intelligence:', e);
    }
  };

  const loadHistoryExtras = async () => {
    try {
      const res = await analyticsAPI.getYearOverYear();
      setAnalytics((prev) => ({ ...prev, yearOverYear: asArray(res.data) }));
    } catch (e) {
      console.error('Failed to load year-over-year:', e);
    }
  };

  const ensureLazyExtras = (tab) => {
    const key = `${tab}|${lazySignature}`;
    if (lazyLoadedRef.current[key]) return;
    lazyLoadedRef.current[key] = true;
    if (tab === 'members') loadMembersIntelligence();
    if (tab === 'history') loadHistoryExtras();
  };

  const loadMemberWeeklyMatrix = async (numWeeks = memberWeeksCount) => {
    setMemberWeeklyLoading(true);
    try {
      const params = { serviceId: selectedServiceId, weeks: numWeeks };
      const res = await analyticsAPI.getMemberWeeklyMatrix(params);
      setMemberWeeklyMatrix(res.data.matrix || []);
      setMemberWeeklyMatrixWeeks(res.data.weeks || []);
    } catch (e) {
      console.error('Failed to load weekly matrix:', e);
      setMemberWeeklyMatrix([]);
    } finally {
      setMemberWeeklyLoading(false);
    }
  };

  useEffect(() => {
    if (activeTab === 'members') {
      loadMemberWeeklyMatrix(memberWeeksCount);
      ensureLazyExtras('members');
    }
    if (activeTab === 'history') ensureLazyExtras('history');
  }, [activeTab, selectedServiceId, filterType, filterValue]); // eslint-disable-line react-hooks/exhaustive-deps

  const stats = overviewData?.stats || {};
  const currentService = serviceTypes.find((s) => s.id === selectedServiceId);
  const serviceLabel =
    selectedServiceId === 'all' ? 'All Services' : currentService?.name || 'Service';
  const totalPresent = Number(stats.present || 0);
  const totalAbsent = Number(stats.absent || 0);
  const totalExcused = Number(stats.excused || 0);
  const totalMembers = totalPresent + totalAbsent + totalExcused;
  const attendanceRate = totalMembers > 0 ? Math.round((totalPresent / totalMembers) * 100) : 0;
  const openMemberAttendanceDetails = async (member) => {
    setSelectedMemberDetails({ member, records: [], stats: null, date_range: null });
    setMemberDetailsLoading(true);
    setMemberDetailsError(null);
    try {
      const res = await analyticsAPI.getMemberAttendanceDetails(member.id, 180, selectedServiceId);
      setSelectedMemberDetails(res.data);
    } catch (error) {
      setMemberDetailsError(
        error.response?.data?.error || 'Failed to load member attendance details'
      );
      setSelectedMemberDetails({ member, records: [], stats: null, date_range: null });
    } finally {
      setMemberDetailsLoading(false);
    }
  };

  const sectionRankings = useMemo(
    () => analytics.sectionRankings || [],
    [analytics.sectionRankings]
  );
  const leaderRankData = useMemo(() => {
    const source = analytics.leaderRankings?.length
      ? analytics.leaderRankings
      : analytics.leaderMetrics;
    if (!source?.length) return [];
    return [...source]
      .map((row) => ({
        ...row,
        attendance_rate: row.attendance_rate ?? row.avg_rate ?? 0,
        submissions_count: row.submissions_count ?? row.submission_count ?? row.submissions ?? 0
      }))
      .sort((a, b) => (b.attendance_rate || 0) - (a.attendance_rate || 0))
      .slice(0, 20);
  }, [analytics.leaderRankings, analytics.leaderMetrics]);

  const renderTabContent = () => {
    switch (activeTab) {
      case 'overview':
        return renderOverviewTab();
      case 'compare':
        return renderComparisonTab();
      case 'performance':
        return renderPerformanceTab();
      case 'members':
        return renderMembersTab();
      case 'history':
        return renderHistoricalTab();
      default:
        return renderOverviewTab();
    }
  };

  const renderOverviewTab = () => {
    if (!overviewData)
      return (
        <div className="product-surface p-5 text-sm text-secondary-label">
          Choose a period to load attendance records.
        </div>
      );
    const leaders = (overviewData.subleaders || []).map((row) => ({
      ...row,
      present: row.stats?.present,
      absent: row.stats?.absent,
      excused: row.stats?.excused
    }));
    const numberColumn = (label, key) => ({ label, key, format: reportNumber, align: 'right' });
    return (
      <div className="space-y-4">
        {overviewData.usedFallback && (
          <p
            role="status"
            className="rounded-lg border border-separator bg-system-background p-3 text-sm text-secondary-label"
          >
            No marks in {overviewData.requestedFilterValue}. Showing latest recorded week:{' '}
            {overviewData.filterValue}.
          </p>
        )}
        <ReportMetrics
          metrics={[
            { label: 'Present marks', value: reportNumber(totalPresent) },
            { label: 'Absent marks', value: reportNumber(totalAbsent) },
            { label: 'Excused marks', value: reportNumber(totalExcused) },
            { label: 'Attendance rate', value: totalMembers ? reportPercent(attendanceRate) : '—' },
            {
              label: 'Leaders who submitted',
              value: `${reportNumber(stats.total_submitted_leaders)} / ${reportNumber(stats.total_leaders)}`
            }
          ]}
        />
        <ReportTable
          title="Attendance by leader"
          note="Recorded marks and submission dates in the selected period."
          rows={leaders}
          columns={[
            { label: 'Leader', key: 'leader_name', format: (v) => v || '—' },
            { label: 'Section', key: 'section_name', format: (v) => v || '—' },
            numberColumn('Present', 'present'),
            numberColumn('Absent', 'absent'),
            numberColumn('Excused', 'excused'),
            numberColumn('Submission days', 'submissions_count')
          ]}
        />
      </div>
    );
  };

  const renderComparisonTab = () => {
    return <ExecutiveComparison />;
  };

  const renderPerformanceTab = () => {
    return (
      <div className="space-y-4">
        {renderSectionsTab()}
        {renderDepartmentsTab()}
      </div>
    );
  };

  const renderSectionsTab = () => (
    <SectionsTab
      data={{
        secRankings,
        secHeadLeaders,
        secLeaderRankings,
        absentStreaks,
        secPeriod,
        secP1Start,
        secP1End,
        secP2Start,
        secP2End,
        secLoading,
        secError,
        secSearch,
        secSortField,
        secSortOrder,
        leadSortField,
        leadSortOrder,
        expandedSectionId,
        showExtraKPIs,
        sectionSubTab,
        showAllColumns,
        leaderRankData
      }}
      actions={{
        setSecPeriod,
        setSecP1Start,
        setSecP1End,
        setSecP2Start,
        setSecP2End,
        setSecSearch,
        setShowExtraKPIs,
        setSectionSubTab,
        setShowAllColumns,
        setExpandedSectionId,
        setSecSortField,
        setSecSortOrder,
        setLeadSortField,
        setLeadSortOrder
      }}
    />
  );

  const renderDepartmentsTab = () => <DepartmentsTab departmentsData={departmentsData} />;

  const renderMembersTab = () => (
    <MembersTab
      data={{
        memberIntelligence: asArray(analytics.memberIntelligence),
        sectionRankings,
        memberCategory,
        memberRiskFilter,
        memberSectionFilter,
        memberLeaderFilter,
        memberSearch,
        memberView,
        memberWeeksCount,
        memberWeeklyMatrix,
        memberWeeklyMatrixWeeks,
        memberWeeklyLoading,
        selectedMemberDetails,
        memberDetailsLoading,
        memberDetailsError,
        serviceLabel
      }}
      actions={{
        setMemberCategory,
        setMemberSearch,
        setMemberRiskFilter,
        setMemberSectionFilter,
        setMemberLeaderFilter,
        setMemberView,
        setMemberWeeksCount,
        loadMemberWeeklyMatrix,
        openMemberAttendanceDetails,
        setSelectedMemberDetails
      }}
    />
  );

  const renderHistoricalTab = () => (
    <HistoryTab
      historicalData={historicalData}
      historicalPeriod={historicalPeriod}
      onPeriodChange={setHistoricalPeriod}
      yearOverYear={analytics.yearOverYear}
    />
  );

  const downloadCurrentReport = () => {
    if (activeTab === 'members') {
      window.dispatchEvent(new Event('member-intelligence-download-pdf'));
      return;
    }
    window.print();
  };

  const changePeriod = (type) => {
    const now = new Date();
    const today = formatLocalDate(now);
    let value = today;
    if (type === 'monthly') value = today.slice(0, 7);
    if (type === 'yearly') value = today.slice(0, 4);
    if (type === 'weekly') {
      const thursday = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
      thursday.setUTCDate(thursday.getUTCDate() + 4 - (thursday.getUTCDay() || 7));
      const start = new Date(Date.UTC(thursday.getUTCFullYear(), 0, 1));
      value = `${thursday.getUTCFullYear()}-W${String(Math.ceil(((thursday - start) / 86400000 + 1) / 7)).padStart(2, '0')}`;
    }
    setFilterType(type);
    setFilterValue(value);
  };
  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="workspace-kicker mb-1">Attendance</p>
          <h1 className="workspace-heading">Attendance reports</h1>
          <p className="mt-1.5 text-sm text-secondary-label">
            Recorded attendance, submissions and detailed history.
          </p>
        </div>
        <div className="workspace-toolbar">
          <button type="button" onClick={downloadCurrentReport} className="btn-secondary">
            <Download className="h-4 w-4" /> PDF
          </button>
          <button type="button" onClick={() => window.print()} className="btn-secondary">
            <Printer className="h-4 w-4" /> Print
          </button>
          <button
            type="button"
            onClick={() => {
              loadOverview();
              loadAnalytics();
            }}
            className="btn-secondary"
          >
            <RefreshCw className="h-4 w-4" /> Refresh
          </button>
        </div>
      </header>
      {activeTab === 'overview' ? (
        <section
          aria-label="Attendance filters"
          className="product-surface grid grid-cols-1 gap-3 p-4 sm:grid-cols-3"
        >
          <label className="text-footnote font-semibold text-label">
            Service
            <select
              className="select mt-1.5"
              value={selectedServiceId}
              onChange={(e) =>
                onServiceChange(e.target.value === 'all' ? 'all' : Number(e.target.value))
              }
            >
              <option value="all">All services</option>
              {serviceTypes.map((service) => (
                <option key={service.id} value={service.id}>
                  {service.name}
                </option>
              ))}
            </select>
          </label>
          <label className="text-footnote font-semibold text-label">
            Period
            <select
              className="select mt-1.5"
              value={filterType}
              onChange={(e) => changePeriod(e.target.value)}
            >
              <option value="daily">Day</option>
              <option value="weekly">Week</option>
              <option value="monthly">Month</option>
              <option value="yearly">Year</option>
            </select>
          </label>
          <label className="text-footnote font-semibold text-label">
            Select period
            <input
              className="input mt-1.5"
              type={
                filterType === 'weekly'
                  ? 'week'
                  : filterType === 'monthly'
                    ? 'month'
                    : filterType === 'yearly'
                      ? 'number'
                      : 'date'
              }
              min={filterType === 'yearly' ? 2000 : undefined}
              max={filterType === 'yearly' ? 2100 : undefined}
              value={filterValue || ''}
              onChange={(e) => setFilterValue(e.target.value)}
            />
          </label>
        </section>
      ) : null}

      {/* ── Primary Navigation (6 tabs) ── */}
      <div className="tab-pills overflow-x-auto">
        {TABS.map((tab) => (
          <button
            key={tab.id}
            onClick={() => setActiveTab(tab.id)}
            type="button"
            aria-pressed={activeTab === tab.id}
            className={`tab-pill whitespace-nowrap ${activeTab === tab.id ? 'active' : ''}`}
          >
            <tab.icon className="h-3 w-3" />
            {t(`attendance.tabs.${tab.id}`, tab.label)}
          </button>
        ))}
      </div>

      {(activeTab === 'overview' ? overviewLoading : analyticsLoading) ? (
        <TabFallback />
      ) : (
        <div>
          <Suspense fallback={<TabFallback />}>{renderTabContent()}</Suspense>
        </div>
      )}
    </div>
  );
};

export default AttendanceReports;
