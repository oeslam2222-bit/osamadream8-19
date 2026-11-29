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
import type { Customer, CollectionForecastRecord } from '../types';

export type EventKind = 'customer' | 'visit' | 'return' | 'target' | 'forecast';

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
  v: 1;
  customers: Record<string, [number, number]>; // id -> [مديونية, مستحق]
  visits: string[];                             // ids الزيارات (غير المرتجعات)
  returns: Record<string, string>;              // id -> الحالة
  target: string;                               // بصمة التارجت للشهر الحالي
  forecasts: Record<string, string>;            // id -> الحالة
}

interface Store {
  snap?: Snapshot;
  events: NotifEvent[];
}

const KEY_PREFIX = 'tantawy_notif_events_v1';
const MAX_EVENTS = 40;
const MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
/** لو أكتر من كده اتغير مرة واحدة غالباً ده تحميل/رفع شيت كامل — نعمل إشعار مجمّع واحد */
const ITEMS_IN_EVENT = 30;

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n) : 0;
};

export const customerDebt = (c: Customer): number => num(c.currentBalance ?? c.balance ?? 0);
export const customerDue = (c: Customer): number => num(c.totalOverdueAndDue ?? c.overdueBalance ?? 0);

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

export interface SnapshotInput {
  customers: Customer[];
  visits: VisitLike[];
  targets: TargetLike[];
  forecasts: CollectionForecastRecord[];
  year: number;
  month: number;
  monthLabel: string;
  fmt: (n: number) => string;
}

const buildSnapshot = (inp: SnapshotInput): Snapshot => {
  const customers: Snapshot['customers'] = {};
  inp.customers.forEach((c) => {
    if (c?.id) customers[String(c.id)] = [customerDebt(c), customerDue(c)];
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
  const forecasts: Snapshot['forecasts'] = {};
  inp.forecasts.forEach((f) => {
    if (f?.id) forecasts[String(f.id)] = String(f.status || '');
  });
  return { v: 1, customers, visits, returns, target, forecasts };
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

  if (prev && prev.v === 1) {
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

    // ===== التارجت اتحدّث =====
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
  }

  const events = [...fresh, ...store.events]
    .filter((e) => now - e.ts < MAX_AGE_MS)
    .slice(0, MAX_EVENTS);
  saveStore(userId, sector, { snap: next, events });
  return events;
};
