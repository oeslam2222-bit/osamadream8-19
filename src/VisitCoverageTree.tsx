/**
 * خريطة التغطية: الفرع ← المندوب ← المحافظة ← المنطقة.
 * كل سطر فيه: عدد العملاء، كام عميل اتزار في الفترة، نسبة التغطية، عدد الزيارات، التحصيل،
 * والمستحق على العملاء اللي ما اتزاروش. الضغط على أي سطر يفتح اللي تحته.
 *
 * وكمان «خطة النهارده»: من جدول الأيام الثابتة (visit_area_plans) — كل مندوب المفروض يزور
 * أنهي منطقة النهارده، كام عميل فيها، كام اتزار، وكام فات.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { CalendarDays, ChevronDown, MapPinned, RefreshCw } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { supabase } from '../services/supabaseService';
import { resolveCustomerDuesValue } from '../services/customerDues';
import { isCountedVisit } from '../services/visitResult';
import { formatCurrency } from '../services/invoiceService';
import type { Customer, CustomerVisit } from '../types';

type Period = 'month' | 'last30' | 'week' | 'today' | 'all';

const PERIODS: { id: Period; label: string }[] = [
  { id: 'month', label: 'الشهر ده' },
  { id: 'last30', label: 'آخر 30 يوم' },
  { id: 'week', label: 'آخر 7 أيام' },
  { id: 'today', label: 'النهارده' },
  { id: 'all', label: 'كل الفترات' },
];

const DAY_NAMES: Record<number, string> = { 6: 'السبت', 0: 'الأحد', 1: 'الإثنين', 2: 'الثلاثاء', 3: 'الأربعاء', 4: 'الخميس', 5: 'الجمعة' };

const isReal = (v?: string | null) => {
  const t = String(v || '').trim();
  return t.length >= 2 && !/^#(N\/A|REF!|VALUE!)/i.test(t) && !/^[\d\s\-_.]+$/.test(t);
};
const clean = (v?: string | null, fallback = 'غير محدد') => (isReal(v) ? String(v).replace(/\s+/g, ' ').trim() : fallback);
const key = (v?: string | null) => clean(v, '').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي');
const toIso = (d: Date) => {
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
};
const fmtMoney = (n: number) => (Math.abs(n) >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)} مليون` : formatCurrency(n));

interface Node {
  id: string;
  label: string;
  level: 0 | 1 | 2 | 3;
  customers: number;
  visited: number;
  visits: number;
  collected: number;
  unvisitedDue: number;
  children: Map<string, Node>;
  /** أيام الجدول الثابت (للمنطقة/المحافظة) */
  days?: Set<number>;
}

interface AreaPlanRow {
  rep_id: string;
  rep_name: string | null;
  governorate: string;
  region: string | null;
  plan_date: string;
  recurring?: boolean | null;
  weekdays?: number[] | null;
}

const newNode = (id: string, label: string, level: Node['level']): Node => ({
  id, label, level, customers: 0, visited: 0, visits: 0, collected: 0, unvisitedDue: 0, children: new Map(),
});

