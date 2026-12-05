import type { Customer, CustomerVisit, Invoice, TargetRecord, UserRole } from '../types';
import { resolveCustomerBalanceValue, resolveCustomerDuesValue } from './customerDues';

export interface CreditExceededItem {
  customer: Customer;
  balance: number;
  creditLimit: number;
  overage: number;
  utilizationPct: number;
  flaggedOrdersCount: number;
}

export interface OverdueCustomerItem {
  customer: Customer;
  dues: number;
  balance: number;
  lastCollectionDate?: string;
  daysSinceCollection: number | null;
}

export interface DebtMonitorSummary {
  creditExceeded: CreditExceededItem[];
  overdueCustomers: OverdueCustomerItem[];
  totalExceededCount: number;
  totalOverage: number;
  totalOverdueCount: number;
  totalDuesAmount: number;
}

export interface TargetMilestoneItem {
  id: string;
  repName: string;
  branch: string;
  metric: 'sales' | 'collection';
  stage: 'approaching' | 'achieved';
  percent: number;
  target: number;
  achieved: number;
  remaining: number;
}

export interface TargetMilestonesSummary {
  year: number;
  month: number;
  totalSalesTarget: number;
  totalSalesAchieved: number;
  overallSalesPct: number;
  totalCollectionTarget: number;
  totalCollectionAchieved: number;
  overallCollectionPct: number;
  approaching: TargetMilestoneItem[];
  achieved: TargetMilestoneItem[];
}

export interface PerformanceComparisonRow {
  name: string;
  branch?: string;
  todayOrdersCount: number;
  todaySales: number;
  todayCollected: number;
  todayVisitsCount: number;
  salesTargetPct: number | null;
  collectionTargetPct: number | null;
}

export interface DailyPerformanceReport {
  dateKey: string;
  periodYear: number;
  periodMonth: number;
  todayOrdersCount: number;
  todayApprovedOrdersCount: number;
  todayPendingOrdersCount: number;
  todaySalesTotal: number;
  todayCollectedTotal: number;
  todayCollectionVisitsCount: number;
  todayVisitsCount: number;
  todayCompletedVisitsCount: number;
  debt: DebtMonitorSummary;
  targets: TargetMilestonesSummary;
  branchComparisons: PerformanceComparisonRow[];
  repComparisons: PerformanceComparisonRow[];
}

const CANCELLED_STATUSES = new Set(['ملغاة', 'مرفوضة / ملغاة']);
const APPROVED_STATUSES = new Set([
  'معتمدة',
  'معتمدة ومصروفة من المخزن',
  'تم التسليم',
  'إغلاق الطلبية',
]);

export function localDateKey(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function extractDateKey(raw?: string | null): string {
  if (!raw) return '';
  const str = String(raw).trim();
  const iso = str.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (iso) {
    return `${iso[1]}-${iso[2].padStart(2, '0')}-${iso[3].padStart(2, '0')}`;
  }
  const dmy = str.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/);
  if (dmy) {
    return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
  }
  return '';
}

export function daysSinceDateKey(fromRaw?: string | null, todayKey: string = localDateKey()): number | null {
  const key = extractDateKey(fromRaw);
  if (!key) return null;
  const fromMs = Date.parse(`${key}T00:00:00Z`);
  const toMs = Date.parse(`${todayKey}T00:00:00Z`);
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) return null;
  return Math.max(0, Math.round((toMs - fromMs) / 86_400_000));
}

function round1(val: number): number {
  return Math.round((val + Number.EPSILON) * 10) / 10;
}

function invoiceAmount(inv: Partial<Invoice>): number {
  const val = Number(inv.dynamicsGrandTotal ?? inv.estimatedGrandTotal ?? inv.totalAmount ?? inv.subtotal ?? 0);
  return Number.isFinite(val) ? Math.max(0, val) : 0;
}

