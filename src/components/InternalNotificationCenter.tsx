import {
  Bell,
  CalendarCheck,
  CalendarClock,
  Check,
  CheckCheck,
  ChevronDown,
  ClipboardCheck,
  RotateCcw,
  ShieldAlert,
  Target,
  TrendingUp,
  Truck,
  Wallet,
  X,
} from 'lucide-react';
import React, { useMemo, useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useApp } from '../context/AppContext';
import { formatCurrency } from '../services/invoiceService';
import type { LucideIcon } from 'lucide-react';
import { openAppTab, openCustomerProfile } from '../services/appNav';
import { detectChanges, loadStore, type NotifEvent, type EventKind } from '../services/notificationEvents';
import {
  buildDailyPerformanceReport,
  computeDebtMonitor,
  computeTargetMilestones,
  resolveLatestTargetPeriod,
} from '../services/executiveAlertsService';
export { openAppTab, openCustomerProfile };

interface AppNotification {
  id: string;
  kind: 'target' | 'visit' | 'customer' | 'product' | 'system';
  priority: 'high' | 'medium' | 'low';
  title: string;
  detail: string;
  icon: LucideIcon;
  accent: string;
  iconBg: string;
  actionTab?: string;
  actionLabel?: string;
  /** فتح بروفايل عميل واحد مباشرة عند الضغط على الإشعار */
  customerId?: string;
  /** صفحة فرعية (مثلاً توقع التحصيل جوه صفحة التحصيل) */
  actionSub?: string;
  /** قايمة صغيرة جوه الإشعار — كل سطر بيفتح عميله */
  items?: NotifItem[];
  /** وقت الحدث (للأحداث الجديدة) */
  ts?: number;
}

interface NotifItem {
  id: string;
  label: string;
  sub?: string;
  value?: string;
  customerId?: string;
}

const EVENT_LOOK: Record<EventKind, { kind: AppNotification['kind']; icon: LucideIcon; accent: string; iconBg: string }> = {
  customer: { kind: 'customer', icon: Wallet, accent: 'text-[var(--app-warn-text)]', iconBg: 'bg-[var(--app-warn-tint)] text-[var(--app-warn-text)]' },
  visit: { kind: 'visit', icon: CalendarCheck, accent: 'text-[var(--app-ok-text)]', iconBg: 'bg-[var(--app-ok-tint)] text-[var(--app-ok-text)]' },
  return: { kind: 'visit', icon: RotateCcw, accent: 'text-[var(--app-risk-text)]', iconBg: 'bg-[var(--app-risk-tint)] text-[var(--app-risk-text)]' },
  target: { kind: 'target', icon: Target, accent: 'text-[var(--app-ok-text)]', iconBg: 'bg-[var(--app-ok-tint)] text-[var(--app-ok-text)]' },
  forecast: { kind: 'target', icon: TrendingUp, accent: 'text-[var(--app-navy-text)]', iconBg: 'bg-[var(--app-navy-tint)] text-[var(--app-navy-text)]' },
  order: { kind: 'system', icon: ClipboardCheck, accent: 'text-[var(--app-primary-text)]', iconBg: 'bg-[var(--app-primary-tint)] text-[var(--app-primary-text)]' },
  debt_limit: { kind: 'customer', icon: ShieldAlert, accent: 'text-[var(--app-risk-text)]', iconBg: 'bg-[var(--app-risk-tint)] text-[var(--app-risk-text)]' },
  target_pace: { kind: 'target', icon: TrendingUp, accent: 'text-[var(--app-ok-text)]', iconBg: 'bg-[var(--app-ok-tint)] text-[var(--app-ok-text)]' },
};

/** بصمة قصيرة لمجموعة عناصر — تتغير لو دخل أو خرج عنصر */
const hashIds = (ids: string[]): string => {
  const str = [...ids].sort().join('|');
  let h = 5381;
  for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0;
  return `${ids.length}-${(h >>> 0).toString(36)}`;
};

const timeAgo = (ts?: number): string => {
  if (!ts) return '';
  const m = Math.round((Date.now() - ts) / 60000);
  if (m < 1) return 'دلوقتي';
  if (m < 60) return `من ${m} دقيقة`;
  const h = Math.round(m / 60);
  if (h < 24) return `من ${h} ساعة`;
  const d = Math.round(h / 24);
  return d === 1 ? 'امبارح' : `من ${d} أيام`;
};

const MONTH_AR = ['يناير','فبراير','مارس','أبريل','مايو','يونيو','يوليو','أغسطس','سبتمبر','أكتوبر','نوفمبر','ديسمبر'];

interface InternalNotificationCenterProps {
  onNavigateToTab?: (tab: string) => void;
}

