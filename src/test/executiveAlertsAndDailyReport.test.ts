import { beforeEach, describe, expect, it } from 'vitest';
import type { Customer, CustomerVisit, Invoice, TargetRecord } from '../types';
import {
  buildDailyPerformanceReport,
  computeDebtMonitor,
  computeTargetMilestones,
  formatDailyReportSummaryText,
  resolveLatestTargetPeriod,
} from '../services/executiveAlertsService';
import { detectChanges } from '../services/notificationEvents';

const makeCustomer = (overrides: Partial<Customer> & { id: string }): Customer => ({
  code: overrides.id.toUpperCase(),
  name: `عميل ${overrides.id}`,
  phone: '01000000000',
  branchName: 'فرع ديمشلت',
  ...overrides,
});

const makeInvoice = (overrides: Partial<Invoice> & { id: string }): Invoice => ({
  invoiceNumber: `DRM-${overrides.id}`,
  customerName: 'عميل افتراضي',
  date: '2026-12-05',
  time: '10:00',
  repId: 'rep-1',
  repName: 'أحمد علي',
  branchName: 'فرع ديمشلت',
  items: [],
  totalCartons: 1,
  totalPieces: 10,
  subtotal: 1000,
  discountPercentage: 0,
  discountAmount: 0,
  taxPercentage: 14,
  taxAmount: 140,
  estimatedGrandTotal: 1140,
  paymentMethod: 'آجل (30 يوم)',
  status: 'قيد مراجعة المشرف',
  ...overrides,
});

const makeVisit = (overrides: Partial<CustomerVisit> & { id: string }): CustomerVisit => ({
  date: '2026-12-05',
  repName: 'أحمد علي',
  branchName: 'فرع ديمشلت',
  status: 'منفذة',
  ...overrides,
});

const makeTarget = (overrides: Partial<TargetRecord> & { id: string }): TargetRecord => ({
  branch: 'فرع ديمشلت',
  repName: 'أحمد علي',
  salesTarget: 100000,
  salesAchieved: 0,
  salesPercentage: 0,
  collectionTarget: 80000,
  collectionAchieved: 0,
  collectionPercentage: 0,
  date: '2026-12',
  month: 12,
  year: 2026,
  quarter: 'Q4',
  remainingSales: 100000,
  remainingCollection: 80000,
  ...overrides,
});

describe('مراقبة مديونية العملاء وحد الائتمان (بند 6)', () => {
  it('ترصد متجاوزي الحد الائتماني والطلبيات المعلمة وتُرتب الأكثر تأخراً بالاعتماد على قارئ المستحقات الرسمي', () => {
    const customers: Customer[] = [
      makeCustomer({
        id: 'c1',
        name: 'شركة الفتح',
        creditLimit: 50000,
        currentBalance: 72000,
        totalOverdueAndDue: 35000,
        lastCollectionDate: '2026-10-15',
      }),
      makeCustomer({
        id: 'c2',
        name: 'معرض النور',
        creditLimit: 40000,
        balance: 30000,
        dueUntilPeriod: 18000,
        lastCollectionDate: '2026-11-28',
      }),
      makeCustomer({
        id: 'c3',
        name: 'محل الأمل',
        creditLimit: 60000,
        currentBalance: 45000,
        totalOverdueAndDue: 12000,
        lastCollectionDate: '2026-09-01',
      }),
      makeCustomer({
        id: 'c4',
        name: 'عميل منتظم',
        creditLimit: 30000,
        currentBalance: 10000,
        totalOverdueAndDue: 0,
      }),
    ];

    const invoices: Invoice[] = [
      makeInvoice({
        id: 'inv-flag',
        customerId: 'c2',
        creditLimitExceeded: true,
        status: 'قيد مراجعة المشرف',
      }),
      makeInvoice({
        id: 'inv-cancelled',
        customerId: 'c3',
        creditLimitExceeded: true,
        status: 'ملغاة',
      }),
    ];

    const summary = computeDebtMonitor(customers, invoices, '2026-12-05');

    // c1 تجاوز الحد فعلياً (72k > 50k)، و c2 لديه طلب نشط معلم بتجاوز الحد، بينما c3 طلبه ملغى فلا يُحسب متجاوزاً
    expect(summary.totalExceededCount).toBe(2);
    expect(summary.creditExceeded[0].customer.id).toBe('c1');
    expect(summary.creditExceeded[0].overage).toBe(22000);
    expect(summary.creditExceeded[0].utilizationPct).toBe(144);
    expect(summary.creditExceeded[1].customer.id).toBe('c2');
    expect(summary.creditExceeded[1].flaggedOrdersCount).toBe(1);
    expect(summary.totalOverage).toBe(22000);

    // الأكثر تأخراً مرتب تنازلياً حسب عدد الأيام منذ آخر تحصيل ثم قيمة المستحق
    expect(summary.totalOverdueCount).toBe(3);
    expect(summary.overdueCustomers.map((x) => x.customer.id)).toEqual(['c3', 'c1', 'c2']);
    expect(summary.overdueCustomers[0].daysSinceCollection).toBe(95);
    expect(summary.totalDuesAmount).toBe(35000 + 18000 + 12000);
  });
});