export function computeDebtMonitor(
  customers: Customer[],
  invoices: Invoice[] = [],
  todayKey: string = localDateKey()
): DebtMonitorSummary {
  const flaggedByCustomer = new Map<string, number>();
  for (const inv of invoices) {
    if (!inv || inv.isArchived || CANCELLED_STATUSES.has(String(inv.status || ''))) continue;
    if (inv.creditLimitExceeded || inv.creditOverrideStatus === 'pending' || inv.creditOverrideRequested) {
      const cid = String(inv.customerId || inv.customerCode || '').trim();
      if (cid) flaggedByCustomer.set(cid, (flaggedByCustomer.get(cid) || 0) + 1);
    }
  }

  const creditExceeded: CreditExceededItem[] = [];
  const overdueCustomers: OverdueCustomerItem[] = [];
  let totalOverage = 0;
  let totalDuesAmount = 0;

  for (const c of customers) {
    if (!c || !c.id) continue;
    const balance = resolveCustomerBalanceValue(c);
    const dues = resolveCustomerDuesValue(c);
    const creditLimit = Number(c.creditLimit || 0) || 0;
    const flaggedOrdersCount =
      (flaggedByCustomer.get(String(c.id)) || 0) +
      (c.code ? flaggedByCustomer.get(String(c.code)) || 0 : 0);

    if ((creditLimit > 0 && balance > creditLimit) || flaggedOrdersCount > 0) {
      const overage = creditLimit > 0 ? Math.max(0, balance - creditLimit) : Math.max(0, balance);
      const utilizationPct = creditLimit > 0 ? Math.round((balance / creditLimit) * 100) : 100;
      totalOverage += overage;
      creditExceeded.push({
        customer: c,
        balance,
        creditLimit,
        overage,
        utilizationPct,
        flaggedOrdersCount,
      });
    }

    if (dues > 0) {
      totalDuesAmount += dues;
      const days = daysSinceDateKey(c.lastCollectionDate || c.lastOrderDate, todayKey);
      overdueCustomers.push({
        customer: c,
        dues,
        balance,
        lastCollectionDate: c.lastCollectionDate || undefined,
        daysSinceCollection: days,
      });
    }
  }

  creditExceeded.sort((a, b) => b.overage - a.overage || b.utilizationPct - a.utilizationPct);
  overdueCustomers.sort((a, b) => {
    const daysA = a.daysSinceCollection ?? -1;
    const daysB = b.daysSinceCollection ?? -1;
    if (daysB !== daysA) return daysB - daysA;
    return b.dues - a.dues;
  });

  return {
    creditExceeded,
    overdueCustomers,
    totalExceededCount: creditExceeded.length,
    totalOverage,
    totalOverdueCount: overdueCustomers.length,
    totalDuesAmount,
  };
}

export const TARGET_APPROACHING_PCT = 85;
export const TARGET_ACHIEVED_PCT = 100;

export function resolveLatestTargetPeriod(
  targets: TargetRecord[],
  fallbackYear: number,
  fallbackMonth: number
): { year: number; month: number } {
  let bestYear = fallbackYear;
  let bestMonth = fallbackMonth;
  let found = false;

  for (const t of targets) {
    if (!t || !t.year || !t.month) continue;
    if (!found || t.year > bestYear || (t.year === bestYear && t.month > bestMonth)) {
      bestYear = t.year;
      bestMonth = t.month;
      found = true;
    }
  }
  return { year: bestYear, month: bestMonth };
}

export function computeTargetMilestones(
  targets: TargetRecord[],
  year: number,
  month: number
): TargetMilestonesSummary {
  const periodTargets = targets.filter((t) => t && t.year === year && t.month === month);

  let totalSalesTarget = 0;
  let totalSalesAchieved = 0;
  let totalCollectionTarget = 0;
  let totalCollectionAchieved = 0;
  const approaching: TargetMilestoneItem[] = [];
  const achieved: TargetMilestoneItem[] = [];

  for (const t of periodTargets) {
    const sTarget = Math.max(0, Number(t.salesTarget || 0));
    const sAchieved = Math.max(0, Number(t.salesAchieved || 0));
    const cTarget = Math.max(0, Number(t.collectionTarget || 0));
    const cAchieved = Math.max(0, Number(t.collectionAchieved || 0));

    totalSalesTarget += sTarget;
    totalSalesAchieved += sAchieved;
    totalCollectionTarget += cTarget;
    totalCollectionAchieved += cAchieved;

    const sPct =
      sTarget > 0
        ? round1((sAchieved / sTarget) * 100)
        : Number(t.salesPercentage || 0);
    if (sTarget > 0 && sPct >= TARGET_APPROACHING_PCT) {
      const item: TargetMilestoneItem = {
        id: `${t.id || `${t.branch}-${t.repName}`}-sales`,
        repName: t.repName || 'مندوب',
        branch: t.branch || 'الفرع الرئيسي',
        metric: 'sales',
        stage: sPct >= TARGET_ACHIEVED_PCT ? 'achieved' : 'approaching',
        percent: sPct,
        target: sTarget,
        achieved: sAchieved,
        remaining: Math.max(0, sTarget - sAchieved),
      };
      if (item.stage === 'achieved') achieved.push(item);
      else approaching.push(item);
    }

    const cPct =
      cTarget > 0
        ? round1((cAchieved / cTarget) * 100)
        : Number(t.collectionPercentage || 0);
    if (cTarget > 0 && cPct >= TARGET_APPROACHING_PCT) {
      const item: TargetMilestoneItem = {
        id: `${t.id || `${t.branch}-${t.repName}`}-collection`,
        repName: t.repName || 'مندوب',
        branch: t.branch || 'الفرع الرئيسي',
        metric: 'collection',
        stage: cPct >= TARGET_ACHIEVED_PCT ? 'achieved' : 'approaching',
        percent: cPct,
        target: cTarget,
        achieved: cAchieved,
        remaining: Math.max(0, cTarget - cAchieved),
      };
      if (item.stage === 'achieved') achieved.push(item);
      else approaching.push(item);
    }
  }

  approaching.sort((a, b) => b.percent - a.percent);
  achieved.sort((a, b) => b.percent - a.percent);

  return {
    year,
    month,
    totalSalesTarget,
    totalSalesAchieved,
    overallSalesPct: totalSalesTarget > 0 ? round1((totalSalesAchieved / totalSalesTarget) * 100) : 0,
    totalCollectionTarget,
    totalCollectionAchieved,
    overallCollectionPct: totalCollectionTarget > 0 ? round1((totalCollectionAchieved / totalCollectionTarget) * 100) : 0,
    approaching,
    achieved,
  };
}