export const VisitCoverageTree: React.FC = () => {
  const { currentUser, users, getVisibleCustomers, getVisibleVisits } = useApp();
  const [period, setPeriod] = useState<Period>('month');
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [plans, setPlans] = useState<AreaPlanRow[]>([]);
  const [plansState, setPlansState] = useState<'loading' | 'ok' | 'missing' | 'error'>('loading');
  const [reloadTick, setReloadTick] = useState(0);

  const customers = useMemo<Customer[]>(() => (getVisibleCustomers ? getVisibleCustomers() : []), [getVisibleCustomers]);
  const visits = useMemo<CustomerVisit[]>(() => (getVisibleVisits ? getVisibleVisits() : []).filter(isCountedVisit), [getVisibleVisits]);
  const today = toIso(new Date());
  const todayDow = new Date(`${today}T12:00:00`).getDay();

  // ===== الجدول الثابت (لو الجدول موجود في قاعدة البيانات) =====
  useEffect(() => {
    let alive = true;
    (async () => {
      setPlansState('loading');
      try {
        let { data, error } = await supabase
          .from('visit_area_plans')
          .select('rep_id,rep_name,governorate,region,plan_date,recurring,weekdays')
          .or(`recurring.eq.true,plan_date.eq.${today}`);
        if (error && /recurring|weekdays|column/i.test(error.message || '')) {
          const r2 = await supabase.from('visit_area_plans').select('rep_id,rep_name,governorate,region,plan_date').eq('plan_date', today);
          data = r2.data as any;
          error = r2.error;
        }
        if (!alive) return;
        if (error) {
          setPlansState(error.code === '42P01' || /does not exist|schema cache/i.test(error.message || '') ? 'missing' : 'error');
          setPlans([]);
        } else {
          setPlans((data || []) as AreaPlanRow[]);
          setPlansState('ok');
        }
      } catch {
        if (alive) { setPlansState('error'); setPlans([]); }
      }
    })();
    return () => { alive = false; };
  }, [today, reloadTick]);

  const periodStart = useMemo(() => {
    const d = new Date();
    if (period === 'month') return `${today.slice(0, 7)}-01`;
    if (period === 'today') return today;
    if (period === 'week') { d.setDate(d.getDate() - 6); return toIso(d); }
    if (period === 'last30') { d.setDate(d.getDate() - 29); return toIso(d); }
    return '0000-00-00';
  }, [period, today]);

  // ===== الزيارات في الفترة لكل عميل =====
  const visitsByCustomer = useMemo(() => {
    const m = new Map<string, { n: number; collected: number }>();
    visits.forEach((v) => {
      const d = String(v.date || '').slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || d < periodStart || d > today) return;
      const k = String(v.customerId || v.customerCode || '');
      if (!k) return;
      const cur = m.get(k) || { n: 0, collected: 0 };
      cur.n += 1;
      cur.collected += Number(v.collectedAmount || 0);
      m.set(k, cur);
    });
    return m;
  }, [visits, periodStart, today]);

  // ===== أيام الجدول لكل (مندوب، محافظة، منطقة) =====
  const planDays = useMemo(() => {
    const m = new Map<string, Set<number>>();
    const repNameById = new Map((users || []).map((u) => [u.id, u.name] as const));
    plans.forEach((p) => {
      const rep = key(p.rep_name || repNameById.get(p.rep_id) || '');
      const days = p.recurring ? (p.weekdays || []) : [new Date(`${String(p.plan_date).slice(0, 10)}T12:00:00`).getDay()];
      [`${rep}|${key(p.governorate)}|`, `${rep}|${key(p.governorate)}|${key(p.region)}`].forEach((k) => {
        const s = m.get(k) || new Set<number>();
        days.forEach((d) => s.add(d));
        m.set(k, s);
      });
    });
    return m;
  }, [plans, users]);

  // ===== بناء الشجرة =====
  const tree = useMemo(() => {
    const root = newNode('root', 'الإجمالي', 0);
    customers.forEach((c) => {
      const branch = clean(c.branchName);
      const rep = clean(c.salesRepName || c.repName, 'بدون مندوب');
      const gov = clean(c.governorate);
      const region = clean(c.region || c.district);
      const v = visitsByCustomer.get(String(c.id)) || (c.code ? visitsByCustomer.get(String(c.code)) : undefined);
      const due = Math.max(0, resolveCustomerDuesValue(c));
      const path: [string, string, Node['level']][] = [
        [`b:${branch}`, branch, 0],
        [`r:${branch}|${rep}`, rep, 1],
        [`g:${branch}|${rep}|${gov}`, gov, 2],
        [`a:${branch}|${rep}|${gov}|${region}`, region, 3],
      ];
      const nodes: Node[] = [root];
      let parent = root;
      path.forEach(([id, label, level]) => {
        let n = parent.children.get(id);
        if (!n) { n = newNode(id, label, level); parent.children.set(id, n); }
        nodes.push(n);
        parent = n;
      });
      nodes.forEach((n) => {
        n.customers += 1;
        if (v) { n.visited += 1; n.visits += v.n; n.collected += v.collected; }
        else n.unvisitedDue += due;
      });
      // أيام الجدول على مستوى المحافظة والمنطقة
      const rk = key(rep);
      const gDays = planDays.get(`${rk}|${key(gov)}|`);
      const aDays = planDays.get(`${rk}|${key(gov)}|${key(region)}`) || gDays;
      if (gDays) nodes[3].days = gDays;
      if (aDays) nodes[4].days = aDays;
    });
    return root;
  }, [customers, visitsByCustomer, planDays]);

  // ===== خطة النهارده: مين المفروض يتزار ومين اتزار =====
  const todayPlan = useMemo(() => {
    if (plansState !== 'ok') return [];
    const repNameById = new Map((users || []).map((u) => [u.id, u.name] as const));
    const visitedToday = new Set<string>();
    visits.forEach((v) => {
      if (String(v.date || '').slice(0, 10) !== today) return;
      if (v.customerId) visitedToday.add(String(v.customerId));
      if (v.customerCode) visitedToday.add(String(v.customerCode));
    });
    const applies = (p: AreaPlanRow) =>
      p.recurring ? (p.weekdays || []).includes(todayDow) && String(p.plan_date).slice(0, 10) <= today : String(p.plan_date).slice(0, 10) === today;
    const rows = new Map<string, { rep: string; areas: string[]; planned: number; visited: number; missedDue: number }>();
    const seenArea = new Set<string>();
    const seenCustomer = new Set<string>();
    plans.filter(applies).forEach((p) => {
      const repName = p.rep_name || repNameById.get(p.rep_id) || 'مندوب';
      const rk = key(repName);
      const g = key(p.governorate);
      const r = p.region ? key(p.region) : '';
      // نفس المنطقة متسجلة مرتين لنفس المندوب (خطة يوم + جدول ثابت) → مرة واحدة بس
      if (seenArea.has(`${rk}|${g}|${r}`)) return;
      seenArea.add(`${rk}|${g}|${r}`);
      const pool = customers.filter(
        (c) => key(c.salesRepName || c.repName) === rk && key(c.governorate) === g && (!r || key(c.region || c.district) === r)
      );
      const row = rows.get(rk) || { rep: repName, areas: [], planned: 0, visited: 0, missedDue: 0 };
      row.areas.push(p.region ? `${p.governorate} / ${p.region}` : p.governorate);
      pool.forEach((c) => {
        const ck = `${rk}|${c.id}`;
        if (seenCustomer.has(ck)) return;
        seenCustomer.add(ck);
        row.planned += 1;
        if (visitedToday.has(String(c.id)) || (c.code && visitedToday.has(String(c.code)))) row.visited += 1;
        else row.missedDue += Math.max(0, resolveCustomerDuesValue(c));
      });
      rows.set(rk, row);
    });
    return Array.from(rows.values()).sort((a, b) => a.visited / Math.max(1, a.planned) - b.visited / Math.max(1, b.planned));
  }, [plans, plansState, users, visits, customers, today, todayDow]);

  const toggle = (id: string) => setOpen((o) => ({ ...o, [id]: !o[id] }));
  const pct = (n: Node) => (n.customers ? Math.round((n.visited / n.customers) * 100) : 0);
  const tone = (p: number) => (p >= 70 ? 'ok' : p >= 35 ? 'warn' : 'bad');

  const renderNode = (n: Node): React.ReactNode => {
    const p = pct(n);
    const kids = Array.from(n.children.values()).sort((a, b) => b.customers - a.customers);
    const isOpen = Boolean(open[n.id]);
    const canOpen = kids.length > 0;
    return (
      <li key={n.id} className={`vcov__node vcov__node--l${n.level}`}>
        <button type="button" className="vcov__row" onClick={() => canOpen && toggle(n.id)} aria-expanded={canOpen ? isOpen : undefined}>
          <span className="vcov__name">
            {canOpen && <ChevronDown className={`vcov__chev${isOpen ? ' is-open' : ''}`} />}
            <b>{n.label}</b>
            {n.days && n.days.size > 0 && (
              <em className="vcov__days" title="أيام الجدول الثابت">
                {Array.from(n.days).sort((a, b) => ((a + 1) % 7) - ((b + 1) % 7)).map((d) => DAY_NAMES[d]).join(' • ')}
              </em>
            )}
          </span>
          <span className={`vcov__pct vcov__pct--${tone(p)}`}>{p}%</span>
          <span className="vcov__bar"><i className={`vcov__fill--${tone(p)}`} style={{ width: `${p}%` }} /></span>
          <span className="vcov__meta">
            <span>{n.visited.toLocaleString('en-US')}/{n.customers.toLocaleString('en-US')} عميل</span>
            <span>{n.visits.toLocaleString('en-US')} زيارة</span>
            {n.collected > 0 && <span className="is-ok">تحصيل {fmtMoney(n.collected)}</span>}
            {n.unvisitedDue > 0 && <span className="is-bad">مستحق ما اتزارش {fmtMoney(n.unvisitedDue)}</span>}
          </span>
        </button>
        {canOpen && isOpen && <ul className="vcov__list">{kids.map(renderNode)}</ul>}
      </li>
    );
  };

  const branches = Array.from(tree.children.values()).sort((a, b) => b.customers - a.customers);
  const totalPct = pct(tree);
  const isRep = currentUser?.role === 'sales_rep';

  return (
    <div className="vcov space-y-3" dir="rtl">
      <section className="vcov__head tg-card">
        <div className="vcov__title">
          <span className="vcov__ico"><MapPinned className="w-4 h-4" /></span>
          <div>
            <h3>خريطة التغطية</h3>
            <p>الفرع ← المندوب ← المحافظة ← المنطقة • اضغط على أي سطر يفتح اللي تحته</p>
          </div>
        </div>
        <div className="vcov__periods" role="tablist">
          {PERIODS.map((p) => (
            <button key={p.id} type="button" role="tab" aria-selected={period === p.id} className={period === p.id ? 'is-on' : ''} onClick={() => setPeriod(p.id)}>
              {p.label}
            </button>
          ))}
        </div>
        <div className="vcov__kpis">
          <div><span>العملاء</span><b>{tree.customers.toLocaleString('en-US')}</b></div>
          <div><span>اتزاروا</span><b>{tree.visited.toLocaleString('en-US')} <small>({totalPct}%)</small></b></div>
          <div><span>الزيارات</span><b>{tree.visits.toLocaleString('en-US')}</b></div>
          <div className="is-bad"><span>مستحق على اللي ما اتزاروش</span><b>{fmtMoney(tree.unvisitedDue)}</b></div>
        </div>
      </section>

      {/* ===== خطة النهارده من الجدول الثابت ===== */}
      <section className="vcov__today tg-card">
        <div className="vcov__today-head">
          <span className="vcov__ico vcov__ico--teal"><CalendarDays className="w-4 h-4" /></span>
          <div className="min-w-0 flex-1">
            <h3>خطة النهارده ({DAY_NAMES[todayDow]})</h3>
            <p>من جدول الأيام الثابتة لكل منطقة: المفروض يتزار كام عميل، واتزار كام، وكام فات</p>
          </div>
          <button type="button" className="vcov__refresh" onClick={() => setReloadTick((t) => t + 1)} aria-label="تحديث">
            <RefreshCw className="w-4 h-4" />
          </button>
        </div>
        {plansState === 'loading' ? (
          <div className="vcov__empty">جاري تحميل الجدول…</div>
        ) : plansState === 'missing' ? (
          <div className="vcov__empty">جدول خطة المناطق لسه ما اتعملش في قاعدة البيانات. شغّل سكريبت visit_area_plans.sql.</div>
        ) : plansState === 'error' ? (
          <div className="vcov__empty">تعذر تحميل الجدول. جرّب «تحديث».</div>
        ) : todayPlan.length === 0 ? (
          <div className="vcov__empty">
            مفيش مناطق متحددة للنهارده. حدد لكل منطقة أيامها الثابتة من «خطة المناطق اليومية» في تاب الزيارات
            (اختار «جدول أسبوعي» والأيام).
          </div>
        ) : (
          <ul className="vcov__plan">
            {todayPlan.map((r) => {
              const p = r.planned ? Math.round((r.visited / r.planned) * 100) : 0;
              return (
                <li key={r.rep} className="vcov__plan-row">
                  <div className="vcov__plan-top">
                    <b>{r.rep}</b>
                    <span className={`vcov__pct vcov__pct--${tone(p)}`}>{r.visited}/{r.planned}</span>
                  </div>
                  <div className="vcov__plan-areas">{r.areas.join(' • ')}</div>
                  <span className="vcov__bar"><i className={`vcov__fill--${tone(p)}`} style={{ width: `${p}%` }} /></span>
                  {r.planned - r.visited > 0 && (
                    <div className="vcov__plan-miss">
                      فات {r.planned - r.visited} عميل{r.missedDue > 0 ? ` • عليهم مستحق ${fmtMoney(r.missedDue)}` : ''}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* ===== الشجرة ===== */}
      <section className="vcov__tree tg-card">
        {branches.length === 0 ? (
          <div className="vcov__empty">مفيش عملاء في النطاق الحالي.</div>
        ) : (
          <ul className="vcov__list vcov__list--root">{(isRep && branches.length === 1 ? Array.from(branches[0].children.values()) : branches).map(renderNode)}</ul>
        )}
      </section>
    </div>
  );
};

export default VisitCoverageTree;
