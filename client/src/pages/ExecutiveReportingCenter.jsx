import { useState, useEffect, useCallback, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import { adminAPI } from '../services/api';
import { useToast } from '../context/ToastContext';
import ReportOverview from '../components/admin/reports/ReportOverview';
import { formatLocalDate, addDays } from '../utils/date';
import AnnualReview from '../components/admin/reports/AnnualReview';
import { Download, FileText, RefreshCw, Presentation } from 'lucide-react';

const REPORT_TYPES = [
  { id: 'annual', label: 'Annual Review' },
  { id: 'attendance', label: 'Attendance' },
  { id: 'membership', label: 'Membership' },
  { id: 'leadership', label: 'Leadership' },
  { id: 'finance', label: 'Finance' },
  { id: 'evangelism', label: 'Outreach' },
  { id: 'newMembers', label: 'New Members' },
  { id: 'homeCells', label: 'Home Cells' },
  { id: 'children', label: 'Children' }
];

export default function ExecutiveReportingCenter() {
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedReport = searchParams.get('report');
  const activeReport = REPORT_TYPES.some((type) => type.id === requestedReport)
    ? requestedReport
    : 'attendance';
  const activeLabel = REPORT_TYPES.find((type) => type.id === activeReport)?.label;
  const requestId = useRef(0);
  const [loading, setLoading] = useState(true);
  const [reportData, setReportData] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [startDate, setStartDate] = useState(formatLocalDate(addDays(new Date(), -90)));
  const [endDate, setEndDate] = useState(formatLocalDate());
  const [reportYear, setReportYear] = useState(() => {
    const requested = Number(searchParams.get('year'));
    return Number.isInteger(requested) && requested >= 2000 && requested <= 2100
      ? requested
      : new Date().getFullYear();
  });
  const [exporting, setExporting] = useState(false);
  const { showToast } = useToast();

  const loadReport = useCallback(async () => {
    const id = ++requestId.current;
    if (activeReport !== 'annual' && (!startDate || !endDate || startDate > endDate)) {
      setReportData(null);
      setLoadError('Choose a valid start and end date.');
      setLoading(false);
      return;
    }
    try {
      setLoading(true);
      setLoadError('');
      setReportData(null);
      const params = { start_date: startDate, end_date: endDate };
      let response;

      switch (activeReport) {
        case 'annual':
          response = await adminAPI.reports.getAnnual(reportYear);
          break;
        case 'attendance':
          response = await adminAPI.reports.getAttendance(params);
          break;
        case 'membership':
          response = await adminAPI.reports.getMembership(params);
          break;
        case 'leadership':
          response = await adminAPI.reports.getLeadership(params);
          break;
        case 'finance':
          response = await adminAPI.reports.getFinance(params);
          break;
        case 'evangelism':
          response = await adminAPI.reports.getEvangelism(params);
          break;
        case 'newMembers':
          response = await adminAPI.reports.getNewMembers(params);
          break;
        case 'homeCells':
          response = await adminAPI.reports.getHomeCells(params);
          break;
        case 'children':
          response = await adminAPI.reports.getChildren(params);
          break;
        default:
          response = await adminAPI.reports.getAttendance(params);
      }

      if (id === requestId.current) setReportData(response.data);
    } catch (error) {
      if (id !== requestId.current) return;
      console.error('Failed to load report:', error);
      const message = error.message || 'Failed to load report';
      setLoadError(message);
      showToast(message, 'error');
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, [activeReport, endDate, reportYear, showToast, startDate]);

  useEffect(() => {
    loadReport();
  }, [loadReport]);

  const handleExport = async () => {
    try {
      setExporting(true);
      const params = new URLSearchParams({ start_date: startDate, end_date: endDate });
      window.open(
        `/api/admin/reports/export/${activeReport}?${params.toString()}`,
        '_blank',
        'noopener,noreferrer'
      );
      showToast('Export started', 'success');
    } catch (error) {
      showToast('Export failed', 'error');
    } finally {
      setExporting(false);
    }
  };

  const handlePDFExport = async () => {
    if (!reportData) {
      showToast('No data to export', 'error');
      return;
    }

    try {
      const { PDFReportGenerator } = await import('../utils/pdfReportGenerator');
      const generator = new PDFReportGenerator();

      switch (activeReport) {
        case 'annual':
          generator.generateAnnualReport(reportData);
          break;
        case 'attendance':
          generator.generateAttendanceReport(reportData);
          break;
        case 'membership':
          generator.generateMembershipReport(reportData);
          break;
        case 'finance':
          generator.generateFinanceReport(reportData);
          break;
        case 'leadership':
          generator.generateLeadershipReport(reportData);
          break;
        case 'evangelism':
          generator.generateEvangelismReport(reportData);
          break;
        case 'newMembers':
          generator.generateNewMembersReport(reportData);
          break;
        case 'children':
          generator.generateChildrenReport(reportData);
          break;
        case 'homeCells':
          generator.generateHomeCellsReport(reportData);
          break;
        default:
          generator.generateAttendanceReport(reportData);
      }

      generator.save(
        activeReport === 'annual'
          ? `annual_report_${reportYear}.pdf`
          : `${activeReport}_report_${startDate}_to_${endDate}.pdf`
      );
      showToast('PDF exported successfully', 'success');
    } catch (error) {
      console.error('PDF export error:', error);
      showToast('Failed to export PDF', 'error');
    }
  };

  const handlePresentation = async () => {
    if (!reportData) {
      showToast('No data to export', 'error');
      return;
    }
    try {
      setExporting(true);
      const { PresentationGenerator } = await import('../utils/presentationGenerator');
      const gen = new PresentationGenerator();
      gen.setTitle(`${activeReport.charAt(0).toUpperCase() + activeReport.slice(1)} Report`);
      gen[
        activeReport === 'newMembers'
          ? 'generateNewMembersReport'
          : `generate${activeReport.charAt(0).toUpperCase() + activeReport.slice(1)}Report`
      ](reportData);
      gen.save(`${activeReport}_presentation_${startDate}_to_${endDate}.pptx`);
      showToast('Presentation exported successfully', 'success');
    } catch (error) {
      console.error('Presentation export error:', error);
      showToast('Failed to export presentation', 'error');
    } finally {
      setExporting(false);
    }
  };

  const handleFullPresentation = async () => {
    try {
      setExporting(true);
      showToast('Generating full presentation...', 'info');
      const params =
        activeReport === 'annual'
          ? { start_date: `${reportYear}-01-01`, end_date: `${reportYear}-12-31` }
          : { start_date: startDate, end_date: endDate };
      const allData = await Promise.allSettled([
        adminAPI.reports.getAttendance(params),
        adminAPI.reports.getMembership(params),
        adminAPI.reports.getLeadership(params),
        adminAPI.reports.getFinance(params),
        adminAPI.reports.getEvangelism(params),
        adminAPI.reports.getNewMembers(params),
        adminAPI.reports.getHomeCells(params),
        adminAPI.reports.getChildren(params)
      ]);
      const keys = [
        'attendance',
        'membership',
        'leadership',
        'finance',
        'evangelism',
        'newMembers',
        'homeCells',
        'children'
      ];
      const dataObj = {};
      allData.forEach((result, i) => {
        dataObj[keys[i]] = { data: result.status === 'fulfilled' ? result.value.data : null };
      });
      const { PresentationGenerator } = await import('../utils/presentationGenerator');
      const gen = new PresentationGenerator();
      gen.generateFullPresentation(dataObj);
      gen.save(`full_executive_presentation_${startDate}_to_${endDate}.pptx`);
      showToast('Full presentation exported successfully', 'success');
    } catch (error) {
      console.error('Full presentation error:', error);
      showToast('Failed to export full presentation', 'error');
    } finally {
      setExporting(false);
    }
  };

  const currentYear = new Date().getFullYear();
  const yearOptions = Array.from({ length: 10 }, (_, index) => currentYear - index);
  if (!yearOptions.includes(reportYear)) yearOptions.push(reportYear);
  yearOptions.sort((a, b) => b - a);

  return (
    <div className="space-y-5 pb-8">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="workspace-kicker mb-1">Administration</p>
          <h1 className="workspace-heading">Church reports</h1>
          <p className="mt-1.5 text-sm text-secondary-label">
            Select a report and reporting period.
          </p>
        </div>
        <div className="workspace-toolbar">
          <button type="button" onClick={loadReport} className="btn-secondary" disabled={loading}>
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </button>
          <details className="relative report-export-menu">
            <summary className="btn-primary cursor-pointer list-none">
              <Download className="h-4 w-4" /> Export
            </summary>
            <div className="absolute right-0 top-full z-30 mt-2 w-52 rounded-lg border border-separator bg-system-background p-1.5 shadow-popover">
              <button
                type="button"
                onClick={handlePDFExport}
                disabled={!reportData || loading || exporting}
                className="btn-ghost w-full justify-start"
              >
                <FileText className="h-4 w-4" /> PDF report
              </button>
              {activeReport !== 'annual' && (
                <>
                  {['attendance', 'membership', 'finance'].includes(activeReport) && (
                    <button
                      type="button"
                      onClick={handleExport}
                      disabled={!reportData || loading || exporting}
                      className="btn-ghost w-full justify-start"
                    >
                      <Download className="h-4 w-4" />{' '}
                      {activeReport === 'membership' ? 'Directory CSV (all records)' : 'CSV data'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handlePresentation}
                    disabled={!reportData || loading || exporting}
                    className="btn-ghost w-full justify-start"
                  >
                    <Presentation className="h-4 w-4" /> Slides
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={handleFullPresentation}
                disabled={exporting || loading}
                className="btn-ghost w-full justify-start"
              >
                <Presentation className="h-4 w-4" /> Full church deck
              </button>
            </div>
          </details>
        </div>
      </header>
      <section
        aria-label="Report filters"
        className="product-surface grid grid-cols-1 gap-3 p-4 sm:grid-cols-2 xl:grid-cols-[minmax(13rem,1fr)_minmax(9rem,1fr)_minmax(9rem,1fr)] xl:items-end"
      >
        <label className="min-w-0 text-footnote font-semibold text-label">
          Report type
          <select
            className="select mt-1.5"
            value={activeReport}
            onChange={(event) =>
              setSearchParams((prev) => {
                const next = new URLSearchParams(prev);
                next.set('report', event.target.value);
                return next;
              })
            }
          >
            {REPORT_TYPES.map((type) => (
              <option key={type.id} value={type.id}>
                {type.label}
              </option>
            ))}
          </select>
        </label>
        {activeReport === 'annual' ? (
          <label className="text-footnote font-semibold text-label">
            Calendar year
            <select
              className="select mt-1.5"
              value={reportYear}
              onChange={(event) => {
                const year = Number(event.target.value);
                setReportYear(year);
                setSearchParams((prev) => {
                  const next = new URLSearchParams(prev);
                  next.set('year', String(year));
                  return next;
                });
              }}
            >
              {yearOptions.map((year) => (
                <option key={year} value={year}>
                  {year}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <>
            <label className="min-w-0 text-footnote font-semibold text-label">
              From
              <input
                type="date"
                value={startDate}
                max={endDate}
                onChange={(event) => setStartDate(event.target.value)}
                className="input mt-1.5"
              />
            </label>
            <label className="min-w-0 text-footnote font-semibold text-label">
              To
              <input
                type="date"
                value={endDate}
                min={startDate}
                max={formatLocalDate()}
                onChange={(event) => setEndDate(event.target.value)}
                className="input mt-1.5"
              />
            </label>
          </>
        )}
      </section>
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <h2 className="text-title-2 font-bold">{activeLabel}</h2>
        <span className="text-xs text-secondary-label tabular-nums">
          {activeReport === 'annual' ? `Calendar year ${reportYear}` : `${startDate} – ${endDate}`}
        </span>
      </div>
      {loading ? (
        <div
          role="status"
          className="product-surface p-10 text-center text-sm text-secondary-label"
        >
          Loading report…
        </div>
      ) : loadError ? (
        <div role="alert" className="product-surface p-5">
          <p className="font-semibold text-rose-700 dark:text-rose-300">
            Could not load this report.
          </p>
          <p className="mt-1 text-sm text-secondary-label">{loadError}</p>
          <button className="btn-secondary mt-3" onClick={loadReport}>
            Try again
          </button>
        </div>
      ) : reportData ? (
        activeReport === 'annual' ? (
          <AnnualReview data={reportData} />
        ) : (
          <ReportOverview reportType={activeReport} data={reportData} />
        )
      ) : (
        <div className="product-surface p-5 text-sm text-secondary-label">
          No report data available.
        </div>
      )}
      {reportData?.generatedAt && (
        <p className="text-xs text-secondary-label">
          Generated {new Date(reportData.generatedAt).toLocaleString()}
        </p>
      )}
    </div>
  );
}