export interface BuildDailyReportInput {
  customers: Customer[];
  visits: CustomerVisit[];
  invoices: Invoice[];
  targets: TargetRecord[];
  role?: UserRole;
  todayKey?: string;
  year?: number;
  month?: number;
}

export function buildDailyPerformanceReport(input: BuildDailyReportInput): DailyPerformanceReport {
  const now = new Date();
  const todayKey = input.todayKey || localDateKey(now);
  const period = resolveLatestTargetPeriod(
    input.targets,
    input.year ?? now.getFullYear(),
    input.month ?? now.getMonth() + 1
  );

  const debt = computeDebtMonitor(input.customers, input.invoices, todayKey);
  const targets = computeTargetMilestones(input.targets, period.year, period.month);

  let todayOrdersCount = 0;
  let todayApprovedOrdersCount = 0;
  let todayPendingOrdersCount = 0;
  let todaySalesTotal = 0;

  let todayVisitsCount = 0;
  let todayCompletedVisitsCount = 0;
  let todayCollectedTotal = 0;
  let todayCollectionVisitsCount = 0;

  interface Bucket {
    name: string;
    branch?: string;
    todayOrdersCount: number;
    todaySales: number;
    todayCollected: number;
    todayVisitsCount: number;
    salesTarget: number;
    salesAchieved: number;
    collectionTarget: number;
    collectionAchieved: number;
  }

  const branchMap = new Map<string, Bucket>();
  const repMap = new Map<string, Bucket>();

  const ensureBucket = (map: Map<string, Bucket>, key: string, branch?: string): Bucket => {
    const clean = key.trim() || 'غير محدد';
    let entry = map.get(clean);
    if (!entry) {
      entry = {
        name: clean,
        branch,
        todayOrdersCount: 0,
        todaySales: 0,
        todayCollected: 0,
        todayVisitsCount: 0,
        salesTarget: 0,
        salesAchieved: 0,
        collectionTarget: 0,
        collectionAchieved: 0,
      };
      map.set(clean, entry);
    } else if (branch && !entry.branch) {
      entry.branch = branch;
    }
    return entry;
  };

  for (const inv of input.invoices) {
    if (!inv || inv.isArchived || CANCELLED_STATUSES.has(String(inv.status || ''))) continue;
    const invDate = extractDateKey(inv.date || inv.createdAt);
    if (invDate !== todayKey) continue;

    const amt = invoiceAmount(inv);
    todayOrdersCount += 1;
    todaySalesTotal += amt;
    if (APPROVED_STATUSES.has(String(inv.status || ''))) {
      todayApprovedOrdersCount += 1;
    } else {
      todayPendingOrdersCount += 1;
    }

    const branch = (inv.branchName || 'الفرع الرئيسي').trim();
    const rep = (inv.repName || 'مندوب غير محدد').trim();

    const bBucket = ensureBucket(branchMap, branch);
    bBucket.todayOrdersCount += 1;
    bBucket.todaySales += amt;

    const rBucket = ensureBucket(repMap, rep, branch);
    rBucket.todayOrdersCount += 1;
    rBucket.todaySales += amt;
  }

  for (const v of input.visits) {
    if (!v || v.isArchived || v.isReturn) continue;
    const vDate = extractDateKey(v.date || v.createdAt);
    if (vDate !== todayKey) continue;

    const collected = Math.max(0, Number(v.collectedAmount || 0) || 0);
    todayVisitsCount += 1;
    if (v.status === 'منفذة') todayCompletedVisitsCount += 1;
    if (collected > 0) {
      todayCollectedTotal += collected;
      todayCollectionVisitsCount += 1;
    }

    const branch = (v.branchName || 'الفرع الرئيسي').trim();
    const rep = (v.repName || 'مندوب غير محدد').trim();

    const bBucket = ensureBucket(branchMap, branch);
    bBucket.todayVisitsCount += 1;
    bBucket.todayCollected += collected;

    const rBucket = ensureBucket(repMap, rep, branch);
    rBucket.todayVisitsCount += 1;
    rBucket.todayCollected += collected;
  }

  for (const t of input.targets) {
    if (!t || t.year !== period.year || t.month !== period.month) continue;
    const branch = (t.branch || 'الفرع الرئيسي').trim();
    const rep = (t.repName || 'مندوب غير محدد').trim();

    const bBucket = ensureBucket(branchMap, branch);
    bBucket.salesTarget += Math.max(0, Number(t.salesTarget || 0));
    bBucket.salesAchieved += Math.max(0, Number(t.salesAchieved || 0));
    bBucket.collectionTarget += Math.max(0, Number(t.collectionTarget || 0));
    bBucket.collectionAchieved += Math.max(0, Number(t.collectionAchieved || 0));

    const rBucket = ensureBucket(repMap, rep, branch);
    rBucket.salesTarget += Math.max(0, Number(t.salesTarget || 0));
    rBucket.salesAchieved += Math.max(0, Number(t.salesAchieved || 0));
    rBucket.collectionTarget += Math.max(0, Number(t.collectionTarget || 0));
    rBucket.collectionAchieved += Math.max(0, Number(t.collectionAchieved || 0));
  }

  const toRows = (map: Map<string, Bucket>): PerformanceComparisonRow[] =>
    Array.from(map.values())
      .map((b) => ({
        name: b.name,
        branch: b.branch,
        todayOrdersCount: b.todayOrdersCount,
        todaySales: b.todaySales,
        todayCollected: b.todayCollected,
        todayVisitsCount: b.todayVisitsCount,
        salesTargetPct: b.salesTarget > 0 ? round1((b.salesAchieved / b.salesTarget) * 100) : null,
        collectionTargetPct: b.collectionTarget > 0 ? round1((b.collectionAchieved / b.collectionTarget) * 100) : null,
      }))
      .sort(
        (a, b) =>
          b.todaySales + b.todayCollected - (a.todaySales + a.todayCollected) ||
          (b.salesTargetPct ?? 0) - (a.salesTargetPct ?? 0)
      );

  const isRep = input.role === 'sales_rep';

  return {
    dateKey: todayKey,
    periodYear: period.year,
    periodMonth: period.month,
    todayOrdersCount,
    todayApprovedOrdersCount,
    todayPendingOrdersCount,
    todaySalesTotal,
    todayCollectedTotal,
    todayCollectionVisitsCount,
    todayVisitsCount,
    todayCompletedVisitsCount,
    debt,
    targets,
    branchComparisons: isRep ? [] : toRows(branchMap),
    repComparisons: isRep ? toRows(repMap).slice(0, 1) : toRows(repMap),
  };
}

