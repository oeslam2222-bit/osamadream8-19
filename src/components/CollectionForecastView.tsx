import React, { useCallback, useDeferredValue, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownToLine,
  Ban,
  Calendar,
  CalendarCheck,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ClipboardPaste,
  Clock,
  ExternalLink,
  Eye,
  FileSpreadsheet,
  FileText,
  Filter,
  Info,
  Layers,
  Lock,
  LockOpen,
  MapPin,
  MessageSquare,
  Package,
  Pencil,
  Phone,
  RotateCcw,
  Save,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  Target,
  Trash2,
  TrendingUp,
  UserCheck,
  Users,
  Wallet,
  X,
  Zap,
  LoaderCircle,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import type {
  CollectionForecastRecord,
  Customer,
  CustomerCommentKind,
  CustomerCommentRecord,
  CustomerVisit,
  ForecastMonthPlan,
  ForecastWeek,
  ForecastStatus,
} from '../types';
import { resolveCustomerBalanceValue, resolveCustomerDuesValue } from '../services/customerDues';
import { calculateCustomerFinancials, parseCleanNumber } from '../services/customerFinancialService';
import { inferCustomerSector } from '../data/branchDefinitions';
import { inferTargetSector } from '../services/targetService';
import {
  COMMENT_KIND_COLORS,
  buildDefaultMonthPlan,
  buildForecastExportRows,
  buildSaturdayToThursdayWeeks,
  buildBlockWeeks,
  buildEvenWeeks,
  buildProgress,
  canApproveForecasts,
  canManageForecasts,
  canSeeRepForecasts,
  canWriteOwnForecast,
  isLockedForEditing,
  addDays,
  clampWeekCount,
  commentId,
  currentMonthKey,
  daysInMonth,
  emptyForecastId,
  emptyMonthForecastId,
  filterForecastsForUser,
  formatMonthLabel,
  formatWeekRange,
  isWeekForecast,
  MAX_WEEK_LABEL_LENGTH,
  MAX_WEEKS_PER_MONTH,
  MIN_WEEKS_PER_MONTH,
  monthKeyOf,
  MONTH_FORECAST_INDEX,
  NO_WEEK_DIVISION,
  normalizeWeekLabels,
  scopeForecastsToPlan,
  spanDays,
  suggestedWeekCountForSpan,
  toISODate,
  validateMonthPlan,
  weekIndexForDate,
  weekLabel,
  type ForecastProgressRow,
} from '../services/forecastService';
import { formatCurrency } from '../services/invoiceService';
import { isArabicNameMatch } from '../services/arabicMatchingService';
import { DebouncedSearchInput } from './DebouncedSearchInput';
import {
  STATUS_DEFS,
  FAMILY_ORDER,
  FAMILY_LABEL,
  familyColor,
  statusDefOf,
  canPickStatus,
  asCommentKind,
  statusGradient,
  type StatusFamily,
} from '../services/customerStatus';
import '../styles/forecast-board.css';
import '../styles/collection-forecast-mobile.css';

const STATUS_STYLE: Record<string, string> = {
  draft: 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-300 dark:border-slate-700',
  submitted: 'bg-[var(--app-navy-tint)] text-[var(--app-navy-text)] border-[var(--app-navy-line)]',
  approved: 'bg-[var(--app-ok-tint)] text-[var(--app-ok-text)] border-[var(--app-ok-line)]',
  change_requested: 'bg-[var(--app-warn-tint)] text-[var(--app-warn-text)] border-[var(--app-warn)]',
};
const parseAmount = (rawAmount: string) => {
  const amount = parseCleanNumber(rawAmount);
  return {
    amount,
    amountValid: /[0-9٠-٩]/.test(rawAmount) && amount >= 0,
  };
};

/**
 * Collection health verdict for one customer.
 *
 * Compares the planned forecast against the customer's total dues. When the
 * forecast is a small fraction of what is owed, it usually means the rep is
 * being optimistic or the customer's situation changed — either way the row
 * gets flagged so the supervisor can chase a reason instead of discovering
 * the gap at month-end.
 */
const STATUS_LABEL: Record<string, string> = {
  draft: 'مسودة',
  submitted: 'في انتظار اعتماد المشرف',
  approved: 'معتمد',
  change_requested: 'مطلوب تعديل',
};

const MONTH_NAMES_AR_12 = [
  'يناير', 'فبراير', 'مارس', 'إبريل', 'مايو', 'يونيو',
  'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'
];

/**
 * صياغة عدد الفترات بالعربي.
 *
 * الشهر بقى بيتقسم على أي عدد فترات، فصيغة `${n} أسابيع` تبقى غلط لغوياً مع 1
 * و2 — فبنكتبهم صح.
 */
function weekCountLabel(count: number): string {
  if (count === 1) return 'أسبوع واحد';
  if (count === 2) return 'أسبوعين';
  return `${count} أسابيع`;
}

/**
 * اسم خانة التوقع في الرسائل: رقم شهري أو اسم الفترة اللي الأدمن كتبه.
 *
 * الدوال دي بتشتغل بـweekIndex بس (مش بالـweek object)، فبتبص في خطة الشهر
 * نفسها. لو الفترة مش موجودة في التقسيم الحالي رجعنا لاسم افتراضي.
 */
function forecastSlotLabel(weekIndex: number, weeks: ForecastWeek[]): string {
  if (weekIndex === MONTH_FORECAST_INDEX) return 'التوقع الشهري';
  const found = weeks.find((w) => w.index === weekIndex);
  return found ? weekLabel(found) : `الأسبوع ${weekIndex}`;
}

/** علامة تحقق المتوقع: صح لما المحصّل يوصل للمتوقع، ونسبة لو جزئي. */
function AchievedMark({ expected, collected }: { expected: number; collected: number }) {
  if (!(expected > 0)) return null;
  if (collected >= expected) {
    return (
      <span className="fb-done" title={`المحصّل ${formatCurrency(collected)}`}>
        <CheckCircle2 className="w-3 h-3" /> تم التحصيل
      </span>
    );
  }
  if (collected > 0) {
    return <span className="fb-part" title={`المحصّل ${formatCurrency(collected)}`}>محصّل {Math.round((collected / expected) * 100)}%</span>;
  }
  return null;
}

/** أسماء أيام الأسبوع — للعرض اليومي (الأحد = 0). */
const DAILY_WEEKDAYS_AR = ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

/** تاريخ محلي بصيغة YYYY-MM-DD (من غير UTC عشان اليوم ما يتزحلقش). */
const localIsoDate = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export default function CollectionForecastView() {
  const {
    currentUser,
    users,
    customers,
    targets,
    forecasts,
    loadForecastsForMonth,
    forecastPlans,
    customerComments,
    loadCustomerComments,
    visits,
    invoices,
    saveForecast,
    saveForecastBatch,
    submitForecastWeek,
    approveForecastWeek,
    approveForecastBatch,
    requestForecastChange,
    saveForecastPlan,
    saveCustomerComment,
    deleteCustomerForecasts,
    activeSectorFilter,
    setActiveSectorFilter,
    canManageSectorGate,
    effectiveSectorFilter,
  } = useApp();

  const activeSector: 'home' | 'electrical' | 'none' = canManageSectorGate
    ? activeSectorFilter
    : effectiveSectorFilter;

  const [monthKey, setMonthKey] = useState<string>(currentMonthKey());
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const [branchFilter, setBranchFilter] = useState<string>('ALL');
  const [repFilter, setRepFilter] = useState<string>('ALL');
  const [supervisorFilter, setSupervisorFilter] = useState<string>('ALL');
  const [approvalSlot, setApprovalSlot] = useState<string>('ALL');
  const [isApprovingScope, setIsApprovingScope] = useState(false);
  const [weekFilter, setWeekFilter] = useState<string>('ALL');
  /* شاشة بسيطة: شهري هو الأساس، والأسبوعي اختياري بتابات. */
  const [viewMode, setViewMode] = useState<'monthly' | 'weekly' | 'daily'>('monthly');
  const [statusFilter, setStatusFilter] = useState<'ALL' | StatusFamily>('ALL');
  const [showPasteMonthly, setShowPasteMonthly] = useState(false);
  const [pasteMonthlyText, setPasteMonthlyText] = useState('');
  const [pasteMonthlyPreview, setPasteMonthlyPreview] = useState<Array<{
    code: string;
    amount: number;
    amountValid: boolean;
    customer: Customer | null;
    matchIssue?: string;
  }>>([]);
  const [pasteFrequency, setPasteFrequency] = useState<'monthly' | 'weekly'>('monthly');
  const [pasteWeekIndex, setPasteWeekIndex] = useState('');
  const [isSavingPastedMonthly, setIsSavingPastedMonthly] = useState(false);
  const [pasteSaveProgress, setPasteSaveProgress] = useState<{ total: number } | null>(null);
  const [approvingSlot, setApprovingSlot] = useState<string | null>(null);
  const [pageSize, setPageSize] = useState<number>(25);
  const [page, setPage] = useState<number>(1);

  // الصفحة تركز افتراضياً على العملاء ذوي المديونية الموجبة. لا نشترط وجود
  // مستحقات مسجلة لأن بعض صفوف الشيت لا تحمل هذا الرقم رغم وجود مديونية.
  const [debtOnly, setDebtOnly] = useState<boolean>(true);

  // Draft inputs state for week forecasts
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [savedFlash, setSavedFlash] = useState('');

  // Selected customer for full dossier details modal
  const [selectedCustomerDetail, setSelectedCustomerDetail] = useState<Customer | null>(null);

  // Month plan & supervisor approval modals
  const [showPlanEditor, setShowPlanEditor] = useState(false);
  const [planDraft, setPlanDraft] = useState<ForecastMonthPlan | null>(null);
  const [planErrors, setPlanErrors] = useState<string[]>([]);
  /** رقم الأسابيع المكتوب في خانة العدد — حر من 1 لغاية MAX، مش 4/5 بس. */
  const [weekCountInput, setWeekCountInput] = useState('');
  const [changeNoteTarget, setChangeNoteTarget] = useState<{ repId: string; weekIndex: number } | null>(null);
  const [changeNote, setChangeNote] = useState('');

  // Comments modal state
  const [commentTarget, setCommentTarget] = useState<Customer | null>(null);
  const [commentKind, setCommentKind] = useState<CustomerCommentKind>('defaulted');
  const [commentBody, setCommentBody] = useState('');
  /** موبايل: العملاء اللي فاتحين «باقي الأسابيع» */
  const [fcOpenIds, setFcOpenIds] = useState<Record<string, boolean>>({});

  const isAdmin = canManageForecasts(currentUser);
  const canApprove = canApproveForecasts(currentUser);

  useEffect(() => {
    const syncCurrentMonth = () => {
      const currentMonth = currentMonthKey();
      setMonthKey((previousMonth) => previousMonth === currentMonth ? previousMonth : currentMonth);
    };
    const intervalId = window.setInterval(syncCurrentMonth, 60_000);
    window.addEventListener('focus', syncCurrentMonth);
    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener('focus', syncCurrentMonth);
    };
  }, []);

  // التوقعات بتتحمل من السيرفر شهر بشهر — الشهر اللي
  // بتفتحه دلوقتي هو اللي يتحمل، مش كل الشهور.
  // كومنتات العملاء كمان بتتحمل هنا مش في الإقلاع.
  useEffect(() => {
    loadForecastsForMonth(monthKey);
    loadCustomerComments();
  }, [monthKey, loadForecastsForMonth, loadCustomerComments]);

  /* ---------- خطة الشهر: تقسيم الفترات (اختياري) ---------- */
  const plan: ForecastMonthPlan = useMemo(() => {
    const stored = forecastPlans.find((p) => p.id === monthKey);
    if (stored) return stored;
    const parsed = /^(\d{4})-(\d{2})$/.exec(monthKey);
    if (!parsed) return buildDefaultMonthPlan(new Date().getFullYear(), new Date().getMonth() + 1, currentUser?.name);
    return buildDefaultMonthPlan(Number(parsed[1]), Number(parsed[2]), currentUser?.name);
  }, [forecastPlans, monthKey, currentUser]);

  /**
   * الشهر المقفول بيقفل الكتابة عن كل الأدوار غير الأدمن.
   *
   * القرار مقصود إن الأدمن يفضل يقدر يعدّل ويقدر يفتح تاني: لو قفلنا كل حاجة
   * بدون مخرج، أي ضغطة غلط هتقفل الشهر على كل المندوبين ومفيش حد يقدر يفتح.
   * يعني القفل بيحمي الأرقام المحسوبة بس مش بيعمل قفل لا رجعة فيه.
   */
  const planLocked = !!plan.isClosed && !isAdmin;

  const weeks = plan.weeks;
  const weeksCount = weeks.length;
  const shownWeeks = useMemo(
    () => (weekFilter === 'ALL' ? weeks : weeks.filter((w) => String(w.index) === weekFilter)),
    [weeks, weekFilter]
  );
  const currentWeek = weekIndexForDate(plan, new Date().toISOString().slice(0, 10));
  const tableWeeks = useMemo(() => (viewMode === 'monthly' ? [] : shownWeeks), [viewMode, shownWeeks]);
  const switchToWeekly = () => {
    setViewMode('weekly');
    if (weekFilter === 'ALL' && weeks.length > 0) {
      setWeekFilter(String(currentWeek && currentWeek > 0 ? currentWeek : weeks[0].index));
    }
  };
  const suggestedPasteWeek = weekFilter !== 'ALL'
    ? Number(weekFilter)
    : currentWeek > 0
      ? currentWeek
      : weeks[0]?.index || 0;
  const selectedPasteWeek = weeks.some((week) => String(week.index) === pasteWeekIndex)
    ? Number(pasteWeekIndex)
    : suggestedPasteWeek;

  /* ---------- التوقعات الظاهرة للمستخدم الحالي ---------- */
  /* بنقصّ السطور على التقسيم الحالي للشهر. السبب إن سطور أسبوع مقفول بتفضل
     موجودة في البيانات بعد ما الأدمن يصغّر الشهر، ولو دخلت هنا كانت بتعدّي في
     المجموع من غير ما تكون ظاهرة في الجدول. السطور اليتيمة بتروحلنا للاشعار. */
  const { visibleForecasts, orphanForecasts } = useMemo(() => {
    const mine = filterForecastsForUser(
      forecasts.filter((f) => f.monthKey === monthKey),
      currentUser,
      users
    );
    const { scoped, orphans } = scopeForecastsToPlan(mine, weeksCount);
    return { visibleForecasts: scoped, orphanForecasts: orphans };
  }, [forecasts, monthKey, currentUser, users, weeksCount]);

  const orphanTotal = useMemo(
    () => orphanForecasts.reduce((s, f) => s + (Number(f.collectionForecast) || 0), 0),
    [orphanForecasts]
  );

  /* ---------- O(1) Pre-Indexed Forecast Maps (سرعة فائقة) ---------- */
  /* السطر الشهري المستقل بيتخزن بنفس الجدول بـ week_index = 0، فبنخزّنه في
     map لوحده. لو خلطناه مع خريطة الأسابيع، الخانة الشهرية هتعرض آخر أسبوع
     اتكتب فيها. */
  const { forecastByCustomerAndWeek, forecastTotalsByCustomer, monthForecastByCustomer } = useMemo(() => {
    const byCustWeek = new Map<string, CollectionForecastRecord>();
    const byCustTotal = new Map<string, number>();
    const monthByCustomer = new Map<string, CollectionForecastRecord>();

    visibleForecasts.forEach((f) => {
      if (isWeekForecast(f)) {
        byCustWeek.set(`${f.customerId}::${f.weekIndex}`, f);
        const prev = byCustTotal.get(f.customerId) || 0;
        byCustTotal.set(f.customerId, prev + (Number(f.collectionForecast) || 0));
      } else {
        monthByCustomer.set(f.customerId, f);
      }
    });

    return {
      forecastByCustomerAndWeek: byCustWeek,
      forecastTotalsByCustomer: byCustTotal,
      monthForecastByCustomer: monthByCustomer,
    };
  }, [visibleForecasts]);

  /* ---------- O(1) Pre-Indexed Comments & Returns & Visits ---------- */
  const commentByCode = useMemo(() => {
    const map = new Map<string, CustomerCommentRecord>();
    (customerComments || []).forEach((c) => {
      if (c.customerCode) map.set(c.customerCode, c);
    });
    return map;
  }, [customerComments]);

  /**
   * إحصائيات الزيارات لكل عميل: العدد وآخر تاريخ وآخر تحصيل.
   *
   * المصدر هو سجل الزيارات نفسه مش `customers.visit_count_2026`، لأن العدّاد
   * المخزّن على صف العميل بيتحدّث مع الحفظ وأحياناً يفضل قديم، فبيبقى الرقم
   * اللي في الجدول مخالف للواقع. هنا بنحسب من السجلات مباشرة.
   *
   * الزيارات المؤرشفة (isReturn / isArchived) مش بتتحسب كزيارة منفّذة، لأنها
   * بتتكرر في الإحصائيات كمان غير منفّذة.
   */
  const visitStatsByCustomer = useMemo(() => {
    const map = new Map<string, { count: number; completed: number; lastDate: string; lastCollected: number }>();
    (visits || []).forEach((v) => {
      const key = v.customerId || v.customerCode || '';
      if (!key) return;
      const prev = map.get(key) || { count: 0, completed: 0, lastDate: '', lastCollected: 0 };
      const isArchived = !!(v as any).isArchived;
      if (!isArchived) prev.count += 1;
      if (!isArchived && (v.status === 'منفذة' || !!(v as any).checkOutTime)) prev.completed += 1;
      const d = String(v.date || '');
      if (d && d > prev.lastDate) prev.lastDate = d;
      const amount = Number(v.collectedAmount || 0);
      if (d === prev.lastDate) prev.lastCollected += amount;
      map.set(key, prev);
    });
    return map;
  }, [visits]);

  /** آخر تاريخ زيارة — من السجلات، ويرجع لصف العميل لو مفيش سجلات. */
  const lastVisitFor = useCallback(
    (c: Customer): string => {
      const fromRecords = visitStatsByCustomer.get(c.id)?.lastDate
        || visitStatsByCustomer.get(c.code || '')?.lastDate;
      return fromRecords || c.lastVisitDate || '';
    },
    [visitStatsByCustomer]
  );

  const lastVisitMap = useMemo(() => {
    const map = new Map<string, string>();
    (visits || []).forEach((v) => {
      const prev = map.get(v.customerId);
      if (!prev || String(v.date) > prev) map.set(v.customerId, String(v.date));
    });
    return map;
  }, [visits]);

  const returnsByCode = useMemo(() => {
    const map = new Map<string, { count: number; amount: number; lastDate: string }>();
    (invoices || []).forEach((inv) => {
      (inv.returnRecords || []).forEach((r) => {
        const code = r.customerCode || inv.customerCode || '';
        if (!code) return;
        const prev = map.get(code) || { count: 0, amount: 0, lastDate: '' };
        prev.count += 1;
        prev.amount += Number(r.totalRefundAmount || 0);
        if (!prev.lastDate || String(r.date) > prev.lastDate) prev.lastDate = String(r.date);
        map.set(code, prev);
      });
    });
    return map;
  }, [invoices]);

  /* حالة أمر المرتجع لكل عميل (من إذن المرتجع نفسه):
     pending = فيه مرتجع لسه ما اتنفذش، executed = المرتجع اتنفذ (استلام بالمخزن أو إغلاق). */
  const returnFlagByCustomer = useMemo(() => {
    const EXECUTED = new Set(['تم الاستلام بالمخزن', 'جاري تصفية المرتجع', 'مغلق']);
    const DEAD = new Set(['مرفوض']);
    const map = new Map<string, 'pending' | 'executed'>();
    (visits || []).forEach((v) => {
      const st = String((v as any).returnStatus || '');
      if (!(v as any).isReturn && !st) return;
      if (DEAD.has(st) || (v as any).isArchived) return;
      const key = v.customerId || v.customerCode || '';
      if (!key) return;
      const kind = EXECUTED.has(st) ? 'executed' : 'pending';
      if (kind === 'pending' || !map.has(key)) map.set(key, kind);
    });
    return map;
  }, [visits]);

  /* المحصّل الفعلي لكل عميل في الشهر وفي كل أسبوع (من سجل الزيارات). */
  const collectedByCustomer = useMemo(() => {
    const map = new Map<string, { month: number; weeks: Map<number, number> }>();
    (visits || []).forEach((v) => {
      const amount = Number(v.collectedAmount) || 0;
      if (!amount || (v as any).isArchived || (v as any).isReturn) return;
      const d = String(v.date || '').slice(0, 10);
      if (d < plan.monthStart || d > plan.monthEnd) return;
      const keys = [v.customerId, v.customerCode].filter(Boolean) as string[];
      if (!keys.length) return;
      const wk = weekIndexForDate(plan, d);
      keys.forEach((key) => {
        const row = map.get(key) || { month: 0, weeks: new Map<number, number>() };
        row.month += amount;
        if (wk) row.weeks.set(wk, (row.weeks.get(wk) || 0) + amount);
        map.set(key, row);
      });
    });
    return map;
  }, [visits, plan]);

  /* ---------- العملاء: عميل واحد لكل (مندوب، عميل) مرتبط بالصلاحية والقطاع ---------- */
  const scopedCustomers = useMemo(() => {
    if (activeSector === 'none') return [];
    return customers.filter((c) => {
      const repId = c.repId || '';
      const repName = c.salesRepName || c.repName || '';
      if (!repName) return false;
      if (!canSeeRepForecasts(currentUser, users, c.branchName || '', repId, repName)) return false;
      if (c.sector !== 'both' && c.sector !== 'all') {
        const sec = inferCustomerSector(c, users);
        if (sec !== activeSector) return false;
      }
      return true;
    });
  }, [customers, currentUser, users, activeSector]);

  const branchOptions = useMemo(
    () => Array.from(new Set(scopedCustomers.map((customer) => customer.branchName).filter(Boolean)))
      .sort((a, b) => a.localeCompare(b, 'ar')),
    [scopedCustomers]
  );

  const supervisorForCustomer = useCallback((customer: Customer) => {
    const rep = users.find((user) => user.id === customer.repId || user.name === (customer.salesRepName || customer.repName));
    return customer.supervisorName || users.find((user) => user.id === rep?.supervisorId)?.name || '';
  }, [users]);

  /**
   * مين يدخل جدول التوقع أصلاً.
   *
   * الفلتر هنا على المديونية فقط حتى لا تختفي توقعات العملاء الذين لم تصل
   * قيمة مستحقاتهم من الشيت. يظل رقم المستحقات مستقلاً ولا نستنتجه من المديونية.
   *
   * الأرقام بتتقري من الـcanonical readers في customerDues عشان كل شاشات
   * النظام تتفق على نفس الرقم لنفس العميل.
   */
  const hasPositiveDebt = useCallback((c: Customer) => {
    return resolveCustomerBalanceValue(c) > 0;
  }, []);

  /* ---------- خيارات المناديب المتاحة للفلترة ---------- */
  const repOptions = useMemo(() => {
    const seen = new Map<string, string>();
    scopedCustomers.filter((customer) => {
      if (branchFilter !== 'ALL' && !isArabicNameMatch(customer.branchName, branchFilter)) return false;
      if (supervisorFilter !== 'ALL' && !isArabicNameMatch(supervisorForCustomer(customer), supervisorFilter)) return false;
      return true;
    }).forEach((c) => {
      const repId = c.repId || c.salesRepName || c.repName || '';
      const name = c.salesRepName || c.repName || '';
      if (repId && name) seen.set(repId, name);
    });
    return Array.from(seen.entries()).sort((a, b) => a[1].localeCompare(b[1], 'ar'));
  }, [scopedCustomers, branchFilter, supervisorFilter, supervisorForCustomer]);

  const supervisorOptions = useMemo(() => {
    const seen = new Map<string, string>();
    scopedCustomers.filter((customer) =>
      branchFilter === 'ALL' || isArabicNameMatch(customer.branchName, branchFilter)
    ).forEach((c) => {
      const name = supervisorForCustomer(c);
      if (name) seen.set(name, name);
    });
    return Array.from(seen.keys()).sort((a, b) => a.localeCompare(b, 'ar'));
  }, [scopedCustomers, branchFilter, supervisorForCustomer]);

  /* ---------- الفلترة السريعة والخف��فة للعملاء (Instant Filtering) ---------- */
  const baseFilteredCustomers = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();

    return scopedCustomers.filter((c) => {
      const repId = c.repId || '';
      const repName = c.salesRepName || c.repName || '';

      if (branchFilter !== 'ALL' && !isArabicNameMatch(c.branchName, branchFilter)) return false;
      if (repFilter !== 'ALL' && repId !== repFilter && !isArabicNameMatch(repName, repFilter)) {
        return false;
      }

      if (supervisorFilter !== 'ALL') {
        if (!isArabicNameMatch(supervisorForCustomer(c), supervisorFilter)) return false;
      }

      if (debtOnly && !hasPositiveDebt(c)) return false;

      if (!q) return true;

      const name = (c.name || '').toLowerCase();
      const code = (c.code || '').toLowerCase();
      const rName = repName.toLowerCase();
      const branch = (c.branchName || '').toLowerCase();

      return name.includes(q) || code.includes(q) || rName.includes(q) || branch.includes(q);
    });
  }, [scopedCustomers, deferredSearch, branchFilter, repFilter, supervisorFilter, debtOnly, hasPositiveDebt, supervisorForCustomer]);

  /* فلتر الحالة (مؤكد / محتمل / متعثر ...) فوق باقي الفلاتر. */
  const filteredCustomers = useMemo(() => {
    if (statusFilter === 'ALL') return baseFilteredCustomers;
    return baseFilteredCustomers.filter((c) => statusDefOf(commentByCode.get(c.code || ''))?.family === statusFilter);
  }, [baseFilteredCustomers, statusFilter, commentByCode]);

  // أظهر أصحاب المستحقات الأعلى أولاً، ثم استخدم المديونية لكسر التعادل.
  const sortedCustomers = useMemo(() => {
    return [...filteredCustomers].sort((a, b) => {
      const duesDifference = resolveCustomerDuesValue(b) - resolveCustomerDuesValue(a);
      if (duesDifference !== 0) return duesDifference;
      const balanceDifference = resolveCustomerBalanceValue(b) - resolveCustomerBalanceValue(a);
      if (balanceDifference !== 0) return balanceDifference;
      return (a.name || '').localeCompare(b.name || '', 'ar');
    });
  }, [filteredCustomers]);

  /* ---------- ترقيم الصفحات (Pagination) ---------- */
  const totalPages = Math.max(1, Math.ceil(sortedCustomers.length / pageSize));
  const safePage = Math.min(page, totalPages);

  const pageCustomers = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return sortedCustomers.slice(start, start + pageSize);
  }, [sortedCustomers, safePage, pageSize]);

  // أي تغيير في الفلاتر يرجّعنا لصفحة 1. لازم كل فلتر يكون في القائمة هنا،
  // وإلا المستخدم يبقى واقف على صفحة 5 وفلتره سايبه صفحة فاضية.
  useEffect(() => {
    setPage(1);
  }, [deferredSearch, branchFilter, repFilter, supervisorFilter, weekFilter, monthKey, pageSize, debtOnly, statusFilter]);

  /* ---------- إجماليات سريعة للبطاقات القيادية ---------- */
  const dashboardScope = useMemo(() => {
    const customerIds = new Set(filteredCustomers.map((customer) => customer.id));
    const repIds = new Set(filteredCustomers.map((customer) => customer.repId || customer.salesRepName || customer.repName || ''));
    const repNames = new Set(filteredCustomers.map((customer) => customer.salesRepName || customer.repName || ''));
    const supervisorNames = new Set(filteredCustomers.map(supervisorForCustomer).filter(Boolean));
    const branches = new Set(filteredCustomers.map((customer) => customer.branchName).filter(Boolean));
    const scopedForecasts = visibleForecasts.filter((forecast) => customerIds.has(forecast.customerId));
    const scopedTargets = targets.filter((target) => {
      if (monthKeyOf(target.year, target.month) !== monthKey) return false;
      if (branchFilter !== 'ALL' && !isArabicNameMatch(target.branch, branchFilter)) return false;
      if (activeSector === 'none' || inferTargetSector(target, users, scopedCustomers) !== activeSector) return false;
      return repNames.has(target.repName);
    });
    return {
      scopedForecasts,
      scopedTargets,
      dueTotal: filteredCustomers.reduce((total, customer) => total + resolveCustomerDuesValue(customer), 0),
      branchCount: branches.size,
      repCount: repIds.size,
      supervisorCount: supervisorNames.size,
    };
  }, [filteredCustomers, visibleForecasts, targets, users, scopedCustomers, activeSector, monthKey, branchFilter, supervisorForCustomer]);

  const approvalScope = useMemo(() => {
    const customerIds = new Set(filteredCustomers.map((customer) => customer.id));
    const repNames = new Set(filteredCustomers.map((customer) => customer.salesRepName || customer.repName || ''));
    return {
      scopedForecasts: visibleForecasts.filter((forecast) => customerIds.has(forecast.customerId)),
      scopedTargets: targets.filter((target) =>
        monthKeyOf(target.year, target.month) === monthKey
        && (branchFilter === 'ALL' || isArabicNameMatch(target.branch, branchFilter))
        && activeSector !== 'none'
        && inferTargetSector(target, users, scopedCustomers) === activeSector
        && repNames.has(target.repName)
      ),
    };
  }, [filteredCustomers, visibleForecasts, targets, users, scopedCustomers, activeSector, monthKey, branchFilter]);

  const kpiTotals = useMemo(() => {
    let weeklyTotal = 0;
    let monthTotal = 0;
    let weeklyFallbackTotal = 0;
    let customersAboveDues = 0;
    let plannedAboveDues = 0;
    let excludedTotal = 0;
    let confirmedTotal = 0;
    let probableTotal = 0;
    let unclassifiedTotal = 0;
    let selectedWeekTotal = 0;

    dashboardScope.scopedForecasts.forEach((f) => {
      if (isWeekForecast(f)) weeklyTotal += Number(f.collectionForecast) || 0;
      else {
        monthTotal += Number(f.collectionForecast) || 0;
      }
    });

    /**
     * plannedTotal = مجموع التوقعات ب fairness per-customer:
     * - العميل اللي عنده سطر شهري مستقل → نستخدمه حتى لو قيمته صفر
     * - العميل اللي ما كتبش شهري → نستخدم مجموع أرقامه الأسبوعية
     */
    const plannedTotal = filteredCustomers.reduce((sum, c) => {
      const monthRec = monthForecastByCustomer.get(c.id);
      const planned = monthRec
        ? Number(monthRec.collectionForecast) || 0
        : forecastTotalsByCustomer.get(c.id) || 0;
      if (!monthRec) weeklyFallbackTotal += planned;
      /* المتوقع = مؤكد + محتمل + غير المصنّف. باقي الحالات بتتعد بس. */
      const statusDef = statusDefOf(commentByCode.get(c.code || ''));
      if (statusDef && !statusDef.includedInForecast) {
        excludedTotal += planned;
        return sum;
      }
      if (statusDef?.family === 'confirmed') confirmedTotal += planned;
      else if (statusDef?.family === 'probable') probableTotal += planned;
      else unclassifiedTotal += planned;
      if (weekFilter !== 'ALL') {
        selectedWeekTotal += Number(forecastByCustomerAndWeek.get(`${c.id}::${weekFilter}`)?.collectionForecast) || 0;
      }
      const dues = resolveCustomerDuesValue(c);
      if (dues > 0 && planned > dues) {
        customersAboveDues += 1;
        plannedAboveDues += planned - dues;
      }
      return sum + planned;
    }, 0);

    const targetCollection = dashboardScope.scopedTargets.reduce((sum, t) => sum + (Number(t.collectionTarget) || 0), 0);
    const actualCollection = dashboardScope.scopedTargets.reduce((sum, t) => sum + (Number(t.collectionAchieved) || 0), 0);
    const coverage = targetCollection > 0 ? Math.round((plannedTotal / targetCollection) * 100) : 0;

    return {
      weeklyTotal,
      monthTotal,
      weeklyFallbackTotal,
      monthEntryCount: dashboardScope.scopedForecasts.filter((forecast) => !isWeekForecast(forecast)).length,
      customersAboveDues,
      plannedAboveDues,
      plannedTotal,
      excludedTotal,
      confirmedTotal,
      probableTotal,
      unclassifiedTotal,
      selectedWeekTotal,
      targetCollection,
      actualCollection,
      coverage,
      dueTotal: dashboardScope.dueTotal,
      branchCount: dashboardScope.branchCount,
      repCount: dashboardScope.repCount,
      supervisorCount: dashboardScope.supervisorCount,
    };
  }, [dashboardScope, filteredCustomers, monthForecastByCustomer, forecastTotalsByCustomer, commentByCode, weekFilter, forecastByCustomerAndWeek]);

  /* عدد العملاء والمبلغ لكل حالة (من غير فلتر الحالة نفسه، عشان الأرقام تفضل ثابتة). */
  const statusSummary = useMemo(() => {
    const acc = new Map<StatusFamily, { count: number; month: number; week: number }>();
    FAMILY_ORDER.forEach((fam) => acc.set(fam, { count: 0, month: 0, week: 0 }));
    baseFilteredCustomers.forEach((c) => {
      const fam = statusDefOf(commentByCode.get(c.code || ''))?.family;
      if (!fam) return;
      const row = acc.get(fam)!;
      row.count += 1;
      const monthRec = monthForecastByCustomer.get(c.id);
      row.month += monthRec ? Number(monthRec.collectionForecast) || 0 : forecastTotalsByCustomer.get(c.id) || 0;
      if (weekFilter !== 'ALL') {
        row.week += Number(forecastByCustomerAndWeek.get(`${c.id}::${weekFilter}`)?.collectionForecast) || 0;
      }
    });
    return acc;
  }, [baseFilteredCustomers, commentByCode, monthForecastByCustomer, forecastTotalsByCustomer, forecastByCustomerAndWeek, weekFilter]);

  /* ---------- التقدم المالي والتجميع للمشرفين ---------- */
  const progress: ForecastProgressRow[] = useMemo(() => {
    return buildProgress(
      approvalScope.scopedForecasts,
      approvalScope.scopedTargets,
      weeksCount
    );
  }, [approvalScope, weeksCount]);
  const submittedForecastCount = useMemo(
    () => approvalScope.scopedForecasts.filter((forecast) =>
      forecast.status === 'submitted'
      && (approvalSlot === 'ALL' || forecast.weekIndex === Number(approvalSlot))
    ).length,
    [approvalScope, approvalSlot]
  );
  const totalPendingApprovalCount = useMemo(
    () => visibleForecasts.filter((forecast) => forecast.status === 'submitted').length,
    [visibleForecasts]
  );

  /* ---------- كتابة وتعديل أرقام التوقع (Cell Commit) ---------- */
  const recordFor = useCallback(
    (customer: Customer, week: number): CollectionForecastRecord => {
      const key = `${customer.id}::${week}`;
      const existing = forecastByCustomerAndWeek.get(key);
      if (existing) return existing;

      return {
        id: emptyForecastId(monthKey, week, customer.id),
        monthKey,
        weekIndex: week,
        repId: customer.repId || '',
        repName: customer.salesRepName || customer.repName || '',
        branchName: customer.branchName || '',
        customerId: customer.id,
        customerCode: customer.code || '',
        customerName: customer.name || '',
        collectionForecast: 0,
        salesForecast: 0,
        status: 'draft',
      };
    },
    [monthKey, forecastByCustomerAndWeek]
  );

  /**
   * سطر التوقع الشهري المستقل لنفس العميل.
   *
   * لو العميل لسه ماكتبش رقم شهري بنرجّع له مجموع الأسابيع، عشان الخانة تبان
   * فيها قيمة مفهومة بدل صفر مضلّل — والمندوب لو غيّر الرقم بيبقى صريح إنه
   * كاتب رقم مستقل.
   */
  const monthRecordFor = useCallback(
    (customer: Customer): CollectionForecastRecord => {
      const existing = monthForecastByCustomer.get(customer.id);
      if (existing) return existing;

      return {
        id: emptyMonthForecastId(monthKey, customer.id),
        monthKey,
        weekIndex: MONTH_FORECAST_INDEX,
        repId: customer.repId || '',
        repName: customer.salesRepName || customer.repName || '',
        branchName: customer.branchName || '',
        customerId: customer.id,
        customerCode: customer.code || '',
        customerName: customer.name || '',
        collectionForecast: forecastTotalsByCustomer.get(customer.id) || 0,
        salesForecast: 0,
        status: 'draft',
      };
    },
    [monthKey, monthForecastByCustomer, forecastTotalsByCustomer]
  );

  const commitCell = useCallback(
    async (customer: Customer, week: number, raw: string, notify = true): Promise<boolean> => {
      const base = recordFor(customer, week);
      const value = raw === '' ? 0 : Math.max(0, Number(raw) || 0);

      if (isLockedForEditing(base, currentUser)) {
        if (notify) {
          setSavedFlash('الرقم معتمد ومقفول — يتطلب طلب تعديل من المشرف');
          setTimeout(() => setSavedFlash(''), 4000);
        }
        return false;
      }
      if (!canWriteOwnForecast(currentUser, base, users)) {
        if (notify) {
          setSavedFlash('غير مصرح لك بتعديل توقعات مندوب آخر');
          setTimeout(() => setSavedFlash(''), 4000);
        }
        return false;
      }

      const nextStatus = canApprove ? 'approved' : 'submitted';
      await saveForecast({
        ...base,
        collectionForecast: value,
        status: nextStatus,
        approvedBy: canApprove ? (currentUser?.name || 'مشرف المناديب') : base.approvedBy,
        approvedAt: canApprove ? new Date().toISOString() : base.approvedAt,
        changeRequestNote: undefined,
      });

      setDraft((d) => {
        const next = { ...d };
        delete next[`${customer.id}::${week}`];
        return next;
      });
      if (notify) {
        setSavedFlash(
          canApprove
            ? `تم تسجيل واعتماد توقع أسبوع ${week} لـ ${customer.name} فورياً ✅`
            : `تم حفظ توقع أسبوع ${week} لـ ${customer.name} (في انتظار اعتماد المشرف) 📋`
        );
        setTimeout(() => setSavedFlash(''), 3000);
      }
      return true;
    },
    [recordFor, currentUser, users, canApprove, saveForecast]
  );

  /** حفظ التوقع الشهري المستقل — نفس مسار الحفظ الأسبوعي بس على week_index = 0. */
  const commitMonthCell = useCallback(
    async (customer: Customer, raw: string, notify = true): Promise<boolean> => {
      const base = monthRecordFor(customer);
      const value = raw === '' ? 0 : Math.max(0, Number(raw) || 0);

      if (isLockedForEditing(base, currentUser)) {
        if (notify) {
          setSavedFlash('التوقع الشهري معتمد ومقفول — يتطلب طلب تعديل من المشرف');
          setTimeout(() => setSavedFlash(''), 4000);
        }
        return false;
      }
      if (!canWriteOwnForecast(currentUser, base, users)) {
        if (notify) {
          setSavedFlash('غير مصرح لك بتعديل توقعات مندوب آخر');
          setTimeout(() => setSavedFlash(''), 4000);
        }
        return false;
      }

      const nextStatus = canApprove ? 'approved' : 'submitted';
      await saveForecast({
        ...base,
        collectionForecast: value,
        status: nextStatus,
        approvedBy: canApprove ? (currentUser?.name || 'مشرف المناديب') : base.approvedBy,
        approvedAt: canApprove ? new Date().toISOString() : base.approvedAt,
        changeRequestNote: undefined,
      });

      setDraft((d) => {
        const next = { ...d };
        delete next[`${customer.id}::${MONTH_FORECAST_INDEX}`];
        return next;
      });
      if (notify) {
        setSavedFlash(
          canApprove
            ? `تم تسجيل واعتماد التوقع الشهري لـ ${customer.name} فورياً بواسطة المشرف ✅`
            : `تم حفظ التوقع الشهري لـ ${customer.name} (في انتظار اعتماد المشرف) 📋`
        );
        setTimeout(() => setSavedFlash(''), 3000);
      }
      return true;
    },
    [monthRecordFor, currentUser, users, canApprove, saveForecast]
  );

  /* ---------- تصدير التقرير إلى Excel ---------- */
  /* التقرير بيطلع على كل عملاء النطاق مش بس المعروضين في الشاشة، عشان اللي
     بيقفل الشهر يلاقي الشبكة كاملة في ملف واحد. الأعمدة الجديدة (التوقع الشهري
     المستقل وفرقه عن الأسابيع) ليها عرض أكبر لأنها أرقام كبيرة وبتتقرا جنب
     بعض للمقارنة. */
  /* ---------- خطة الشهر: تقسيم مرن للأيام (الأدمن والمطوّر فقط) ---------- */
  const openPlanEditor = () => {
    setPlanDraft({
      ...plan,
      monthStart: plan.monthStart || toISODate(plan.year, plan.month, 1),
      monthEnd: plan.monthEnd || toISODate(plan.year, plan.month, daysInMonth(plan.year, plan.month)),
      weeks: plan.weeks.map((w) => ({ ...w })),
    });
    setWeekCountInput(String(plan.weeks.length));
    setPlanErrors([]);
    setShowPlanEditor(true);
  };

  /** تقسيم افتراضي: دورة العمل التجارية من السبت إلى الخميس داخل مدى الشهر. */
  const applySuggestedSplit = () => {
    if (!planDraft) return;
    const pYear = planDraft.year || Number(planDraft.id.split('-')[0]) || new Date().getFullYear();
    const pMonth = planDraft.month || Number(planDraft.id.split('-')[1]) || (new Date().getMonth() + 1);
    const suggested = buildSaturdayToThursdayWeeks(pYear, pMonth).slice(
      0,
      MAX_WEEKS_PER_MONTH
    );
    if (!suggested.length) {
      setPlanErrors(['مدى الشهر غير صحيح — راجع بداية ونهاية الشهر']);
      return;
    }
    setPlanDraft((p) => (p ? { ...p, weeks: suggested } : p));
    setWeekCountInput(String(suggested.length));
    setPlanErrors([]);
  };

  /**
   * يوزّع مدى الشهر على أي عدد فترات من 1 لغاية MAX.
   *
   * مفيش رقم ثابت هنا — فترة واحدة بغطي الشهر كله، اتنين نص ونص، 4، 5، أو
   * أي رقم تاني الإدارة تختاره. بداية ونهاية الشهر بيفضلوا زي ما الأدمن كاتبهم.
   *
   * أسماء الفترات بتتنقل مع ترتيبها: لو كتبت «نص شهر» على الفترة التانية وبعدين
   * طلبت 4 فترات، الاسم بيفضل على مكانه التاني. غير كده أي تغيير في التقسيم
   * كان هيمسح شغل الإدارة اليدوي من غير سبب.
   */
  const applyWeekCount = (count: number) => {
    if (!planDraft) return;
    const total = spanDays(planDraft.monthStart, planDraft.monthEnd);
    const safe = clampWeekCount(count);
    // كل فترة لازم يوم واحد على الأقل، فلو المدة أقل من عدد الفترات التقسيم
    // مستحيل — بنقول السبب بدل ما نرمي رسالة "المدى غير صحيح" المضللة.
    if (total <= 0 || total < safe) {
      setPlanErrors([
        `مدى الشهر ${total} يوم مش بيسمح على ${safe} فترات — لازم كل فترة يوم على الأقل`,
      ]);
      return;
    }
    const weeks = buildEvenWeeks(planDraft.monthStart, planDraft.monthEnd, safe);
    if (!weeks.length) {
      setPlanErrors(['مدى الشهر غير صحيح — راجع بداية ونهاية الشهر']);
      return;
    }
    const previousLabels = planDraft.weeks;
    setPlanDraft((p) =>
      p
        ? { ...p, weeks: weeks.map((w, i) => (previousLabels[i]?.label ? { ...w, label: previousLabels[i].label } : w)) }
        : p
    );
    setWeekCountInput(String(weeks.length));
    setPlanErrors([]);
  };

  /** بيشتغل على قيمة خانة العدد: بيلغي الـ min/max وبيبلّغ قبل ما يقصّ. */
  const applyWeekCountInput = () => {
    const parsed = Number(weekCountInput);
    if (!weekCountInput.trim() || !Number.isFinite(parsed)) {
      setPlanErrors(['اكتب رقم صحيح لعدد الفترات']);
      return;
    }
    const rounded = Math.round(parsed);
    // صفر مش خطأ — معناه «بلا تقسيم»، والصفحة تشتغل على التوقع الشهري بس.
    if (rounded === NO_WEEK_DIVISION) {
      clearPlanWeeks();
      return;
    }
    if (rounded < MIN_WEEKS_PER_MONTH || rounded > MAX_WEEKS_PER_MONTH) {
      setPlanErrors([
        `عدد الفترات لازم يكون من 0 (بلا تقسيم) ل����اية ${MAX_WEEKS_PER_MONTH}`,
      ]);
      return;
    }
    applyWeekCount(rounded);
  };

  const updatePlanWeek = (index: number, field: 'start' | 'end', value: string) => {
    setPlanDraft((p) => {
      if (!p) return p;
      return {
        ...p,
        weeks: p.weeks.map((w) => (w.index === index ? { ...w, [field]: value } : w)),
      };
    });
    setPlanErrors([]);
  };

  /**
   * تسمية الفترة باسم يعرضه بدل «أسبوع 2».
   *
   * الاسم للعرض بس: week_index فضل مفتاح الربط في كل حاجة (الـid، الترقيم،
   * الاعتماد، التصدير)، فتسمة الفترة مش بتلصق الأرقام بتاعة حد تاني.
   */
  const updatePlanWeekLabel = (index: number, value: string) => {
    setPlanDraft((p) => {
      if (!p) return p;
      return {
        ...p,
        weeks: p.weeks.map((w) => (w.index === index ? { ...w, label: value } : w)),
      };
    });
    setPlanErrors([]);
  };

  /**
   * زرار «إضافة فترة».
   *
   * مش بنضيف فترة فارغة بره الشهر وخلاص — بنقسّص آخر فترة نصين. كده النتيجة
   * سليمة على طول (ترتيب، جوه الشهر، من غير فجوة) والأدمن بيعدّل التواريخ لو
   * عايز غير كده. أول ضغطة من حالة «بلا تقسيم» بتعمل فترة واحدة على الشهر كله.
   */
  const addPlanWeek = () => {
    setPlanDraft((p) => {
      if (!p || p.weeks.length >= MAX_WEEKS_PER_MONTH) return p;
      const last = p.weeks[p.weeks.length - 1];
      if (!last) {
        return { ...p, weeks: [{ index: 1, start: p.monthStart, end: p.monthEnd }] };
      }
      const lastLen = spanDays(last.start, last.end);
      // آخر فترة يوم واحد: مفيش نص يتقسم. بنقول للأدمن السبب بدل ما نعمل
      // فترة تانية بتقاطع الأولى أو ضغطة مش هتعمل حاجة.
      if (lastLen < 2) {
        setPlanErrors([`الفترة الأخيرة (${weekLabel(last)}) يوم واحد — وسّعها الأول عشان نقدر نقسّمها`]);
        return p;
      }
      const firstHalfEnd = addDays(last.start, Math.floor(lastLen / 2) - 1);
      return {
        ...p,
        weeks: [
          ...p.weeks.slice(0, -1),
          { ...last, end: firstHalfEnd },
          { index: p.weeks.length + 1, start: addDays(firstHalfEnd, 1), end: last.end },
        ],
      };
    });
    setWeekCountInput(String((planDraft?.weeks.length || 0) + 1));
    setPlanErrors([]);
  };

  /**
   * «بلا تقسيم»: يمسح التقسيم كله.
   *
   * مش حذف بيانات — سطور التوقع نفسها بتفضل زي ما هي في القاعدة. الفرق إن
   * الصفحة هتعرض التوقع الشهري المستقل بس، وأي سطر أسبوعي قديم يبقى معلّق
   * لإشعار الأدمن (نفس سلوك تصغير الشهر).
   */
  const clearPlanWeeks = () => {
    setPlanDraft((p) => (p ? { ...p, weeks: [] } : p));
    setWeekCountInput('0');
    setPlanErrors([]);
  };

  const removePlanWeek = (index: number) => {
    setPlanDraft((p) => {
      if (!p || p.weeks.length <= 1) return p;
      const removed = p.weeks.find((w) => w.index === index);
      const weeks = p.weeks
        .filter((w) => w.index !== index)
        .map((w, i) => ({ ...w, index: i + 1 }));
      // حذف أسبوع بيخلي الشهر مش مكتمل، فنقفل الفجوة اللي سببه الحذف: نمدّد
      // الأسبوع اللي قبله لحد نهاية الأسبوع المحذوف، أو نمدّد الأول لبداية
      // الشهر لو كان المحذوف هو الأول. من غير كده يبقى يوم أو أكتر من غير تغطية.
      const prevIdx = weeks.findIndex((w) => w.index === index - 1);
      if (removed && prevIdx >= 0) {
        weeks[prevIdx] = { ...weeks[prevIdx], end: removed.end };
      } else if (removed && weeks.length > 0 && weeks[0].start > p.monthStart) {
        weeks[0] = { ...weeks[0], start: p.monthStart };
      }
      return { ...p, weeks };
    });
    setWeekCountInput(String(Math.max(MIN_WEEKS_PER_MONTH, (planDraft?.weeks.length || 1) - 1)));
    setPlanErrors([]);
  };

  const handleSavePlan = async () => {
    if (!planDraft) return;
    // بننضّف الأسماء قبل التحقق: مسافات زيادة أو اسم فاضي لازم يتشال قبل ما
    // يتخزن، ومتنسجلوش كـundefined في الـjsonb.
    const cleaned: ForecastMonthPlan = { ...planDraft, weeks: normalizeWeekLabels(planDraft.weeks) };
    const check = validateMonthPlan(cleaned);
    if (!check.valid) {
      setPlanErrors(check.errors);
      return;
    }
    await saveForecastPlan(cleaned);
    const savedCount = cleaned.weeks.length;
    setShowPlanEditor(false);
    setPlanDraft(null);
    setPlanErrors([]);
    setSavedFlash(`تم حفظ تقسيم الشهر: ${weekCountLabel(savedCount)} ✅`);
    setTimeout(() => setSavedFlash(''), 3500);
  };

    /** قفل/فتح الشهر — للأدمن والمطوّر بس، والرسالة بوضوح عشان مفيش مفاجآت. */
  const togglePlanClosed = async () => {
    const nextClosed = !plan.isClosed;
    const ok = window.confirm(
      nextClosed
        ? `قفل شهر ${formatMonthLabel(monthKey)}؟\n\nكل المندوبين والمشرفين هيبقوا ما يقدروش يعدّلوا في التوقعات لحد ما تفتح الشهر تاني.`
        : `فتح شهر ${formatMonthLabel(monthKey)} تاني؟\n\nهيقدر أي حد يعدّل في التوقعات من جديد.`
    );
    if (!ok) return;
    await saveForecastPlan({ ...plan, isClosed: nextClosed });
    setSavedFlash(nextClosed ? 'تم قفل الشهر 🔒' : 'تم فتح الشهر من جديد 🔓');
    setTimeout(() => setSavedFlash(''), 3500);
  };

  /* ---------- حالات كل فترة لكل مندوب (الشهري = 0، ثم الفترات الأسبوعية) ---------- */
  const statusesByRepAndPeriod = useMemo(() => {
    const map = new Map<string, ForecastStatus[]>();
    approvalScope.scopedForecasts.forEach((f) => {
      const key = `${f.repId}::${f.weekIndex}`;
      const list = map.get(key) || [];
      list.push(f.status);
      map.set(key, list);
    });
    return map;
  }, [approvalScope]);

  const weakestStatusForPeriod = (repId: string, weekIndex: number): ForecastStatus | '' => {
    const list = statusesByRepAndPeriod.get(`${repId}::${weekIndex}`);
    if (!list || list.length === 0) return '';
    if (list.includes('change_requested')) return 'change_requested';
    if (list.includes('draft')) return 'draft';
    if (list.includes('submitted')) return 'submitted';
    return 'approved';
  };