const todayKey = (): string => {
  const now = new Date();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${m}-${d}`;
};

const priorityOrder: Record<AppNotification['priority'], number> = {
  high: 0,
  medium: 1,
  low: 2,
};

/**
 * «كوت» كل إشعار — خلفية ملوّنة ناعمة + نصوص متناغمة حسب النوع:
 * الطلبات/النظام = أزرق (هوية التطبيق) • المديونية = وردي • الزيارات = أخضر
 * التارجت = بنفسجي • المنتجات = كهرماني. الحدّ الأيمن بيفضل حسب الأولوية.
 */
const kindSkin: Record<AppNotification['kind'], {
  card: string;
  cardRead: string;
  title: string;
  meta: string;
  detail: string;
  link: string;
  itemBox: string;
  itemLabel: string;
}> = {
  system: {
    card: 'bg-gradient-to-l from-blue-50 via-white to-white border-blue-100 dark:from-blue-950/50 dark:via-slate-900 dark:to-slate-900 dark:border-blue-900/40',
    cardRead: 'bg-blue-50/50 border-blue-100/70 dark:bg-slate-900/40 dark:border-slate-800',
    title: 'text-blue-900 dark:text-blue-100',
    meta: 'text-blue-500 dark:text-blue-300/80',
    detail: 'text-slate-600 dark:text-slate-300',
    link: 'text-blue-700 dark:text-blue-300',
    itemBox: 'bg-white/85 border-blue-100/80 dark:bg-slate-950/50 dark:border-blue-900/30',
    itemLabel: 'text-blue-950 dark:text-blue-100',
  },
  customer: {
    card: 'bg-gradient-to-l from-rose-50 via-white to-white border-rose-100 dark:from-rose-950/40 dark:via-slate-900 dark:to-slate-900 dark:border-rose-900/40',
    cardRead: 'bg-rose-50/40 border-rose-100/70 dark:bg-slate-900/40 dark:border-slate-800',
    title: 'text-rose-900 dark:text-rose-100',
    meta: 'text-rose-500 dark:text-rose-300/80',
    detail: 'text-slate-600 dark:text-slate-300',
    link: 'text-rose-700 dark:text-rose-300',
    itemBox: 'bg-white/85 border-rose-100/80 dark:bg-slate-950/50 dark:border-rose-900/30',
    itemLabel: 'text-rose-950 dark:text-rose-100',
  },
  visit: {
    card: 'bg-gradient-to-l from-emerald-50 via-white to-white border-emerald-100 dark:from-emerald-950/40 dark:via-slate-900 dark:to-slate-900 dark:border-emerald-900/40',
    cardRead: 'bg-emerald-50/40 border-emerald-100/70 dark:bg-slate-900/40 dark:border-slate-800',
    title: 'text-emerald-900 dark:text-emerald-100',
    meta: 'text-emerald-600 dark:text-emerald-300/80',
    detail: 'text-slate-600 dark:text-slate-300',
    link: 'text-emerald-700 dark:text-emerald-300',
    itemBox: 'bg-white/85 border-emerald-100/80 dark:bg-slate-950/50 dark:border-emerald-900/30',
    itemLabel: 'text-emerald-950 dark:text-emerald-100',
  },
  target: {
    card: 'bg-gradient-to-l from-violet-50 via-white to-white border-violet-100 dark:from-violet-950/40 dark:via-slate-900 dark:to-slate-900 dark:border-violet-900/40',
    cardRead: 'bg-violet-50/40 border-violet-100/70 dark:bg-slate-900/40 dark:border-slate-800',
    title: 'text-violet-900 dark:text-violet-100',
    meta: 'text-violet-500 dark:text-violet-300/80',
    detail: 'text-slate-600 dark:text-slate-300',
    link: 'text-violet-700 dark:text-violet-300',
    itemBox: 'bg-white/85 border-violet-100/80 dark:bg-slate-950/50 dark:border-violet-900/30',
    itemLabel: 'text-violet-950 dark:text-violet-100',
  },
  product: {
    card: 'bg-gradient-to-l from-amber-50 via-white to-white border-amber-100 dark:from-amber-950/40 dark:via-slate-900 dark:to-slate-900 dark:border-amber-900/40',
    cardRead: 'bg-amber-50/40 border-amber-100/70 dark:bg-slate-900/40 dark:border-slate-800',
    title: 'text-amber-900 dark:text-amber-100',
    meta: 'text-amber-600 dark:text-amber-300/80',
    detail: 'text-slate-600 dark:text-slate-300',
    link: 'text-amber-700 dark:text-amber-300',
    itemBox: 'bg-white/85 border-amber-100/80 dark:bg-slate-950/50 dark:border-amber-900/30',
    itemLabel: 'text-amber-950 dark:text-amber-100',
  },
};

const priorityDot: Record<AppNotification['priority'], string> = {
  high: 'bg-rose-500',
  medium: 'bg-amber-500',
  low: 'bg-slate-300 dark:bg-slate-600',
};

const priorityBorder: Record<AppNotification['priority'], string> = {
  high: 'border-r-rose-500',
  medium: 'border-r-amber-400',
  low: 'border-r-slate-300 dark:border-r-slate-600',
};

const priorityLabel: Record<AppNotification['priority'], string> = {
  high: 'مهم',
  medium: 'متابعة',
  low: 'تحديث',
};

/** شارة الأولوية — خلفية ناعمة واضحة، والشريط الجانبي الأيمن بياخد نفس اللون. */
const priorityChip: Record<AppNotification['priority'], string> = {
  high: 'bg-rose-100 text-rose-700 dark:bg-rose-500/15 dark:text-rose-200',
  medium: 'bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-200',
  low: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300',
};

/** مفتاح اليوم المحلي — أساس فواصل «النهارده / امبارح». */
const dayKeyOf = (ts?: number): string => {
  const d = ts ? new Date(ts) : new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const dayLabelOf = (ts?: number): string => {
  if (!ts) return 'بدون تاريخ';
  const key = dayKeyOf(ts);
  if (key === dayKeyOf(Date.now())) return 'النهارده';
  if (key === dayKeyOf(Date.now() - 86400000)) return 'امبارح';
  return new Date(ts).toLocaleDateString('ar-EG', { day: 'numeric', month: 'long' });
};

const BASE_READ_STORAGE_KEY = 'tantawy_notifications_read_v6';
const BASE_DISMISSED_STORAGE_KEY = 'tantawy_notifications_dismissed_v6';
const GLOBAL_ALL_READ_KEY = 'tantawy_notifications_all_read_ts_v5';

export const InternalNotificationCenter: React.FC<InternalNotificationCenterProps> = ({
  onNavigateToTab,
}) => {
  const {
    currentUser,
    invoices,
    visits,
    customers,
    targets,
    getVisibleInvoices,
    getVisibleVisits,
    getVisibleCustomers,
    getVisibleTargets,
    forecasts,
    activeSectorFilter,
  } = useApp();

  const userSuffix = currentUser?.id || currentUser?.username || 'user';
  const readStorageKey = `${BASE_READ_STORAGE_KEY}_${userSuffix}`;
  const dismissedStorageKey = `${BASE_DISMISSED_STORAGE_KEY}_${userSuffix}`;
  const userAllReadTimestampKey = `${GLOBAL_ALL_READ_KEY}_${userSuffix}`;

  const [isOpen, setIsOpen] = useState(false);
  const bellRef = useRef<HTMLButtonElement | null>(null);
  // مكان اللوحة على الشاشات العريضة (fixed + portal عشان ما تتقصّش داخل الشريط العلوي)
  const [panelPos, setPanelPos] = useState<{ top: number; left: number } | null>(null);
  const PANEL_WIDTH = 420;
  const toggleOpen = () => {
    setIsOpen((v) => {
      const next = !v;
      if (next && typeof window !== 'undefined' && bellRef.current && window.innerWidth >= 640) {
        const r = bellRef.current.getBoundingClientRect();
        const left = Math.max(8, Math.min(r.left, window.innerWidth - PANEL_WIDTH - 8));
        setPanelPos({ top: r.bottom + 8, left });
      } else if (next) {
        setPanelPos(null);
      }
      return next;
    });
  };
  const [filterMode, setFilterMode] = useState<'unread' | 'all'>('unread');
  const [expandedItems, setExpandedItems] = useState<Record<string, boolean>>({});
  
  // خريطة الإشعارات المقروءة
  const [readNotifMap, setReadNotifMap] = useState<Record<string, boolean>>(() => {
    try {
      const raw = localStorage.getItem(readStorageKey);
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  });

  // خريطة الإشعارات المخفية/المحذوفة نهائياً (مثل إخفاء الإشعار في فيسبوك)
  const [dismissedMap, setDismissedMap] = useState<Record<string, boolean>>(() => {
    try {
      const raw = localStorage.getItem(dismissedStorageKey);
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  });

  // توقيت قراءة الكل لمنع تكرار الإشعارات السابقة كل مرة يُفتح فيها التطبيق
  const [allReadTimestamp, setAllReadTimestamp] = useState<number>(() => {
    try {
      const saved = localStorage.getItem(userAllReadTimestampKey) || localStorage.getItem(GLOBAL_ALL_READ_KEY);
      return saved ? parseInt(saved, 10) : 0;
    } catch {
      return 0;
    }
  });

  // تحديث الخرائط عند تبديل المستخدم
  useEffect(() => {
    try {
      const rawRead = localStorage.getItem(readStorageKey);
      if (rawRead) setReadNotifMap(JSON.parse(rawRead));
      const rawDismissed = localStorage.getItem(dismissedStorageKey);
      if (rawDismissed) setDismissedMap(JSON.parse(rawDismissed));
      const savedTs = localStorage.getItem(userAllReadTimestampKey);
      if (savedTs) setAllReadTimestamp(parseInt(savedTs, 10));
    } catch {
      /* ignore */
    }
  }, [readStorageKey, dismissedStorageKey, userAllReadTimestampKey]);

  // ===== أحداث "الجديد بس" (تغييرات العملاء والزيارات والمرتجعات والتارجت والتوقعات) =====
  const sectorKey = String(activeSectorFilter || 'all');
  const [events, setEvents] = useState<NotifEvent[]>(() => loadStore(userSuffix, sectorKey).events);
  useEffect(() => {
    setEvents(loadStore(userSuffix, sectorKey).events);
  }, [userSuffix, sectorKey]);

  useEffect(() => {
    if (!currentUser) return;
    const visibleCustomers = getVisibleCustomers ? getVisibleCustomers() : customers;
    const visibleVisits = getVisibleVisits ? getVisibleVisits() : visits;
    const visibleInvoices = getVisibleInvoices ? getVisibleInvoices() : invoices;
    // البيانات لسه ماتحمّلتش — مانلمسش الصورة المحفوظة
    if (visibleCustomers.length === 0 && visibleVisits.length === 0 && visibleInvoices.length === 0) return;
    // نستنى البيانات تستقر (التحميل بيوصل على دفعات)
    const t = window.setTimeout(() => {
      const now = new Date();
      const role = currentUser.role;
      const isManager = role === 'supervisor' || role === 'branch_manager' || role === 'admin' || role === 'developer';
      const visibleTargets = getVisibleTargets ? getVisibleTargets() : targets;
      const myBranch = currentUser.branchName || '';
      const fc = (forecasts || []).filter((f) => {
        if (role === 'sales_rep') return f.repId === currentUser.id || f.repName === currentUser.name;
        if (role === 'admin' || role === 'developer') return true;
        return !myBranch || f.branchName === myBranch;
      });
      const list = detectChanges(
        userSuffix,
        sectorKey,
        {
          customers: visibleCustomers,
          visits: visibleVisits as any,
          targets: visibleTargets as any,
          forecasts: fc,
          invoices: visibleInvoices as any,
          year: now.getFullYear(),
          month: now.getMonth() + 1,
          monthLabel: MONTH_AR[now.getMonth()],
          fmt: formatCurrency,
        },
        { isManager, isRep: role === 'sales_rep', repId: currentUser.id, repName: currentUser.name },
      );
      setEvents(list);
    }, 3000);
    return () => window.clearTimeout(t);
  }, [customers, visits, invoices, targets, forecasts, currentUser, userSuffix, sectorKey, getVisibleCustomers, getVisibleVisits, getVisibleInvoices, getVisibleTargets]);

  const rawNotifications = useMemo<AppNotification[]>(() => {
    const list: AppNotification[] = [];
    const visibleInvoices = getVisibleInvoices ? getVisibleInvoices() : invoices;
    const visibleVisits = getVisibleVisits ? getVisibleVisits() : visits;
    const visibleCustomers = getVisibleCustomers ? getVisibleCustomers() : customers;
    const visibleTargets = getVisibleTargets ? getVisibleTargets() : targets;
    const role = currentUser?.role;
    const isManager = role === 'supervisor' || role === 'branch_manager' || role === 'admin' || role === 'developer';
    const isSalesScope = role === 'sales_rep' || isManager;
    const today = todayKey();

    // 1) الأحداث الجديدة (بتظهر مرة واحدة بس لما يحصل تغيير)
    events.forEach((e) => {
      const look = EVENT_LOOK[e.kind];
      list.push({
        id: e.id,
        kind: look.kind,
        priority: e.priority,
        title: e.title,
        detail: e.detail,
        icon: look.icon,
        accent: look.accent,
        iconBg: look.iconBg,
        actionTab: e.actionTab,
        actionSub: e.actionSub,
        actionLabel: e.actionLabel,
        items: e.items,
        ts: e.ts,
      });
    });

    // 2) حاجات مستنية قرار منك — الـ id مبني على العناصر نفسها،
    //    فلو قريته مش هيرجع تاني إلا لو دخل عنصر جديد.
    const pushAction = (
      key: string, ids: string[], n: Omit<AppNotification, 'id' | 'kind' | 'accent' | 'iconBg'> & { tone?: 'risk' | 'warn'; kind?: AppNotification['kind'] },
    ) => {
      if (!ids.length) return;
      const tone = n.tone || 'warn';
      list.push({
        ...n,
        id: `act-${key}-${hashIds(ids)}`,
        kind: n.kind || 'system',
        accent: `text-[var(--app-${tone}-text)]`,
        iconBg: `bg-[var(--app-${tone}-tint)] text-[var(--app-${tone}-text)]`,
      });
    };

    if (role === 'sales_rep') {
      const overdueVisits = visibleVisits.filter((v) => v.status === 'مجدولة' && (v.date || '') < today);
      pushAction('visits-overdue', overdueVisits.map((v) => String(v.id)), {
        priority: 'high',
        tone: 'risk',
        kind: 'visit',
        title: `${overdueVisits.length} زيارة مجدولة فات معادها`,
        detail: 'سجّل نتيجة الزيارة أو أعد جدولتها',
        icon: CalendarClock,
        actionTab: 'visits',
        actionLabel: 'الزيارات',
        items: overdueVisits.map((v) => ({ id: String(v.id), label: v.customerName || 'عميل', sub: v.date, customerId: v.customerId || undefined })),
      });
    }

    if (isManager) {
      const pendingReturns = visibleVisits.filter((v) => v.isReturn && v.returnStatus === 'بانتظار المشرف');
      pushAction('returns-approval', pendingReturns.map((v) => String(v.id)), {
        priority: 'high',
        kind: 'visit',
        title: `${pendingReturns.length} مرتجع مستني موافقتك`,
        detail: `إجمالي ${formatCurrency(pendingReturns.reduce((s, v) => s + (Number(v.returnValue) || 0), 0))}`,
        icon: RotateCcw,
        actionTab: 'returns',
        actionLabel: 'المرتجعات',
        items: pendingReturns.map((v) => ({ id: String(v.id), label: v.customerName || 'عميل', sub: v.repName, value: formatCurrency(Number(v.returnValue) || 0), customerId: v.customerId || undefined })),
      });

      const invByStatus = (st: string) => visibleInvoices.filter((inv) => inv.status === st);
      const invItems = (l: typeof visibleInvoices) => l.map((inv) => ({ id: String(inv.id), label: inv.customerName || `فاتورة #${inv.invoiceNumber}`, sub: `#${inv.invoiceNumber}`, value: formatCurrency(inv.estimatedGrandTotal || 0) }));
      const sup = invByStatus('قيد مراجعة المشرف');
      pushAction('inv-sup', sup.map((i) => String(i.id)), {
        priority: 'high', title: `${sup.length} طلبية مستنية مراجعة المشرف`,
        detail: `إجمالي ${formatCurrency(sup.reduce((s, i) => s + (i.estimatedGrandTotal || 0), 0))}`,
        icon: ShieldAlert, actionTab: 'invoices', actionLabel: 'الطلبات', items: invItems(sup),
      });
      const br = invByStatus('معلقة بانتظار اعتماد الفرع');
      pushAction('inv-branch', br.map((i) => String(i.id)), {
        priority: 'high', tone: 'risk', title: `${br.length} طلبية مستنية اعتماد الفرع`,
        detail: `إجمالي ${formatCurrency(br.reduce((s, i) => s + (i.estimatedGrandTotal || 0), 0))}`,
        icon: ShieldAlert, actionTab: 'invoices', actionLabel: 'الطلبات', items: invItems(br),
      });
      if (role === 'admin' || role === 'developer') {
        const adm = invByStatus('في انتظار اعتماد الإدارة');
        pushAction('inv-admin', adm.map((i) => String(i.id)), {
          priority: 'high', tone: 'risk', title: `${adm.length} طلبية مستنية اعتماد الإدارة`,
          detail: `إجمالي ${formatCurrency(adm.reduce((s, i) => s + (i.estimatedGrandTotal || 0), 0))}`,
          icon: ShieldAlert, actionTab: 'invoices', actionLabel: 'الطلبات', items: invItems(adm),
        });
      }
      const shortage = visibleInvoices.filter((inv) => inv.hasOctoberShortages && inv.status !== 'ملغاة');
      pushAction('inv-shortage', shortage.map((i) => String(i.id)), {
        priority: 'medium', title: `${shortage.length} طلبية فيها نواقص من مخزن أكتوبر`,
        detail: 'محتاجة طلب توريد', icon: Truck, actionTab: 'invoices', actionLabel: 'الطلبات', items: invItems(shortage),
      });
    }

    // 3) تنبيهات المديونية، اقتراب الهدف، والتقرير اليومي (بيانات محلية بدون أي egress إضافي)
    if (isSalesScope && (visibleCustomers.length > 0 || visibleTargets.length > 0 || visibleInvoices.length > 0 || visibleVisits.length > 0)) {
      const debtMonitor = computeDebtMonitor(visibleCustomers, visibleInvoices, today);

      if (debtMonitor.creditExceeded.length > 0) {
        pushAction('debt-limit-exceeded', debtMonitor.creditExceeded.map((x) => String(x.customer.id)), {
          priority: 'high',
          tone: 'risk',
          kind: 'customer',
          title: `${debtMonitor.totalExceededCount} عميل متجاوز حد المديونية`,
          detail: `إجمالي التجاوز ${formatCurrency(debtMonitor.totalOverage)} — يلزم متابعة التحصيل`,
          icon: ShieldAlert,
          actionTab: 'all_customers',
          actionLabel: 'تحليل العملاء',
          items: debtMonitor.creditExceeded.slice(0, 15).map((x) => ({
            id: String(x.customer.id),
            label: x.customer.name || x.customer.code || 'عميل',
            sub: `الحد ${formatCurrency(x.creditLimit)} • الرصيد ${formatCurrency(x.balance)} (${x.utilizationPct}%)`,
            value: x.overage > 0 ? `+${formatCurrency(x.overage)}` : formatCurrency(x.balance),
            customerId: String(x.customer.id),
          })),
        });
      }

      if (debtMonitor.overdueCustomers.length > 0) {
        const topOverdue = debtMonitor.overdueCustomers.slice(0, 10);
        pushAction('overdue-dues-top', topOverdue.map((x) => `${x.customer.id}:${Math.round(x.dues)}`), {
          priority: 'medium',
          tone: 'warn',
          kind: 'customer',
          title: `مستحقات متأخرة على ${debtMonitor.totalOverdueCount} عميل`,
          detail: `إجمالي المستحق ${formatCurrency(debtMonitor.totalDuesAmount)} • مرتب حسب الأقدم في التحصيل`,
          icon: Wallet,
          actionTab: 'collection',
          actionLabel: 'متابعة التحصيل',
          items: topOverdue.map((x) => ({
            id: String(x.customer.id),
            label: x.customer.name || x.customer.code || 'عميل',
            sub: x.daysSinceCollection !== null
              ? `آخر حركة تحصيل منذ ${x.daysSinceCollection} يوم`
              : 'بدون تاريخ تحصيل مسجّل',
            value: formatCurrency(x.dues),
            customerId: String(x.customer.id),
          })),
        });
      }

      if (visibleTargets.length > 0) {
        const now = new Date();
        const period = resolveLatestTargetPeriod(visibleTargets, now.getFullYear(), now.getMonth() + 1);
        const milestones = computeTargetMilestones(visibleTargets, period.year, period.month);

        if (milestones.approaching.length > 0) {
          pushAction('target-approaching', milestones.approaching.map((m) => `${m.id}:${Math.round(m.percent)}`), {
            priority: 'medium',
            tone: 'warn',
            kind: 'target',
            title: role === 'sales_rep'
              ? `اقتربت من الهدف (${milestones.approaching[0].percent}%)`
              : `${milestones.approaching.length} هدف قريب من الإغلاق (85%+)`,
            detail: `شهر ${MONTH_AR[(period.month - 1 + 12) % 12] || period.month} — دفعة بسيطة تقفّل التارجت`,
            icon: Target,
            actionTab: 'targets',
            actionLabel: 'التارجت',
            items: milestones.approaching.slice(0, 15).map((m) => ({
              id: m.id,
              label: `${m.repName} (${m.metric === 'sales' ? 'مبيعات' : 'تحصيل'})`,
              sub: `${m.branch} • متبقي ${formatCurrency(m.remaining)}`,
              value: `${m.percent}%`,
            })),
          });
        }

        if (milestones.achieved.length > 0) {
          pushAction('target-achieved', milestones.achieved.map((m) => m.id), {
            priority: 'low',
            tone: 'warn',
            kind: 'target',
            title: role === 'sales_rep'
              ? `أنجزت ${milestones.achieved.length} بند من التارجت (100%+)`
              : `${milestones.achieved.length} بند تارجت مكتمل (100%+)`,
            detail: `تحقيق إجمالي البيع ${milestones.overallSalesPct}% • التحصيل ${milestones.overallCollectionPct}%`,
            icon: TrendingUp,
            actionTab: 'targets',
            actionLabel: 'التارجت',
            items: milestones.achieved.slice(0, 15).map((m) => ({
              id: m.id,
              label: `${m.repName} (${m.metric === 'sales' ? 'مبيعات' : 'تحصيل'})`,
              sub: `${m.branch} • ${formatCurrency(m.achieved)}`,
              value: `${m.percent}%`,
            })),
          });
        }
      }

      const daily = buildDailyPerformanceReport({
        customers: visibleCustomers,
        visits: visibleVisits,
        invoices: visibleInvoices,
        targets: visibleTargets,
        role,
        todayKey: today,
      });

      if (daily.todayOrdersCount > 0 || daily.todayCollectedTotal > 0 || daily.todayVisitsCount > 0) {
        list.push({
          id: `daily-digest-${today}-${daily.todayOrdersCount}-${Math.round(daily.todaySalesTotal)}-${Math.round(daily.todayCollectedTotal)}-${daily.todayVisitsCount}`,
          kind: 'system',
          priority: 'low',
          title: `ملخص اليوم (${today}): بيع ${formatCurrency(daily.todaySalesTotal)}`,
          detail: `تحصيل اليوم ${formatCurrency(daily.todayCollectedTotal)} • ${daily.todayOrdersCount} طلبية • ${daily.todayVisitsCount} زيارة`,
          icon: CalendarCheck,
          accent: 'text-[var(--app-primary-text)]',
          iconBg: 'bg-[var(--app-primary-tint)] text-[var(--app-primary-text)]',
          actionTab: 'home',
          actionLabel: 'التقرير اليومي',
        });
      }
    }

    return list.sort((a, b) => (b.ts || 0) - (a.ts || 0) || priorityOrder[a.priority] - priorityOrder[b.priority]);
  }, [
    events, invoices, visits, customers, targets, currentUser,
    getVisibleInvoices, getVisibleVisits, getVisibleCustomers, getVisibleTargets,
  ]);

  // استبعاد الإشعارات التي تم إخفاؤها نهائياً (Dismissed like Facebook)
  const isNotificationDismissed = (n: AppNotification): boolean => {
    return Boolean(dismissedMap[n.id] || dismissedMap[`${n.id}__${n.title}`]);
  };

  const notifications = useMemo(
    () => rawNotifications.filter((n) => !isNotificationDismissed(n)),
    [rawNotifications, dismissedMap]
  );

  // فحص هل الإشعار مقروء
  const isNotificationRead = (n: AppNotification): boolean => {
    // مقروء بالـ id بالظبط بس — أي حدث جديد له id جديد فيظهر جديد
    return Boolean(readNotifMap[n.id]);
  };

  const unreadNotifications = useMemo(
    () => notifications.filter((n) => !isNotificationRead(n)),
    [notifications, readNotifMap, allReadTimestamp]
  );

  const unreadCount = unreadNotifications.length;
  const highUnreadCount = unreadNotifications.filter((n) => n.priority === 'high').length;
  const hasUnread = unreadCount > 0;

  // تعيين كافة الإشعارات الحالية كمقروءة وحفظ التوقيت لمنع تكرارها عند فتح التطبيق مجدداً
  const markAllRead = () => {
    const now = Date.now();
    setAllReadTimestamp(now);
    try {
      localStorage.setItem(userAllReadTimestampKey, String(now));
      localStorage.setItem(GLOBAL_ALL_READ_KEY, String(now));
    } catch {
      /* ignore */
    }

    setReadNotifMap(() => {
      // نحتفظ بس بالإشعارات الموجودة دلوقتي عشان الذاكرة ماتكبرش
      const updated: Record<string, boolean> = {};
      notifications.forEach((n) => {
        updated[n.id] = true;
      });
      try {
        localStorage.setItem(readStorageKey, JSON.stringify(updated));
      } catch {
        /* ignore */
      }
      return updated;
    });
  };

  // تعيين إشعار فردي محدد كمقروء فوراً وحفظه بالذاكرة
  const markSingleRead = (n: AppNotification, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    setReadNotifMap((prev) => {
      const updated = { ...prev, [n.id]: true };
      try {
        localStorage.setItem(readStorageKey, JSON.stringify(updated));
      } catch {
        /* ignore */
      }
      return updated;
    });
  };

  // إخفاء الإشعار تماماً (Dismiss / Remove Notification مثل خيار إخفاء الإشعار في فيسبوك)
  const dismissNotification = (n: AppNotification, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    // نعتبره م��روءاً ومخفياً
    markSingleRead(n);
    setDismissedMap((prev) => {
      const updated = {
        ...prev,
        [n.id]: true,
        [`${n.id}__${n.title}`]: true,
      };
      try {
        localStorage.setItem(dismissedStorageKey, JSON.stringify(updated));
      } catch {
        /* ignore */
      }
      return updated;
    });
  };

  // مسح / إخفاء جميع الإشعارات المقروءة لإبقاء القائمة نظيفة
  const clearAllRead = () => {
    setDismissedMap((prev) => {
      const updated = { ...prev };
      notifications.forEach((n) => {
        if (isNotificationRead(n)) {
          updated[n.id] = true;
          updated[`${n.id}__${n.title}`] = true;
        }
      });
      try {
        localStorage.setItem(dismissedStorageKey, JSON.stringify(updated));
      } catch {
        /* ignore */
      }
      return updated;
    });
  };

  // عند النقر على كارت الإشعار بأكمله (مثل فيسبوك): يتم قراءته فوراً والانتقال للقسم المعني
  const handleCardClick = (n: AppNotification) => {
    markSingleRead(n);
    if (n.customerId) {
      setIsOpen(false);
      openCustomerProfile(n.customerId);
      return;
    }
    if (n.actionTab) {
      setIsOpen(false);
      if (n.actionSub) { openAppTab(n.actionTab, n.actionSub); return; }
      onNavigateToTab?.(n.actionTab);
    }
  };

  const handleItemClick = (n: AppNotification, it: NotifItem, e: React.MouseEvent) => {
    e.stopPropagation();
    markSingleRead(n);
    setIsOpen(false);
    if (it.customerId) { openCustomerProfile(it.customerId); return; }
    if (n.actionTab) {
      if (n.actionSub) { openAppTab(n.actionTab, n.actionSub); return; }
      onNavigateToTab?.(n.actionTab);
    }
  };

  const displayedNotifications = filterMode === 'unread' ? unreadNotifications : notifications;

  return (
    <div className="relative">
      <button
        type="button"
        ref={bellRef}
        onClick={toggleOpen}
        aria-label="الإشعارات"
        aria-expanded={isOpen}
        className={`relative w-9 h-9 sm:w-10 sm:h-10 rounded-xl flex items-center justify-center cursor-pointer transition active:scale-95 border ${
          hasUnread
            ? 'bg-white border-slate-200 text-slate-800 hover:bg-slate-50 shadow-sm dark:bg-slate-900 dark:border-slate-700 dark:text-slate-100'
            : 'bg-slate-100/80 border-transparent text-slate-500 hover:bg-slate-200/70 hover:text-slate-700 dark:bg-slate-800 dark:text-slate-400'
        }`}
        title={hasUnread ? `${unreadCount} إشعار جديد` : 'الإشعارات'}
      >
        <Bell className={`w-[18px] h-[18px] ${hasUnread ? 'text-slate-700 dark:text-slate-200' : ''}`} />
        {hasUnread && (
          <span
            className={`absolute -top-1 -right-1 min-w-[20px] h-5 px-1 rounded-full text-[10px] font-black text-white flex items-center justify-center ring-2 ring-white dark:ring-slate-950 ${
              highUnreadCount > 0 ? 'bg-rose-500' : 'bg-blue-600'
            }`}
            aria-hidden="true"
          >
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {isOpen && createPortal(
        <>
          <div
            className="fixed inset-0 z-[1000] bg-slate-900/10 dark:bg-black/30 sm:bg-transparent sm:dark:bg-transparent"
            onClick={() => setIsOpen(false)}
            aria-hidden
          />
          <div
            role="dialog"
            aria-label="مركز الإشعارات"
            style={panelPos ? { top: panelPos.top, left: panelPos.left, width: PANEL_WIDTH } : undefined}
            className="fixed inset-x-2 top-16 sm:inset-x-auto max-w-[calc(100vw-16px)] max-h-[calc(100dvh-80px)] sm:max-h-[min(78vh,640px)] overflow-hidden rounded-[18px] border border-slate-200/90 border-t-[3px] border-t-[#1d4ed8] dark:border-slate-800 dark:border-t-[#3b82f6] bg-white dark:bg-slate-950 shadow-[0_20px_60px_-20px_rgba(15,23,42,0.35)] flex flex-col z-[1001]"
            dir="rtl"
          >
            <div className="px-3 pt-2.5 pb-2.5 border-b border-blue-100/70 dark:border-slate-800 bg-gradient-to-l from-blue-50/70 via-white to-white dark:from-slate-900 dark:via-slate-950 dark:to-slate-950">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="w-8 h-8 rounded-xl bg-blue-600 text-white flex items-center justify-center shrink-0 shadow-sm">
                    <Bell className="w-4 h-4" />
                  </span>
                  <h3 className="text-[15px] font-black text-slate-900 dark:text-white tracking-tight">الإشعارات</h3>
                  {hasUnread && (
                    <span className="inline-flex items-center h-5 px-2 rounded-full bg-rose-500 text-white text-[10px] font-black">
                      {unreadCount} جديد
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setIsOpen(false)}
                  className="w-8 h-8 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-center cursor-pointer transition shrink-0"
                  aria-label="إغلاق"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="mt-2 flex items-center gap-2">
                <div className="inline-flex items-center p-0.5 rounded-xl bg-slate-100 dark:bg-slate-900 border border-slate-200/70 dark:border-slate-800">
                  <button
                    type="button"
                    onClick={() => setFilterMode('unread')}
                    className={`px-3 h-7 rounded-lg text-[11px] font-black transition cursor-pointer ${
                      filterMode === 'unread'
                        ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-800 dark:text-white'
                        : 'text-slate-500 hover:text-slate-700 dark:text-slate-400'
                    }`}
                  >
                    غير مقروءة{unreadCount > 0 ? ` (${unreadCount})` : ''}
                  </button>
                  <button
                    type="button"
                    onClick={() => setFilterMode('all')}
                    className={`px-3 h-7 rounded-lg text-[11px] font-black transition cursor-pointer ${
                      filterMode === 'all'
                        ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-800 dark:text-white'
                        : 'text-slate-500 hover:text-slate-700 dark:text-slate-400'
                    }`}
                  >
                    الكل ({notifications.length})
                  </button>
                </div>
                <div className="mr-auto flex items-center gap-1">
                  {notifications.some(isNotificationRead) && (
                    <button
                      type="button"
                      onClick={clearAllRead}
                      className="h-7 px-2 rounded-lg text-[11px] font-bold text-slate-500 hover:text-slate-800 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-slate-200 dark:hover:bg-slate-800 transition cursor-pointer"
                      title="إخفاء الإشعارات المقروءة"
                    >
                      مسح المقروء
                    </button>
                  )}
                  {hasUnread && (
                    <button
                      type="button"
                      onClick={markAllRead}
                      className="h-7 px-2.5 rounded-lg text-[11px] font-bold text-white bg-blue-600 hover:bg-blue-700 inline-flex items-center gap-1 transition cursor-pointer"
                      title="تحديد الكل كمقروء"
                    >
                      <CheckCheck className="w-3.5 h-3.5" />
                      قراءة الكل
                    </button>
                  )}
                </div>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto overscroll-contain p-2 max-h-[calc(100dvh-170px)] sm:max-h-[60vh] bg-gradient-to-b from-slate-100/80 via-slate-50/60 to-blue-50/50 dark:from-slate-950 dark:via-slate-950 dark:to-slate-900/70">
              {displayedNotifications.length === 0 ? (
                <div className="text-center py-12 px-4">
                  <div className="w-14 h-14 rounded-2xl bg-white border border-slate-200 dark:bg-slate-900 dark:border-slate-800 text-slate-400 flex items-center justify-center mx-auto shadow-sm">
                    <CheckCheck className="w-7 h-7" />
                  </div>
                  <div className="text-sm font-black text-slate-800 dark:text-slate-100 mt-3">
                    {filterMode === 'unread' ? 'لا توجد إشعارات غير مقروءة' : 'لا توجد إشعارات'}
                  </div>
                  <p className="text-[12px] text-slate-500 dark:text-slate-400 max-w-[260px] mx-auto leading-relaxed mt-1">
                    {filterMode === 'unread'
                      ? 'تم الاطلاع على كل التنبيهات الحالية.'
                      : 'ستظهر هنا تنبيهات التارجت والزيارات والعملاء والنظام.'}
                  </p>
                  {filterMode === 'unread' && notifications.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setFilterMode('all')}
                      className="mt-3 text-[12px] font-bold text-blue-700 dark:text-blue-300 hover:underline cursor-pointer"
                    >
                      عرض الإشعارات السابقة
                    </button>
                  )}
                </div>
              ) : (
                <div className="space-y-1.5">
                  {displayedNotifications.map((n, idx) => {
                    const Icon = n.icon;
                    const isRead = isNotificationRead(n);
                    const skin = kindSkin[n.kind];
                    /* فاصل يوم — أول إشعار أو أول إشعار في يوم جديد */
                    const prevNotif = idx > 0 ? displayedNotifications[idx - 1] : undefined;
                    const showDayDivider = idx === 0 || dayKeyOf(prevNotif?.ts) !== dayKeyOf(n.ts);

                    return (
                      <React.Fragment key={n.id}>
                      {showDayDivider && (
                        <div className="flex items-center gap-2 px-1 pt-2 pb-1 text-[11px] font-black text-slate-500 dark:text-slate-400">
                          <span className="h-px flex-1 bg-slate-200 dark:bg-slate-700" />
                          <span className="shrink-0 rounded-full bg-white/90 px-2 py-0.5 border border-slate-200 dark:bg-slate-900 dark:border-slate-700">
                            {dayLabelOf(n.ts)}
                          </span>
                          <span className="h-px flex-1 bg-slate-200 dark:bg-slate-700" />
                        </div>
                      )}
                      <div
                        key={n.id}
                        onClick={() => handleCardClick(n)}
                        className={`group relative rounded-[16px] border border-r-[5px] ${priorityBorder[n.priority]} p-2.5 transition cursor-pointer select-none ${
                          isRead
                            ? `${skin.cardRead} opacity-[0.82] hover:opacity-100`
                            : `${skin.card} shadow-[0_6px_18px_-14px_rgba(15,23,42,0.28)] hover:shadow-[0_10px_26px_-16px_rgba(15,23,42,0.4)]`
                        }`}
                      >
                        <div className="flex items-start gap-2.5">
                          <span className={`mt-0.5 w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${n.iconBg} dark:bg-slate-800 dark:border dark:border-slate-700/60`}>
                            <Icon className="w-4 h-4" />
                          </span>

                          <div className="flex-1 min-w-0">
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5 min-w-0">
                                  {!isRead && <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${priorityDot[n.priority]}`} title="غير مقروء" />}
                                  <span className={`text-[13px] leading-5 truncate ${isRead ? `font-bold ${skin.title} opacity-80` : `font-black ${skin.title}`}`}>
                                    {n.title}
                                  </span>
                                </div>
                                <div className={`mt-0.5 flex items-center gap-1.5 text-[10px] font-bold ${skin.meta}`}>
                                  <span className={`rounded-full px-1.5 py-[1px] text-[10px] font-black ${priorityChip[n.priority]}`}>{priorityLabel[n.priority]}</span>
                                  {n.actionLabel && <><span className="opacity-40">•</span><span>{n.actionLabel}</span></>}
                                  {n.ts && <><span className="opacity-40">•</span><span>{timeAgo(n.ts)}</span></>}
                                </div>
                              </div>

                              <div className="flex items-center gap-1 shrink-0 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity">
                                {!isRead && (
                                  <button
                                    type="button"
                                    onClick={(e) => markSingleRead(n, e)}
                                    className="w-7 h-7 rounded-lg text-slate-400 hover:text-blue-700 hover:bg-blue-50 dark:hover:bg-slate-800 dark:hover:text-blue-300 flex items-center justify-center transition cursor-pointer"
                                    title="تحديد كمقروء"
                                  >
                                    <Check className="w-4 h-4" />
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={(e) => dismissNotification(n, e)}
                                  className="w-7 h-7 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-slate-800 dark:hover:text-rose-300 flex items-center justify-center transition cursor-pointer"
                                  title="إخفاء الإشعار"
                                >
                                  <X className="w-4 h-4" />
                                </button>
                              </div>
                            </div>

                            <p className={`text-[12px] mt-1 leading-5 ${skin.detail} ${isRead ? 'opacity-70' : ''}`}>
                              {n.detail}
                            </p>

                            {n.items && n.items.length > 0 && (
                              <div className={`mt-2 rounded-lg border overflow-hidden ${skin.itemBox}`}>
                                {(expandedItems[n.id] ? n.items : n.items.slice(0, 3)).map((it, idx) => (
                                  <button
                                    key={it.id}
                                    type="button"
                                    onClick={(e) => handleItemClick(n, it, e)}
                                    className={`w-full flex items-center gap-2 px-2.5 py-2 text-right hover:bg-white dark:hover:bg-slate-800 transition cursor-pointer ${idx > 0 ? 'border-t border-slate-200/70 dark:border-slate-800' : ''}`}
                                  >
                                    <span className="flex-1 min-w-0">
                                      <span className={`block text-[11px] font-bold truncate ${skin.itemLabel}`}>{it.label}</span>
                                      {it.sub && <span className="block text-[10px] text-slate-500 dark:text-slate-400 truncate mt-0.5">{it.sub}</span>}
                                    </span>
                                    {it.value && <span className="text-[11px] font-black tabular-nums text-slate-700 dark:text-slate-200 shrink-0">{it.value}</span>}
                                    <span className={`text-[10px] font-bold shrink-0 ${skin.link}`}>{it.customerId ? 'فتح' : 'عرض'}</span>
                                  </button>
                                ))}
                                {n.items.length > 3 && (
                                  <button
                                    type="button"
                                    onClick={(e) => { e.stopPropagation(); setExpandedItems((m) => ({ ...m, [n.id]: !m[n.id] })); }}
                                    className={`w-full px-2.5 py-1.5 text-center text-[11px] font-black border-t border-slate-200/70 dark:border-slate-800 hover:bg-white dark:hover:bg-slate-800 cursor-pointer ${skin.link}`}
                                  >
                                    {expandedItems[n.id] ? 'عرض أقل' : `عرض الكل (${n.items.length})`}
                                  </button>
                                )}
                              </div>
                            )}

                            {(n.actionTab && n.actionLabel) && (
                              <div className="mt-1.5 flex items-center justify-between gap-2">
                                <span className={`inline-flex items-center gap-1 text-[11px] font-bold ${skin.link}`}>
                                  {n.actionLabel}
                                  <ChevronDown className="w-3.5 h-3.5 -rotate-90" />
                                </span>
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                      </React.Fragment>
                    );
                  })}
                </div>
              )}
            </div>

          </div>
        </>,
        document.body
      )}
    </div>
  );
};

export default InternalNotificationCenter;