describe('تنبيهات اقتراب الهدف والتقرير اليومي (بند 7)', () => {
  it('تحدد أحدث شهر تارجت وتصنّف المناديب القريبين (85%+) والمحققين (100%+)', () => {
    const targets: TargetRecord[] = [
      makeTarget({
        id: 'old-nov',
        month: 11,
        year: 2026,
        salesTarget: 50000,
        salesAchieved: 50000,
      }),
      makeTarget({
        id: 't1',
        repName: 'أحمد علي',
        branch: 'فرع ديمشلت',
        salesTarget: 100000,
        salesAchieved: 90000, // 90% approaching
        collectionTarget: 80000,
        collectionAchieved: 84000, // 105% achieved
      }),
      makeTarget({
        id: 't2',
        repName: 'كريم محمود',
        branch: 'فرع منوف',
        salesTarget: 100000,
        salesAchieved: 60000, // 60% below threshold
        collectionTarget: 50000,
        collectionAchieved: 43000, // 86% approaching
      }),
    ];

    const period = resolveLatestTargetPeriod(targets, 2026, 10);
    expect(period).toEqual({ year: 2026, month: 12 });

    const milestones = computeTargetMilestones(targets, period.year, period.month);
    expect(milestones.approaching).toHaveLength(2);
    expect(milestones.approaching[0].repName).toBe('أحمد علي');
    expect(milestones.approaching[0].metric).toBe('sales');
    expect(milestones.approaching[0].percent).toBe(90);
    expect(milestones.approaching[0].remaining).toBe(10000);

    expect(milestones.achieved).toHaveLength(1);
    expect(milestones.achieved[0].repName).toBe('أحمد علي');
    expect(milestones.achieved[0].metric).toBe('collection');
    expect(milestones.achieved[0].percent).toBe(105);

    expect(milestones.overallSalesPct).toBe(75); // 150k / 200k
    expect(milestones.overallCollectionPct).toBe(97.7); // 127k / 130k
  });

  it('تبني التقرير اليومي ومقارنات الفروع والمناديب وتلتزم بعزل المندوب (RBAC)', () => {
    const customers: Customer[] = [
      makeCustomer({ id: 'c1', creditLimit: 10000, currentBalance: 15000, totalOverdueAndDue: 5000, lastCollectionDate: '2026-11-01' }),
    ];
    const invoices: Invoice[] = [
      makeInvoice({
        id: 'i1',
        date: '2026-12-05',
        branchName: 'فرع ديمشلت',
        repName: 'أحمد علي',
        status: 'معتمدة',
        dynamicsGrandTotal: 12000,
      }),
      makeInvoice({
        id: 'i2',
        date: '2026-12-05',
        branchName: 'فرع منوف',
        repName: 'كريم محمود',
        status: 'قيد مراجعة المشرف',
        estimatedGrandTotal: 8000,
      }),
      makeInvoice({
        id: 'i-archived',
        date: '2026-12-05',
        isArchived: true,
        estimatedGrandTotal: 50000,
      }),
      makeInvoice({
        id: 'i-yesterday',
        date: '2026-12-04',
        estimatedGrandTotal: 9000,
      }),
    ];
    const visits: CustomerVisit[] = [
      makeVisit({
        id: 'v1',
        date: '2026-12-05',
        branchName: 'فرع ديمشلت',
        repName: 'أحمد علي',
        status: 'منفذة',
        collectedAmount: 4500,
      }),
      makeVisit({
        id: 'v2',
        date: '2026-12-05',
        branchName: 'فرع منوف',
        repName: 'كريم محمود',
        status: 'مجدولة',
        collectedAmount: 0,
      }),
      makeVisit({
        id: 'v-ret',
        date: '2026-12-05',
        isReturn: true,
        collectedAmount: 9999,
      }),
    ];
    const targets: TargetRecord[] = [
      makeTarget({
        id: 't1',
        branch: 'فرع ديمشلت',
        repName: 'أحمد علي',
        salesTarget: 100000,
        salesAchieved: 90000,
        collectionTarget: 50000,
        collectionAchieved: 50000,
      }),
      makeTarget({
        id: 't2',
        branch: 'فرع منوف',
        repName: 'كريم محمود',
        salesTarget: 80000,
        salesAchieved: 40000,
        collectionTarget: 40000,
        collectionAchieved: 20000,
      }),
    ];

    const mgrReport = buildDailyPerformanceReport({
      customers,
      invoices,
      visits,
      targets,
      role: 'admin',
      todayKey: '2026-12-05',
      year: 2026,
      month: 12,
    });

    expect(mgrReport.todayOrdersCount).toBe(2);
    expect(mgrReport.todayApprovedOrdersCount).toBe(1);
    expect(mgrReport.todayPendingOrdersCount).toBe(1);
    expect(mgrReport.todaySalesTotal).toBe(20000);
    expect(mgrReport.todayCollectedTotal).toBe(4500);
    expect(mgrReport.todayCollectionVisitsCount).toBe(1);
    expect(mgrReport.todayVisitsCount).toBe(2);
    expect(mgrReport.todayCompletedVisitsCount).toBe(1);
    expect(mgrReport.branchComparisons).toHaveLength(2);
    expect(mgrReport.repComparisons).toHaveLength(2);

    const text = formatDailyReportSummaryText(mgrReport, (n) => `${n} ج.م`, 'كل الفروع');
    expect(text).toContain('التقرير اليومي للمبيعات والتحصيل — 2026-12-05');
    expect(text).toContain('20000 ج.م');
    expect(text).toContain('4500 ج.م');
    expect(text).toContain('تنبيهات المديونية');
    expect(text).toContain('موقف الأهداف');

    const repReport = buildDailyPerformanceReport({
      customers,
      invoices: [invoices[0]],
      visits: [visits[0]],
      targets: [targets[0]],
      role: 'sales_rep',
      todayKey: '2026-12-05',
      year: 2026,
      month: 12,
    });
    expect(repReport.branchComparisons).toEqual([]);
    expect(repReport.repComparisons).toHaveLength(1);
    expect(repReport.repComparisons[0].name).toBe('أحمد علي');
  });
});

