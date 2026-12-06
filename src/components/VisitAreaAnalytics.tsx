import React, { useMemo, useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { normalizeArabicText } from '../services/arabicMatchingService';
import { canManageTabGrants, defaultTabAccess, resolveTabAccess, useTabGrantsAdmin } from '../services/tabGrantsService';
import type { Customer, CustomerVisit } from '../types';
import { visitFlags, isSuccessful, isCountedVisit } from '../services/visitResult';
import '../styles/visit-plan.css';

const TIERS = ['مميز', 'راقي', 'متوسط', 'عادي'] as const;
const NONE = 'غير محدد';

interface Agg {
  key: string;
  customers: number;
  tiers: Record<string, number>;
  visitedCustomers: number;
  visits: number;
  collected: number;
  orders: number;
  returns: number;
  flagged: number;
  unpinned: number;
}

const emptyAgg = (key: string): Agg => ({
  key, customers: 0, tiers: {}, visitedCustomers: 0, visits: 0, collected: 0, orders: 0, returns: 0, flagged: 0, unpinned: 0,
});

const fmt = (n: number) => Math.round(n).toLocaleString('en-US');
const monthStart = (d: string) => `${d.slice(0, 7)}-01`;

const Donut: React.FC<{ slices: { label: string; value: number; color: string }[]; center: string; sub: string }> = ({ slices, center, sub }) => {
  const total = slices.reduce((a, b) => a + b.value, 0) || 1;
  const R = 52;
  const C = 2 * Math.PI * R;
  let acc = 0;
  return (
    <div className="vaa-donut">
      <svg viewBox="0 0 140 140" width="160" height="160" role="img" aria-label="رسم دائري لنتائج الزيارات">
        <circle cx="70" cy="70" r={R} fill="none" stroke="rgba(148,163,184,.2)" strokeWidth="22" />
        {slices.filter((x) => x.value > 0).map((x) => {
          const len = (x.value / total) * C;
          const el = (
            <circle key={x.label} cx="70" cy="70" r={R} fill="none" stroke={x.color} strokeWidth="22"
              strokeDasharray={`${len} ${C - len}`} strokeDashoffset={-acc} transform="rotate(-90 70 70)" />
          );
          acc += len;
          return el;
        })}
        <text x="70" y="68" textAnchor="middle" fontSize="20" fontWeight="900" fill="currentColor">{center}</text>
        <text x="70" y="86" textAnchor="middle" fontSize="11" fontWeight="700" fill="currentColor" opacity=".7">{sub}</text>
      </svg>
      <div className="vaa-legend">
        {slices.map((x) => (
          <div key={x.label} className="vaa-legend__i">
            <i style={{ background: x.color }} />
            <span>{x.label}</span>
            <b>{fmt(x.value)} ({Math.round((x.value / total) * 100)}%)</b>
          </div>
        ))}
      </div>
    </div>
  );
};

export const VisitAreaAnalytics: React.FC<{ todayStr: string }> = ({ todayStr }) => {
  const { currentUser, users, getVisibleCustomers, getVisibleVisits } = useApp();
  const [from, setFrom] = useState(monthStart(todayStr));
  const [to, setTo] = useState(todayStr);
  const [branch, setBranch] = useState('all');
  const [sector, setSector] = useState<'all' | 'home' | 'electrical'>('all');
  const [tier, setTier] = useState('all');
  const [rep, setRep] = useState('all');
  const [sortBy, setSortBy] = useState<'visits' | 'coverage' | 'customers'>('visits');
  const [open, setOpen] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [showAccess, setShowAccess] = useState(false);

  const customers = useMemo(() => getVisibleCustomers() as Customer[], [getVisibleCustomers]);
  const visits = useMemo(() => {
    const v = getVisibleVisits();
    return (Array.isArray(v) ? v : []) as CustomerVisit[];
  }, [getVisibleVisits]);

  const branchOptions = useMemo(
    () => Array.from(new Set(customers.map((c) => String(c.branchName || '').trim()).filter(Boolean))).sort((a, b) => a.localeCompare(b, 'ar')),
    [customers]
  );

  const repOptions = useMemo(() => {
    const b = branch === 'all' ? '' : normalizeArabicText(branch);
    const set = new Set<string>();
    customers.forEach((c) => {
      if (b && normalizeArabicText(c.branchName || '') !== b) return;
      const n = String(c.salesRepName || c.repName || '').trim();
      if (n) set.add(n);
    });
    return Array.from(set).sort((a, c) => a.localeCompare(c, 'ar'));
  }, [customers, branch]);

  const scoped = useMemo(() => {
    const b = branch === 'all' ? '' : normalizeArabicText(branch);
    const rp = rep === 'all' ? '' : normalizeArabicText(rep);
    return customers.filter((c) => {
      if (b && normalizeArabicText(c.branchName || '') !== b) return false;
      if (rp && normalizeArabicText(c.salesRepName || c.repName || '') !== rp) return false;
      if (sector !== 'all') {
        const s = c.sector;
        if (s && s !== 'both' && s !== 'all' && s !== sector) return false;
      }
      if (tier !== 'all' && (c.tier || NONE) !== tier) return false;
      return true;
    });
  }, [customers, branch, rep, sector, tier]);

  const data = useMemo(() => {
    const byId = new Map<string, Customer>();
    const byCode = new Map<string, Customer>();
    scoped.forEach((c) => { byId.set(c.id, c); if (c.code) byCode.set(c.code, c); });
    const govMap = new Map<string, Agg>();
    const regionMap = new Map<string, Map<string, Agg>>();
    const visitedIds = new Set<string>();
    const gKey = (c: Customer) => String(c.governorate || '').trim() || NONE;
    const rKey = (c: Customer) => String(c.region || '').trim() || NONE;
    const bump = (c: Customer, fn: (a: Agg) => void) => {
      const g = gKey(c);
      if (!govMap.has(g)) govMap.set(g, emptyAgg(g));
      fn(govMap.get(g) as Agg);
      if (!regionMap.has(g)) regionMap.set(g, new Map());
      const rm = regionMap.get(g) as Map<string, Agg>;
      const r = rKey(c);
      if (!rm.has(r)) rm.set(r, emptyAgg(r));
      fn(rm.get(r) as Agg);
    };
    scoped.forEach((c) => {
      bump(c, (a) => {
        a.customers += 1;
        const t = c.tier || NONE;
        a.tiers[t] = (a.tiers[t] || 0) + 1;
        if (typeof c.latitude !== 'number' || typeof c.longitude !== 'number') a.unpinned += 1;
      });
    });
    visits.forEach((v) => {
      if (v.isArchived) return;
      const d = String(v.date || '').slice(0, 10);
      if (!d || d < from || d > to) return;
      if (v.status === 'ملغاة' || v.status === 'مجدولة') return;
      const c = (v.customerId && byId.get(v.customerId)) || (v.customerCode ? byCode.get(v.customerCode) : undefined);
      if (!c) return;
      const first = !visitedIds.has(c.id);
      visitedIds.add(c.id);
      bump(c, (a) => {
        if (first) a.visitedCustomers += 1;
        a.visits += 1;
        a.collected += Number(v.collectedAmount) || 0;
        if (Number(v.orderAmount) > 0) a.orders += 1;
        if (v.isReturn || v.type === ('مرتجع' as any)) a.returns += 1;
        const gs = v.geoVerification?.status;
        if (gs === 'outside_range' || gs === 'suspected_spoof') a.flagged += 1;
      });
    });
    const rows = Array.from(govMap.values());
    const total = rows.reduce((s, r) => {
      s.customers += r.customers; s.visitedCustomers += r.visitedCustomers; s.visits += r.visits;
      s.collected += r.collected; s.flagged += r.flagged; return s;
    }, emptyAgg('all'));
    return { rows, regionMap, total, visitedIds, byIdCount: scoped.length };
  }, [scoped, visits, from, to]);

  const coverage = (a: Agg) => (a.customers ? Math.round((a.visitedCustomers / a.customers) * 100) : 0);

  // ===== محرك القرارات + أداء المناديب =====
  const insights = useMemo(() => {
    type Ins = { id: string; tone: 'risk' | 'warn' | 'info' | 'ok'; title: string; body: string };
    const out: Ins[] = [];
    const pct = (a: Agg) => (a.customers ? a.visitedCustomers / a.customers : 0);
    const bigAreas = data.rows.filter((r) => r.customers >= 10 && r.key !== NONE);

    // مناطق تغطيتها ضعيفة وفيها مستحقات كبيرة ما اتزارتش
    const dueByGov = new Map<string, number>();
    scoped.forEach((c) => {
      if (data.visitedIds.has(c.id)) return;
      const b = Number(c.balance) || 0;
      if (b <= 0) return;
      const g = String(c.governorate || '').trim() || NONE;
      dueByGov.set(g, (dueByGov.get(g) || 0) + b);
    });
    bigAreas
      .filter((r) => pct(r) < 0.4)
      .map((r) => ({ r, due: dueByGov.get(r.key) || 0 }))
      .sort((a, b) => b.due - a.due)
      .slice(0, 3)
      .forEach(({ r, due }) =>
        out.push({
          id: `cov-${r.key}`,
          tone: due > 0 ? 'risk' : 'warn',
          title: `${r.key}: تغطية ${coverage(r)}% فقط`,
          body: due > 0
            ? `${fmt(r.customers - r.visitedCustomers)} عميل ما اتزاروش وعليهم مستحقات ${fmt(due)} ج.م. اقتراح: خصّص مندوب لخطة يومية في المحافظة دي.`
            : `${fmt(r.customers - r.visitedCustomers)} عميل ما اتزاروش في الفترة. اقتراح: ضيف المحافظة لخطة الأسبوع.`,
        })
      );

    // عملاء مميزين/راقيين ما اتزاروش
    const vip = scoped.filter((c) => (c.tier === 'مميز' || c.tier === 'راقي' || c.isKeyAccount) && !data.visitedIds.has(c.id));
    if (vip.length > 0)
      out.push({
        id: 'vip',
        tone: 'warn',
        title: `${fmt(vip.length)} عميل مميز/راقي/رئيسي بدون زيارة`,
        body: 'عملاء الفئات العليا لازم زيارة دورية. افتح تحليل المحافظة وابدأ بأعلى رصيد.',
      });

    // مواقع غير مثبّتة
    const unp = data.rows.reduce((s2, r) => s2 + r.unpinned, 0);
    if (data.total.customers > 0 && unp / data.total.customers > 0.3)
      out.push({
        id: 'unpinned',
        tone: 'info',
        title: `${Math.round((unp / data.total.customers) * 100)}% من العملاء موقعهم غير مثبّت`,
        body: 'من غير تثبيت الموقع مقارنة الزيارة بموقع العميل مش دقيقة. اطلب من المناديب تثبيت الموقع في أول زيارة.',
      });

    // زيارات مشتبه فيها
    if (data.total.visits > 0 && data.total.flagged / data.total.visits > 0.1)
      out.push({
        id: 'flag',
        tone: 'risk',
        title: `${Math.round((data.total.flagged / data.total.visits) * 100)}% من الزيارات خارج النطاق/مشتبه`,
        body: 'نسبة عالية. راجع المناديب في جدول الأداء تحت (عمود المشتبه) وقارن بمواقع العملاء.',
      });

    // مناطق زيارات كتير بدون طلبات
    bigAreas
      .filter((r) => r.visits >= 20 && r.orders / r.visits < 0.1)
      .slice(0, 2)
      .forEach((r) =>
        out.push({
          id: `ord-${r.key}`,
          tone: 'warn',
          title: `${r.key}: ${fmt(r.visits)} زيارة وطلبات قليلة`,
          body: `زيارات بطلب ${fmt(r.orders)} فقط. راجع أسباب الزيارات (تحصيل/متابعة) أو جودة العروض للمنطقة.`,
        })
      );

    // أفضل منطقة
    const best = [...bigAreas].sort((a, b) => pct(b) - pct(a))[0];
    if (best && pct(best) >= 0.6)
      out.push({ id: 'best', tone: 'ok', title: `${best.key}: أفضل تغطية ${coverage(best)}%`, body: 'ممكن تقيس نجاحها وتكرر أسلوب العمل فيها في المناطق الأضعف.' });

    return out;
  }, [data, scoped]);

  // نتائج الزيارات: زيارة واحدة لكل (عميل + يوم) مهما كان عدد العمليات فيها
  const results = useMemo(() => {
    const byId = new Map<string, Customer>();
    const byCode = new Map<string, Customer>();
    scoped.forEach((c) => { byId.set(c.id, c); if (c.code) byCode.set(c.code, c); });
    const units = new Map<string, { rep: string; collection: boolean; order: boolean; ret: boolean }>();
    visits.forEach((v) => {
      if (!isCountedVisit(v)) return;
      const d = String(v.date || '').slice(0, 10);
      if (!d || d < from || d > to) return;
      const c = (v.customerId && byId.get(v.customerId)) || (v.customerCode ? byCode.get(v.customerCode) : undefined);
      if (!c) return;
      const key = `${c.id}|${d}`;
      const f = visitFlags(v);
      const u = units.get(key);
      if (u) { u.collection ||= f.collection; u.order ||= f.order; u.ret ||= f.ret; }
      else units.set(key, { rep: String(v.repName || c.salesRepName || c.repName || '').trim() || NONE, ...f });
    });
    const tot = { visits: 0, order: 0, collection: 0, ret: 0, success: 0, none: 0 };
    const reps = new Map<string, { name: string; visits: number; order: number; collection: number; ret: number; success: number }>();
    units.forEach((u) => {
      const ok = isSuccessful(u);
      tot.visits += 1;
      if (u.order) tot.order += 1;
      if (u.collection) tot.collection += 1;
      if (u.ret) tot.ret += 1;
      if (ok) tot.success += 1; else tot.none += 1;
      if (!reps.has(u.rep)) reps.set(u.rep, { name: u.rep, visits: 0, order: 0, collection: 0, ret: 0, success: 0 });
      const r = reps.get(u.rep)!;
      r.visits += 1;
      if (u.order) r.order += 1;
      if (u.collection) r.collection += 1;
      if (u.ret) r.ret += 1;
      if (ok) r.success += 1;
    });
    // الرسم الدائري: كل زيارة في خانة واحدة بالأولوية (أمر بيع ثم تحصيل ثم مرتجع)
    const pie = { order: 0, collection: 0, ret: 0, none: 0 };
    units.forEach((u) => {
      if (u.order) pie.order += 1; else if (u.collection) pie.collection += 1; else if (u.ret) pie.ret += 1; else pie.none += 1;
    });
    const list = Array.from(reps.values());
    return {
      tot, pie,
      topVisits: [...list].sort((a, b) => b.visits - a.visits).slice(0, 10),
      topSuccess: [...list].sort((a, b) => b.success - a.success || b.visits - a.visits).slice(0, 10),
    };
  }, [scoped, visits, from, to]);

  const repPerf = useMemo(() => {
    const byRep = new Map<string, { name: string; customers: number; visited: number; visits: number; collected: number; orders: number; flagged: number }>();
    const nameOf = (c: Customer) => String(c.salesRepName || c.repName || '').trim() || NONE;
    const get = (n: string) => {
      if (!byRep.has(n)) byRep.set(n, { name: n, customers: 0, visited: 0, visits: 0, collected: 0, orders: 0, flagged: 0 });
      return byRep.get(n)!;
    };
    scoped.forEach((c) => { const r = get(nameOf(c)); r.customers += 1; if (data.visitedIds.has(c.id)) r.visited += 1; });
    const byId = new Map<string, Customer>();
    scoped.forEach((c) => byId.set(c.id, c));
    visits.forEach((v) => {
      if (v.isArchived) return;
      const d = String(v.date || '').slice(0, 10);
      if (!d || d < from || d > to) return;
      if (v.status === 'ملغاة' || v.status === 'مجدولة') return;
      const c = v.customerId ? byId.get(v.customerId) : undefined;
      if (!c) return;
      const r = get(nameOf(c));
      r.visits += 1;
      r.collected += Number(v.collectedAmount) || 0;
      if (Number(v.orderAmount) > 0) r.orders += 1;
      const gs = v.geoVerification?.status;
      if (gs === 'outside_range' || gs === 'suspected_spoof') r.flagged += 1;
    });
    return Array.from(byRep.values()).filter((r) => r.customers > 0).sort((a, b) => a.visited / (a.customers || 1) - b.visited / (b.customers || 1)).slice(0, 25);
  }, [scoped, visits, data.visitedIds, from, to]);

  const rowsShown = useMemo(() => {
    const qq = normalizeArabicText(q);
    const pct = (r: Agg) => (r.customers ? r.visitedCustomers / r.customers : 0);
    return data.rows
      .filter((r) => !qq || normalizeArabicText(r.key).includes(qq))
      .sort((a, b) =>
        sortBy === 'visits' ? b.visits - a.visits : sortBy === 'customers' ? b.customers - a.customers : pct(a) - pct(b)
      );
  }, [data.rows, q, sortBy]);

  // أيام الزيارة لكل عميل في الفترة (زيارة واحدة في اليوم مهما كان نوعها)
  const dayCounts = useMemo(() => {
    const m = new Map<string, Set<string>>();
    const byCode = new Map<string, Customer>();
    scoped.forEach((c) => { if (c.code) byCode.set(c.code, c); });
    const ids = new Set(scoped.map((c) => c.id));
    visits.forEach((v) => {
      if (v.isArchived || v.status === 'ملغاة' || v.status === 'مجدولة') return;
      const d = String(v.date || '').slice(0, 10);
      if (!d || d < from || d > to) return;
      const id = v.customerId && ids.has(v.customerId) ? v.customerId : v.customerCode ? byCode.get(v.customerCode)?.id : undefined;
      if (!id) return;
      if (!m.has(id)) m.set(id, new Set());
      (m.get(id) as Set<string>).add(d);
    });
    return m;
  }, [scoped, visits, from, to]);

  const mostVisitedOf = (gov: string): { c: Customer; n: number }[] =>
    scoped
      .filter((c) => (String(c.governorate || '').trim() || NONE) === gov && dayCounts.has(c.id))
      .map((c) => ({ c, n: (dayCounts.get(c.id) as Set<string>).size }))
      .sort((a, b) => b.n - a.n)
      .slice(0, 10);

  const unvisitedOf = (gov: string): Customer[] =>
    scoped
      .filter((c) => (String(c.governorate || '').trim() || NONE) === gov && !data.visitedIds.has(c.id))
      .sort((a, b) => (Number(b.balance) || 0) - (Number(a.balance) || 0))
      .slice(0, 10);


  // إدارة صلاحية التبويب (أدمن/مطور بس)
  const canManage = canManageTabGrants(currentUser?.role);
  const { grants, error: grantsError, setGrant } = useTabGrantsAdmin();
  const staff = useMemo(
    () =>
      (users || [])
        .filter((u) => ['supervisor', 'branch_manager', 'admin', 'technical_support', 'developer'].includes(String(u.role)))
        .sort((a, b) => (a.name || '').localeCompare(b.name || '', 'ar')),
    [users]
  );

  return (
    <section className="vap vaa" dir="rtl" aria-label="تحليلات المناطق">
      <div className="vap__head">
        <div>
          <div className="vap__title">تحليلات المناطق</div>
          <div className="vap__sub">عدد العملاء وتصنيفهم وعدد الزيارات في كل محافظة ومنطقة.</div>
        </div>
        {canManage && (
          <button type="button" className="vap-btn vap-btn--ghost" style={{ marginInlineStart: 'auto' }} onClick={() => setShowAccess((v) => !v)}>
            من يشوف هذه الصفحة؟
          </button>
        )}
      </div>

      {canManage && showAccess && (
        <div className="vap__plan">
          <div className="vap__gov" style={{ marginBottom: 6 }}>صلاحية الوصول لتحليلات المناطق</div>
          <div className="vap__sub" style={{ marginBottom: 8 }}>
            الافتراضي: المشرف ومدير الفرع والأدمن والمطور. غيّر لأي مستخدم، أو ارجع للافتراضي.
          </div>
          {grantsError && <div className="vap__err">{grantsError}</div>}
          <div className="vaa-staff">
            {staff.map((u) => {
              const explicit = grants[u.id];
              const eff = resolveTabAccess(String(u.role), explicit);
              const locked = u.role === 'admin' || u.role === 'developer';
              return (
                <div className="vaa-staffrow" key={u.id}>
                  <div>
                    <div className="vap-card__name">{u.name}</div>
                    <div className="vap-card__meta">{u.role}{u.branchName ? ` • ${u.branchName}` : ''}</div>
                  </div>
                  <span className={`vap-tag ${eff ? 'vap-tag--ok' : 'vap-tag--risk'}`}>{eff ? 'يشوفها' : 'ممنوع'}</span>
                  {locked ? (
                    <span className="vap-card__meta">دايماً</span>
                  ) : (
                    <>
                      <button type="button" className="vap-btn vap-btn--ghost" onClick={() => setGrant(u.id, !eff, currentUser?.id)}>
                        {eff ? 'منع' : 'سماح'}
                      </button>
                      {explicit !== undefined && (
                        <button type="button" className="vap-btn vap-btn--ghost" onClick={() => setGrant(u.id, null, currentUser?.id)}>
                          الافتراضي ({defaultTabAccess(String(u.role)) ? 'يشوفها' : 'ممنوع'})
                        </button>
                      )}
                    </>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className="vap__form">
        <input type="date" value={from} onChange={(e) => setFrom(e.target.value || monthStart(todayStr))} aria-label="من تاريخ" />
        <input type="date" value={to} onChange={(e) => setTo(e.target.value || todayStr)} aria-label="إلى تاريخ" />
        <select value={branch} onChange={(e) => setBranch(e.target.value)} aria-label="الفرع">
          <option value="all">كل الفروع</option>
          {branchOptions.map((b) => <option key={b} value={b}>{b}</option>)}
        </select>
        <select value={rep} onChange={(e) => setRep(e.target.value)} aria-label="المندوب">
          <option value="all">كل المناديب</option>
          {repOptions.map((r) => <option key={r} value={r}>{r}</option>)}
        </select>
        <select value={sector} onChange={(e) => setSector(e.target.value as any)} aria-label="القطاع">
          <option value="all">كل القطاعات</option>
          <option value="home">منزلي</option>
          <option value="electrical">كهربائي</option>
        </select>
        <select value={tier} onChange={(e) => setTier(e.target.value)} aria-label="تصنيف العميل">
          <option value="all">كل التصنيفات</option>
          {[...TIERS, NONE].map((t) => <option key={t} value={t}>{t}</option>)}
        </select>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="بحث بالمحافظة" aria-label="بحث بالمحافظة" />
        <select value={sortBy} onChange={(e) => setSortBy(e.target.value as any)} aria-label="الترتيب">
          <option value="visits">الأكثر زيارات</option>
          <option value="coverage">الأقل تغطية</option>
          <option value="customers">الأكثر عملاء</option>
        </select>
      </div>

      <div className="vaa-kpis">
        <div className="vaa-kpi vaa-kpi--blue"><div className="vaa-kpi__n">{fmt(data.total.customers)}</div><div className="vaa-kpi__l">عميل</div></div>
        <div className="vaa-kpi vaa-kpi--green"><div className="vaa-kpi__n">{fmt(data.total.visitedCustomers)}</div><div className="vaa-kpi__l">عميل اتزار</div></div>
        <div className="vaa-kpi vaa-kpi--violet"><div className="vaa-kpi__n">{coverage(data.total)}%</div><div className="vaa-kpi__l">التغطية</div></div>
        <div className="vaa-kpi vaa-kpi--amber"><div className="vaa-kpi__n">{fmt(data.total.visits)}</div><div className="vaa-kpi__l">زيارة</div></div>
        <div className="vaa-kpi vaa-kpi--teal"><div className="vaa-kpi__n">{fmt(data.total.collected)}</div><div className="vaa-kpi__l">محصّل (ج.م)</div></div>
        <div className="vaa-kpi vaa-kpi--rose"><div className="vaa-kpi__n">{fmt(data.total.flagged)}</div><div className="vaa-kpi__l">خارج النطاق/مشتبه</div></div>
      </div>

      <div className="vaa-ins">
        <div className="vaa-ins__h">قرارات مقترحة</div>
        {insights.length === 0 ? (
          <div className="vap-card__meta">مفيش تنبيهات بالفلاتر الحالية.</div>
        ) : (
          <div className="vaa-ins__grid">
            {insights.map((i) => (
              <div className={`vaa-in vaa-in--${i.tone}`} key={i.id}>
                <div className="vaa-in__t">{i.title}</div>
                <div className="vaa-in__b">{i.body}</div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="vap__plan">
        <div className="vap__gov" style={{ marginBottom: 8 }}>نتائج الزيارات (الزيارة الواحدة = عميل في يوم)</div>
        {results.tot.visits === 0 ? (
          <div className="vap-card__meta">مفيش زيارات في الفترة.</div>
        ) : (
          <div className="vaa-res">
            <Donut
              slices={[
                { label: 'أمر بيع', value: results.pie.order, color: 'var(--kpi-sales, #2563eb)' },
                { label: 'تحصيل', value: results.pie.collection, color: 'var(--kpi-collection, #059669)' },
                { label: 'مرتجع', value: results.pie.ret, color: 'var(--kpi-debt, #e11d48)' },
                { label: 'بدون نتيجة', value: results.pie.none, color: '#94a3b8' },
              ]}
              center={fmt(results.tot.visits)}
              sub="زيارة"
            />
            <div className="vaa-res__t">
              <div className="vaa-res__row"><span>إجمالي الزيارات</span><b>{fmt(results.tot.visits)}</b></div>
              <div className="vaa-res__row"><span>زيارات فيها أمر بيع</span><b style={{ color: 'var(--kpi-sales, #2563eb)' }}>{fmt(results.tot.order)}</b></div>
              <div className="vaa-res__row"><span>زيارات فيها تحصيل</span><b style={{ color: 'var(--kpi-collection, #059669)' }}>{fmt(results.tot.collection)}</b></div>
              <div className="vaa-res__row"><span>زيارات فيها مرتجع</span><b style={{ color: 'var(--kpi-debt, #e11d48)' }}>{fmt(results.tot.ret)}</b></div>
              <div className="vaa-res__row vaa-res__row--s"><span>زيارات ناجحة (أمر بيع أو تحصيل أو مرتجع)</span><b>{fmt(results.tot.success)} ({results.tot.visits ? Math.round((results.tot.success / results.tot.visits) * 100) : 0}%)</b></div>
            </div>
          </div>
        )}
      </div>

      {results.tot.visits > 0 && (
        <div className="vaa-two">
          <div className="vap__plan">
            <div className="vap__gov" style={{ marginBottom: 6 }}>أكثر المناديب زيارات</div>
            <div className="vaa-table">
              <div className="vaa-tr vaa-th vaa-tr--rank"><span>المندوب</span><span>زيارات</span><span>أمر بيع</span><span>تحصيل</span><span>مرتجع</span></div>
              {results.topVisits.map((r) => (
                <div className="vaa-tr vaa-tr--rank" key={r.name}>
                  <span>{r.name}</span><span>{fmt(r.visits)}</span><span>{fmt(r.order)}</span><span>{fmt(r.collection)}</span><span>{fmt(r.ret)}</span>
                </div>
              ))}
            </div>
          </div>
          <div className="vap__plan">
            <div className="vap__gov" style={{ marginBottom: 6 }}>أكثر المناديب زيارات ناجحة</div>
            <div className="vaa-table">
              <div className="vaa-tr vaa-th vaa-tr--rank"><span>المندوب</span><span>ناجحة</span><span>من</span><span>النسبة</span><span /></div>
              {results.topSuccess.map((r) => (
                <div className="vaa-tr vaa-tr--rank" key={r.name}>
                  <span>{r.name}</span><span>{fmt(r.success)}</span><span>{fmt(r.visits)}</span>
                  <span className={r.visits && r.success / r.visits >= 0.6 ? 'vaa-good' : ''}>{r.visits ? Math.round((r.success / r.visits) * 100) : 0}%</span><span />
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {repPerf.length > 0 && (
        <div className="vap__plan">
          <div className="vap__gov" style={{ marginBottom: 6 }}>أداء المناديب (الأقل تغطية أولاً)</div>
          <div className="vaa-table">
            <div className="vaa-tr vaa-th vaa-tr--rep"><span>المندوب</span><span>عملاء</span><span>تغطية</span><span>زيارات</span><span>محصّل</span><span>مشتبه</span></div>
            {repPerf.map((r) => {
              const cv = r.customers ? Math.round((r.visited / r.customers) * 100) : 0;
              return (
                <div className="vaa-tr vaa-tr--rep" key={r.name}>
                  <span>{r.name}</span>
                  <span>{fmt(r.customers)}</span>
                  <span className={cv < 30 ? 'vaa-bad' : cv >= 60 ? 'vaa-good' : ''}>{cv}%</span>
                  <span>{fmt(r.visits)}</span>
                  <span>{fmt(r.collected)}</span>
                  <span className={r.flagged > 0 ? 'vaa-bad' : ''}>{r.flagged}</span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {rowsShown.length === 0 && <div className="vap__empty">مفيش بيانات بالفلاتر دي.</div>}

      {rowsShown.map((r) => {
        const isOpen = open === r.key;
        const regions = Array.from((data.regionMap.get(r.key) || new Map<string, Agg>()).values()).sort((a, b) => b.visits - a.visits);
        return (
          <div className="vap__plan" key={r.key}>
            <button type="button" className="vaa-rowbtn" onClick={() => setOpen(isOpen ? null : r.key)} aria-expanded={isOpen}>
              <span className="vap__gov">{r.key}</span>
              <span className="vap-card__meta">{fmt(r.customers)} عميل • {fmt(r.visits)} زيارة • تغطية {coverage(r)}%</span>
              {isOpen ? <ChevronUp className="w-4 h-4" aria-hidden="true" /> : <ChevronDown className="w-4 h-4" aria-hidden="true" />}
            </button>
            <div className="vap__bar" style={{ marginTop: 6 }}><div className="vap__fill" style={{ width: `${coverage(r)}%` }} /></div>
            <div className="vap-tags" style={{ marginTop: 8 }}>
              {[...TIERS, NONE].filter((t) => r.tiers[t]).map((t) => (
                <span className="vap-tag" key={t}>{t}: {r.tiers[t]}</span>
              ))}
              {r.unpinned > 0 && <span className="vap-tag vap-tag--warn">موقع غير مثبّت: {r.unpinned}</span>}
              {r.flagged > 0 && <span className="vap-tag vap-tag--risk">خارج النطاق/مشتبه: {r.flagged}</span>}
              {r.returns > 0 && <span className="vap-tag">مرتجعات: {r.returns}</span>}
              {r.orders > 0 && <span className="vap-tag vap-tag--ok">زيارات بطلب: {r.orders}</span>}
              {r.collected > 0 && <span className="vap-tag vap-tag--ok">محصّل: {fmt(r.collected)}</span>}
            </div>

            {isOpen && (
              <div style={{ marginTop: 10 }}>
                <div className="vap-card__name" style={{ marginBottom: 6 }}>المناطق داخل {r.key}</div>
                <div className="vaa-table">
                  <div className="vaa-tr vaa-th"><span>المنطقة</span><span>عملاء</span><span>اتزاروا</span><span>زيارات</span><span>تغطية</span></div>
                  {regions.map((g) => (
                    <div className="vaa-tr" key={g.key}>
                      <span>{g.key}</span><span>{fmt(g.customers)}</span><span>{fmt(g.visitedCustomers)}</span><span>{fmt(g.visits)}</span><span>{coverage(g)}%</span>
                    </div>
                  ))}
                </div>
                <div className="vap-card__name" style={{ margin: '10px 0 6px' }}>عدد أيام زيارة كل عميل في الفترة (الأكثر زيارة)</div>
                {mostVisitedOf(r.key).length === 0 ? (
                  <div className="vap-card__meta">مفيش زيارات في الفترة.</div>
                ) : (
                  <div className="vaa-table">
                    {mostVisitedOf(r.key).map(({ c, n }) => (
                      <div className="vaa-tr vaa-tr--c" key={c.id}>
                        <span>{c.storeName || c.name}</span>
                        <span>{c.region || '-'}</span>
                        <span>{c.repName || c.salesRepName || '-'}</span>
                        <span>{n} يوم</span>
                      </div>
                    ))}
                  </div>
                )}
                <div className="vap-card__name" style={{ margin: '10px 0 6px' }}>أعلى عملاء ما اتزاروش في الفترة (بالرصيد)</div>
                {unvisitedOf(r.key).length === 0 ? (
                  <div className="vap-card__meta">كل العملاء اتزاروا.</div>
                ) : (
                  <div className="vaa-table">
                    {unvisitedOf(r.key).map((c) => (
                      <div className="vaa-tr vaa-tr--c" key={c.id}>
                        <span>{c.storeName || c.name}</span>
                        <span>{c.region || '-'}</span>
                        <span>{c.repName || c.salesRepName || '-'}</span>
                        <span>{(Number(c.balance) || 0) > 0 ? fmt(Number(c.balance)) : '-'}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })}
    </section>
  );
};

export default VisitAreaAnalytics;
