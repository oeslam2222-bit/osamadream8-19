/**
 * إشعارات "الجديد بس" — بدل ما نعرض نفس التنبيه كل يوم.
 *
 * الفكرة: نحفظ صورة (snapshot) من البيانات عند كل مستخدم/قطاع في localStorage.
 * لما البيانات تتغير نقارنها بالصورة القديمة، ونطلع "حدث" بس للحاجات اللي اتغيرت فعلاً:
 *   - عملاء اتغيرت مديونيتهم أو مستحقاتهم
 *   - زيارات جديدة اتسجلت
 *   - مرتجعات جديدة أو حالتها اتغيرت
 *   - التارجت اتحدّث
 *   - توقعات التحصيل الأسبوعية اتبعتت / اتعتمدت / اتطلب فيها تعديل
 * أول مرة (مفيش صورة قديمة) بنحفظ الصورة بس من غير إشعارات، عشان مايطلعش كل حاجة "جديدة".
 */
import type { Customer, CollectionForecastRecord, TargetRecord } from '../types';
import { resolveCustomerBalanceValue, resolveCustomerDuesValue } from './customerDues';
import { computeTargetMilestones, resolveLatestTargetPeriod } from './executiveAlertsService';

export type EventKind =
  | 'customer'
  | 'visit'
  | 'return'
  | 'target'
  | 'forecast'
  | 'order'
  | 'debt_limit'
  | 'target_pace';

export interface EventItem {
  id: string;
  label: string;
  sub?: string;
  value?: string;
  customerId?: string;
}

export interface NotifEvent {
  id: string;
  kind: EventKind;
  priority: 'high' | 'medium' | 'low';
  title: string;
  detail: string;
  ts: number;
  actionTab?: string;
  actionSub?: string;
  actionLabel?: string;
  items?: EventItem[];
}

interface Snapshot {
  v: 1 | 2 | 3;
  customers: Record<string, [number, number]>; // id -> [مديونية, مستحق]
  visits: string[];                             // ids الزيارات (غير المرتجعات)
  returns: Record<string, string>;              // id -> الحالة
  target: string;                               // بصمة التارجت للشهر الحالي
  forecasts: Record<string, string>;            // id -> الحالة
  orders?: Record<string, string>;              // id -> status|lifecycle|d365No|d365Status|syncStatus
  creditExceededIds?: string[];                 // ids العملاء المتجاوزين للحد الائتماني
  targetMilestones?: Record<string, 'approaching' | 'achieved'>; // key -> milestone stage
}

interface Store {
  snap?: Snapshot;
  events: NotifEvent[];
}

const KEY_PREFIX = 'tantawy_notif_events_v1';
/** حالات الطلبية اللي لسه مستنية مراجعة/اعتماد. */
const PENDING_ORDER_STATUSES = new Set([
  'قيد مراجعة المشرف',
  'قيد المراجعة',
  'معلقة بانتظار اعتماد الفرع',
  'في انتظار اعتماد الإدارة',
]);

/** بصمة الحدث لمنع التكرار: النوع + العنوان من غير أرقام + العناصر. */
export function eventSignature(e: { kind: string; title: string; items?: Array<{ id: string }> }): string {
  const ids = (e.items || []).map((i) => String(i.id)).sort().join(',');
  return `${e.kind}|${String(e.title).replace(/[0-9٠-٩]+/g, '#')}|${ids}`;
}

const MAX_EVENTS = 40;
const MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
/** لو أكتر من كده اتغير مرة واحدة غالباً ده تحميل/رفع شيت كامل — نعمل إشعار مجمّع واحد */
const ITEMS_IN_EVENT = 30;

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n) : 0;
};

export const customerDebt = (c: Customer): number => num(resolveCustomerBalanceValue(c));
export const customerDue = (c: Customer): number => num(resolveCustomerDuesValue(c));

const storeKey = (userId: string, sector: string) => `${KEY_PREFIX}_${userId}_${sector}`;