describe('إشعارات تجاوز الحد الائتماني واقتراب الهدف في detectChanges', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  const fmt = (n: number) => `${Math.round(n)} ج.م`;

  it('تصدر إشعارات debt_limit و target_pace فقط عند العبور الجديد للعتبات بعد حفظ البصمة الأولى', () => {
    const initial = detectChanges(
      'sup-1',
      'home',
      {
        customers: [makeCustomer({ id: 'c1', name: 'عميل 1', creditLimit: 10000, currentBalance: 8000 })],
        visits: [],
        targets: [
          makeTarget({
            id: 't1',
            repName: 'أحمد علي',
            salesTarget: 100000,
            salesAchieved: 70000, // 70%
            collectionTarget: 50000,
            collectionAchieved: 44000, // 88% (already approaching in initial snapshot)
          }),
        ],
        forecasts: [],
        invoices: [],
        year: 2026,
        month: 12,
        monthLabel: 'ديسمبر',
        fmt,
      },
      { isManager: true, isRep: false }
    );
    expect(initial).toHaveLength(0);

    const updated = detectChanges(
      'sup-1',
      'home',
      {
        customers: [makeCustomer({ id: 'c1', name: 'عميل 1', creditLimit: 10000, currentBalance: 13500 })],
        visits: [],
        targets: [
          makeTarget({
            id: 't1',
            repName: 'أحمد علي',
            salesTarget: 100000,
            salesAchieved: 88000, // newly crossed 85%
            collectionTarget: 50000,
            collectionAchieved: 51000, // newly crossed 100%
          }),
        ],
        forecasts: [],
        invoices: [],
        year: 2026,
        month: 12,
        monthLabel: 'ديسمبر',
        fmt,
      },
      { isManager: true, isRep: false }
    );

    const debtEv = updated.find((e) => e.kind === 'debt_limit');
    expect(debtEv).toBeDefined();
    expect(debtEv?.priority).toBe('high');
    expect(debtEv?.items?.[0]?.customerId).toBe('c1');

    const paceEvents = updated.filter((e) => e.kind === 'target_pace');
    expect(paceEvents).toHaveLength(2);
    expect(paceEvents.some((e) => e.title.includes('85%'))).toBe(true);
    expect(paceEvents.some((e) => e.title.includes('100%'))).toBe(true);
  });
});
