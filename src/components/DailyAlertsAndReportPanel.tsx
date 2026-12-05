import React, { useMemo, useState } from 'react';
import {
  CalendarCheck,
  Check,
  ChevronLeft,
  Copy,
  ShieldAlert,
  Target,
  TrendingUp,
  Users,
  Wallet,
} from 'lucide-react';
import type { Customer, CustomerVisit, Invoice, TargetRecord, UserRole } from '../types';
import {
  buildDailyPerformanceReport,
  formatDailyReportSummaryText,
} from '../services/executiveAlertsService';
import { formatCurrency } from '../services/invoiceService';
import { openCustomerProfile } from '../services/appNav';

interface DailyAlertsAndReportPanelProps {
  customers: Customer[];
  visits: CustomerVisit[];
  invoices: Invoice[];
  targets: TargetRecord[];
  role?: UserRole;
  scopeLabel?: string;
  onNavigate?: (tab: string) => void;
}

const MONTHS_AR = [
  'يناير', 'فبراير', 'مارس', 'إبريل', 'مايو', 'يونيو',
  'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر',
];

function fmtNum(v: number): string {
  return (Number.isFinite(v) ? v : 0).toLocaleString('en-US', { maximumFractionDigits: 0 });
}

export const DailyAlertsAndReportPanel: React.FC<DailyAlertsAndReportPanelProps> = ({
  customers,
  visits,
  invoices,
  targets,
  role,
  scopeLabel,
  onNavigate,
}) => {
  const [debtView, setDebtView] = useState<'exceeded' | 'overdue'>('exceeded');
  const [compareView, setCompareView] = useState<'branches' | 'reps'>('reps');
  const [copied, setCopied] = useState(false);

  const report = useMemo(
    () =>
      buildDailyPerformanceReport({
        customers,
        visits,
        invoices,
        targets,
        role,
      }),
    [customers, visits, invoices, targets, role]
  );

  const isRep = role === 'sales_rep';
  const effectiveDebtView =
    debtView === 'exceeded' && report.debt.creditExceeded.length === 0 && report.debt.overdueCustomers.length > 0
      ? 'overdue'
      : debtView;

  const handleCopyReport = async () => {
    const text = formatDailyReportSummaryText(report, formatCurrency, scopeLabel);
    try {
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        setCopied(true);
        window.setTimeout(() => setCopied(false), 2500);
        return;
      }
    } catch {
      /* fallback below */
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      /* ignore */
    }
  };

  const monthName = MONTHS_AR[(report.periodMonth - 1 + 12) % 12] || String(report.periodMonth);
  const milestoneRows = [...report.targets.approaching, ...report.targets.achieved];
  const comparisonRows =
    !isRep && compareView === 'branches' && report.branchComparisons.length > 0
      ? report.branchComparisons
      : report.repComparisons;

  return (
    <div className="space-y-4" dir="rtl">
      {/* شريط العنوان ونسخ التقرير */}
      <div className="rounded-2xl border border-slate-200 dark:border-[#1E314E] bg-white dark:bg-[#0F1E36] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <CalendarCheck className="w-5 h-5 text-[var(--app-primary,#2563eb)] dark:text-sky-400 shrink-0" />
            <h3 className="text-sm sm:text-base font-black text-slate-900 dark:text-white">
              التقرير اليومي للمبيعات والتحصيل والمديونية
            </h3>
          </div>
          <p className="text-xs font-bold text-slate-500 dark:text-slate-400 mt-1 tabular-nums">
            تاريخ اليوم {report.dateKey} · فترة التارجت {monthName} {report.periodYear}
            {scopeLabel ? ` · ${scopeLabel}` : ''}
          </p>
        </div>

        <button
          type="button"
          onClick={handleCopyReport}
          className="inline-flex items-center justify-center gap-1.5 h-9 px-4 rounded-xl text-xs font-black bg-[var(--app-primary,#2563eb)] hover:opacity-95 text-white transition cursor-pointer whitespace-nowrap shrink-0"
        >
          {copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
          <span>{copied ? 'تم نسخ التقرير اليومي' : 'نسخ التقرير اليومي'}</span>
        </button>
      </div>

      {/* مؤشرات اليوم الـ 4 */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-2xl border border-slate-200 dark:border-[#1E314E] bg-white dark:bg-[#0F1E36] p-3.5">
          <div className="text-[11px] font-bold text-slate-500 dark:text-slate-400">مبيعات اليوم</div>
          <div className="text-lg sm:text-xl font-black text-slate-900 dark:text-white tabular-nums mt-1">
            {fmtNum(report.todaySalesTotal)} <span className="text-xs font-bold text-slate-500 dark:text-slate-400">ج.م</span>
          </div>
          <div className="text-[11px] font-bold text-slate-500 dark:text-slate-400 mt-1 tabular-nums">
            {report.todayOrdersCount} طلبية · معتمد {report.todayApprovedOrdersCount} · مراجعة {report.todayPendingOrdersCount}
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 dark:border-[#1E314E] bg-white dark:bg-[#0F1E36] p-3.5">
          <div className="text-[11px] font-bold text-slate-500 dark:text-slate-400">تحصيل اليوم</div>
          <div className="text-lg sm:text-xl font-black text-emerald-700 dark:text-emerald-400 tabular-nums mt-1">
            {fmtNum(report.todayCollectedTotal)} <span className="text-xs font-bold text-slate-500 dark:text-slate-400">ج.م</span>
          </div>
          <div className="text-[11px] font-bold text-slate-500 dark:text-slate-400 mt-1 tabular-nums">
            {report.todayCollectionVisitsCount} عملية تحصيل مسجلة
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 dark:border-[#1E314E] bg-white dark:bg-[#0F1E36] p-3.5">
          <div className="text-[11px] font-bold text-slate-500 dark:text-slate-400">زيارات اليوم</div>
          <div className="text-lg sm:text-xl font-black text-slate-900 dark:text-white tabular-nums mt-1">
            {fmtNum(report.todayVisitsCount)} <span className="text-xs font-bold text-slate-500 dark:text-slate-400">زيارة</span>
          </div>
          <div className="text-[11px] font-bold text-slate-500 dark:text-slate-400 mt-1 tabular-nums">
            منفذة {report.todayCompletedVisitsCount} · باقي الميدان {Math.max(0, report.todayVisitsCount - report.todayCompletedVisitsCount)}
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 dark:border-[#1E314E] bg-white dark:bg-[#0F1E36] p-3.5">
          <div className="text-[11px] font-bold text-slate-500 dark:text-slate-400">نسبة التارجت ({monthName})</div>
          <div className="text-lg sm:text-xl font-black text-blue-700 dark:text-sky-400 tabular-nums mt-1">
            {report.targets.overallSalesPct}% <span className="text-xs font-bold text-slate-500 dark:text-slate-400">بيع</span>
          </div>
          <div className="text-[11px] font-bold text-slate-500 dark:text-slate-400 mt-1 tabular-nums">
            التحصيل {report.targets.overallCollectionPct}% · قريبون {report.targets.approaching.length} · مكتمل {report.targets.achieved.length}
          </div>
        </div>
      </div>

      {/* عمودان: مراقبة المديونية + اقتراب الأهداف */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-stretch">
        {/* 1) مراقبة مديونية العملاء */}
        <section className="rounded-2xl border border-slate-200 dark:border-[#1E314E] bg-white dark:bg-[#0F1E36] flex flex-col overflow-hidden">
          <div className="p-4 border-b border-slate-200/80 dark:border-[#1E314E] flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
              <h4 className="text-sm font-black text-slate-900 dark:text-white">مراقبة مديونية العملاء</h4>
            </div>

            <div className="inline-flex items-center p-0.5 rounded-xl bg-slate-100 dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setDebtView('exceeded')}
                className={`px-2.5 h-7 rounded-lg text-[11px] font-black transition cursor-pointer whitespace-nowrap shrink-0 tabular-nums ${
                  effectiveDebtView === 'exceeded'
                    ? 'bg-white text-rose-700 shadow-xs dark:bg-slate-800 dark:text-rose-300'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                متجاوزو الحد ({report.debt.totalExceededCount})
              </button>
              <button
                type="button"
                onClick={() => setDebtView('overdue')}
                className={`px-2.5 h-7 rounded-lg text-[11px] font-black transition cursor-pointer whitespace-nowrap shrink-0 tabular-nums ${
                  effectiveDebtView === 'overdue'
                    ? 'bg-white text-amber-700 shadow-xs dark:bg-slate-800 dark:text-amber-300'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                الأكثر تأخراً ({report.debt.totalOverdueCount})
              </button>
            </div>
          </div>

          <div className="flex-1 divide-y divide-slate-100 dark:divide-[#1E314E] max-h-[340px] overflow-y-auto">
            {effectiveDebtView === 'exceeded' ? (
              report.debt.creditExceeded.length === 0 ? (
                <div className="p-6 text-center text-xs font-bold text-slate-500 dark:text-slate-400">
                  لا يوجد عملاء متجاوزون للحد الائتماني حالياً ضمن نطاقك.
                </div>
              ) : (
                report.debt.creditExceeded.slice(0, 12).map((item) => (
                  <button
                    key={item.customer.id}
                    type="button"
                    onClick={() => openCustomerProfile(item.customer.id)}
                    className="w-full px-4 py-2.5 text-right flex items-center justify-between gap-3 hover:bg-slate-50 dark:hover:bg-slate-800/50 transition cursor-pointer"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-black text-slate-900 dark:text-white truncate">
                        {item.customer.name || item.customer.code}
                      </div>
                      <div className="text-[11px] font-bold text-slate-500 dark:text-slate-400 truncate tabular-nums mt-0.5">
                        {item.customer.branchName || '—'} · الحد {fmtNum(item.creditLimit)} ج.م · استخدام {item.utilizationPct}%
                      </div>
                    </div>
                    <div className="text-left shrink-0 tabular-nums">
                      <div className="text-xs font-black text-rose-700 dark:text-rose-400">
                        {item.overage > 0 ? `+${fmtNum(item.overage)} ج.م` : `${fmtNum(item.balance)} ج.م`}
                      </div>
                      <div className="text-[10px] font-bold text-slate-500 dark:text-slate-400">
                        الرصيد {fmtNum(item.balance)} ج.م
                      </div>
                    </div>
                  </button>
                ))
              )
            ) : report.debt.overdueCustomers.length === 0 ? (
              <div className="p-6 text-center text-xs font-bold text-slate-500 dark:text-slate-400">
                لا توجد مستحقات متأخرة مسجلة حالياً ضمن نطاقك.
              </div>
            ) : (
              report.debt.overdueCustomers.slice(0, 12).map((item) => (
                <button
                  key={item.customer.id}
                  type="button"
                  onClick={() => openCustomerProfile(item.customer.id)}
                  className="w-full px-4 py-2.5 text-right flex items-center justify-between gap-3 hover:bg-slate-50 dark:hover:bg-slate-800/50 transition cursor-pointer"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-black text-slate-900 dark:text-white truncate">
                      {item.customer.name || item.customer.code}
                    </div>
                    <div className="text-[11px] font-bold text-slate-500 dark:text-slate-400 truncate tabular-nums mt-0.5">
                      {item.customer.branchName || '—'}
                      {item.daysSinceCollection !== null
                        ? ` · آخر تحصيل منذ ${item.daysSinceCollection} يوم`
                        : ' · بدون تاريخ تحصيل حديث'}
                    </div>
                  </div>
                  <div className="text-left shrink-0 tabular-nums">
                    <div className="text-xs font-black text-amber-700 dark:text-amber-400">
                      {fmtNum(item.dues)} ج.م
                    </div>
                    <div className="text-[10px] font-bold text-slate-500 dark:text-slate-400">
                      مديونية {fmtNum(item.balance)} ج.م
                    </div>
                  </div>
                </button>
              ))
            )}
          </div>

          <div className="px-4 py-2.5 border-t border-slate-200/80 dark:border-[#1E314E] flex items-center justify-between gap-2 text-xs">
            <span className="font-bold text-slate-500 dark:text-slate-400 tabular-nums">
              {effectiveDebtView === 'exceeded'
                ? `إجمالي التجاوز: ${fmtNum(report.debt.totalOverage)} ج.م`
                : `إجمالي المستحقات: ${fmtNum(report.debt.totalDuesAmount)} ج.م`}
            </span>
            {onNavigate && (
              <button
                type="button"
                onClick={() => onNavigate(effectiveDebtView === 'exceeded' ? 'all_customers' : 'collection')}
                className="inline-flex items-center gap-1 font-black text-blue-700 dark:text-sky-400 hover:underline cursor-pointer whitespace-nowrap shrink-0"
              >
                <span>{effectiveDebtView === 'exceeded' ? 'تحليل العملاء' : 'متابعة التحصيل'}</span>
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </section>

        {/* 2) متابعة أهداف المناديب (الاقتراب 85%+ والإنجاز 100%+) */}
        <section className="rounded-2xl border border-slate-200 dark:border-[#1E314E] bg-white dark:bg-[#0F1E36] flex flex-col overflow-hidden">
          <div className="p-4 border-b border-slate-200/80 dark:border-[#1E314E] flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Target className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <h4 className="text-sm font-black text-slate-900 dark:text-white">
                تنبيهات الاقتراب من الهدف وتحقيق التارجت
              </h4>
            </div>
            <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 tabular-nums">
              {monthName} {report.periodYear}
            </span>
          </div>

          <div className="flex-1 divide-y divide-slate-100 dark:divide-[#1E314E] max-h-[340px] overflow-y-auto">
            {milestoneRows.length === 0 ? (
              <div className="p-6 text-center text-xs font-bold text-slate-500 dark:text-slate-400">
                لا توجد أهداف وصلت إلى 85% فأكثر في هذه الفترة بعد. استمر في متابعة الأداء اليومي.
              </div>
            ) : (
              milestoneRows.slice(0, 14).map((m) => (
                <div
                  key={m.id}
                  className="px-4 py-2.5 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-black text-slate-900 dark:text-white truncate">
                      {m.repName} · {m.metric === 'sales' ? 'هدف المبيعات' : 'هدف التحصيل'}
                    </div>
                    <div className="text-[11px] font-bold text-slate-500 dark:text-slate-400 truncate tabular-nums mt-0.5">
                      {m.branch} · محقق {fmtNum(m.achieved)} من {fmtNum(m.target)} ج.م
                    </div>
                  </div>
                  <div className="text-left shrink-0 tabular-nums">
                    <div
                      className={`text-xs font-black ${
                        m.stage === 'achieved'
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-amber-700 dark:text-amber-400'
                      }`}
                    >
                      {m.percent}% · {m.stage === 'achieved' ? 'تحقق الهدف' : 'قريب من الهدف'}
                    </div>
                    <div className="text-[10px] font-bold text-slate-500 dark:text-slate-400">
                      {m.remaining > 0 ? `متبقي ${fmtNum(m.remaining)} ج.م` : 'مكتمل بالكامل'}
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>

          <div className="px-4 py-2.5 border-t border-slate-200/80 dark:border-[#1E314E] flex items-center justify-between gap-2 text-xs">
            <span className="font-bold text-slate-500 dark:text-slate-400 tabular-nums">
              قريبون (85%+): {report.targets.approaching.length} · محقق (100%+): {report.targets.achieved.length}
            </span>
            {onNavigate && (
              <button
                type="button"
                onClick={() => onNavigate('targets')}
                className="inline-flex items-center gap-1 font-black text-blue-700 dark:text-sky-400 hover:underline cursor-pointer whitespace-nowrap shrink-0"
              >
                <span>لوحة التارجت</span>
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </section>
      </div>

      {/* مقارنة أداء الفروع والمناديب */}
      {comparisonRows.length > 0 && (
        <section className="rounded-2xl border border-slate-200 dark:border-[#1E314E] bg-white dark:bg-[#0F1E36] overflow-hidden">
          <div className="p-4 border-b border-slate-200/80 dark:border-[#1E314E] flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              {compareView === 'branches' && !isRep ? (
                <TrendingUp className="w-4 h-4 text-blue-600 dark:text-sky-400 shrink-0" />
              ) : (
                <Users className="w-4 h-4 text-blue-600 dark:text-sky-400 shrink-0" />
              )}
              <h4 className="text-sm font-black text-slate-900 dark:text-white">
                {isRep ? 'ملخص أدائك اليومي' : 'مقارنة أداء الفروع والمناديب'}
              </h4>
            </div>

            {!isRep && report.branchComparisons.length > 0 && (
              <div className="inline-flex items-center p-0.5 rounded-xl bg-slate-100 dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setCompareView('reps')}
                  className={`px-3 h-7 rounded-lg text-[11px] font-black transition cursor-pointer whitespace-nowrap shrink-0 ${
                    compareView === 'reps'
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-white'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-400'
                  }`}
                >
                  المناديب ({report.repComparisons.length})
                </button>
                <button
                  type="button"
                  onClick={() => setCompareView('branches')}
                  className={`px-3 h-7 rounded-lg text-[11px] font-black transition cursor-pointer whitespace-nowrap shrink-0 ${
                    compareView === 'branches'
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-white'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-400'
                  }`}
                >
                  الفروع ({report.branchComparisons.length})
                </button>
              </div>
            )}
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-right text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-[#1E314E] bg-slate-50/70 dark:bg-slate-900/40 text-slate-600 dark:text-slate-300 font-black">
                  <th className="py-2.5 px-4">{!isRep && compareView === 'branches' ? 'الفرع' : 'المندوب'}</th>
                  {!isRep && compareView === 'reps' && <th className="py-2.5 px-3">الفرع</th>}
                  <th className="py-2.5 px-3 text-center">طلبيات اليوم</th>
                  <th className="py-2.5 px-3">مبيعات اليوم</th>
                  <th className="py-2.5 px-3">تحصيل اليوم</th>
                  <th className="py-2.5 px-3 text-center">زيارات اليوم</th>
                  <th className="py-2.5 px-3 text-center">تارجت البيع</th>
                  <th className="py-2.5 px-3 text-center">تارجت التحصيل</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-[#1E314E] tabular-nums">
                {comparisonRows.slice(0, 20).map((row) => (
                  <tr
                    key={`${row.name}-${row.branch || ''}`}
                    className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors"
                  >
                    <td className="py-2.5 px-4 font-black text-slate-900 dark:text-white whitespace-nowrap">
                      {row.name}
                    </td>
                    {!isRep && compareView === 'reps' && (
                      <td className="py-2.5 px-3 font-bold text-slate-500 dark:text-slate-400 whitespace-nowrap">
                        {row.branch || '—'}
                      </td>
                    )}
                    <td className="py-2.5 px-3 text-center font-bold text-slate-700 dark:text-slate-200">
                      {row.todayOrdersCount}
                    </td>
                    <td className="py-2.5 px-3 font-black text-slate-900 dark:text-white whitespace-nowrap">
                      {fmtNum(row.todaySales)} ج.م
                    </td>
                    <td className="py-2.5 px-3 font-black text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
                      {fmtNum(row.todayCollected)} ج.م
                    </td>
                    <td className="py-2.5 px-3 text-center font-bold text-slate-700 dark:text-slate-200">
                      {row.todayVisitsCount}
                    </td>
                    <td className="py-2.5 px-3 text-center font-black">
                      {row.salesTargetPct !== null ? (
                        <span
                          className={
                            row.salesTargetPct >= 100
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : row.salesTargetPct >= 85
                              ? 'text-amber-700 dark:text-amber-400'
                              : 'text-slate-700 dark:text-slate-300'
                          }
                        >
                          {row.salesTargetPct}%
                        </span>
                      ) : (
                        <span className="text-slate-400 dark:text-slate-500">—</span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-center font-black">
                      {row.collectionTargetPct !== null ? (
                        <span
                          className={
                            row.collectionTargetPct >= 100
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : row.collectionTargetPct >= 85
                              ? 'text-amber-700 dark:text-amber-400'
                              : 'text-slate-700 dark:text-slate-300'
                          }
                        >
                          {row.collectionTargetPct}%
                        </span>
                      ) : (
                        <span className="text-slate-400 dark:text-slate-500">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="px-4 py-2.5 border-t border-slate-200/80 dark:border-[#1E314E] flex items-center justify-between text-[11px] font-bold text-slate-500 dark:text-slate-400">
            <span className="inline-flex items-center gap-1.5">
              <Wallet className="w-3.5 h-3.5" />
              الأرقام محسوبة محلياً من بيانات الحساب والفواتير والزيارات والتارجت المحمّلة
            </span>
          </div>
        </section>
      )}
    </div>
  );
};

export default DailyAlertsAndReportPanel;