export const loadStore = (userId: string, sector: string): Store => {
  try {
    const raw = localStorage.getItem(storeKey(userId, sector));
    if (raw) {
      const s = JSON.parse(raw) as Store;
      if (Array.isArray(s.events)) return s;
    }
  } catch {
    /* ignore */
  }
  return { events: [] };
};

const saveStore = (userId: string, sector: string, store: Store) => {
  try {
    localStorage.setItem(storeKey(userId, sector), JSON.stringify(store));
  } catch {
    // المساحة خلصت: نحتفظ بالأحداث ونسيب الصورة تتبني من جديد المرة الجاية
    try {
      localStorage.setItem(storeKey(userId, sector), JSON.stringify({ events: store.events }));
    } catch {
      /* ignore */
    }
  }
};

interface VisitLike {
  id: string;
  customerId?: string;
  customerName?: string;
  repName?: string;
  date?: string;
  status?: string;
  isReturn?: boolean;
  returnStatus?: string;
  returnValue?: number;
  collectedAmount?: number;
}

interface TargetLike {
  year: number;
  month: number;
  salesTarget?: number;
  collectionTarget?: number;
  updatedAt?: string;
}

export interface InvoiceLike {
  id: string;
  invoiceNumber?: string;
  customerId?: string;
  customerName?: string;
  repId?: string;
  repName?: string;
  branchName?: string;
  status?: string;
  lifecycleState?: string;
  dynamicsOrderNo?: string;
  dynamicsStatus?: string;
  d365Status?: string;
  estimatedGrandTotal?: number;
}

export interface SnapshotInput {
  customers: Customer[];
  visits: VisitLike[];
  targets: TargetLike[];
  forecasts: CollectionForecastRecord[];
  invoices?: InvoiceLike[];
  year: number;
  month: number;
  monthLabel: string;
  fmt: (n: number) => string;
}

const orderSig = (inv: InvoiceLike): string =>
  [
    String(inv.status || ''),
    String(inv.lifecycleState || ''),
    String(inv.dynamicsOrderNo || ''),
    String(inv.d365Status || ''),
    String(inv.dynamicsStatus || ''),
  ].join('|');

const buildSnapshot = (inp: SnapshotInput): Snapshot => {
  const customers: Snapshot['customers'] = {};
  const creditExceededIds: string[] = [];
  inp.customers.forEach((c) => {
    if (!c?.id) return;
    const debt = customerDebt(c);
    customers[String(c.id)] = [debt, customerDue(c)];
    const limit = Number(c.creditLimit || 0) || 0;
    if (limit > 0 && debt > limit) {
      creditExceededIds.push(String(c.id));
    }
  });
  const visits: string[] = [];
  const returns: Snapshot['returns'] = {};
  inp.visits.forEach((v) => {
    if (!v?.id) return;
    if (v.isReturn) returns[String(v.id)] = String(v.returnStatus || '');
    else visits.push(String(v.id));
  });
  const mt = inp.targets.filter((t) => t.year === inp.year && t.month === inp.month);
  const target = mt.length
    ? `${inp.year}-${inp.month}|${mt.length}|${mt.reduce((s, t) => s + num(t.salesTarget), 0)}|${mt.reduce((s, t) => s + num(t.collectionTarget), 0)}`
    : '';
  const period = resolveLatestTargetPeriod(inp.targets as TargetRecord[], inp.year, inp.month);
  const milestoneSummary = computeTargetMilestones(inp.targets as TargetRecord[], period.year, period.month);
  const targetMilestones: Record<string, 'approaching' | 'achieved'> = {};
  [...milestoneSummary.approaching, ...milestoneSummary.achieved].forEach((m) => {
    targetMilestones[m.id] = m.stage;
  });

  const forecasts: Snapshot['forecasts'] = {};
  inp.forecasts.forEach((f) => {
    if (f?.id) forecasts[String(f.id)] = String(f.status || '');
  });
  const orders: Record<string, string> = {};
  (inp.invoices || []).forEach((inv) => {
    if (inv?.id) orders[String(inv.id)] = orderSig(inv);
  });
  return {
    v: 3,
    customers,
    visits,
    returns,
    target,
    forecasts,
    orders,
    creditExceededIds,
    targetMilestones,
  };
};