/* ---------- اعتماد التوقعات: المندوب بيبعت، والمشرف يعتمد أو يرجّع ---------- */
  const handleSubmitWeek = async (repId: string, weekIndex: number) => {
    const changed = await submitForecastWeek(monthKey, weekIndex, repId);
    const label = forecastSlotLabel(weekIndex, weeks);
    setSavedFlash(
      changed > 0 ? `تم إرسال ${label} للمشرف ✅` : `مفيش صفوف ${label} مبعوتة بعد`
    );
    setTimeout(() => setSavedFlash(''), 3000);
  };

  /** موبايل: إرسال كل مسودات المندوب (الشهري + كل الأسابيع) للمشرف بضغطة واحدة */
  const myPendingSendCount = (() => {
    if (!currentUser || canApprove) return 0;
    let n = 0;
    [MONTH_FORECAST_INDEX, ...weeks.map((w) => w.index)].forEach((slot) => {
      const list = statusesByRepAndPeriod.get(`${currentUser.id}::${slot}`) || [];
      n += list.filter((st) => st === 'draft' || st === 'change_requested').length;
    });
    return n;
  })();
  const [isSendingAll, setIsSendingAll] = useState(false);
  const handleSubmitAllMine = async () => {
    if (!currentUser || isSendingAll || myPendingSendCount === 0) return;
    setIsSendingAll(true);
    let changed = 0;
    try {
      for (const slot of [MONTH_FORECAST_INDEX, ...weeks.map((w) => w.index)]) {
        const list = statusesByRepAndPeriod.get(`${currentUser.id}::${slot}`) || [];
        if (list.some((st) => st === 'draft' || st === 'change_requested')) {
          changed += await submitForecastWeek(monthKey, slot, currentUser.id);
        }
      }
      setSavedFlash(changed > 0 ? `تم إرسال ${changed} توقع للمشرف ✅` : 'مفيش توقعات جاهزة للإرسال');
    } finally {
      setIsSendingAll(false);
      setTimeout(() => setSavedFlash(''), 3000);
    }
  };

  const handleApproveWeek = async (repId: string, weekIndex: number) => {
    const key = `${repId}::${weekIndex}`;
    if (approvingSlot) return;
    setApprovingSlot(key);
    try {
      const customerIds = approvalScope.scopedForecasts
        .filter((forecast) =>
          forecast.repId === repId
          && forecast.weekIndex === weekIndex
          && forecast.status === 'submitted'
        )
        .map((forecast) => forecast.customerId);
      const changed = await approveForecastWeek(monthKey, weekIndex, repId, customerIds);
      const label = forecastSlotLabel(weekIndex, weeks);
      setSavedFlash(
        changed > 0 ? `تم اعتماد ${changed} توقع في ${label} وقفل الأرقام 🔒` : `لا توجد توقعات ${label} للاعتماد`
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : 'خطأ غير معروف';
      setSavedFlash(`تعذر اعتماد التوقع: ${message}`);
    } finally {
      setApprovingSlot(null);
      setTimeout(() => setSavedFlash(''), 5000);
    }
  };

  const handleApproveFilteredScope = async () => {
    if (isApprovingScope || approvingSlot || !canApprove || !progress.length) return;
    const slots = approvalSlot === 'ALL'
      ? [MONTH_FORECAST_INDEX, ...weeks.map((week) => week.index)]
      : [Number(approvalSlot)];
    const approvalGroups = new Map<string, { repId: string; weekIndex: number; customerIds: Set<string> }>();
    approvalScope.scopedForecasts.forEach((forecast) => {
      if (forecast.status !== 'submitted' || !slots.includes(forecast.weekIndex)) return;
      const key = `${forecast.repId}::${forecast.weekIndex}`;
      const group = approvalGroups.get(key) || {
        repId: forecast.repId,
        weekIndex: forecast.weekIndex,
        customerIds: new Set<string>(),
      };
      group.customerIds.add(forecast.customerId);
      approvalGroups.set(key, group);
    });
    const approvals = Array.from(approvalGroups.values()).map((group) => ({
      repId: group.repId,
      weekIndex: group.weekIndex,
      customerIds: Array.from(group.customerIds),
    }));
    if (!approvals.length) {
      setSavedFlash('لا توجد توقعات مُرسلة للمشرف في النطاق والفترة المحددين');
      setTimeout(() => setSavedFlash(''), 4000);
      return;
    }

    setIsApprovingScope(true);
    try {
      const approvedRows = await approveForecastBatch(
        monthKey,
        approvals
      );
      setSavedFlash(
        approvedRows > 0
          ? `تم اعتماد ${approvedRows} توقع في النطاق المحدد ✅`
          : 'لم يتم اعتماد أي توقع — راجع الصلاحيات وحالة التوقعات'
      );
      setTimeout(() => setSavedFlash(''), 5000);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'خطأ غير معروف';
      setSavedFlash(`تعذر إكمال اعتماد النطاق: ${message}`);
      setTimeout(() => setSavedFlash(''), 6000);
    } finally {
      setIsApprovingScope(false);
    }
  };

  /**
   * اعتماد الكل بنقرة واحدة — للمشرف ومدير الفرع والأدمن:
   * يعتمد كافة توقعات المناديب المسجلة (المُرسلة) بضغطة واحدة مباشرة بدون تعقيد
   */
  const handleApproveAllPending = async () => {
    if (isApprovingScope || approvingSlot || !canApprove) return;
    const approvalGroups = new Map<string, { repId: string; weekIndex: number; customerIds: Set<string> }>();
    visibleForecasts.forEach((forecast) => {
      if (forecast.status !== 'submitted') return;
      const key = `${forecast.repId}::${forecast.weekIndex}`;
      const group = approvalGroups.get(key) || {
        repId: forecast.repId,
        weekIndex: forecast.weekIndex,
        customerIds: new Set<string>(),
      };
      group.customerIds.add(forecast.customerId);
      approvalGroups.set(key, group);
    });
    const approvals = Array.from(approvalGroups.values()).map((group) => ({
      repId: group.repId,
      weekIndex: group.weekIndex,
      customerIds: Array.from(group.customerIds),
    }));
    if (!approvals.length) {
      setSavedFlash('لا توجد توقعات بانتظار الاعتماد حالياً — كافة توقعات المناديب معتمدة بالكامل ✅');
      setTimeout(() => setSavedFlash(''), 4000);
      return;
    }

    setIsApprovingScope(true);
    try {
      const approvedRows = await approveForecastBatch(monthKey, approvals);
      setSavedFlash(
        approvedRows > 0
          ? `تم اعتماد الكل بنجاح (${approvedRows} توقع في انتظار اعتماد المشرف) بضغطة واحدة! ✅🔒`
          : 'لم يتم اعتماد أي توقع — راجع الصلاحيات'
      );
      setTimeout(() => setSavedFlash(''), 5000);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'خطأ غير معروف';
      setSavedFlash(`تعذر إكمال اعتماد الكل: ${message}`);
      setTimeout(() => setSavedFlash(''), 6000);
    } finally {
      setIsApprovingScope(false);
    }
  };

  const handleRequestChange = async () => {
    if (!changeNoteTarget || !changeNote.trim()) return;
    const { repId, weekIndex } = changeNoteTarget;
    await requestForecastChange(monthKey, weekIndex, repId, changeNote.trim());
    setChangeNoteTarget(null);
    setChangeNote('');
    const label = forecastSlotLabel(weekIndex, weeks);
    setSavedFlash(`تم رجوع ${label} للمندوب للتعديل ✅`);
    setTimeout(() => setSavedFlash(''), 3000);
  };

  const openCommentModal = (c: Customer) => {
    setCommentTarget(c);
    const existing = commentByCode.get(c.code || '');
    setCommentKind(existing?.kind || asCommentKind('confirmed'));
    setCommentBody(existing?.body || '');
  };

  /**
   * O(1) customer lookup map for paste matching. Rebuilt only when the
   * relevant filters change — the old code rebuilt this 5000-row map from
   * scratch on every keystroke, which made pasting 5000 rows take minutes.
   */
  const customersByCode = useMemo(() => {
    const pasteScopeCustomers = scopedCustomers.filter((customer) => {
      const repId = customer.repId || '';
      const repName = customer.salesRepName || customer.repName || '';
      if (branchFilter !== 'ALL' && !isArabicNameMatch(customer.branchName, branchFilter)) return false;
      if (supervisorFilter !== 'ALL' && !isArabicNameMatch(supervisorForCustomer(customer), supervisorFilter)) return false;
      if (repFilter !== 'ALL' && repId !== repFilter && !isArabicNameMatch(repName, repFilter)) return false;
      return true;
    });
    const map = new Map<string, Customer[]>();
    pasteScopeCustomers.forEach((customer) => {
      const code = String(customer.code || '').trim().toUpperCase();
      if (!code) return;
      const matches = map.get(code) || [];
      if (!matches.some((match) => match.id === customer.id)) matches.push(customer);
      map.set(code, matches);
    });
    return map;
  }, [scopedCustomers, branchFilter, supervisorFilter, repFilter, supervisorForCustomer]);

  const parseMonthlyPaste = (text: string) => {
  const rows: Array<{ code: string; amount: number; amountValid: boolean; customer: Customer | null; matchIssue?: string }> = [];
  const resolveCustomer = (rawCode: string) => {
    const code = rawCode.trim().toUpperCase();
    const matches = customersByCode.get(code) || [];
    if (matches.length === 1) return { customer: matches[0], matchIssue: undefined };
    return {
      customer: null,
      matchIssue: matches.length > 1 ? 'الكود مكرر في النطاق — حدّد الفرع أو المندوب' : 'كود غير موجود في النطاق',
    };
  };

  for (const rawLine of text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)) {
  // Excel/WhatsApp may remove tabs and line breaks, leaving values like
  // CUST000129200,000CUST003754300,000. Recover each CUST code and the
  // amount up to the next code before applying the regular two-column parser.
  const codeMatches = [...rawLine.matchAll(/CUST\d+/gi)];
  if (codeMatches.length > 0) {
  codeMatches.forEach((match, index) => {
  const code = match[0].toUpperCase();
  const amountText = rawLine.slice(match.index! + match[0].length, codeMatches[index + 1]?.index ?? rawLine.length);
  // parseCleanNumber handles Arabic-Indic digits (٠١٢...) and comma/decimal
  // separators — the old /[^0-9.-]/g regex silently dropped Arabic digits,
  // turning "٢٠٠٠٠٠" into 0.
  rows.push({ code, ...parseAmount(amountText), ...resolveCustomer(code) });
  });
  continue;
  }

  const tabParts = rawLine.split('\t');
  const semicolonParts = rawLine.split(';');
  const commaIndex = rawLine.indexOf(',');
  const code = tabParts.length > 1
    ? tabParts[0].trim()
    : semicolonParts.length > 1
      ? semicolonParts[0].trim()
      : commaIndex >= 0
        ? rawLine.slice(0, commaIndex).trim()
        : rawLine.trim();
  const amountText = tabParts.length > 1
    ? tabParts.slice(1).join(' ')
    : semicolonParts.length > 1
      ? semicolonParts.slice(1).join(' ')
      : commaIndex >= 0
        ? rawLine.slice(commaIndex + 1)
        : '';
  rows.push({ code, ...parseAmount(amountText), ...resolveCustomer(code) });
  }

  const codeCounts = new Map<string, number>();
  rows.forEach((row) => codeCounts.set(row.code.toUpperCase(), (codeCounts.get(row.code.toUpperCase()) || 0) + 1));
  return rows
    .filter((row) => row.code)
    .map((row) => codeCounts.get(row.code.toUpperCase())! > 1
      ? { ...row, customer: null, matchIssue: 'الكود مكرر في البيانات الملصقة — راجع الصفوف قبل الحفظ' }
      : row);
  };

  const handlePasteMonthlyPreview = (text: string) => {
    setPasteMonthlyText(text);
    setPasteMonthlyPreview(parseMonthlyPaste(text));
  };

  const handleSavePastedMonthly = async () => {
    if (isSavingPastedMonthly) return;

    const rows = pasteMonthlyPreview.filter((row) => row.customer && row.amountValid);
    if (!rows.length) return;
    if (pasteFrequency === 'weekly' && !selectedPasteWeek) {
      setSavedFlash('لا توجد فترات أسبوعية لهذا الشهر — اختَر التوقع الشهري أو قسّم الشهر لفترات أولاً');
      setTimeout(() => setSavedFlash(''), 4000);
      return;
    }

    let savedCount = 0;
    setIsSavingPastedMonthly(true);
    setPasteSaveProgress({ total: rows.length });
    try {
      const batch: CollectionForecastRecord[] = [];
      const draftKeys: string[] = [];
      for (const row of rows) {
        const customer = row.customer!;
        const base = pasteFrequency === 'weekly'
          ? recordFor(customer, selectedPasteWeek)
          : monthRecordFor(customer);
        if (isLockedForEditing(base, currentUser) || !canWriteOwnForecast(currentUser, base, users)) continue;
        const nextStatus = canApprove ? 'approved' : 'submitted';
        batch.push({
          ...base,
          collectionForecast: row.amount,
          status: nextStatus,
          approvedBy: canApprove ? (currentUser?.name || 'مشرف المناديب') : base.approvedBy,
          approvedAt: canApprove ? new Date().toISOString() : base.approvedAt,
          changeRequestNote: undefined,
        });
        draftKeys.push(`${customer.id}::${pasteFrequency === 'weekly' ? selectedPasteWeek : MONTH_FORECAST_INDEX}`);
      }

      if (batch.length) {
        await saveForecastBatch(batch);
        savedCount = batch.length;
        setDraft((previous) => {
          const next = { ...previous };
          draftKeys.forEach((key) => delete next[key]);
          return next;
        });
      }

      if (savedCount === rows.length) {
        setShowPasteMonthly(false);
        setPasteMonthlyText('');
        setPasteMonthlyPreview([]);
        setSavedFlash(`تم حفظ ${savedCount} توقع ${pasteFrequency === 'weekly' ? 'أسبوعي' : 'شهري'} للشهر الحالي`);
      } else {
        setSavedFlash(`تم حفظ ${savedCount} من ${rows.length} — تعذّر تعديل الباقي بسبب الصلاحيات أو اعتماد التوقع`);
      }
      setTimeout(() => setSavedFlash(''), 5000);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'خطأ غير معروف';
      setSavedFlash(`تعذر إكمال الحفظ بعد ${savedCount} من ${rows.length}: ${message}`);
      setTimeout(() => setSavedFlash(''), 6000);
    } finally {
      setIsSavingPastedMonthly(false);
      setPasteSaveProgress(null);
    }
  };

  const handleSaveComment = async () => {
    if (!commentTarget) return;
    const pickedDef = statusDefOf({ kind: commentKind });
    const bodyText = commentBody.trim() || (pickedDef ? `${pickedDef.label}${pickedDef.sub ? ' — ' + pickedDef.sub : ''}` : '');
    if (!bodyText) return;
    await saveCustomerComment({
      id: commentId(commentTarget.code || commentTarget.id),
      customerId: commentTarget.id,
      customerCode: commentTarget.code || '',
      customerName: commentTarget.name || '',
      branchName: commentTarget.branchName || '',
      repName: commentTarget.salesRepName || commentTarget.repName || '',
      kind: commentKind,
      body: bodyText,
      authorName: currentUser?.name || '',
      createdAt: new Date().toISOString(),
    });
    setCommentTarget(null);
    setCommentBody('');
    setSavedFlash('تم حفظ حالة العميل ✅');
    setTimeout(() => setSavedFlash(''), 3000);
  };

  if (!currentUser) return null;

  // المقترح بيتحسب من المدة الفعلية اللي الأدمن كتبها في المودال: كتل 7 أيام،
  // مقصوصة بين الحد الأدنى والأعلى. مش رقم ثابت 4/5.
  const spanLength = spanDays(planDraft?.monthStart || '', planDraft?.monthEnd || '');
  const suggestedCount = suggestedWeekCountForSpan(spanLength);

  return (
    <div className="tg-dash space-y-4" dir="rtl">
      {/* ========================================================================= */}
      {/* 1. Header with Month Navigator & Actions                                  */}
      {/* ========================================================================= */}
      <section className="ds-pagehead">
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
          <div>
            <div className="text-[11px] font-bold text-[#a9c8e4] mb-1 tracking-wider uppercase">
              التحصيل <span className="mx-1 text-[#7fc0ff]">›</span> توقعات التحصيل
            </div>
            <div className="flex items-center gap-2">
              <div className="w-10 h-10 rounded-xl bg-white/10 text-white flex items-center justify-center shrink-0 shadow-xs border border-white/20">
                <Sparkles className="w-5 h-5" />
              </div>
              <div>
                <h1 className="text-xl sm:text-2xl font-black text-white flex items-center gap-2 flex-wrap">
                  <span>جدول التوقع الأسبوعي والشهري</span>
                  <span className="text-[#a9c8e4] font-mono text-sm sm:text-base">({formatMonthLabel(monthKey)})</span>
                </h1>
                <p className="hidden sm:block text-xs text-[#c3d9ec] mt-0.5 max-w-2xl leading-relaxed">
                  من جدول العملاء: الاسم والكود والمديونية وإجمالي المستحقات، مع التوقع الأسبوعي والتقسيم الشهري المستقل للأدمن.
                </p>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap shrink-0">
            <div className="flex items-center gap-2 rounded-xl border border-white/20 bg-white/10 px-3 py-2" aria-label="شهر التوقع الحالي">
              <CalendarDays className="h-4 w-4 text-[#c3d9ec]" />
              <span className="text-xs font-black text-white">{formatMonthLabel(monthKey)}</span>
              <span className="rounded-lg bg-emerald-500/20 border border-emerald-300/30 px-2 py-0.5 text-[10px] font-black text-emerald-100">الشهر الحالي</span>
            </div>

            {isAdmin && (
              <button
                type="button"
                onClick={togglePlanClosed}
                title={plan.isClosed ? 'فتح الشهر من جديد للكل' : 'قفل الشهر ومنع التعديل على كل الأدوار'}
                className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-white text-xs font-black border border-white/20 transition cursor-pointer ${
                  plan.isClosed ? 'bg-emerald-600 hover:bg-emerald-700' : 'bg-white/10 hover:bg-white/20'
                }`}
              >
                {plan.isClosed ? <LockOpen className="w-4 h-4" /> : <Lock className="w-4 h-4" />}
                <span>{plan.isClosed ? 'الشهر مقفول' : 'قفل الشهر'}</span>
              </button>
            )}

            {isAdmin && (
              <button
                type="button"
                onClick={openPlanEditor}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white/10 hover:bg-white/20 border border-white/20 text-white text-xs font-black transition cursor-pointer"
                title="تحديد بداية ونهاية الشهر ونهاية كل أسبوع (الأدمن والمطوّر فقط)"
              >
                <CalendarDays className="w-4 h-4" />
                <span>تقسيم الفترات</span>
              </button>
            )}

            {/* نسخ ومطابقة التوقعات — الإدارة والمطور فقط */}
            {isAdmin && (
              <button
                type="button"
                onClick={() => {
                  setPasteWeekIndex(String(suggestedPasteWeek || ''));
                  setShowPasteMonthly(true);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-300/30 text-amber-50 text-xs font-black transition cursor-pointer"
                title="لصق ومطابقة أكواد العملاء لتوقع الشهر الحالي أو إحدى فتراته الأسبوعية"
              >
                <ClipboardPaste className="w-4 h-4" />
                <span>نسخ ومطابقة التوقعات</span>
              </button>
            )}


            {/* One-Click Approve All Button for Supervisor / Admin */}
            {canApprove && (
              <button
                type="button"
                onClick={handleApproveAllPending}
                disabled={isApprovingScope || !!approvingSlot || planLocked || totalPendingApprovalCount === 0}
                className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white font-black text-xs shadow-sm transition cursor-pointer active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed"
                title="اعتماد كافة توقعات المناديب لهذا الشهر بنقرة واحدة مباشرة دون خطوات إضافية"
              >
                {isApprovingScope ? <LoaderCircle className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                <span>{isApprovingScope ? 'جاري الاعتماد...' : `اعتماد الكل (${totalPendingApprovalCount})`}</span>
              </button>
            )}
          </div>
        </div>

        {/* No-division banner — الشهر على التوقع الشهري المستقل لوحده */}
        {weeksCount === 0 && (
          <div className="flex items-start gap-2 px-3.5 py-2.5 rounded-2xl bg-white/10 border border-white/15 text-[11.5px] font-bold text-slate-200">
            <Info className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
            <span className="leading-relaxed">
              الشهر ده مش متقسم لفترات — الجدول بيعرض التوقع الشهري المستقل بس. لو عايز
              فترات، افتح «تقسيم الفترات» واختار أي عدد من 1 لغاية {MAX_WEEKS_PER_MONTH} (أو
              سيبه على 0).
            </span>
          </div>
        )}

        {/* Weeks Range Visual Strip */}
        {weeksCount > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          {weeks.map((w) => {
            const isCurrent = currentWeek === w.index;
            return (
              <span
                key={w.index}
                className={`px-2.5 py-1 rounded-xl text-[11px] font-black border transition ${
                  isCurrent
                    ? 'bg-[var(--app-ok)] text-slate-950 border-[var(--app-ok-line)] shadow-xs'
                    : 'bg-slate-800/80 text-slate-300 border-slate-700'
                }`}
              >
                {weekLabel(w)}: {formatWeekRange(w)}
                {isCurrent && <span className="mr-1 text-slate-950">● الفترة الحالية</span>}
              </span>
            );
          })}
        </div>
        )}
      </section>

      {/* Notification Toast (توحيد مع tg-toast) */}
      {savedFlash && (
        <div className="tg-toast">
          <div className="tg-toast-item tg-toast--ok">
            <CheckCircle2 className="w-4 h-4 flex-shrink-0" />
            <span>{savedFlash}</span>
          </div>
        </div>
      )}

      {/* شهر مقفول — العرض بيفضل موجود والكتابة مقفولة */}
      {plan.isClosed && (
        <div className="flex items-start gap-2.5 px-3.5 py-3 rounded-2xl bg-slate-900 text-slate-100 border border-slate-700 text-xs font-bold shadow-sm">
          <Lock className="w-4 h-4 text-[#d97706] shrink-0 mt-0.5" />
          <div className="space-y-1">
            <span className="font-black">
              شهر {formatMonthLabel(monthKey)} مقفول {isAdmin ? '' : '— التعديل متوقف'}
            </span>
            <p className="text-[10.5px] text-slate-300 leading-relaxed">
              {isAdmin
                ? 'أنت أدمن، فتقدر تعدّل عادي وتفتح الشهر من جديد من زرار «الشهر مقفول» فوق.'
                : 'الأرقام اتقفلت بعد اعتماد المشرف. لو محتاج تعديل، كلّم المشرف أو الأدمن يفتح الشهر.'}
            </p>
          </div>
        </div>
      )}

      {/* سطور معلّقة: أ��قام كتبت في أسبوع بقى خارج التقسيم الحالي */}
      {orphanForecasts.length > 0 && (
        <div className="flex items-start gap-2.5 px-3.5 py-3 rounded-2xl bg-[var(--app-warn-tint)] text-[var(--app-warn-text)] border border-[var(--app-warn-line)] text-xs font-bold shadow-sm">
          <AlertTriangle className="w-4 h-4 text-[var(--app-warn-text)] shrink-0 mt-0.5" />
          <div className="space-y-1">
            <span className="font-black">
              في {orphanForecasts.length} سطر توقّع ({formatCurrency(orphanTotal)}) لفترة مش داخل في تقسيم الشهر الحالي
            </span>
            <p className="text-[10.5px] text-[var(--app-warn-text)] leading-relaxed">
              غالباً ده لأن التقسيم اتصغّر أو اتشال بعد ما الأرقام كتبت. السطور دي مش متحسبة في
              أي رقم بالصفحة عشان متظهرش أرقام مش موجودة للعين. لو عايز ترجّعها، افتح «تقسيم
              الفترات» ووسّع الشهر تاني.
            </p>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* 2. Executive KPI Cards Summary (كروت ملونة، أرقام كبيرة)                   */}
      {/* ========================================================================= */}
      <section className="tg-grid-4">
        {/* متوقع للتحصيل — أخضر (مبيعات) */}
        <button type="button" className="tg-kpi-big tg-kpi-big--sales group cursor-pointer">
          <div className="tg-kpi-big__top">
            <span className="tg-kpi-big__icon tg-card--sales"><CalendarCheck className="w-5 h-5" /></span>
          </div>
          <span className="tg-kpi-big__value">{formatCurrency(kpiTotals.plannedTotal)}</span>
          <span className="tg-kpi-big__label">إجمالي المتوقع للتحصيل</span>
          <span className="tg-kpi-big__hint">
            {viewMode === 'weekly' && weekFilter !== 'ALL' ? `الأسبوع ${formatCurrency(kpiTotals.selectedWeekTotal)} · ` : ''}
            مؤكد {formatCurrency(kpiTotals.confirmedTotal)} · محتمل {formatCurrency(kpiTotals.probableTotal)}
          </span>
        </button>

        {/* المستحقات — برتقالي (فواتير) */}
        <button type="button" className="tg-kpi-big tg-kpi-big--invoices group cursor-pointer">
          <div className="tg-kpi-big__top">
            <span className="tg-kpi-big__icon tg-card--invoices"><Wallet className="w-5 h-5" /></span>
          </div>
          <span className="tg-kpi-big__value">{formatCurrency(kpiTotals.dueTotal)}</span>
          <span className="tg-kpi-big__label">إجمالي المستحقات في النطاق</span>
          <span className="tg-kpi-big__hint">لعملاء الفلاتر الحالية</span>
        </button>

        {/* الهدف المطلوب — بنفسجي (زيارات) */}
        <button type="button" className="tg-kpi-big tg-kpi-big--visits group cursor-pointer">
          <div className="tg-kpi-big__top">
            <span className="tg-kpi-big__icon tg-card--visits"><Target className="w-5 h-5" /></span>
          </div>
          <span className="tg-kpi-big__value">{formatCurrency(kpiTotals.targetCollection)}</span>
          <span className="tg-kpi-big__label">هدف التحصيل المطلوب</span>
          <span className="tg-kpi-big__hint">نسبة التغطية: {kpiTotals.coverage}%</span>
        </button>

        {/* المحقق الفعلي — أزرق (عملاء) */}
        <button type="button" className="tg-kpi-big tg-kpi-big--customers group cursor-pointer">
          <div className="tg-kpi-big__top">
            <span className="tg-kpi-big__icon tg-card--customers"><CheckCircle2 className="w-5 h-5" /></span>
          </div>
          <span className="tg-kpi-big__value">{formatCurrency(kpiTotals.actualCollection)}</span>
          <span className="tg-kpi-big__label">المحقق الفعلي حتى الآن</span>
          <span className="tg-kpi-big__hint">فارق: {formatCurrency(kpiTotals.plannedTotal - kpiTotals.actualCollection)}</span>
        </button>

        {/* الفروع — أز� (عملاء) */}
        <button type="button" className="tg-kpi-big tg-kpi-big--customers group cursor-pointer">
          <div className="tg-kpi-big__top">
            <span className="tg-kpi-big__icon tg-card--customers"><MapPin className="w-5 h-5" /></span>
          </div>
          <span className="tg-kpi-big__value">{kpiTotals.branchCount.toLocaleString('ar-EG-u-nu-latn')}</span>
          <span className="tg-kpi-big__label">الفروع في النطاق</span>
          <span className="tg-kpi-big__hint">{branchFilter === 'ALL' ? 'الفروع المطابقة' : branchFilter}</span>
        </button>

        {/* المشرفون + المناديب — أخضر (مبيعات) */}
        <button type="button" className="tg-kpi-big tg-kpi-big--sales group cursor-pointer">
          <div className="tg-kpi-big__top">
            <span className="tg-kpi-big__icon tg-card--sales"><Users className="w-5 h-5" /></span>
          </div>
          <span className="tg-kpi-big__value">{kpiTotals.repCount.toLocaleString('ar-EG-u-nu-latn')}</span>
          <span className="tg-kpi-big__label">مناديب وعملاء النطاق</span>
          <span className="tg-kpi-big__hint">{filteredCustomers.length.toLocaleString('ar-EG-u-nu-latn')} عميل · {debtOnly ? 'مديونية فقط' : 'كل النطاق'}</span>
        </button>
      </section>

      {/* ========================================================================= */}
      {/* 3. Fast Instant Filter Bar (توحيد مع tg-input / tg-select)                  */}
      {/* ========================================================================= */}
      <section className="fb-board">
        <div className="fb-modebar">
          <div className="fb-seg" role="tablist" aria-label="طريقة العرض">
            <button type="button" className={viewMode === 'monthly' ? 'is-on' : ''} onClick={() => setViewMode('monthly')}>شهري</button>
            <button type="button" className={viewMode === 'weekly' ? 'is-on' : ''} onClick={switchToWeekly}>أسبوعي</button>
            <button type="button" className={viewMode === 'daily' ? 'is-on' : ''} onClick={() => setViewMode('daily')}>يومي</button>
          </div>
          {viewMode === 'weekly' && weeksCount > 0 && (
            <div className="fb-weeks">
              <button type="button" className={weekFilter === 'ALL' ? 'is-on' : ''} onClick={() => setWeekFilter('ALL')}>كل الأسابيع</button>
              {weeks.map((w) => (
                <button
                  key={w.index}
                  type="button"
                  className={weekFilter === String(w.index) ? 'is-on' : ''}
                  onClick={() => setWeekFilter(String(w.index))}
                  title={formatWeekRange(w)}
                >
                  {weekLabel(w)}
                  <small>{w.start.slice(5)}</small>
                </button>
              ))}
            </div>
          )}
          {viewMode === 'weekly' && weeksCount === 0 && (
            <span className="fb-note">الشهر ده من غير تقسيم أسابيع، فالتوقع شهري بس.</span>
          )}
        </div>

        <div className="fb-chips">
          <button type="button" className={`fb-chip fb-chip--all${statusFilter === 'ALL' ? ' is-on' : ''}`} onClick={() => setStatusFilter('ALL')}>
            <span>كل العملاء</span>
            <b>{baseFilteredCustomers.length.toLocaleString('en-US')}</b>
          </button>
          {FAMILY_ORDER.map((fam) => {
            const row = statusSummary.get(fam)!;
            const col = familyColor(fam);
            const amount = viewMode === 'weekly' && weekFilter !== 'ALL' ? row.week : row.month;
            return (
              <button
                key={fam}
                type="button"
                className={`fb-chip${statusFilter === fam ? ' is-on' : ''}`}
                style={{ background: `linear-gradient(135deg, ${col.colorDark}, ${col.color})` }}
                onClick={() => setStatusFilter(statusFilter === fam ? 'ALL' : fam)}
              >
                <span>{FAMILY_LABEL[fam]}</span>
                <b>{row.count.toLocaleString('en-US')}</b>
                <small>{formatCurrency(amount)}</small>
              </button>
            );
          })}
        </div>
        <p className="fb-rule">
          المتوقع بيشمل المؤكد والمحتمل وغير المصنّف. باقي الحالات بتتتابع بس ومش بتتحسب في الهدف.
          {kpiTotals.excludedTotal > 0 ? ` (مستبعد حالياً: ${formatCurrency(kpiTotals.excludedTotal)})` : ''}
        </p>
      </section>

      <section className="tg-card fb-filters p-4 sm:p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5 min-w-0">
            <div className="relative flex-1 min-w-[220px]">
              <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <DebouncedSearchInput
                type="text"
                value={search}
                onChange={setSearch}
                placeholder="بحث فوري باسم العميل أو الكود أو المندوب أو الفرع..."
                className="tg-input pr-10"
                delay={250}
              />
            </div>

            {canManageSectorGate && (
              <div className="inline-flex items-center rounded-xl border border-slate-200 bg-slate-50 p-1 gap-1">
                <button
                  type="button"
                  onClick={() => {
                    setActiveSectorFilter('home');
                    setBranchFilter('ALL');
                    setSupervisorFilter('ALL');
                    setRepFilter('ALL');
                  }}
                  className={`px-3 py-1.5 rounded-lg text-xs font-black transition cursor-pointer ${
                    activeSectorFilter === 'home'
                      ? 'bg-[#102b4e] text-white shadow-2xs'
                      : 'text-slate-600 hover:bg-white'
                  }`}
                >
                  🏠 منزلي
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setActiveSectorFilter('electrical');
                    setBranchFilter('ALL');
                    setSupervisorFilter('ALL');
                    setRepFilter('ALL');
                  }}
                  className={`px-3 py-1.5 rounded-lg text-xs font-black transition cursor-pointer ${
                    activeSectorFilter === 'electrical'
                      ? 'bg-amber-600 text-white shadow-2xs'
                      : 'text-slate-600 hover:bg-white'
                  }`}
                >
                  ⚡ كهرباء
                </button>
              </div>
            )}

            <select
              value={branchFilter}
              onChange={(e) => {
                setBranchFilter(e.target.value);
                setSupervisorFilter('ALL');
                setRepFilter('ALL');
              }}
              aria-label="تصفية حسب الفرع"
              className="tg-select"
            >
              <option value="ALL">كل الفروع ({branchOptions.length})</option>
              {branchOptions.map((branch) => <option key={branch} value={branch}>{branch}</option>)}
            </select>

            <select
              value={supervisorFilter}
              onChange={(e) => {
                setSupervisorFilter(e.target.value);
                setRepFilter('ALL');
              }}
              aria-label="تصفية حسب المشرف"
              className="tg-select"
            >
              <option value="ALL">كافة المشرفين ({supervisorOptions.length})</option>
              {supervisorOptions.map((name) => <option key={name} value={name}>{name}</option>)}
            </select>

            <select
              value={repFilter}
              onChange={(e) => setRepFilter(e.target.value)}
              aria-label="تصفية حسب المندوب"
              className="tg-select"
            >
              <option value="ALL">كافة المناديب ({repOptions.length})</option>
              {repOptions.map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>

            {weeksCount > 0 && (
            <select
              value={weekFilter}
              onChange={(e) => setWeekFilter(e.target.value)}
              className="tg-select"
            >
              <option value="ALL">كافة الفترات ({weeksCount})</option>
              {weeks.map((w) => (
                <option key={w.index} value={String(w.index)}>
                  {weekLabel(w)} ({formatWeekRange(w)})
                </option>
              ))}
            </select>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => setDebtOnly((v) => !v)}
              title="عرض العملاء الذين مديونيتهم أكبر من صفر، حتى لو كانت المستحقات غير مسجلة في الشيت"
              className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-black border transition cursor-pointer ${
                debtOnly
                  ? 'bg-[var(--app-risk)] text-white border-[var(--app-risk)]'
                  : 'bg-white text-slate-600 border-slate-300 hover:bg-slate-50'
              }`}
            >
              <Filter className="w-3.5 h-3.5" />
              <span>{debtOnly ? 'المديونية أكبر من صفر' : 'كل العملاء'}</span>
            </button>

            <div className="flex items-center gap-1.5 text-xs font-bold text-[var(--tg-muted)]">
              <span>عرض:</span>
              <select
                value={pageSize}
                onChange={(e) => setPageSize(Number(e.target.value))}
                className="tg-select"
                style={{ width: 84 }}
              >
                <option value={15}>15</option>
                <option value={25}>25</option>
                <option value={50}>50</option>
                <option value={100}>100</option>
              </select>
            </div>

            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="px-2 py-1.5 rounded-xl bg-[var(--app-card-secondary)] hover:bg-[#e2e8f0] text-slate-600 text-xs font-bold cursor-pointer border border-[var(--tg-line)]"
              >
                مسح البحث ✕
              </button>
            )}
          </div>
        </div>
      </section>

      {/* ========================================================================= */}
      {/* 3ب. عرض يومي: توزيع التوقع الشهري على أيام الشهر                          */}
      {/* ========================================================================= */}
      {viewMode === 'daily' && (() => {
        const parsed = /^(\d{4})-(\d{2})$/.exec(monthKey);
        const year = parsed ? Number(parsed[1]) : new Date().getFullYear();
        const monthNo = parsed ? Number(parsed[2]) : new Date().getMonth() + 1;
        const daysInMonth = new Date(year, monthNo, 0).getDate();
        const total = kpiTotals.plannedTotal || 0;
        const perDay = daysInMonth > 0 ? total / daysInMonth : 0;
        const todayIso = localIsoDate(new Date());
        const isCurrentMonth = todayIso.slice(0, 7) === monthKey;
        const rows = Array.from({ length: daysInMonth }, (_, i) => {
          const d = new Date(year, monthNo - 1, i + 1);
          const iso = localIsoDate(d);
          return {
            day: i + 1,
            iso,
            weekday: DAILY_WEEKDAYS_AR[d.getDay()],
            isToday: iso === todayIso,
            isPast: isCurrentMonth && iso < todayIso,
          };
        });
        return (
          <section className="fb-table bg-white rounded-[22px] border border-[var(--tg-line)] shadow-[var(--tg-shadow)] overflow-hidden">
            <div className="px-4 py-3 bg-[var(--tg-card-2)] border-b border-[var(--tg-line)] flex items-center justify-between flex-wrap gap-2">
              <div className="flex items-center gap-2">
                <CalendarCheck className="w-4 h-4 text-emerald-700" />
                <span className="text-xs font-black text-[var(--app-text)]">التوزيع اليومي للتوقع الشهري</span>
                <span className="text-[11px] font-bold text-[var(--tg-muted)]">{formatMonthLabel(monthKey)}</span>
              </div>
              <span className="text-[11px] font-bold text-[var(--tg-muted)]">
                التوقع الشهري ÷ {daysInMonth.toLocaleString('ar-EG-u-nu-latn')} يوم — توزيع متساوي على أيام الشهر
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 p-3">
              <div className="rounded-xl border border-[var(--tg-line)] bg-[var(--tg-card-2)] px-3 py-2">
                <span className="block text-[11px] font-bold text-[var(--tg-muted)]">إجمالي التوقع الشهري</span>
                <b className="block text-sm font-mono font-black text-[var(--app-text)]">{formatCurrency(total)}</b>
              </div>
              <div className="rounded-xl border border-[var(--tg-line)] bg-[var(--tg-card-2)] px-3 py-2">
                <span className="block text-[11px] font-bold text-[var(--tg-muted)]">عدد أيام الشهر</span>
                <b className="block text-sm font-mono font-black text-[var(--app-text)]">{daysInMonth.toLocaleString('ar-EG-u-nu-latn')}</b>
              </div>
              <div className="rounded-xl border border-[var(--tg-line)] bg-[var(--tg-card-2)] px-3 py-2">
                <span className="block text-[11px] font-bold text-[var(--tg-muted)]">المتوقع في اليوم</span>
                <b className="block text-sm font-mono font-black text-[var(--app-ok-text)]">{formatCurrency(perDay)}</b>
              </div>
              <div className="rounded-xl border border-[var(--tg-line)] bg-[var(--tg-card-2)] px-3 py-2">
                <span className="block text-[11px] font-bold text-[var(--tg-muted)]">المحقق حتى الآن</span>
                <b className="block text-sm font-mono font-black text-[var(--app-text)]">{formatCurrency(kpiTotals.actualCollection)}</b>
              </div>
            </div>

            <div className="overflow-x-auto max-h-[520px] overflow-y-auto">
              <table className="tg-table w-full text-right text-xs border-collapse">
                <thead className="bg-[var(--tg-card-2)] text-[var(--app-text)] font-black sticky top-0 z-10">
                  <tr>
                    <th className="p-2.5">اليوم</th>
                    <th className="p-2.5">التاريخ</th>
                    <th className="p-2.5">المتوقع في اليوم</th>
                    <th className="p-2.5">التراكمي حتى نهاية اليوم</th>
                    <th className="p-2.5">الحالة</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr
                      key={r.iso}
                      className={r.isToday ? 'bg-emerald-50 font-black' : r.isPast ? 'text-slate-400' : ''}
                    >
                      <td className="p-2.5 font-bold">{r.weekday}</td>
                      <td className="p-2.5 font-mono">{r.iso}</td>
                      <td className="p-2.5 font-mono font-black">{formatCurrency(perDay)}</td>
                      <td className="p-2.5 font-mono">{formatCurrency(perDay * r.day)}</td>
                      <td className="p-2.5">
                        {r.isToday ? (
                          <span className="rounded-full bg-emerald-600 px-2 py-0.5 text-[10px] font-black text-white">النهارده</span>
                        ) : isCurrentMonth ? (
                          <span className="text-[11px] font-bold">{r.isPast ? 'فائت' : 'قادم'}</span>
                        ) : (
                          <span className="text-[11px] font-bold">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot className="bg-[var(--tg-card-2)] font-black sticky bottom-0">
                  <tr>
                    <td className="p-2.5" colSpan={2}>الإجمالي</td>
                    <td className="p-2.5 font-mono">{formatCurrency(perDay * daysInMonth)}</td>
                    <td className="p-2.5 font-mono">{formatCurrency(perDay * daysInMonth)}</td>
                    <td className="p-2.5">{daysInMonth.toLocaleString('ar-EG-u-nu-latn')} يوم</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </section>
        );
      })()}

      {/* ========================================================================= */}
      {/* 4. Streamlined Customer Forecast Table (جدول العملاء والتوقع السريع)      */}
      {/* ========================================================================= */}
      {viewMode !== 'daily' && (
      <section className="fb-table bg-white rounded-[22px] border border-[var(--tg-line)] shadow-[var(--tg-shadow)] overflow-hidden">
        <div className="px-4 py-3 bg-[var(--tg-card-2)] border-b border-[var(--tg-line)] flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-2">
            <Users className="w-4 h-4 text-emerald-700" />
            <span className="text-xs font-black text-[var(--app-text)]">
              قائمة العملاء وبيانات المديونية والمستحقات والتوقع
            </span>
            <span className="text-[11px] font-bold text-[var(--tg-muted)] font-mono">
              ({sortedCustomers.length} عميل مطابق)
            </span>
          </div>
          <div className="text-[11px] text-[var(--tg-muted)] font-medium flex items-center gap-2">
            <span>💡 اضغط على اسم العميل أو زر (👁️) لفتح الملف الشامل والزيارات</span>
          </div>
        </div>

        <div className="fc-tablewrap hidden sm:block overflow-x-auto">
          <table className="tg-table w-full text-right text-xs border-collapse">
            <thead className="bg-[var(--tg-card-2)] text-[var(--app-text)] font-black sticky top-0 z-10">
              <tr>
                {/* مفيش عمود رقم عن قصد: الكود هو أول عمود وعنوانه فوق خانة
                    الكود على طول، فمفيش أي سبب يخلي الصف ينزلق تحت عنوان غلط. */}
                <th className="p-3">كود العميل</th>
                <th className="p-3 min-w-[200px]">اسم العميل</th>
                <th className="p-3">المندوب والفرع</th>
                <th className="p-3 text-[#ef4444]">المديونية</th>
                <th className="p-3 text-[#d97706]">إجمالي المستحقات</th>
                <th className="p-3 text-center whitespace-nowrap min-w-[110px]">
                  <div>عدد الزيارات</div>
                  <span className="text-[9.5px] font-normal text-slate-400 block">منفّذة / الإجمالي</span>
                </th>
                <th className="p-3 text-center whitespace-nowrap">آخر زيارة</th>
                {tableWeeks.map((w) => (
                  <th
                    key={w.index}
                    className="p-3 text-center whitespace-nowrap min-w-[105px] max-w-[160px]"
                    title={weekLabel(w)}
                  >
                    <div className="truncate">{weekLabel(w)}</div>
                    <span className="text-[9.5px] font-normal text-slate-400 block font-mono">
                      {w.start.slice(5)} إلى {w.end.slice(5)}
                    </span>
                  </th>
                ))}
                <th className="p-3 text-[#0d9488] text-center whitespace-nowrap min-w-[130px]">
                  <div className="flex items-center justify-center gap-1">
                    <CalendarCheck className="w-3.5 h-3.5" />
                    <span>توقع شهري مستقل</span>
                  </div>
                  <span className="text-[9.5px] font-normal text-slate-400 block font-mono">
                    رقم لوحده — مش مجموع الأسابيع
                  </span>
                </th>
                {viewMode === 'weekly' && <th className="p-3 text-[#0d9488] text-center">مجموع الأسابيع</th>}
                <th className="p-3 text-center">الحالة</th>
                <th className="p-3 text-center">الإجراءات</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--tg-line)]">
              {pageCustomers.map((c) => {
                const balance = resolveCustomerBalanceValue(c);
                const dues = resolveCustomerDuesValue(c);
                const weekSum = forecastTotalsByCustomer.get(c.id) || 0;
                const repName = c.salesRepName || c.repName || 'المندوب';
                const branchName = c.branchName || 'الفرع';
                const returnInfo = returnsByCode.get(c.code || '');
                const commentRecord = commentByCode.get(c.code || '');

const visitStats = visitStatsByCustomer.get(c.id);

                // Collection health: planned forecast vs total dues.
                // A low ratio means the rep is under-forecasting relative to
                // what is owed — flag it so the supervisor can chase a reason.
                const plannedForHealth = (() => {
                  const monthRec = monthForecastByCustomer.get(c.id);
                  const monthVal = monthRec ? Number(monthRec.collectionForecast) || 0 : 0;
                  return monthVal > 0 ? monthVal : (forecastTotalsByCustomer.get(c.id) || 0);
                })();

                return (
                  <tr key={c.id} className="group transition-colors">
                    {/* Customer Code */}
                    <td className="p-3 font-mono font-bold text-slate-700 whitespace-nowrap">
                      {c.code || '—'}
                    </td>

                    {/* Customer Name (Clickable to open dossier) */}
                    <td className="p-3 font-black text-slate-900">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <button
                          type="button"
                          onClick={() => setSelectedCustomerDetail(c)}
                          className="fb-name cursor-pointer text-right flex items-center gap-1"
                          title="عرض الملف الشامل والزيارات والنوتي"
                        >
                          <span>{c.name}</span>
                          <Eye className="w-3.5 h-3.5 text-slate-400 group-hover:text-[var(--app-ok-text)] transition" />
                        </button>
                        {returnInfo && (
                          <span className="text-[10px] bg-[var(--app-risk-tint)] text-[var(--app-risk-text)] px-1.5 py-0.2 rounded font-black border border-[var(--app-risk-line)]" title={`مرتجع بقيمة ${formatCurrency(returnInfo.amount)}`}>
                            مرتجع
                          </span>
                        )}
                        
                      </div>
                    </td>

                    {/* Rep & Branch */}
                    <td className="p-3 whitespace-nowrap">
                      <span className="font-bold text-slate-800 block">{repName}</span>
                      <span className="text-[10px] text-slate-400 block">{branchName}</span>
                    </td>

                    {/* Current Balance */}
                    <td className="p-3 font-mono font-black text-[var(--app-risk-text)] whitespace-nowrap">
                      {formatCurrency(balance || 0)}
                    </td>

                    {/* Total Dues */}
                    <td className="p-3 font-mono font-black text-[var(--app-warn-text)] whitespace-nowrap">
                      {formatCurrency(dues || 0)}
                    </td>

                    {/* عدد الزيارات — منفّذة من الإجمالي */}
                    <td className="p-3 text-center whitespace-nowrap">
                      {visitStats && visitStats.count > 0 ? (
                        <span
                          className={`px-2 py-0.5 rounded-lg font-black text-[11px] font-mono border inline-block ${
                            visitStats.completed > 0
                              ? 'bg-[var(--app-ok-tint)] text-[var(--app-ok-text)] border-[var(--app-ok-line)]'
                              : 'bg-slate-100 text-slate-600 border-slate-300'
                          }`}
                          title={`${visitStats.completed} زيارة منفّذة من إجمالي ${visitStats.count}`}
                        >
                          {visitStats.completed} / {visitStats.count}
                        </span>
                      ) : (
                        <span className="text-slate-300" title="لا توجد زيارات مسجلة">—</span>
                      )}
                    </td>

                    {/* آخر زيارة */}
                    <td className="p-3 text-center whitespace-nowrap">
                      {(() => {
                        const last = lastVisitFor(c);
                        if (!last) return <span className="text-slate-300">—</span>;
                        return (
                          <span className="font-mono text-[11px] font-bold text-slate-700 bg-slate-100 px-2 py-0.5 rounded-lg border border-slate-200">
                            {last}
                          </span>
                        );
                      })()}
                    </td>

                    {/* Week Input Cells */}
                    {tableWeeks.map((w) => {
                      const recKey = `${c.id}::${w.index}`;
                      const rec = forecastByCustomerAndWeek.get(recKey);
                      const baseRec = recordFor(c, w.index);
                      const editable = canWriteOwnForecast(currentUser, baseRec, users) && !planLocked;
                      const locked = isLockedForEditing(baseRec, currentUser);
                      const currentVal = draft[recKey] !== undefined ? draft[recKey] : (rec ? String(rec.collectionForecast ?? '') : '');

                      return (
                        <td key={w.index} className="p-2 text-center whitespace-nowrap">
                          <div className="inline-flex flex-col items-center gap-0.5">
                            <div className="inline-flex items-center gap-1">
                              <input
                                type="number"
                                min={0}
                                step="0.01"
                                inputMode="decimal"
                                disabled={!editable || locked}
                                value={currentVal}
                                placeholder="0"
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setDraft((prev) => ({ ...prev, [recKey]: val }));
                                }}
                                onBlur={(e) => {
                                  commitCell(c, w.index, e.target.value);
                                }}
                                title={locked ? 'معتمد ومثبت من المشرف' : `تسجيل متوقع أسبوع ${w.index}`}
                                className={`w-24 px-2 py-1 rounded-xl text-center font-mono font-black text-xs border transition ${
                                  locked
                                    ? 'bg-slate-100 text-slate-500 border-slate-200 cursor-not-allowed'
                                    : Number(currentVal) > 0
                                    ? 'bg-[var(--app-ok-tint)] text-[var(--app-ok-text)] border-[var(--app-ok)]'
                                    : 'bg-white text-slate-800 border-slate-300 focus:border-[var(--app-ok)] focus:outline-none'
                                }`}
                              />
                              <span className="text-[9px] font-black text-slate-500">ج.م</span>
                            </div>
                            {Number(currentVal) > 0 && (
                              <span className="block text-[9.5px] font-mono font-black text-[var(--app-ok-text)]">
                                {formatCurrency(Number(currentVal))}
                              </span>
                            )}
                            <AchievedMark
                              expected={Number(currentVal) || 0}
                              collected={(collectedByCustomer.get(c.id) || collectedByCustomer.get(c.code || ''))?.weeks.get(w.index) || 0}
                            />
                          </div>
                        </td>
                      );
                    })}

                    {/* التوقع الشهري المستقل — رقم بيكتبه المندوب لوحده */}
                    {(() => {
                      const recKey = `${c.id}::${MONTH_FORECAST_INDEX}`;
                      const rec = monthForecastByCustomer.get(c.id);
                      const baseRec = monthRecordFor(c);
                      const editable = canWriteOwnForecast(currentUser, baseRec, users) && !planLocked;
                      const locked = isLockedForEditing(baseRec, currentUser);
                      const currentVal =
                        draft[recKey] !== undefined ? draft[recKey] : (rec ? String(rec.collectionForecast ?? '') : '');
                      // لو مفيش سطر شهري محفوظ، بنورّيه مجموع الأسابيع بس بلون
                      // مختلف — كده المستخدم يفهم إن ده مش رقم مستقل بعد.
                      const isDerived = !rec && weekSum > 0;

                      return (
                        <td className="p-2 text-center whitespace-nowrap bg-[var(--app-ok-tint)]">
                          <div className="inline-flex flex-col items-center gap-0.5">
                            <div className="inline-flex items-center gap-1">
                              <input
                                type="number"
                                min={0}
                                step="0.01"
                                inputMode="decimal"
                                disabled={!editable || locked}
                                value={currentVal}
                                placeholder={weekSum > 0 ? String(weekSum) : '0'}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setDraft((prev) => ({ ...prev, [recKey]: val }));
                                }}
                                onBlur={(e) => {
                                  commitMonthCell(c, e.target.value);
                                }}
                                title={locked ? 'معتمد ومثبت من المشرف' : 'التوقع الشهري — رقم مستقل عن الأسابيع'}
                                className={`w-28 px-2 py-1 rounded-xl text-center font-mono font-black text-xs border transition ${
                                  locked
                                    ? 'bg-slate-100 text-slate-500 border-slate-200 cursor-not-allowed'
                                    : isDerived
                                    ? 'bg-[var(--app-ok-tint)] text-[var(--app-ok-text)] border-[var(--app-ok-line)] border-dashed'
                                    : 'bg-[var(--app-ok-tint)] text-[var(--app-ok-text)] border-[var(--app-ok)] focus:outline-none'
                                }`}
                              />
                              <span className="text-[9px] font-black text-[var(--app-ok-text)]">ج.م</span>
                            </div>
                            {Number(currentVal) > 0 ? (
                              <span className="block text-[9.5px] font-mono font-black text-[var(--app-ok-text)]">
                                {formatCurrency(Number(currentVal))}
                              </span>
                            ) : isDerived ? (
                              <span className="block text-[9px] font-bold text-[var(--app-ok-text)] mt-0.5" title="لسه مجموع الأسابيع — اكتب رقمك المستقل">
                                محسوب: {formatCurrency(weekSum)}
                              </span>
                            ) : null}
                            <AchievedMark
                              expected={Number(currentVal) || 0}
                              collected={(collectedByCustomer.get(c.id) || collectedByCustomer.get(c.code || ''))?.month || 0}
                            />
                          </div>
                        </td>
                      );
                    })()}

                    {/* مجموع الأسابيع — مقارنة صريحة بالرقم الشهري المكتوب */}
                    {viewMode === 'weekly' && (
                      <td className="p-3 text-center font-mono font-black text-[var(--app-ok-text)] whitespace-nowrap bg-[var(--app-ok-tint)]">
                        {weekSum > 0 ? formatCurrency(weekSum) : '—'}
                      </td>
                    )}

                    {/* حالة العميل (مؤكد / محتمل / متعثر / ...) */}
                    <td className="p-3 text-center whitespace-nowrap">
                      {(() => {
                        const sd = statusDefOf(commentRecord);
                        const retFlag = returnFlagByCustomer.get(c.id) || returnFlagByCustomer.get(c.code || '');
                        return (
                          <>
                          <button
                            type="button"
                            onClick={() => openCommentModal(c)}
                            className={`fb-tag${sd ? '' : ' fb-tag--empty'}`}
                            style={sd ? { background: statusGradient(sd) } : undefined}
                            title={commentRecord?.body || 'تحديد حالة العميل'}
                          >
                            <span>{sd ? sd.label : '+ حالة'}</span>
                            {sd?.sub && <small>{sd.sub}</small>}
                          </button>
                          {retFlag === 'pending' && (
                            <span className="fb-ret fb-ret--pending">لديه مرتجع، يرجى رفع أمر المرتجع للمتابعة حتى يتم الانتهاء</span>
                          )}
                          {retFlag === 'executed' && (
                            <span className="fb-ret fb-ret--done">
                              تم تنفيذ مرتجع للعميل{dues > 0 ? '، والمبلغ قابل للتحصيل' : ''}
                            </span>
                          )}
                          </>
                        );
                      })()}
                    </td>

                    {/* Actions */}
                    <td className="p-3 text-center whitespace-nowrap">
                      <div className="flex items-center justify-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setSelectedCustomerDetail(c)}
                          className="fb-act flex items-center gap-1 cursor-pointer"
                          title="عرض كافة تفاصيل العميل"
                        >
                          <Eye className="w-3.5 h-3.5 text-slate-600" />
                          <span>التفاصيل</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => openCommentModal(c)}
                          className={`p-1.5 rounded-lg border transition cursor-pointer ${
                            commentRecord
                              ? `${COMMENT_KIND_COLORS[commentRecord.kind] || 'bg-slate-100 text-slate-700 border-slate-300'} font-bold`
                              : 'bg-white hover:bg-slate-100 text-slate-500 border-slate-300'
                          }`}
                          title={commentRecord?.body || 'تسجيل ملاحظة على العميل'}
                        >
                          <MessageSquare className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}

              {pageCustomers.length === 0 && (
                <tr>
                  <td colSpan={11 + tableWeeks.length} className="p-8 text-center">
                    <div className="space-y-2">
                      <p className="text-slate-400 font-bold text-xs">لا يوجد عملاء مطابقين للبحث والفلاتر المحددة حالياً.</p>
                      {/* الرسالة بتقول السبب الحقيقي للمشكلة بدل ما تسيب الم��تخدم يفكر
                          إن مفيش عملاء أصلاً — فلتر المستحقات والفلتر التصنيفي هم
                          أكثر سببين يخفيوا الشبكة. */}
                      {scopedCustomers.length > 0 && debtOnly && (
                        <p className="text-slate-500 font-bold text-[11px]">
                          في {scopedCustomers.length} عميل في نطاقك، بس مفيش ولا واحد مديونيته أكبر من صفر.
                        </p>
                      )}
                      {(debtOnly || branchFilter !== 'ALL' || supervisorFilter !== 'ALL' || repFilter !== 'ALL' || deferredSearch.trim()) && (
                        <button
                          type="button"
                          onClick={() => {
                            setDebtOnly(false);
                            setBranchFilter('ALL');
                            setSupervisorFilter('ALL');
                            setRepFilter('ALL');
                            setSearch('');
                          }}
                          className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-white text-[11px] font-black cursor-pointer"
                        >
                          إعادة ضبط الفلاتر وعرض كل العملاء
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* ===== موبايل: كارت لكل عميل — كل الخانات ظاهرة من غير سحب يمين/شمال ===== */}
        <div className="fc-list sm:hidden">
          {pageCustomers.map((c) => {
            const balance = resolveCustomerBalanceValue(c);
            const dues = resolveCustomerDuesValue(c);
            const weekSum = forecastTotalsByCustomer.get(c.id) || 0;
            const repName = c.salesRepName || c.repName || 'المندوب';
            const branchName = c.branchName || 'الفرع';
            const returnInfo = returnsByCode.get(c.code || '');
            const commentRecord = commentByCode.get(c.code || '');
            const visitStats = visitStatsByCustomer.get(c.id);
            const last = lastVisitFor(c);
            const mRecKey = `${c.id}::${MONTH_FORECAST_INDEX}`;
            const mRec = monthForecastByCustomer.get(c.id);
            const mBase = monthRecordFor(c);
            const mEditable = canWriteOwnForecast(currentUser, mBase, users) && !planLocked;
            const mLocked = isLockedForEditing(mBase, currentUser);
            const mVal = draft[mRecKey] !== undefined ? draft[mRecKey] : (mRec ? String(mRec.collectionForecast ?? '') : '');
            return (
              <article key={c.id} className="fc-card">
                <header className="fc-card__top">
                  <button type="button" className="fc-card__name" onClick={() => setSelectedCustomerDetail(c)}>
                    <span>{c.name}</span>
                    <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={() => openCommentModal(c)}
                    className={`fc-card__note ${commentRecord ? 'is-on' : ''}`}
                    aria-label="ملاحظة على العميل"
                    title={commentRecord?.body || 'تسجيل ملاحظة على العميل'}
                  >
                    <MessageSquare className="w-4 h-4" />
                  </button>
                </header>
                <div className="fc-card__meta">
                  <span className="fc-card__code">{c.code || '—'}</span>
                  <span>{repName} · {branchName}</span>
                  {returnInfo && <span className="fc-tag fc-tag--ret">مرتجع</span>}
                </div>
                <div className="fc-card__nums">
                  <div className="fc-num fc-num--debt"><span>المديونية</span><b>{formatCurrency(balance || 0)}</b></div>
                  <div className="fc-num fc-num--dues"><span>المستحقات</span><b>{formatCurrency(dues || 0)}</b></div>
                </div>
                <div className="fc-card__visit">
                  <span>الزيارات: {visitStats && visitStats.count > 0 ? `${visitStats.completed} / ${visitStats.count}` : '—'}</span>
                  <span>آخر زيارة: {last || '—'}</span>
                </div>
                <div className="fc-card__inputs">
                  {(() => {
                    const focusIdx = currentWeek > 0 && shownWeeks.some((w) => w.index === currentWeek) ? currentWeek : shownWeeks[0]?.index;
                    const weekField = (w: (typeof shownWeeks)[number], primary: boolean) => {
                      const recKey = `${c.id}::${w.index}`;
                      const rec = forecastByCustomerAndWeek.get(recKey);
                      const baseRec = recordFor(c, w.index);
                      const editable = canWriteOwnForecast(currentUser, baseRec, users) && !planLocked;
                      const locked = isLockedForEditing(baseRec, currentUser);
                      const currentVal = draft[recKey] !== undefined ? draft[recKey] : (rec ? String(rec.collectionForecast ?? '') : '');
                      return (
                        <label key={w.index} className={`fc-field ${primary ? 'fc-field--primary' : ''} ${locked ? 'is-locked' : ''} ${Number(currentVal) > 0 ? 'is-filled' : ''}`}>
                          <span className="fc-field__l">{primary ? `توقع ${weekLabel(w)} (ج.م)` : weekLabel(w)} <small>{w.start.slice(5)} ← {w.end.slice(5)}</small></span>
                          <input
                            type="number"
                            min={0}
                            step="0.01"
                            inputMode="decimal"
                            disabled={!editable || locked}
                            value={currentVal}
                            placeholder={primary ? 'اكتب الرقم' : '0'}
                            onChange={(e) => { const val = e.target.value; setDraft((prev) => ({ ...prev, [recKey]: val })); }}
                            onBlur={(e) => { commitCell(c, w.index, e.target.value); }}
                            title={locked ? 'معتمد ومثبت من المشرف' : `متوقع ${weekLabel(w)}`}
                          />
                        </label>
                      );
                    };
                    const primaryWeek = shownWeeks.find((w) => w.index === focusIdx);
                    const otherWeeks = shownWeeks.filter((w) => w.index !== focusIdx);
                    return (
                      <>
                        {primaryWeek && weekField(primaryWeek, true)}
                        <label className={`fc-field fc-field--month ${mLocked ? 'is-locked' : ''} ${Number(mVal) > 0 ? 'is-filled' : ''}`}>
                          <span className="fc-field__l">التوقع الشهري <small>{weekSum > 0 ? `مجموع الأسابيع ${formatCurrency(weekSum)}` : 'رقم مستقل'}</small></span>
                          <input
                            type="number"
                            min={0}
                            step="0.01"
                            inputMode="decimal"
                            disabled={!mEditable || mLocked}
                            value={mVal}
                            placeholder={weekSum > 0 ? String(weekSum) : '0'}
                            onChange={(e) => { const val = e.target.value; setDraft((prev) => ({ ...prev, [mRecKey]: val })); }}
                            onBlur={(e) => { commitMonthCell(c, e.target.value); }}
                            title={mLocked ? 'معتمد ومثبت من المشرف' : 'التوقع الشهري'}
                          />
                        </label>
                        {otherWeeks.length > 0 && (
                          <button
                            type="button"
                            className="fc-more"
                            aria-expanded={!!fcOpenIds[c.id]}
                            onClick={() => setFcOpenIds((prev) => ({ ...prev, [c.id]: !prev[c.id] }))}
                          >
                            {fcOpenIds[c.id] ? 'إخفاء باقي الأسابيع ▴' : `باقي الأسابيع (${otherWeeks.length}) ▾`}
                          </button>
                        )}
                        {fcOpenIds[c.id] && otherWeeks.map((w) => weekField(w, false))}
                      </>
                    );
                  })()}
                </div>
              </article>
            );
          })}
          {pageCustomers.length === 0 && (
            <p className="fc-empty">لا يوجد عملاء مطابقين للبحث والفلاتر الحالية.</p>
          )}
        </div>
        {!canApprove && !!currentUser && (
          <div className="fc-sendbar sm:hidden">
            <button type="button" onClick={handleSubmitAllMine} disabled={isSendingAll || planLocked || myPendingSendCount === 0}>
              {isSendingAll ? 'جاري الإرسال…' : `إرسال للمشرف (${myPendingSendCount} توقع)`}
            </button>
          </div>
        )}

        {/* ================= Pagination Controls ================= */}
        {sortedCustomers.length > 0 && (
          <div className="p-3 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3 text-xs">
            <span className="font-bold text-slate-500">
              عرض {(safePage - 1) * pageSize + 1} إلى {Math.min(safePage * pageSize, sortedCustomers.length)} من إجمالي {sortedCustomers.length} عميل
            </span>

            <div className="flex items-center gap-1.5 font-bold">
              <button
                type="button"
                disabled={safePage <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="px-2.5 py-1.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer flex items-center gap-1"
              >
                <ChevronRight className="w-3.5 h-3.5" />
                <span>السابق</span>
              </button>

              <span className="px-3 py-1 font-mono font-black text-slate-800">
                صفحة {safePage} من {totalPages}
              </span>

              <button
                type="button"
                disabled={safePage >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="px-2.5 py-1.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer flex items-center gap-1"
              >
                <span>التالي</span>
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </section>
      )}

      {/* ========================================================================= */}
      {/* 2b. شريط الاعتماد حسب الدور: المندوب بيبعت، والمشرف بيPIOتمد أو يرجّع      */}
      {/* ========================================================================= */}
      <section className="ap-card">
        <div className="ap-head">
          <div className="ap-head__t">
            <ShieldCheck className="w-5 h-5" />
            <span>اعتماد التوقعات</span>
            <small>({progress.length} مندوب)</small>
          </div>
          <span className="ap-head__h">
            {canApprove
              ? 'اعتمد التوقعات اللي المناديب بعتوها. المسودة ما بتتعتمدش.'
              : 'اكتب توقعاتك وابعتها للمشرف عشان تتعتمد.'}
          </span>
        </div>

        <div className="ap-tiles">
          <div className="ap-tile ap-tile--ok"><b>{progress.reduce((n, r) => n + r.approvedPeriods, 0)}</b><span>فترات معتمدة</span></div>
          <div className="ap-tile ap-tile--wait"><b>{progress.reduce((n, r) => n + r.submittedPeriods, 0)}</b><span>في انتظار الاعتماد</span></div>
          <div className="ap-tile ap-tile--draft"><b>{progress.reduce((n, r) => n + r.draftPeriods + r.changeRequestedPeriods, 0)}</b><span>مسودة أو مطلوب تعديل</span></div>
        </div>

        {canApprove && (

          <div className="ap-bulk">
            <div className="min-w-0">
              <p className="ap-bulk__t">اعتماد جماعي</p>
              <p className="ap-bulk__s">
                {branchFilter === 'ALL' ? 'كل الفروع' : branchFilter}
                {' · '}
                {supervisorFilter === 'ALL' ? 'كل المشرفين' : supervisorFilter}
                {' · '}
                {repFilter === 'ALL' ? 'كل المناديب' : repOptions.find(([id]) => id === repFilter)?.[1] || repFilter}
                {' (بيشمل المُرسل بس)'}
              </p>

            </div>
            <div className="flex flex-col sm:flex-row sm:items-center gap-2 flex-wrap">
              {/* زر اعتماد الكل المباشر بضغطة واحدة */}
              <button
                type="button"
                onClick={handleApproveAllPending}
                disabled={isApprovingScope || !!approvingSlot || planLocked || totalPendingApprovalCount === 0}
                className="ap-btn ap-btn--go"
                title="اعتماد كافة التوقعات المُرسلة للمشرف بنقرة واحدة مباشرة"
              >
                {isApprovingScope ? <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" /> : <CheckCircle2 className="h-4 w-4" />}
                <span>{isApprovingScope ? 'جاري الاعتماد...' : `اعتماد كل المُرسل (${totalPendingApprovalCount})`}</span>
              </button>

              <div className="ap-slotpick">
                <select
                  value={approvalSlot}
                  onChange={(e) => setApprovalSlot(e.target.value)}
                  disabled={isApprovingScope || !!approvingSlot}
                  aria-label="الفترة المطلوب اعتمادها"
                  className="ap-select"
                >
                  <option value="ALL">فترة محددة: الكل</option>
                  <option value={MONTH_FORECAST_INDEX}>التوقع الشهري فقط</option>
                  {weeks.map((week) => (
                    <option key={week.index} value={week.index}>{weekLabel(week)} فقط</option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={handleApproveFilteredScope}
                  disabled={isApprovingScope || !!approvingSlot || planLocked || !submittedForecastCount}
                  className="ap-btn ap-btn--ghost"
                  title="اعتماد الفترة المحددة في القائمة المنسدلة فقط"
                >
                  <span>اعتماد الفترة ({submittedForecastCount})</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {progress.length === 0 ? (
          <p className="p-6 text-center text-xs font-bold text-slate-400">
            مفيش توقعات مكتوبة لشهر {formatMonthLabel(monthKey)} بعد.
          </p>
        ) : (
          <>
          <div className="fc-approve-list sm:hidden">
            {progress.map((p) => {
              const slots = [MONTH_FORECAST_INDEX, ...weeks.map((w) => w.index)];
              const weekByIndex = new Map(weeks.map((wk) => [wk.index, wk]));
              return (
                <article key={p.repId || p.repName} className="fc-ap">
                  <header className="fc-ap__top">
                    <div>
                      <b>{p.repName}</b>
                      <span>{p.branchName || '—'}</span>
                    </div>
                    <span className={`fc-ap__cov fc-ap__cov--${p.status}`}>{p.status === 'no_target' ? 'بدون هدف' : `تغطية ${p.collectionCoverage}%`}</span>
                  </header>
                  <div className="fc-ap__nums">
                    <div><span>الشهري</span><b>{weakestStatusForPeriod(p.repId, MONTH_FORECAST_INDEX) ? formatCurrency(p.monthCollection) : 'لم يُكتب'}</b></div>
                    <div><span>الأسابيع</span><b>{weeks.some((week) => statusesByRepAndPeriod.has(`${p.repId}::${week.index}`)) ? formatCurrency(p.weeklyCollection) : '—'}</b></div>
                    <div><span>الهدف</span><b>{p.targetCollection > 0 ? formatCurrency(p.targetCollection) : 'غير محدد'}</b></div>
                  </div>
                  <div className="fc-ap__bar"><i style={{ width: `${Math.min(100, Math.max(0, Number(p.collectionCoverage) || 0))}%` }} /></div>
                  <div className="fc-ap__slots">
                    {slots.map((w) => {
                      const week = weekByIndex.get(w);
                      const label = w === MONTH_FORECAST_INDEX ? 'الشهري' : week ? weekLabel(week) : `أسبوع ${w}`;
                      const weekValue = w === MONTH_FORECAST_INDEX ? p.monthCollection : Number(p.weekCollection?.[w] || 0);
                      const status = weakestStatusForPeriod(p.repId, w);
                      const slotStatuses = statusesByRepAndPeriod.get(`${p.repId}::${w}`) || [];
                      if (!status) return null;
                      return (
                        <div key={w} className="fc-ap__slot">
                          <div className="fc-ap__slotinfo">
                            <b>{label}</b>
                            <span>{Math.round(weekValue).toLocaleString('ar-EG-u-nu-latn')} ج.م</span>
                            <em className={`fc-st fc-st--${status}`}>{STATUS_LABEL[status] || status}</em>
                          </div>
                          <div className="fc-ap__acts">
                            {!canApprove && !planLocked && slotStatuses.some((item) => item === 'draft' || item === 'change_requested') && (
                              <button type="button" className="fc-btn fc-btn--send" onClick={() => handleSubmitWeek(p.repId, w)}>إرسال</button>
                            )}
                            {canApprove && !planLocked && !isApprovingScope && slotStatuses.includes('submitted') && (
                              <button type="button" className="fc-btn fc-btn--ok" disabled={!!approvingSlot} onClick={() => handleApproveWeek(p.repId, w)}>
                                {approvingSlot === `${p.repId}::${w}` ? '…' : 'اعتماد'}
                              </button>
                            )}
                            {canApprove && !planLocked && !isApprovingScope && slotStatuses.some((item) => item === 'submitted' || item === 'approved') && (
                              <button type="button" className="fc-btn fc-btn--back" onClick={() => { setChangeNoteTarget({ repId: p.repId, weekIndex: w }); setChangeNote(''); }}>إرجاع</button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </article>
              );
            })}
          </div>
          <div className="hidden sm:block overflow-x-auto">
            <table className="ap-table w-full text-right text-xs border-collapse">
              <thead className="ap-thead">
                <tr>
                  <th className="p-2.5">الفرع</th>
                  <th className="p-2.5">المشرف</th>
                  <th className="p-2.5">المندوب</th>
                  <th className="p-2.5 text-center">التوقع الشهري</th>
                  <th className="p-2.5 text-center">مجموع الأسابيع</th>
                  <th className="p-2.5 text-center">الهدف</th>
                  <th className="p-2.5 text-center">التغطية</th>
                  <th className="p-2.5 text-center">حالة الفترات</th>
                  <th className="p-2.5 text-center">الإجراءات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--tg-line)]">
                {progress.map((p) => (
                  <tr key={p.repId || p.repName} className="hover:bg-slate-50/70 transition-colors">
                    <td className="p-2.5 font-bold text-slate-600 whitespace-nowrap">{p.branchName || '—'}</td>
                    <td className="p-2.5 font-bold text-slate-700 whitespace-nowrap">
                      {(() => {
                        const repCustomer = scopedCustomers.find((customer) =>
                          (p.repId && customer.repId === p.repId)
                          || isArabicNameMatch(customer.salesRepName || customer.repName || '', p.repName)
                        );
                        const repUser = users.find((user) =>
                          (p.repId && user.id === p.repId) || isArabicNameMatch(user.name, p.repName)
                        );
                        return repCustomer
                          ? supervisorForCustomer(repCustomer) || '—'
                          : users.find((user) => user.id === repUser?.supervisorId)?.name || '—';
                      })()}
                    </td>
                    <td className="p-2.5 font-black text-slate-900 whitespace-nowrap">
                      {p.repName}
                    </td>
                    <td className="p-2.5 text-center font-mono font-black text-[var(--app-ok-text)] whitespace-nowrap">
                      {weakestStatusForPeriod(p.repId, MONTH_FORECAST_INDEX)
                        ? formatCurrency(p.monthCollection)
                        : 'لم يُكتب'}
                    </td>
                    <td className="p-2.5 text-center font-mono font-black text-[var(--app-ok-text)] whitespace-nowrap">
                      {weeks.some((week) => statusesByRepAndPeriod.has(`${p.repId}::${week.index}`))
                        ? formatCurrency(p.weeklyCollection)
                        : '—'}
                    </td>
                    <td className="p-2.5 text-center font-mono font-bold text-[var(--app-navy-text)] whitespace-nowrap">
                      {p.targetCollection > 0 ? formatCurrency(p.targetCollection) : 'غير محدد'}
                    </td>
                    <td className="p-2.5 text-center whitespace-nowrap">
                      <span
                        className={`px-2 py-0.5 rounded-lg font-black text-[10px] border inline-block ${
                          p.status === 'ahead'
                            ? 'bg-[var(--app-ok-tint)] text-[var(--app-ok-text)] border-[var(--app-ok-line)]'
                            : p.status === 'on_track'
                            ? 'bg-[var(--app-navy-tint)] text-[var(--app-navy-text)] border-[var(--app-navy-line)]'
                            : p.status === 'behind'
                            ? 'bg-[var(--app-risk-tint)] text-[var(--app-risk-text)] border-[var(--app-risk-line)]'
                            : 'bg-slate-100 text-slate-500 border-slate-300'
                        }`}
                      >
                        {p.status === 'no_target' ? '—' : `${p.collectionCoverage}%`}
                      </span>
                    </td>
                    <td className="p-2.5 text-center whitespace-nowrap">
                      <div className="flex items-center justify-center gap-1 flex-wrap">
                        <span className={`px-1.5 py-0.5 rounded font-black text-[10px] border ${STATUS_STYLE.approved}`}>
                          فترات معتمدة {p.approvedPeriods}
                        </span>
                        <span className={`px-1.5 py-0.5 rounded font-black text-[10px] border ${STATUS_STYLE.submitted}`}>
                          فترات مُرسلة {p.submittedPeriods}
                        </span>
                        {p.draftPeriods > 0 && (
                          <span className={`px-1.5 py-0.5 rounded font-black text-[10px] border ${STATUS_STYLE.draft}`}>
                            مسودة {p.draftPeriods}
                          </span>
                        )}
                        {p.changeRequestedPeriods > 0 && (
                          <span className={`px-1.5 py-0.5 rounded font-black text-[10px] border ${STATUS_STYLE.change_requested}`}>
                            تعديلات مطلوبة {p.changeRequestedPeriods}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="p-2.5 text-center whitespace-nowrap">
                      <div className="flex items-center justify-center gap-1 flex-wrap">
                        {(() => {
                          // أسبوع 0 = التوقع الشهري المستقل، وعنده نفس دورة الاعتماد بالظبط.
                          const weekByIndex = new Map(weeks.map((wk) => [wk.index, wk]));
                          const slots = [MONTH_FORECAST_INDEX, ...weeks.map((w) => w.index)];
                          return slots.map((w) => {
                            const week = weekByIndex.get(w);
                            const label =
                              w === MONTH_FORECAST_INDEX ? 'شهري' : week ? weekLabel(week) : `أ${w}`;
                            const weekValue =
                              w === MONTH_FORECAST_INDEX
                                ? p.monthCollection
                                : Number(p.weekCollection?.[w] || 0);
                            const status = weakestStatusForPeriod(p.repId, w);
                            const slotStatuses = statusesByRepAndPeriod.get(`${p.repId}::${w}`) || [];
                            return (
                              <div key={w} className="ap-slot">
                                <span className="text-[10px] font-black text-slate-600">{label}</span>
                                <span className="text-[10px] font-mono font-bold text-slate-500">
                                  {status ? `${Math.round(weekValue).toLocaleString('ar-EG-u-nu-latn')} ج.م` : 'لم يُكتب'}
                                </span>
                                {(['approved', 'submitted', 'draft', 'change_requested'] as ForecastStatus[]).map((slotStatus) => {
                                  const count = slotStatuses.filter((item) => item === slotStatus).length;
                                  if (!count) return null;
                                  return (
                                    <span
                                      key={slotStatus}
                                      className={`px-1.5 py-0.5 rounded font-black text-[9.5px] border ${STATUS_STYLE[slotStatus] || ''}`}
                                      title={`${count} عميل — ${STATUS_LABEL[slotStatus] || slotStatus}`}
                                    >
                                      {STATUS_LABEL[slotStatus]} {count}
                                    </span>
                                  );
                                })}
                                {!canApprove && !planLocked && slotStatuses.some((item) => item === 'draft' || item === 'change_requested') && (
                                  <button
                                    type="button"
                                    onClick={() => handleSubmitWeek(p.repId, w)}
                                    className="px-1.5 py-0.5 rounded-lg bg-[var(--app-navy)] hover:bg-[var(--app-navy)] text-white text-[10px] font-black cursor-pointer"
                                    title="إرسال المسودة أو التعديل المطلوب للمشرف"
                                  >
                                    <Send className="w-3 h-3" />
                                  </button>
                                )}
                                {canApprove && !planLocked && !isApprovingScope && (slotStatuses.includes('submitted') || slotStatuses.includes('approved')) && (
                                  <>
                                    {slotStatuses.includes('submitted') && (
                                      <button
                                        type="button"
                                        onClick={() => handleApproveWeek(p.repId, w)}
                                        disabled={!!approvingSlot}
                                        className="px-1.5 py-0.5 rounded-lg bg-[var(--app-ok)] hover:bg-[var(--app-ok)] text-white text-[10px] font-black cursor-pointer disabled:opacity-50"
                                        title="اعتماد توقعات العملاء المُرسلة فقط وقفلها"
                                      >
                                        {approvingSlot === `${p.repId}::${w}`
                                          ? <LoaderCircle className="w-3 h-3 animate-spin" />
                                          : <CheckCircle2 className="w-3 h-3" />}
                                      </button>
                                    )}
                                    {slotStatuses.some((item) => item === 'submitted' || item === 'approved') && (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setChangeNoteTarget({ repId: p.repId, weekIndex: w });
                                          setChangeNote('');
                                        }}
                                        className="px-1.5 py-0.5 rounded-lg bg-[var(--app-warn)] hover:bg-[var(--app-warn)] text-slate-950 text-[10px] font-black cursor-pointer"
                                        title="طلب تعديل من المندوب"
                                      >
                                        <RotateCcw className="w-3 h-3" />
                                      </button>
                                    )}
                                  </>
                                )}
                              </div>
                            );
                          });
                        })()}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          </>
        )}
      </section>

        {showPasteMonthly && isAdmin && (
        <>
        <div className="fixed inset-0 z-50 bg-slate-950/70 flex items-center justify-center p-3" dir="rtl">
          <div className="bg-white rounded-3xl shadow-2xl w-full max-w-2xl border border-slate-200 overflow-hidden">
            <div className="bg-slate-900 text-white px-5 py-4 flex items-center justify-between">
              <div>
                <h3 className="font-black text-base">نسخ ومطابقة توقعات التحصيل</h3>
                <p className="text-[11px] text-slate-300 mt-1">الصق عمودي كود العميل والمبلغ من واتساب أو Excel — للشهر الحالي فقط</p>
              </div>
              <button type="button" disabled={isSavingPastedMonthly} onClick={() => setShowPasteMonthly(false)} className="p-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 cursor-pointer disabled:opacity-50" aria-label="إغلاق">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-5 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-2xl border border-[var(--app-ok-line)] bg-[var(--app-ok-tint)] p-3">
                <div>
                  <p className="text-xs font-black text-slate-900">نوع التوقع الذي سيتم تعبئته</p>
                  <p className="mt-1 text-[11px] text-slate-500">
                    {pasteFrequency === 'weekly'
                      ? `سيتم الحفظ في ${forecastSlotLabel(selectedPasteWeek, weeks)} من ${formatMonthLabel(monthKey)}`
                      : `سيتم الحفظ للشهر الحالي: ${formatMonthLabel(monthKey)}`}
                  </p>
                </div>
                <div className="flex items-center gap-1 rounded-xl bg-white border border-[var(--app-ok-line)] p-1" role="group" aria-label="نوع التوقع">
                  <button type="button" disabled={isSavingPastedMonthly} onClick={() => setPasteFrequency('monthly')} aria-pressed={pasteFrequency === 'monthly'} className={`px-3 py-2 rounded-lg text-xs font-black transition disabled:opacity-50 ${pasteFrequency === 'monthly' ? 'bg-[var(--app-ok)] text-white shadow-sm' : 'text-slate-600 hover:bg-[var(--app-ok-tint)]'}`}>شهري</button>
                  {weeksCount > 0 && (
                    <button type="button" disabled={isSavingPastedMonthly} onClick={() => setPasteFrequency('weekly')} aria-pressed={pasteFrequency === 'weekly'} className={`px-3 py-2 rounded-lg text-xs font-black transition disabled:opacity-50 ${pasteFrequency === 'weekly' ? 'bg-[var(--app-ok)] text-white shadow-sm' : 'text-slate-600 hover:bg-[var(--app-ok-tint)]'}`}>أسبوعي</button>
                  )}
                </div>
              </div>
              {pasteFrequency === 'weekly' && weeksCount > 0 && (
                <label className="block space-y-1.5">
                  <span className="text-xs font-black text-slate-700">الفترة الأسبوعية المستهدفة</span>
                  <select
                    value={String(selectedPasteWeek)}
                    onChange={(e) => setPasteWeekIndex(e.target.value)}
                    disabled={isSavingPastedMonthly}
                    className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-xs font-bold text-slate-800 focus:border-[var(--app-ok)] focus:outline-none disabled:bg-slate-100"
                  >
                    {weeks.map((week) => (
                      <option key={week.index} value={week.index}>
                        {weekLabel(week)} — {formatWeekRange(week)}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <textarea
                value={pasteMonthlyText}
                onChange={(e) => handlePasteMonthlyPreview(e.target.value)}
                placeholder={'مثال:\n10025\t15000\n10026\t8500'}
                className="w-full min-h-36 rounded-2xl border border-slate-300 p-3 text-sm font-mono focus:outline-none focus:border-[var(--app-warn)]"
                aria-label="بيانات التوقعات المنسوخة"
              />
              {pasteMonthlyPreview.length > 0 && (
                <div className="rounded-2xl border border-slate-200 overflow-hidden">
                  <div className="px-3 py-2 bg-slate-50 text-xs font-black">المراجعة قبل الحفظ ({pasteMonthlyPreview.length} سطر)</div>
                  <div className="max-h-44 overflow-y-auto divide-y divide-slate-100">
                    {pasteMonthlyPreview.map((row, index) => (
                      <div key={`${row.code}-${index}`} className="px-3 py-2 flex items-center justify-between text-xs">
                        <span className="font-mono font-bold">{row.code}</span>
                        <span className={row.customer && row.amountValid ? 'text-[var(--app-ok-text)] font-black' : 'text-[var(--app-risk-text)] font-black'}>
                          {row.customer && row.amountValid
                            ? `${row.customer.name} — ${formatCurrency(row.amount)}`
                            : `${row.customer ? `${row.customer.name} — ` : ''}${row.matchIssue || 'المبلغ غير واضح أو سالب'}`}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              <div className="flex justify-end gap-2">
                <button type="button" disabled={isSavingPastedMonthly} onClick={() => setShowPasteMonthly(false)} className="px-4 py-2 rounded-xl border border-slate-300 text-xs font-black cursor-pointer disabled:opacity-50">إلغاء</button>
                <button type="button" disabled={isSavingPastedMonthly || !pasteMonthlyPreview.some((row) => row.customer && row.amountValid)} onClick={handleSavePastedMonthly} className="px-4 py-2 rounded-xl bg-[var(--app-ok)] hover:bg-[var(--app-ok)] disabled:opacity-40 text-white text-xs font-black cursor-pointer inline-flex items-center gap-2" aria-live="polite">
                  {isSavingPastedMonthly ? <><LoaderCircle className="w-4 h-4 animate-spin" aria-hidden="true" /> جاري حفظ التوقعات...</> : `مطابقة وحفظ التوقع ${pasteFrequency === 'weekly' ? 'الأسبوعي' : 'الشهري'}`}
                </button>
              </div>
            </div>
          </div>
        </div>
        {isSavingPastedMonthly && pasteSaveProgress && (
          <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/55 p-4" role="status" aria-live="polite" aria-busy="true" dir="rtl">
            <div className="w-full max-w-md rounded-3xl border border-white/70 bg-white p-6 shadow-2xl">
              <div className="flex items-center gap-4">
                <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[var(--app-ok-tint)] text-[var(--app-ok-text)]">
                  <LoaderCircle className="h-6 w-6 animate-spin" aria-hidden="true" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-base font-black text-slate-900">جاري حفظ التوقعات دفعة واحدة</h3>
                  <p className="mt-1 text-xs font-bold text-slate-500">
                    {pasteFrequency === 'weekly' ? forecastSlotLabel(selectedPasteWeek, weeks) : 'التوقع الشهري'} · {formatMonthLabel(monthKey)}
                  </p>
                </div>
              </div>
              <p className="mt-6 text-xs font-black text-slate-700">
                جار حفظ {pasteSaveProgress.total} توقع — تمت المطابقة في المعاينة
              </p>
              <div
                className="mt-2 h-3 overflow-hidden rounded-full bg-slate-100"
                aria-label="جاري حفظ التوقعات"
              >
                <div
                  className="h-full w-1/3 rounded-full bg-gradient-to-l from-[var(--app-ok)] via-[var(--app-ok)] to-[var(--app-ok)]"
                />
              </div>
              <p className="mt-3 text-center text-[11px] font-semibold text-slate-400">يرجى الانتظار — لا تغلق الصفحة أثناء الحفظ</p>
            </div>
          </div>
        )}
        </>
      )}

      {/* ========================================================================= */}
      {/* 5. Complete Customer Dossier Modal (نفس تفاصيل كافه العملاء والزيارات)       */}
      {/* ========================================================================= */}
      {selectedCustomerDetail && (() => {
        const c = selectedCustomerDetail;
        const fin = calculateCustomerFinancials(c, 'ALL');
        // الزيارات الحديثة محفوظة في جدول الزيارات العام، بينما قديمًا كانت
        // تُنسخ داخل customer.visitHistory. اعرض المصدرين مع إزالة التكرار
        // حتى لا يظهر عدّاد الزيارات في الجدول بدون تفاصيل داخل الملف.
        const customerVisitsList = Array.from(
          new Map(
            [
              ...(c.visitHistory || []),
              ...(visits || []).filter((v) => {
                const sameCustomer =
                  v.customerId === c.id ||
                  (!!c.code && v.customerCode === c.code) ||
                  (!!c.name && v.customerName === c.name);
                return sameCustomer;
              }),
            ].map((visit) => [visit.id, visit] as const)
          ).values()
        ).sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
        const activeVisits = customerVisitsList.filter((v) => !v.isArchived);
        const archivedVisits = customerVisitsList.filter((v) => v.isArchived);
        const relatedComments = (customerComments || []).filter(
          (cm) => cm.customerCode === c.code || cm.customerId === c.id
        );

        return (
          <div className="fixed inset-0 z-50 bg-slate-950/70 flex items-center justify-center p-3 sm:p-4">
            <div role="dialog" aria-modal="true" aria-label={`تفاصيل العميل ${c.name}`} className="bg-white rounded-3xl shadow-2xl w-full max-w-4xl max-h-[92vh] overflow-y-auto border border-slate-200 space-y-4">
              {/* Modal Header */}
              <div className="sticky top-0 bg-slate-900 text-white px-5 py-4 flex items-center justify-between rounded-t-3xl z-10 border-b border-slate-800">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-2xl bg-emerald-500/20 text-emerald-300 border border-emerald-400/35 flex items-center justify-center font-black">
                    <Users className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="font-black text-base text-white flex items-center gap-2">
                      <span>{c.name}</span>
                      <span className="text-xs font-mono font-bold text-emerald-300 bg-white/10 px-2 py-0.5 rounded-md">
                        كود: {c.code || '—'}
                      </span>
                    </h3>
                    <p className="text-[11px] text-slate-300">
                      الملف الشامل للعميل والمبيعات والتحصيلات وسجل الزيارات
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => setSelectedCustomerDetail(null)}
                  className="p-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white transition cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="p-5 space-y-4 text-xs">
                {/* Information Card Grid */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 p-3.5 rounded-2xl bg-slate-50 border border-slate-200">
                  <div>
                    <span className="text-[10.5px] font-bold text-slate-400 block">المندوب المسئول:</span>
                    <span className="font-black text-slate-800 text-xs">{c.salesRepName || c.repName || '—'}</span>
                  </div>
                  <div>
                    <span className="text-[10.5px] font-bold text-slate-400 block">الفرع:</span>
                    <span className="font-black text-slate-800 text-xs">{c.branchName || '—'}</span>
                  </div>
                  <div>
                    <span className="text-[10.5px] font-bold text-slate-400 block">الهاتف:</span>
                    <span className="font-black text-slate-800 text-xs font-mono">{c.phone || '—'}</span>
                  </div>
                  <div>
                    <span className="text-[10.5px] font-bold text-slate-400 block">العنوان:</span>
                    <span className="font-black text-slate-800 text-xs truncate block">{c.address || '—'}</span>
                  </div>
                </div>

                {/* Financial Summary Strip */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div className="p-3 rounded-2xl bg-[var(--app-risk-tint)] border border-[var(--app-risk-line)]">
                    <span className="text-[11px] font-bold text-[var(--app-risk-text)] block">المديونية الحالية</span>
                    <span className="font-mono text-base font-black text-[var(--app-risk-text)]">{formatCurrency(fin.balance)}</span>
                  </div>

                  <div className="p-3 rounded-2xl bg-[var(--app-warn-tint)] border border-[var(--app-warn-line)]">
                    <span className="text-[11px] font-bold text-[var(--app-warn-text)] block">إجمالي المستحقات</span>
                    <span className="font-mono text-base font-black text-[var(--app-warn-text)]">{formatCurrency(fin.overdue)}</span>
                  </div>

                  <div className="p-3 rounded-2xl bg-[var(--app-navy-tint)] border border-[var(--app-navy-line)]">
                    <span className="text-[11px] font-bold text-[var(--app-navy-text)] block">مبيعات 2026</span>
                    <span className="font-mono text-base font-black text-[var(--app-navy-text)]">{formatCurrency(fin.sales2026)}</span>
                  </div>

                  <div className="p-3 rounded-2xl bg-[var(--app-ok-tint)] border border-[var(--app-ok-line)]">
                    <span className="text-[11px] font-bold text-[var(--app-ok-text)] block">تحصيلات 2026</span>
                    <span className="font-mono text-base font-black text-[var(--app-ok-text)]">{formatCurrency(Math.abs(fin.collections2026))}</span>
                  </div>
                </div>

                {/* 2026 Monthly Breakdown Table */}
                <div className="rounded-2xl border border-slate-200 overflow-hidden shadow-2xs">
                  <div className="p-3 bg-slate-100 border-b border-slate-200 font-black text-slate-800 flex items-center justify-between">
                    <span>حركة مبيعات وتحصيلات أشهر 2026</span>
                    <span className="text-[var(--app-ok-text)]">نسبة السداد العامة: {fin.collectionRate}%</span>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-center text-xs border-collapse">
                      <thead>
                        <tr className="bg-slate-50 text-slate-700 font-bold border-b border-slate-200 text-[11px]">
                          <th className="p-2.5 text-right">الشهر</th>
                          <th className="p-2.5 text-[var(--app-navy-text)]">المبيعات (ج.م)</th>
                          <th className="p-2.5 text-[var(--app-ok-text)]">التحصيلات (ج.م)</th>
                          <th className="p-2.5 text-center">نسبة السداد</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--tg-line)]">
                        {MONTH_NAMES_AR_12.map((mName, idx) => {
                          const mNum = idx + 1;
                          const s = c.monthlySales2026?.[mNum] || 0;
                          const col = c.monthlyCollections2026?.[mNum] || 0;
                          const rate = s > 0 ? Math.round((col / s) * 100) : (col > 0 ? 100 : 0);
                          const hasData = s > 0 || col > 0;

                          return (
                            <tr key={mNum} className="hover:bg-slate-50">
                              <td className="p-2 text-right font-black text-slate-900">
                                {mName} (شهر {mNum})
                              </td>
                              <td className="p-2 font-mono font-bold text-[var(--app-navy-text)]">
                                {s > 0 ? formatCurrency(s) : '—'}
                              </td>
                              <td className="p-2 font-mono font-bold text-[var(--app-ok-text)]">
                                {col > 0 ? formatCurrency(col) : '—'}
                              </td>
                              <td className="p-2 text-center">
                                {hasData ? (
                                  <span className={`px-2 py-0.5 rounded-full font-black text-[10px] inline-block ${
                                    rate >= 90 ? 'bg-[var(--app-ok-tint)] text-[var(--app-ok-text)]' : rate >= 50 ? 'bg-[var(--app-warn-tint)] text-[var(--app-warn-text)]' : 'bg-[var(--app-risk-tint)] text-[var(--app-risk-text)]'
                                  }`}>
                                    {rate}%
                                  </span>
                                ) : (
                                  <span className="text-slate-300">—</span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* Visit History Section */}
                <div className="rounded-2xl border border-slate-200 p-4 space-y-3 shadow-2xs">
                  <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                    <div className="flex items-center gap-2">
                      <Clock className="w-4 h-4 text-[var(--app-navy-text)]" />
                      <span className="font-black text-sm text-slate-900">سجل وملاحظات الزيارات الميدانية للعميل</span>
                      <span className="text-xs font-bold text-slate-400 font-mono">({customerVisitsList.length})</span>
                    </div>
                  </div>

                  {activeVisits.length > 0 ? (
                    <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                      {activeVisits.map((v) => (
                        <div key={v.id} className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                          <div className="space-y-1">
                            <div className="font-black text-slate-900 flex items-center gap-2 flex-wrap">
                              <span className="bg-white px-2 py-0.5 rounded border border-slate-200 font-mono">
                                📅 {v.date} {v.time ? `• ${v.time}` : ''}
                              </span>
                              <span className="bg-[var(--app-navy-tint)] text-[var(--app-navy-text)] px-2 py-0.5 rounded font-bold border border-[var(--app-navy-line)]">
                                المندوب: {v.repName || 'المندوب'}
                              </span>
                              <span className="bg-[var(--app-ok-tint)] text-[var(--app-ok-text)] px-2 py-0.5 rounded font-black border border-[var(--app-ok-line)]">
                                الإفادة: {v.outcome || 'متابعة'}
                              </span>
                            </div>
                            {v.notes && (
                              <p className="text-slate-700 bg-white p-2 rounded-lg border border-slate-200 mt-1">
                                {v.notes}
                              </p>
                            )}
                          </div>
                          {v.collectedAmount && v.collectedAmount > 0 ? (
                            <div className="font-mono font-black text-sm text-[var(--app-ok-text)] bg-[var(--app-ok-tint)] px-2.5 py-1 rounded-lg border border-[var(--app-ok-line)] shrink-0">
                              +{formatCurrency(v.collectedAmount)}
                            </div>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-center py-4 text-slate-400 font-bold">لا توجد زيارات مسجلة لهذا العميل حالياً.</p>
                  )}
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* ========================================================================= */}
      {/* 6b. Week-plan editor — الأدمن والمطوّر فقط (يقسم الشهر على أي عدد فترات) */}
      {/* ========================================================================= */}
      {showPlanEditor && planDraft && (
        <div className="fixed inset-0 z-50 bg-slate-950/70 flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white rounded-3xl shadow-2xl w-full max-w-3xl max-h-[92vh] overflow-y-auto border border-slate-200 space-y-4">
            <div className="sticky top-0 bg-slate-900 text-white px-5 py-4 flex items-center justify-between rounded-t-3xl z-10 border-b border-slate-800">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-2xl bg-[var(--app-navy)] text-[#60a5fa] flex items-center justify-center">
                  <CalendarDays className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-black text-base text-white">تقسيم الشهر على الفترات (اختياري)</h3>
                  <p className="text-[11px] text-slate-300">
                    {formatMonthLabel(planDraft.id)} — أنت بتحدد بداية ونهاية الشهر وكل أسبوع
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setShowPlanEditor(false);
                  setPlanDraft(null);
                  setPlanErrors([]);
                }}
                className="p-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 space-y-4 text-xs">
              {/* Month boundaries */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block">
                  <span className="font-black text-slate-700 block mb-1">بداية الشهر</span>
                  <input
                    type="date"
                    value={planDraft.monthStart}
                    onChange={(e) => {
                      setPlanDraft((p) => (p ? { ...p, monthStart: e.target.value } : p));
                      setPlanErrors([]);
                    }}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-bold focus:outline-none focus:border-[var(--app-navy)]"
                  />
                </label>
                <label className="block">
                  <span className="font-black text-slate-700 block mb-1">نهاية الشهر</span>
                  <input
                    type="date"
                    value={planDraft.monthEnd}
                    onChange={(e) => {
                      setPlanDraft((p) => (p ? { ...p, monthEnd: e.target.value } : p));
                      setPlanErrors([]);
                    }}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-bold focus:outline-none focus:border-[var(--app-navy)]"
                  />
                </label>
              </div>

              {/* Flexible week-count picker — أي عدد من 1 لغاية MAX */}
              <div className="rounded-2xl border border-[var(--app-navy-line)] bg-[var(--app-navy-tint)] p-3 space-y-2">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <div>
                    <span className="font-black text-[var(--app-navy-text)] block">
                      عدد فترات الشهر (مش لازم 4)
                    </span>
                    <span className="text-[11px] text-[var(--app-navy-text)]">
                      {/* المقترح بيتحسب من المدى اللي ظاهر فوق مش من الشهر التقويمي —
                          لو الأدمن غيّر بداية/نهاية الشهر، المقترح لازم يتبعه. */}
                      مقترح تلقائياً: {weekCountLabel(suggestedCount)} — المدى {spanLength} يوم
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <button
                      type="button"
                      onClick={clearPlanWeeks}
                      disabled={planDraft.weeks.length === 0}
                      className={`px-3 py-1.5 rounded-xl font-black transition cursor-pointer border disabled:opacity-40 disabled:cursor-not-allowed ${
                        planDraft.weeks.length === 0
                          ? 'bg-slate-800 text-white border-slate-900'
                          : 'bg-white text-slate-600 border-slate-300 hover:bg-slate-100'
                      }`}
                      title="مفيش تقسيم خالص — التوقع الشهري المستقل لوحده"
                    >
                      بلا تقسيم
                    </button>
                    {[1, 2, 4, 5].map((n) => (
                      <button
                        key={n}
                        type="button"
                        onClick={() => applyWeekCount(n)}
                        className={`px-3 py-1.5 rounded-xl font-black transition cursor-pointer border ${
                          planDraft.weeks.length === n
                            ? 'bg-[var(--app-navy)] text-white border-[var(--app-navy)]'
                            : 'bg-white text-[var(--app-navy-text)] border-[var(--app-navy-line)] hover:bg-[var(--app-navy-tint)]'
                        }`}
                        title={
                          n === 1
                            ? 'أسبوع واحد بيغطي الشهر كله — التوقع الشهري بس'
                            : n === 2
                            ? 'أسبوعين: نص شهر ونص'
                            : `${weekCountLabel(n)} بالتساوي`
                        }
                      >
                        {weekCountLabel(n)}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={applySuggestedSplit}
                      className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-black transition cursor-pointer flex items-center gap-1"
                      title="إعادة التقسيم المقترح: كل فترة 7 أيام"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>افتراضي</span>
                    </button>
                  </div>
                </div>

                {/* أي رقم تاني: خانة عدد حرة بين 1 و MAX */}
                <div className="flex items-center gap-2 flex-wrap pt-1 border-t border-[var(--app-navy-line)]">
                  <label className="flex items-center gap-1.5">
                    <span className="text-[11px] font-black text-[var(--app-navy-text)]">أي عدد تاني:</span>
                    <input
                      type="number"
                      inputMode="numeric"
                      min={NO_WEEK_DIVISION}
                      max={MAX_WEEKS_PER_MONTH}
                      value={weekCountInput}
                      onChange={(e) => {
                        setWeekCountInput(e.target.value);
                        setPlanErrors([]);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') applyWeekCountInput();
                      }}
                      className="w-20 px-2 py-1.5 rounded-lg border border-[var(--app-navy-line)] text-xs font-black text-center focus:outline-none focus:border-[var(--app-navy)]"
                    />
                    <span className="text-[11px] font-bold text-[var(--app-navy-text)]">
                      0 = بلا تقسيم، ومن {MIN_WEEKS_PER_MONTH} لغاية {MAX_WEEKS_PER_MONTH}
                    </span>
                  </label>
                  <button
                    type="button"
                    onClick={applyWeekCountInput}
                    className="px-3 py-1.5 rounded-xl bg-[var(--app-navy)] hover:bg-[var(--app-navy)] text-white font-black transition cursor-pointer"
                  >
                    تطبيق
                  </button>
                  <span
                    className={`text-[11px] font-black rounded-lg px-2 py-1 border ${
                      planDraft.weeks.length === 0
                        ? 'bg-slate-800 text-white border-slate-900'
                        : 'bg-[var(--app-ok-tint)] text-[var(--app-ok-text)] border-[var(--app-ok-line)]'
                    }`}
                  >
                    {planDraft.weeks.length === 0
                      ? 'التقسيم الحالي: مفيش تقسيم'
                      : `التقسيم الحالي: ${weekCountLabel(planDraft.weeks.length)}`}
                  </span>
                </div>

                <p className="text-[10.5px] text-[var(--app-navy-text)] leading-relaxed">
                  أي عدد بيعمل بالتساوي على مدى الشهر، وبعدين تقدر تزحزح بداية ونهاية أي فترة
                  بالأسفل. التقسيم اختياري بالكامل: «بلا تقسيم» أو 0 بيخلي الصفحة تشتغل على
                  التوقع الشهري المستقل لوحده، ومش لازم الفترات تغطي أيام الشهر كلها.
                </p>
              </div>

              {/* Week rows */}
              <div className="rounded-2xl border border-slate-200 overflow-hidden">
                <div className="p-3 bg-slate-100 border-b border-slate-200 font-black text-slate-800 flex items-center justify-between">
                  <span>تواريخ الفترات (بتعديل يدوي)</span>
                  <button
                    type="button"
                    onClick={addPlanWeek}
                    disabled={planDraft.weeks.length >= MAX_WEEKS_PER_MONTH}
                    className="px-2.5 py-1 rounded-lg bg-[var(--app-ok)] hover:bg-[var(--app-ok)] text-white text-[11px] font-black transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed flex items-center gap-1"
                    title={`بيقسّص آخر فترة نصين (الحد الأقصى ${MAX_WEEKS_PER_MONTH} فترات)`}
                  >
                    <CalendarCheck className="w-3.5 h-3.5" />
                    <span>قسّم آخر فترة نصين</span>
                  </button>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-right text-xs border-collapse">
                    <thead className="bg-slate-50 text-slate-600 font-black text-[11px]">
                      <tr>
                        <th className="p-2.5 w-14">رقم</th>
                        <th className="p-2.5 min-w-[150px]">
                          اسم الفترة
                          <span className="block text-[9.5px] font-normal text-slate-400">
                            اختياري — فاضي يعني «أسبوع 1»
                          </span>
                        </th>
                        <th className="p-2.5">من تاريخ</th>
                        <th className="p-2.5">إلى تاريخ</th>
                        <th className="p-2.5 text-center w-16">الأيام</th>
                        <th className="p-2.5 text-center w-16">إزالة</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--tg-line)]">
                      {planDraft.weeks.map((w) => {
                        const len =
                          (new Date(w.end).getTime() - new Date(w.start).getTime()) / 86400000 + 1;
                        return (
                          <tr key={w.index} className="hover:bg-slate-50/70">
                            <td className="p-2.5 font-black text-[var(--app-navy-text)]">أ{w.index}</td>
                            <td className="p-2">
                              <input
                                type="text"
                                value={w.label || ''}
                                maxLength={MAX_WEEK_LABEL_LENGTH}
                                placeholder={`أسبوع ${w.index}`}
                                onChange={(e) => updatePlanWeekLabel(w.index, e.target.value)}
                                className="w-full px-2 py-1.5 rounded-lg border border-slate-300 text-[11px] font-bold focus:outline-none focus:border-[var(--app-navy)]"
                              />
                            </td>
                            <td className="p-2">
                              <input
                                type="date"
                                value={w.start}
                                onChange={(e) => updatePlanWeek(w.index, 'start', e.target.value)}
                                className="w-full px-2 py-1.5 rounded-lg border border-slate-300 text-[11px] font-bold focus:outline-none focus:border-[var(--app-navy)]"
                              />
                            </td>
                            <td className="p-2">
                              <input
                                type="date"
                                value={w.end}
                                onChange={(e) => updatePlanWeek(w.index, 'end', e.target.value)}
                                className="w-full px-2 py-1.5 rounded-lg border border-slate-300 text-[11px] font-bold focus:outline-none focus:border-[var(--app-navy)]"
                              />
                            </td>
                            <td className="p-2.5 text-center font-mono font-bold text-slate-600">{len}</td>
                            <td className="p-2.5 text-center">
                              <button
                                type="button"
                                onClick={() => removePlanWeek(w.index)}
                                disabled={planDraft.weeks.length <= 1}
                                className="p-1 rounded-lg bg-[var(--app-risk-tint)] hover:bg-[var(--app-risk-tint)] text-[var(--app-risk-text)] transition cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed"
                                title="حذف هذا الأسبوع (آخر أسبوع يتمدد لتغطية فترته)"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {planErrors.length > 0 && (
                <div className="rounded-2xl bg-[var(--app-risk-tint)] border border-[var(--app-risk-line)] p-3 space-y-1">
                  <div className="flex items-center gap-2 text-[var(--app-risk-text)] font-black">
                    <AlertTriangle className="w-4 h-4" />
                    <span>لازم تصحّح قبل الحفظ:</span>
                  </div>
                  <ul className="list-disc pr-5 space-y-0.5 text-[var(--app-risk-text)]">
                    {planErrors.map((e, i) => (
                      <li key={i} className="text-[11px] font-bold">{e}</li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-100 flex-wrap">
                <span className="text-[10.5px] text-slate-500 font-bold flex items-center gap-1">
                  <Lock className="w-3.5 h-3.5" />
                  بعد الاعتماد مش أي حد يقدر يعدّل غير بطلب تعديل من المشرف
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setShowPlanEditor(false);
                      setPlanDraft(null);
                      setPlanErrors([]);
                    }}
                    className="px-3 py-1.5 rounded-xl border border-slate-300 font-bold text-slate-600 cursor-pointer"
                  >
                    إلغاء
                  </button>
                  <button
                    type="button"
                    onClick={handleSavePlan}
                    className="px-4 py-1.5 rounded-xl bg-[var(--app-navy)] hover:bg-[var(--app-navy)] text-white font-black cursor-pointer shadow-sm flex items-center gap-1.5"
                  >
                    <Save className="w-4 h-4" />
                    <span>حفظ التقسيم</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* 6c. طلب تعديل — المشرف يرجّع التوقع للمندوب (تسجيل سبب) */}
      {/* ========================================================================= */}
      {changeNoteTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/70 flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl shadow-2xl w-full max-w-lg p-5 space-y-4 border border-slate-200 text-xs">
            <div className="flex items-center justify-between border-b border-slate-100 pb-2">
              <span className="font-black text-sm text-slate-900">
                طلب تعديل {changeNoteTarget.weekIndex === MONTH_FORECAST_INDEX ? 'التوقع الشهري' : `في ${forecastSlotLabel(changeNoteTarget.weekIndex, weeks)}`}
              </span>
              <button
                type="button"
                onClick={() => setChangeNoteTarget(null)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-2">
              <label className="font-bold text-slate-600 block">سبب التعديل المطلوب:</label>
              <textarea
                rows={3}
                value={changeNote}
                onChange={(e) => setChangeNote(e.target.value)}
                placeholder="اكتب للالمندوب إيه اللي محتاج يتظبط في الرقم..."
                className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl text-xs focus:outline-none focus:border-[var(--app-warn)]"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setChangeNoteTarget(null)}
                className="px-3 py-1.5 rounded-xl border border-slate-300 font-bold text-slate-600 cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="button"
                onClick={handleRequestChange}
                disabled={!changeNote.trim()}
                className="px-4 py-1.5 rounded-xl bg-[var(--app-warn)] hover:bg-[var(--app-warn)] text-slate-950 font-black cursor-pointer shadow-sm disabled:opacity-40 disabled:cursor-not-allowed"
              >
                رجوع للمندوب للتعديل
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* 6. Comments Modal (تسجيل ملاحظات الحساب)                                   */}
      {/* ========================================================================= */}
      {commentTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/70 flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl shadow-2xl w-full max-w-lg p-5 space-y-4 border border-slate-200 text-xs">
            <div className="flex items-center justify-between border-b border-slate-100 pb-2">
              <span className="font-black text-sm text-slate-900">
                حالة وملاحظة العميل: {commentTarget.name}
              </span>
              <button
                type="button"
                onClick={() => setCommentTarget(null)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-2">
              <label className="font-bold text-slate-600 block">حالة العميل:</label>
              <div className="fb-pick">
                {STATUS_DEFS.map((d) => {
                  const ok = canPickStatus(d, isAdmin, canApprove);
                  return (
                    <button
                      key={d.kind}
                      type="button"
                      disabled={!ok}
                      onClick={() => setCommentKind(asCommentKind(d.kind))}
                      className={`fb-pick__b${commentKind === d.kind ? ' is-on' : ''}`}
                      style={{ background: statusGradient(d) }}
                      title={ok ? (d.includedInForecast ? 'بيدخل في المتوقع' : 'بيتتابع ومش بيدخل في المتوقع') : 'الاختيار ده للمشرف أو مدير الفرع أو الإدارة'}
                    >
                      <span>{d.label}</span>
                      {d.sub && <small>{d.sub}</small>}
                    </button>
                  );
                })}
                <button
                  type="button"
                  onClick={() => setCommentKind(asCommentKind('note'))}
                  className={`fb-pick__b fb-pick__b--note${commentKind === 'note' ? ' is-on' : ''}`}
                >
                  <span>ملاحظة بدون حالة</span>
                </button>
              </div>
            </div>

            <div className="space-y-2">
              <label className="font-bold text-slate-600 block">ملاحظة (اختياري):</label>
              <textarea
                rows={3}
                value={commentBody}
                onChange={(e) => setCommentBody(e.target.value)}
                placeholder="اكتب الملاحظة هنا بدقة لتظهر للفريق والمشرفين..."
                className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl text-xs focus:outline-none focus:border-[var(--app-ok)]"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setCommentTarget(null)}
                className="px-3 py-1.5 rounded-xl border border-slate-300 font-bold text-slate-600 cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="button"
                onClick={handleSaveComment}
                className="px-4 py-1.5 rounded-xl bg-[var(--app-ok)] hover:bg-[var(--app-ok)] text-white font-black cursor-pointer shadow-sm"
              >
                حفظ الحالة ✅
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