export function formatDailyReportSummaryText(
  report: DailyPerformanceReport,
  fmtCurrency: (n: number) => string,
  headerLabel?: string
): string {
  const lines: string[] = [
    `التقرير اليومي للمبيعات والتحصيل — ${report.dateKey}`,
  ];
  if (headerLabel) lines.push(`النطاق: ${headerLabel}`);

  lines.push(
    '',
    `• مبيعات اليوم: ${fmtCurrency(report.todaySalesTotal)} (${report.todayOrdersCount} طلبية — معتمدة ${report.todayApprovedOrdersCount} / قيد المراجعة ${report.todayPendingOrdersCount})`,
    `• تحصيل اليوم: ${fmtCurrency(report.todayCollectedTotal)} (${report.todayCollectionVisitsCount} عملية تحصيل)`,
    `• زيارات اليوم: ${report.todayVisitsCount} زيارة (منفذة ${report.todayCompletedVisitsCount})`,
    `• التارجت (${report.periodMonth}/${report.periodYear}): بيع ${report.targets.overallSalesPct}% | تحصيل ${report.targets.overallCollectionPct}%`
  );

  if (report.debt.totalExceededCount > 0 || report.debt.totalOverdueCount > 0) {
    lines.push(
      '',
      `تنبيهات المديونية:`,
      `• متجاوزو الحد الائتماني: ${report.debt.totalExceededCount} عميل (تجاوز ${fmtCurrency(report.debt.totalOverage)})`,
      `• عملاء عليهم مستحقات: ${report.debt.totalOverdueCount} عميل (إجمالي ${fmtCurrency(report.debt.totalDuesAmount)})`
    );
  }

  if (report.targets.approaching.length > 0 || report.targets.achieved.length > 0) {
    lines.push(
      '',
      `موقف الأهداف:`,
      `• حققوا الهدف (100%+): ${report.targets.achieved.length}`,
      `• قريبون من الهدف (85%+): ${report.targets.approaching.length}`
    );
  }

  return lines.join('\n');
}