const signed = (n: number, fmt: (n: number) => string) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${fmt(Math.abs(n))}`;

/**
 * يقارن البيانات الحالية بالصورة المحفوظة، يضيف الأحداث الجديدة ويحفظ الصورة الجديدة.
 * بيرجّع قايمة الأحداث (الأحدث الأول).
 */
export const detectChanges = (
  userId: string,
  sector: string,
  inp: SnapshotInput,
  opts: { isManager: boolean; isRep: boolean; repId?: string; repName?: string },
): NotifEvent[] => {
  const store = loadStore(userId, sector);
  const next = buildSnapshot(inp);
  const prev = store.snap;
  const now = Date.now();
  const fresh: NotifEvent[] = [];
  const stamp = new Date(now).toISOString().slice(0, 16);

  if (prev && (prev.v === 1 || prev.v === 2 || prev.v === 3)) {
    // ===== العملاء: تغيّر المديونية أو المستحق =====
    // بنقارن العملاء الموجودين في الصورتين بس (عميل ظهر أو اختفى غالباً تغيير فلتر/قطاع مش حدث)
    const byId = new Map(inp.customers.map((c) => [String(c.id), c] as const));
    const changed: { c: Customer; dDebt: number; dDue: number }[] = [];
    Object.entries(next.customers).forEach(([id, [debt, due]]) => {
      const old = prev.customers[id];
      if (!old) return;
      const dDebt = debt - old[0];
      const dDue = due - old[1];
      if (Math.abs(dDebt) >= 1 || Math.abs(dDue) >= 1) {
        const c = byId.get(id);
        if (c) changed.push({ c, dDebt, dDue });
      }
    });
    if (changed.length > 0) {
      changed.sort((a, b) => Math.abs(b.dDue) + Math.abs(b.dDebt) - (Math.abs(a.dDue) + Math.abs(a.dDebt)));
      const dueUp = changed.filter((x) => x.dDue > 0).length;
      const totalDue = changed.reduce((s, x) => s + x.dDue, 0);
      const totalDebt = changed.reduce((s, x) => s + x.dDebt, 0);
      fresh.push({
        id: `ev-cust-${stamp}-${changed.length}`,
        kind: 'customer',
        priority: dueUp > 0 ? 'medium' : 'low',
        title: `${changed.length} عميل اتغيرت مديونيتهم أو مستحقاتهم`,
        detail: [totalDebt ? `المديونية ${signed(totalDebt, inp.fmt)}` : '', totalDue ? `المستحق ${signed(totalDue, inp.fmt)}` : ''].filter(Boolean).join(' • ') || 'اتغيرت الأرقام ورجعت لنفس الإجمالي',
        ts: now,
        actionTab: 'all_customers',
        actionLabel: 'العملاء',
        items: changed.slice(0, ITEMS_IN_EVENT).map(({ c, dDebt, dDue }) => ({
          id: String(c.id),
          label: c.name || c.code || 'عميل',
          sub: [
            dDebt ? `مديونية ${signed(dDebt, inp.fmt)}` : '',
            dDue ? `مستحق ${signed(dDue, inp.fmt)}` : '',
          ].filter(Boolean).join(' • '),
          value: inp.fmt(customerDue(c)),
          customerId: String(c.id),
        })),
      });
    }

    // ===== تنبيه جديد: عملاء تجاوزوا الحد الائتماني =====
    if (Array.isArray(prev.creditExceededIds)) {
      const prevExceeded = new Set(prev.creditExceededIds);
      const newlyExceeded = (next.creditExceededIds || [])
        .filter((id) => !prevExceeded.has(id))
        .map((id) => byId.get(id))
        .filter((c): c is Customer => Boolean(c));
      if (newlyExceeded.length > 0) {
        const totalOverage = newlyExceeded.reduce(
          (s, c) => s + Math.max(0, customerDebt(c) - Number(c.creditLimit || 0)),
          0
        );
        fresh.push({
          id: `ev-debt-limit-${stamp}-${newlyExceeded.length}`,
          kind: 'debt_limit',
          priority: 'high',
          title: `تجاوز حد المديونية لـ ${newlyExceeded.length} عميل`,
          detail: `إجمالي التجاوز ${inp.fmt(totalOverage)} — راجع التحصيل قبل أي طلبية جديدة`,
          ts: now,
          actionTab: 'all_customers',
          actionLabel: 'مراجعة المديونية',
          items: newlyExceeded.slice(0, ITEMS_IN_EVENT).map((c) => {
            const debt = customerDebt(c);
            const limit = Number(c.creditLimit || 0);
            return {
              id: String(c.id),
              label: c.name || c.code || 'عميل',
              sub: `الحد ${inp.fmt(limit)} • الرصيد ${inp.fmt(debt)}`,
              value: `+${inp.fmt(Math.max(0, debt - limit))}`,
              customerId: String(c.id),
            };
          }),
        });
      }
    }

    // ===== زيارات جديدة =====
    const prevVisits = new Set(prev.visits);
    if (prevVisits.size > 0) {
      const newVisits = inp.visits.filter((v) => v?.id && !v.isReturn && !prevVisits.has(String(v.id)));
      if (newVisits.length > 0) {
        const collected = newVisits.reduce((s, v) => s + num(v.collectedAmount), 0);
        const reps = new Set(newVisits.map((v) => v.repName).filter(Boolean));
        fresh.push({
          id: `ev-visit-${stamp}-${newVisits.length}`,
          kind: 'visit',
          priority: 'low',
          title: `${newVisits.length} زيارة جديدة اتسجلت`,
          detail: `${opts.isRep ? '' : `${reps.size} مندوب • `}تحصيل مسجل ${inp.fmt(collected)}`,
          ts: now,
          actionTab: 'visits',
          actionLabel: 'الزيارات',
          items: newVisits.slice(0, ITEMS_IN_EVENT).map((v) => ({
            id: String(v.id),
            label: v.customerName || 'عميل',
            sub: [v.repName, v.date, v.status].filter(Boolean).join(' • '),
            value: num(v.collectedAmount) ? inp.fmt(num(v.collectedAmount)) : undefined,
            customerId: v.customerId || undefined,
          })),
        });
      }
    }

    // ===== مرتجعات جديدة أو اتغيرت حالتها =====
    const retNew: VisitLike[] = [];
    const retMoved: VisitLike[] = [];
    inp.visits.forEach((v) => {
      if (!v?.id || !v.isReturn) return;
      const old = prev.returns[String(v.id)];
      if (old === undefined) {
        if (Object.keys(prev.returns).length > 0 || prevVisits.size > 0) retNew.push(v);
      } else if (old !== String(v.returnStatus || '')) retMoved.push(v);
    });
    if (retNew.length + retMoved.length > 0) {
      const val = retNew.reduce((s, v) => s + num(v.returnValue), 0);
      fresh.push({
        id: `ev-ret-${stamp}-${retNew.length}-${retMoved.length}`,
        kind: 'return',
        priority: retNew.length > 0 && opts.isManager ? 'high' : 'medium',
        title: retNew.length > 0
          ? `${retNew.length} مرتجع جديد${retMoved.length ? ` • ${retMoved.length} اتغيرت حالته` : ''}`
          : `${retMoved.length} مرتجع اتغيرت حالته`,
        detail: retNew.length > 0 ? `قيمة المرتجعات الجديدة ${inp.fmt(val)}` : 'تابع المرحلة الجديدة لكل مرتجع',
        ts: now,
        actionTab: 'returns',
        actionLabel: 'المرتجعات',
        items: [...retNew, ...retMoved].slice(0, ITEMS_IN_EVENT).map((v) => ({
          id: String(v.id),
          label: v.customerName || 'عميل',
          sub: [v.repName, v.returnStatus].filter(Boolean).join(' • '),
          value: num(v.returnValue) ? inp.fmt(num(v.returnValue)) : undefined,
          customerId: v.customerId || undefined,
        })),
      });
    }

    // ===== التارجت اتحدّث + الاقتراب / تحقيق الهدف =====
    if (next.target && next.target !== prev.target) {
      const mt = inp.targets.filter((t) => t.year === inp.year && t.month === inp.month);
      const sales = mt.reduce((s, t) => s + num(t.salesTarget), 0);
      const coll = mt.reduce((s, t) => s + num(t.collectionTarget), 0);
      fresh.push({
        id: `ev-target-${next.target}`,
        kind: 'target',
        priority: 'medium',
        title: prev.target ? `تارجت ${inp.monthLabel} اتحدّث 🎯` : `نزل تارجت ${inp.monthLabel} 🎯`,
        detail: `بيع ${inp.fmt(sales)} • تحصيل ${inp.fmt(coll)}`,
        ts: now,
        actionTab: 'targets',
        actionLabel: 'التارجت',
      });
    }

    if (prev.targetMilestones && next.targetMilestones) {
      const period = resolveLatestTargetPeriod(inp.targets as TargetRecord[], inp.year, inp.month);
      const ms = computeTargetMilestones(inp.targets as TargetRecord[], period.year, period.month);
      const newlyAchieved = ms.achieved.filter((m) => prev.targetMilestones?.[m.id] !== 'achieved');
      const newlyApproaching = ms.approaching.filter((m) => !prev.targetMilestones?.[m.id]);

      if (newlyAchieved.length > 0) {
        fresh.push({
          id: `ev-target-done-${stamp}-${newlyAchieved.length}`,
          kind: 'target_pace',
          priority: 'medium',
          title: opts.isRep
            ? `حققت 100% من الهدف (${newlyAchieved.map((m) => (m.metric === 'sales' ? 'المبيعات' : 'التحصيل')).join(' و')})`
            : `${newlyAchieved.length} بند هدف تم تحقيقه بالكامل (100%+)`,
          detail: 'أداء مكتمل في فترة التارجت الحالية',
          ts: now,
          actionTab: 'targets',
          actionLabel: 'عرض الأهداف',
          items: newlyAchieved.slice(0, ITEMS_IN_EVENT).map((m) => ({
            id: m.id,
            label: `${m.repName} (${m.metric === 'sales' ? 'مبيعات' : 'تحصيل'})`,
            sub: `${m.branch} • محقق ${inp.fmt(m.achieved)} من ${inp.fmt(m.target)}`,
            value: `${m.percent}%`,
          })),
        });
      }

      if (newlyApproaching.length > 0) {
        fresh.push({
          id: `ev-target-near-${stamp}-${newlyApproaching.length}`,
          kind: 'target_pace',
          priority: 'medium',
          title: opts.isRep
            ? `اقتربت من تحقيق الهدف (${newlyApproaching[0].percent}%)`
            : `${newlyApproaching.length} مندوب/هدف اقترب من التحقيق (85%+)`,
          detail: opts.isRep
            ? `المتبقي ${inp.fmt(newlyApproaching[0].remaining)} لإغلاق الهدف`
            : 'فرصة قريبة لإغلاق الأهداف الشهرية',
          ts: now,
          actionTab: 'targets',
          actionLabel: 'متابعة التارجت',
          items: newlyApproaching.slice(0, ITEMS_IN_EVENT).map((m) => ({
            id: m.id,
            label: `${m.repName} (${m.metric === 'sales' ? 'مبيعات' : 'تحصيل'})`,
            sub: `${m.branch} • متبقي ${inp.fmt(m.remaining)}`,
            value: `${m.percent}%`,
          })),
        });
      }
    }

    // ===== توقعات التحصيل الأسبوعية =====
    const fcChanged = inp.forecasts.filter((f) => f?.id && prev.forecasts[String(f.id)] !== String(f.status || ''));
    if (fcChanged.length > 0) {
      const mine = (f: CollectionForecastRecord) => f.repId === opts.repId || f.repName === opts.repName;
      const submitted = fcChanged.filter((f) => f.status === 'submitted');
      const approved = fcChanged.filter((f) => f.status === 'approved' && (!opts.isRep || mine(f)));
      const changeReq = fcChanged.filter((f) => f.status === 'change_requested' && (!opts.isRep || mine(f)));
      const add = (list: CollectionForecastRecord[], key: string, title: string, priority: NotifEvent['priority'], detail: string) => {
        if (!list.length) return;
        fresh.push({
          id: `ev-fc-${key}-${stamp}-${list.length}`,
          kind: 'forecast',
          priority,
          title,
          detail,
          ts: now,
          actionTab: 'collection',
          actionSub: 'forecast',
          actionLabel: 'توقعات التحصيل',
          items: list.slice(0, ITEMS_IN_EVENT).map((f) => ({
            id: String(f.id),
            label: f.customerName || f.repName,
            sub: [f.repName, f.weekIndex ? `أسبوع ${f.weekIndex}` : 'شهري'].filter(Boolean).join(' • '),
            value: inp.fmt(num(f.collectionForecast)),
            customerId: f.customerId || undefined,
          })),
        });
      };
      const sum = (l: CollectionForecastRecord[]) => inp.fmt(l.reduce((s, f) => s + num(f.collectionForecast), 0));
      if (opts.isManager) {
        const reps = new Set(submitted.map((f) => f.repName));
        add(submitted, 'sub', `${reps.size} مندوب بعتوا توقع التحصيل الأسبوعي`, 'high', `${submitted.length} سطر • إجمالي ${sum(submitted)} — مستني اعتمادك`);
      }
      add(changeReq, 'chg', `مطلوب تعديل في توقع التحصيل (${changeReq.length})`, 'high', changeReq[0]?.changeRequestNote ? `ملاحظة: ${changeReq[0].changeRequestNote}` : 'راجع التوقع وابعته تاني');
      if (opts.isRep) add(approved, 'ok', 'تم اعتماد توقع التحصيل بتاعك ✅', 'low', `${approved.length} سطر • إجمالي ${sum(approved)}`);
    }

    // ===== أوامر البيع والاعتمادات وتتبع Dynamics 365 =====
    if (prev.orders && Array.isArray(inp.invoices) && inp.invoices.length > 0) {
      const prevOrders = prev.orders;
      const newOrders: InvoiceLike[] = [];
      const stage1Approved: InvoiceLike[] = [];
      const finalApproved: InvoiceLike[] = [];
      const d365Updated: InvoiceLike[] = [];
      const rejectedOrFailed: InvoiceLike[] = [];

      inp.invoices.forEach((inv) => {
        if (!inv?.id) return;
        const id = String(inv.id);
        const oldSig = prevOrders[id];
        const curSig = next.orders?.[id];
        if (!curSig) return;

        if (oldSig === undefined) {
          // «طلبية جديدة بانتظار المراجعة» = اللي لسه مستنية اعتماد بس. طلبية
          // اتشافت لأول مرة وهي معتمدة/ملغاة (بعد تحميل أو مزامنة) مش «جديدة
          // بانتظار المراجعة» — كانت بتظهر في نفس الإشعار بالغلط.
          if (PENDING_ORDER_STATUSES.has(String(inv.status || ''))) newOrders.push(inv);
          return;
        }
        if (oldSig === curSig) return;

        const [oldStatus, , oldD365No, oldD365Status, oldDynStatus] = oldSig.split('|');
        const st = String(inv.status || '');
        const d365No = String(inv.dynamicsOrderNo || '');
        const d365St = String(inv.d365Status || '');
        const dynSt = String(inv.dynamicsStatus || '');

        if (st === 'مرفوضة / ملغاة' || st === 'ملغاة' || (dynSt === 'failed' && oldDynStatus !== 'failed')) {
          rejectedOrFailed.push(inv);
        } else if ((d365No && !oldD365No) || (d365St && d365St !== oldD365Status)) {
          d365Updated.push(inv);
        } else if (st === 'معتمدة' && oldStatus !== 'معتمدة') {
          finalApproved.push(inv);
        } else if (st === 'في انتظار اعتماد الإدارة' && oldStatus !== 'في انتظار اعتماد الإدارة') {
          stage1Approved.push(inv);
        }
      });

      const toOrderItems = (list: InvoiceLike[]): EventItem[] =>
        list.slice(0, ITEMS_IN_EVENT).map((inv) => ({
          id: String(inv.id),
          label: inv.customerName || `طلب #${inv.invoiceNumber || inv.id}`,
          sub: [
            inv.invoiceNumber ? `#${inv.invoiceNumber}` : '',
            inv.dynamicsOrderNo ? `D365: ${inv.dynamicsOrderNo}` : '',
            inv.d365Status || inv.status || '',
          ].filter(Boolean).join(' • '),
          value: inv.estimatedGrandTotal ? inp.fmt(num(inv.estimatedGrandTotal)) : undefined,
          customerId: inv.customerId || undefined,
        }));

      if (opts.isManager && newOrders.length > 0) {
        fresh.push({
          id: `ev-ord-new-${stamp}-${newOrders.length}`,
          kind: 'order',
          priority: 'high',
          title: `${newOrders.length} طلبية جديدة بانتظار المراجعة والاعتماد`,
          detail: `الفرع/المسار: ${newOrders[0]?.branchName || 'نشط'}`,
          ts: now,
          actionTab: 'invoices',
          actionLabel: 'أوامر البيع',
          items: toOrderItems(newOrders),
        });
      }

      if (stage1Approved.length > 0) {
        fresh.push({
          id: `ev-ord-st1-${stamp}-${stage1Approved.length}`,
          kind: 'order',
          priority: 'medium',
          title: opts.isRep
            ? `${stage1Approved.length} طلبية اجتازت اعتماد المشرف/مدير الفرع`
            : `${stage1Approved.length} طلبية محالة لاعتماد الإدارة النهائي`,
          detail: 'في انتظار اعتماد الإدارة للإرسال إلى Dynamics 365',
          ts: now,
          actionTab: 'invoices',
          actionLabel: 'أوامر البيع',
          items: toOrderItems(stage1Approved),
        });
      }

      if (finalApproved.length > 0) {
        fresh.push({
          id: `ev-ord-adm-${stamp}-${finalApproved.length}`,
          kind: 'order',
          priority: 'medium',
          title: `تم الاعتماد النهائي لـ ${finalApproved.length} طلبية`,
          detail: opts.isRep ? 'جاهزة للتجهيز والإرسال على Dynamics' : 'معتمدة من الإدارة ومتاحة للمتابعة',
          ts: now,
          actionTab: 'invoices',
          actionLabel: 'أوامر البيع',
          items: toOrderItems(finalApproved),
        });
      }

      if (d365Updated.length > 0) {
        fresh.push({
          id: `ev-ord-d365-${stamp}-${d365Updated.length}`,
          kind: 'order',
          priority: 'medium',
          title: `تحديث Dynamics 365 على ${d365Updated.length} أمر بيع`,
          detail: 'متابعة حالة أمر البيع والفاتورة والتسليم للعميل',
          ts: now,
          actionTab: 'invoices',
          actionLabel: 'تتبع الأوامر',
          items: toOrderItems(d365Updated),
        });
      }

      if (rejectedOrFailed.length > 0) {
        fresh.push({
          id: `ev-ord-rej-${stamp}-${rejectedOrFailed.length}`,
          kind: 'order',
          priority: 'high',
          title: `${rejectedOrFailed.length} طلبية مرفوضة أو تعثّر إرسالها`,
          detail: 'راجع السبب وتابع مع العميل أو الإدارة',
          ts: now,
          actionTab: 'invoices',
          actionLabel: 'مراجعة الأوامر',
          items: toOrderItems(rejectedOrFailed),
        });
      }
    }
  }

  // منع التكرار: حدث جديد بنفس النوع والعنوان (من غير الأرقام) ونفس العناصر
  // بيحل مكان القديم بدل ما يتضاف جنبه.
  const freshSigs = new Set(fresh.map(eventSignature));
  const events = [...fresh, ...store.events.filter((e) => !freshSigs.has(eventSignature(e)))]
    .filter((e) => now - e.ts < MAX_AGE_MS)
    .slice(0, MAX_EVENTS);
  saveStore(userId, sector, { snap: next, events });
  return events;
};
