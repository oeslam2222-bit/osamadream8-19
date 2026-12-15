import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { MapPin, Phone, Plus, RefreshCw, X } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { supabase } from '../services/supabaseService';
import { normalizeArabicText } from '../services/arabicMatchingService';
import { normalizeBranchName } from '../services/branchDirectory';
import { normalizeSectorValue, userMatchesSector } from '../services/sectorResolver';
import { canManageLocationLock, geoStatusBadgeMeta, requestLiveGps } from '../services/geoVerificationService';
import type { Customer, CustomerVisit } from '../types';
import { visitFlags, isCountedVisit } from '../services/visitResult';
import '../styles/visit-plan.css';

export type PlanReason = 'collection' | 'order' | 'followup' | 'return' | 'absent';

const REASONS: { id: PlanReason; label: string }[] = [
  { id: 'collection', label: 'تحصيل' },
  { id: 'order', label: 'أمر بيع' },
  { id: 'followup', label: 'متابعة' },
  { id: 'return', label: 'مرتجع' },
  { id: 'absent', label: 'العميل غير متواجد' },
];

interface AreaPlan {
  id: string;
  plan_date: string;
  rep_id: string;
  rep_name: string | null;
  branch_name: string | null;
  governorate: string;
  region: string | null;
  note: string | null;
  assigned_by_name: string | null;
  recurring?: boolean | null;
  weekdays?: number[] | null;
}

const DAYS = [
  { d: 6, l: 'السبت' }, { d: 0, l: 'الأحد' }, { d: 1, l: 'الإثنين' }, { d: 2, l: 'الثلاثاء' },
  { d: 3, l: 'الأربعاء' }, { d: 4, l: 'الخميس' }, { d: 5, l: 'الجمعة' },
];
const dayName = (d: number) => DAYS.find((x) => x.d === d)?.l || '';
const weekdayOf = (iso: string) => new Date(`${iso}T12:00:00`).getDay();
const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T12:00:00`);
  d.setDate(d.getDate() + n);
  return d.toISOString().slice(0, 10);
};
const planApplies = (p: AreaPlan, iso: string) =>
  p.recurring
    ? (p.weekdays || []).includes(weekdayOf(iso)) && String(p.plan_date).slice(0, 10) <= iso
    : String(p.plan_date).slice(0, 10) === iso;

interface Props {
  todayStr: string;
  onStart: (customer: Customer, reason: PlanReason) => void;
}

const MANAGER_ROLES = ['supervisor', 'branch_manager', 'admin', 'developer'];
const normGov = (raw?: string | null) => normalizeBranchName(raw) || String(raw || '').trim();
const PAGE = 30;

export const VisitAreaPlan: React.FC<Props> = ({ todayStr, onStart }) => {
  const { currentUser, users, getVisibleCustomers, getVisibleVisits, addVisit, updateCustomer, canManageSectorGate, activeSectorFilter, effectiveSectorFilter } = useApp();
  // كل الزيارات بما فيها المرتجع، عشان الكارت يتعلّم «اتزار» بعد تسجيل المرتجع كمان
  const visits = useMemo(() => {
    const v = getVisibleVisits();
    return (Array.isArray(v) ? v : []) as CustomerVisit[];
  }, [getVisibleVisits]);
  const role = String(currentUser?.role || '');
  const isManager = MANAGER_ROLES.includes(role);
  const isRep = role === 'sales_rep';
  // القطاع الفعّال: فلتر البوابة للإدارة، وإلا قطاع المستخدم نفسه —
  // منزلي وكهربا منفصلين: مدير منزلي ما يشوفش مناديب كهربا والعكس.
  const effectiveSector: 'home' | 'electrical' | null = (() => {
    if (canManageSectorGate && (activeSectorFilter === 'home' || activeSectorFilter === 'electrical')) return activeSectorFilter;
    if (effectiveSectorFilter === 'home' || effectiveSectorFilter === 'electrical') return effectiveSectorFilter;
    const mine = normalizeSectorValue(currentUser?.sector, currentUser?.name);
    return mine === 'home' || mine === 'electrical' ? mine : null;
  })();
  // مطابقة صارمة بموحّد القطاع: الحقل أولًا، والاسم («مندوب المنيا كهربا 1») دليلًا
  // احتياطيًا عند غياب الحقل — والمجهول لا يطابق أي قطاع مطلوب.
  const repSectorMatches = (repSector?: string | null, repName?: string | null) =>
    userMatchesSector({ sector: repSector, name: repName }, effectiveSector);

  const [date, setDate] = useState(todayStr);
  const [allPlans, setAllPlans] = useState<AreaPlan[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [repId, setRepId] = useState('');
  const [gov, setGov] = useState('');
  const [region, setRegion] = useState('');
  const [note, setNote] = useState('');
  const [reasonOf, setReasonOf] = useState<Record<string, PlanReason>>({});
  // زيارة سريعة من الكرت: تحصيل بمبلغ بس — من غير فورم ولوكيشن وصور إجبارية.
  const [quickCollectFor, setQuickCollectFor] = useState<string | null>(null);
  const [quickAmount, setQuickAmount] = useState('');
  const [quickMsg, setQuickMsg] = useState<Record<string, string>>({});
  // تأكيد قبل حفظ الزيارة السريعة الفورية (متابعة/غياب) — منع الضغطة العشوائية.
  const [quickConfirm, setQuickConfirm] = useState<{ id: string; kind: 'followup' | 'absent' } | null>(null);
  // تثبيت موقع سريع اختياري من الكرت — من غير مودال ومن غير تسجيل زيارة.
  const [pinningFor, setPinningFor] = useState<string | null>(null);
  const [pinMsg, setPinMsg] = useState<Record<string, string>>({});
  const [limits, setLimits] = useState<Record<string, number>>({});
  const [weekly, setWeekly] = useState(false);
  const [days, setDays] = useState<number[]>([]);

  const customers = useMemo(() => getVisibleCustomers() as Customer[], [getVisibleCustomers]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const end = addDays(date, 6);
      let { data, error: err } = await supabase
        .from('visit_area_plans')
        .select('*')
        .or(`recurring.eq.true,and(plan_date.gte.${date},plan_date.lte.${end})`)
        .order('created_at', { ascending: true });
      if (err && /recurring|column/i.test(err.message || '')) {
        // لسه ما اتشغّلش سكريبت الجدول الأسبوعي: نرجع للخطة اليومية بس
        const r2 = await supabase.from('visit_area_plans').select('*').gte('plan_date', date).lte('plan_date', end).order('created_at', { ascending: true });
        data = r2.data;
        err = r2.error;
      }
      if (err) {
        if (err.code === '42P01' || /does not exist|schema cache/i.test(err.message || '')) {
          setError('جدول خطة المنطقة لسه ما اتعملش. شغّل سكريبت visit_area_plans.sql في Supabase.');
        } else {
          setError('تعذر تحميل خطة المنطقة. جرّب تحديث الصفحة.');
        }
        setAllPlans([]);
      } else {
        setAllPlans(((data || []) as AreaPlan[]).map((p) => ({ ...p, governorate: normGov(p.governorate) })));
      }
    } catch {
      setError('تعذر تحميل خطة المنطقة. جرّب تحديث الصفحة.');
    } finally {
      setLoading(false);
    }
  }, [date]);

  useEffect(() => {
    load();
  }, [load]);

  const plans = useMemo(() => allPlans.filter((p) => planApplies(p, date)), [allPlans, date]);

  // جدول الأسبوع للمندوب (7 أيام من التاريخ المختار)
  const weekRows = useMemo(() => {
    if (!isRep) return [] as { iso: string; label: string; items: AreaPlan[] }[];
    return Array.from({ length: 7 }, (_, i) => {
      const iso = addDays(date, i);
      return {
        iso,
        label: dayName(weekdayOf(iso)),
        items: allPlans.filter((p) => p.rep_id === currentUser?.id && planApplies(p, iso)),
      };
    });
  }, [isRep, allPlans, date, currentUser?.id]);

  /**
   * المشرف بيشوف مناديبه هو بس — مش كل مناديب الفرع.
   * الربط supervisorId، ولو مش متسجل بنطابق اسم المشرف.
   * لو مفيش ولا مندوب مربوط، بنسيبه على نطاق الفرع عشان الشاشة ما تفضاش.
   */
  const supervisedRepIds = useMemo(() => {
    if (role !== 'supervisor') return null;
    const myId = currentUser?.id;
    const myName = normalizeArabicText(currentUser?.name || '');
    const ids = new Set((users || []).filter((u: any) => {
      if (u.role !== 'sales_rep') return false;
      if (myId && u.supervisorId === myId) return true;
      return Boolean(!u.supervisorId && myName && normalizeArabicText(u.supervisorName || '') === myName);
    }).map((u: any) => String(u.id)));
    return ids.size > 0 ? ids : null;
  }, [role, users, currentUser?.id, currentUser?.name]);

  const myPlans = useMemo(() => {
    if (isRep) return plans.filter((p) => p.rep_id === currentUser?.id);
    const scoped = supervisedRepIds;
    const inScope = (p: AreaPlan) => !scoped || scoped.has(String(p.rep_id));
    if (!effectiveSector) return plans.filter(inScope);
    const sectorById = new Map((users || []).map((u: any) => [u.id, String(u.sector || '')]));
    const sectorByName = new Map((users || []).map((u: any) => [normalizeArabicText(u.name || ''), String(u.sector || '')]));
    return plans.filter((p) => {
      if (!inScope(p)) return false;
      const s = sectorById.get(p.rep_id) ?? sectorByName.get(normalizeArabicText(p.rep_name || ''));
      return repSectorMatches(s, p.rep_name);
    });
  }, [plans, isRep, currentUser?.id, users, effectiveSector, supervisedRepIds]);

  const repOptions = useMemo(() => {
    const branch = normalizeArabicText(currentUser?.branchName || '');
    return (users || [])
      .filter((u) => u.role === 'sales_rep')
      .filter((u) => role === 'admin' || role === 'developer' || normalizeArabicText(u.branchName || '') === branch)
      .filter((u) => !supervisedRepIds || supervisedRepIds.has(String(u.id)))
      .filter((u) => repSectorMatches((u as any).sector, (u as any).name))
      .sort((a, b) => (a.name || '').localeCompare(b.name || '', 'ar'));
  }, [users, role, currentUser?.branchName, effectiveSector, supervisedRepIds]);

  // عملاء المندوب المختار (لو مفيش مندوب مختار: كل العملاء الظاهرين)
  const poolForForm = useMemo(() => {
    if (!repId) return customers;
    const rep = (users || []).find((u) => u.id === repId);
    const name = normalizeArabicText(rep?.name || '');
    if (!name) return [] as Customer[];
    return customers.filter((c) => normalizeArabicText(c.salesRepName || c.repName || '') === name);
  }, [customers, users, repId]);

  // المحافظات الخاصة بالمندوب مع عدد عملاء كل محافظة
  const govOptions = useMemo(() => {
    const m = new Map<string, number>();
    poolForForm.forEach((c) => {
      const g = normGov(c.governorate);
      if (g) m.set(g, (m.get(g) || 0) + 1);
    });
    return Array.from(m.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'ar'));
  }, [poolForForm]);

  // مناطق المحافظة المختارة مع عدد العملاء
  const regionOptions = useMemo(() => {
    if (!gov) return [] as { name: string; count: number }[];
    const g = normalizeArabicText(gov);
    const m = new Map<string, number>();
    poolForForm.forEach((c) => {
      if (normalizeArabicText(c.governorate || '') === g && c.region) {
        const r = String(c.region).trim();
        m.set(r, (m.get(r) || 0) + 1);
      }
    });
    return Array.from(m.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'ar'));
  }, [poolForForm, gov]);

  // عدد العملاء في الاختيار الحالي (محافظة أو محافظة+منطقة)
  const pickedCount = useMemo(() => {
    if (!gov) return 0;
    const g = normalizeArabicText(gov);
    const r = region ? normalizeArabicText(region) : '';
    return poolForForm.filter(
      (c) => normalizeArabicText(c.governorate || '') === g && (!r || normalizeArabicText(c.region || '') === r)
    ).length;
  }, [poolForForm, gov, region]);

  // لو المحافظة المختارة مش من محافظات المندوب الجديد، نصفّرها
  useEffect(() => {
    if (gov && !govOptions.some((g) => g.name === gov)) {
      setGov('');
      setRegion('');
    }
  }, [govOptions, gov]);

  const visitsOnDate = useMemo(() => {
    const byId = new Map<string, CustomerVisit>();
    const byCode = new Map<string, CustomerVisit>();
    visits.forEach((v) => {
      if (String(v.date || '').slice(0, 10) !== date) return;
      if (v.customerId) byId.set(v.customerId, v);
      if (v.customerCode) byCode.set(v.customerCode, v);
    });
    return { byId, byCode };
  }, [visits, date]);

  // عدد أيام الزيارة للعميل في الشهر: زيارة واحدة في اليوم مهما كان نوعها (تحصيل/مرتجع/أمر بيع)
  const monthDays = useMemo(() => {
    const prefix = date.slice(0, 7);
    const m = new Map<string, Set<string>>();
    visits.forEach((v) => {
      if (v.isArchived || v.status === 'ملغاة' || v.status === 'مجدولة') return;
      const d = String(v.date || '').slice(0, 10);
      if (!d.startsWith(prefix)) return;
      const key = v.customerId || v.customerCode;
      if (!key) return;
      if (!m.has(key)) m.set(key, new Set());
      (m.get(key) as Set<string>).add(d);
    });
    return m;
  }, [visits, date]);
  const monthCount = useCallback(
    (c: Customer) => Math.max(monthDays.get(c.id)?.size || 0, c.code ? monthDays.get(c.code)?.size || 0 : 0),
    [monthDays]
  );

  const lastVisitOf = useMemo(() => {
    const m = new Map<string, string>();
    visits.forEach((v) => {
      const key = v.customerId || v.customerCode;
      if (!key) return;
      const d = String(v.date || '').slice(0, 10);
      if (d && (!m.get(key) || d > (m.get(key) as string))) m.set(key, d);
    });
    return m;
  }, [visits]);

  const customersOfPlan = useCallback(
    (p: AreaPlan): Customer[] => {
      const r = p.region ? normalizeArabicText(p.region) : '';
      const repUser = (users || []).find((u) => u.id === p.rep_id);
      const repName = normalizeArabicText(p.rep_name || repUser?.name || '');
      const pg = normGov(p.governorate);
      return customers
        .filter((c) => {
          if (normGov(c.governorate) !== pg) return false;
          if (r && normalizeArabicText(c.region || '') !== r) return false;
          if (!repName) return false;
          return normalizeArabicText(c.salesRepName || c.repName || '') === repName;
        })
        .sort((a, b) => (Number(b.balance) || 0) - (Number(a.balance) || 0));
    },
    [customers, users]
  );

  const doneOf = useCallback(
    (c: Customer) => visitsOnDate.byId.get(c.id) || (c.code ? visitsOnDate.byCode.get(c.code) : undefined),
    [visitsOnDate]
  );

  // زيارات اليوم: زيارة واحدة لكل عميل (تحصيل + مرتجع + أمر بيع = زيارة واحدة) مع علامة خارج الجدول
  const todayVisits = useMemo(() => {
    const byCust = new Map<string, Customer>();
    customers.forEach((c) => { byCust.set(c.id, c); if (c.code) byCust.set(c.code, c); });
    const units = new Map<string, { c?: Customer; name: string; rep: string; f: { collection: boolean; order: boolean; ret: boolean } }>();
    visits.forEach((v) => {
      if (String(v.date || '').slice(0, 10) !== date || !isCountedVisit(v)) return;
      const key = v.customerId || v.customerCode || v.id;
      if (!key) return;
      const f = visitFlags(v);
      const prev = units.get(String(key));
      if (prev) {
        prev.f = { collection: prev.f.collection || f.collection, order: prev.f.order || f.order, ret: prev.f.ret || f.ret };
      } else {
        const c = (v.customerId && byCust.get(v.customerId)) || (v.customerCode ? byCust.get(v.customerCode) : undefined) || undefined;
        units.set(String(key), { c, name: (c?.storeName || c?.name || (v as any).customerName || 'عميل'), rep: String(v.repName || ''), f });
      }
    });
    return Array.from(units.values()).map((u) => {
      const repN = normalizeArabicText(u.rep);
      const r = normalizeArabicText(u.c?.region || '');
      const planned = plans.some((p) => {
        const pn = normalizeArabicText(p.rep_name || (users || []).find((x) => x.id === p.rep_id)?.name || '');
        if (repN && pn && pn !== repN) return false;
        if (normGov(p.governorate) !== normGov(u.c?.governorate)) return false;
        return !p.region || normalizeArabicText(p.region) === r;
      });
      return { ...u, planned };
    });
  }, [visits, date, customers, plans, users]);

  const suggest = useCallback(
    (c: Customer): PlanReason => {
      if ((Number(c.balance) || 0) > 0) return 'collection';
      const last = lastVisitOf.get(c.id) || (c.code ? lastVisitOf.get(c.code) : undefined);
      if (!last) return 'followup';
      const days = (Date.now() - new Date(last).getTime()) / 86400000;
      return days > 30 ? 'followup' : 'order';
    },
    [lastVisitOf]
  );

  /**
   * تسجيل زيارة سريعة من الكرت مباشرة (تحصيل/متابعة/غياب) — من غير نموذج
   * كامل: اللوكيشن والصور اختياريان هنا، والزيارة الكاملة لسه موجودة تحت.
   * الصلاحيات ومنع التكرار في نفس اليوم بيفرضهم addVisit نفسه.
   */
  const saveQuickVisit = useCallback(
    (c: Customer, patch: Partial<CustomerVisit>) => {
      const res = addVisit({
        customerId: c.id,
        customerCode: c.code,
        repName: c.salesRepName || c.repName || currentUser?.name || 'المندوب',
        date: todayStr,
        time: new Date().toTimeString().slice(0, 5),
        collectedAmount: 0,
        completionStatus: 'completed',
        notes: '',
        ...patch,
      });
      if (!res.success) {
        setQuickMsg((prev) => ({ ...prev, [c.id]: res.message }));
      }
      return res;
    },
    [addVisit, currentUser, todayStr],
  );

  /**
   * تثبيت موقع العميل من الكرت مباشرة: GPS حي → حفظ الإحداثيات على العميل.
   * مش بيسجل زيارة (الزيارة لسه هتتسجل بالتحصيل/المتابعة)، والقفل التلقائي
   * للمشرف/المدير/الإدارة زي الدرج بالظبط — المندوب بيحفظ الإحداثيات بس.
   */
  const pinCustomerLocation = useCallback(
    async (c: Customer) => {
      if (pinningFor) return;
      if (c.locationLocked && !canManageLocationLock(role)) return;
      setPinningFor(c.id);
      setPinMsg((prev) => ({ ...prev, [c.id]: '' }));
      const res = await requestLiveGps(12000);
      if (!res.ok) {
        setPinMsg((prev) => ({
          ...prev,
          [c.id]: 'error' in res ? res.error : 'تعذر التقاط الموقع',
        }));
        setPinningFor(null);
        return;
      }
      const nowIso = new Date().toISOString();
      const autoLock = canManageLocationLock(role);
      updateCustomer({
        ...c,
        latitude: res.coords.latitude,
        longitude: res.coords.longitude,
        locationAddress: c.address || c.region || c.branchName || '',
        locationCapturedAt: nowIso,
        locationCapturedBy: currentUser?.name || 'المندوب',
        locationAccuracy: res.coords.accuracy,
        locationLocked: autoLock ? true : Boolean(c.locationLocked),
        locationApprovedBy: autoLock ? (currentUser?.name || 'المشرف') : c.locationApprovedBy,
        locationApprovedAt: autoLock ? nowIso : c.locationApprovedAt,
      });
      setPinMsg((prev) => ({ ...prev, [c.id]: 'تم تثبيت الموقع ✓' }));
      setPinningFor(null);
    },
    [pinningFor, role, currentUser, updateCustomer],
  );

  const submitQuickCollect = useCallback(
    (c: Customer) => {
      const amount = Number(quickAmount.replace(/[^0-9.]/g, ''));
      if (!(amount > 0)) {
        setQuickMsg((prev) => ({ ...prev, [c.id]: 'اكتب مبلغ التحصيل الأول' }));
        return;
      }
      const res = saveQuickVisit(c, { type: 'تحصيل', collectedAmount: amount });
      if (res.success) {
        setQuickCollectFor(null);
        setQuickAmount('');
        setQuickMsg((prev) => ({ ...prev, [c.id]: '' }));
      }
    },
    [quickAmount, saveQuickVisit],
  );

  const TIER_W: Record<string, number> = { 'مميز': 15, 'راقي': 10, 'متوسط': 5 };
  /** أولوية الزيارة: مستحقات + مدة بدون زيارة + تصنيف العميل */
  const smartInfo = useCallback(
    (c: Customer) => {
      const last = lastVisitOf.get(c.id) || (c.code ? lastVisitOf.get(c.code) : undefined);
      const days = last ? Math.max(0, Math.floor((Date.now() - new Date(last).getTime()) / 86400000)) : null;
      const bal = Number(c.balance) || 0;
      const score =
        (bal > 0 ? 40 + Math.min(bal / 1000, 30) : 0) +
        (days === null ? 30 : Math.min(days, 60) * 0.5) +
        (TIER_W[String(c.tier || '')] || 0) +
        (c.isKeyAccount ? 10 : 0);
      const level: 'high' | 'mid' | 'low' = score >= 60 ? 'high' : score >= 30 ? 'mid' : 'low';
      return { days, bal, score, level };
    },
    [lastVisitOf]
  );

  const addPlan = async () => {
    if (!repId || !gov || saving) return;
    if (weekly && days.length === 0) { setError('اختار يوم واحد على الأقل للجدول الأسبوعي.'); return; }
    const rep = repOptions.find((u) => u.id === repId);
    if (!rep) return;
    setSaving(true);
    setError(null);
    try {
      const { error: err } = await supabase.from('visit_area_plans').insert({
        plan_date: date,
        rep_id: rep.id,
        rep_name: rep.name,
        branch_name: rep.branchName || currentUser?.branchName || null,
        governorate: gov,
        region: region || null,
        note: note.trim() || null,
        ...(weekly ? { recurring: true, weekdays: days } : {}),
        assigned_by: currentUser?.id || null,
        assigned_by_name: currentUser?.name || null,
      });
      if (err) {
        setError(weekly && /recurring|weekdays|column/i.test(err.message || '') ? 'شغّل سكريبت visit_area_weekly.sql في Supabase الأول.' : 'تعذر حفظ الخطة. اتأكد من صلاحيتك على فرع المندوب.');
      } else {
        setNote('');
        setRegion('');
        setDays([]);
        setWeekly(false);
        await load();
      }
    } finally {
      setSaving(false);
    }
  };

  const removePlan = async (id: string) => {
    const { error: err } = await supabase.from('visit_area_plans').delete().eq('id', id);
    if (err) setError('تعذر حذف الخطة.');
    else setAllPlans((prev) => prev.filter((p) => p.id !== id));
  };

  const todayStats = useMemo(() => {
    let total = 0, done = 0, due = 0;
    if (isRep) {
      const seen = new Set<string>();
      myPlans.forEach((p) => {
        customersOfPlan(p).forEach((c) => {
          if (seen.has(c.id)) return;
          seen.add(c.id);
          total += 1;
          if (doneOf(c)) done += 1;
          else due += Math.max(0, Number(c.balance) || 0);
        });
      });
    }
    return { total, done, due };
  }, [isRep, myPlans, customersOfPlan, doneOf]);

  if (!isManager && !isRep) return null;

  return (
    <section className="vgp" dir="rtl" aria-label="خطة المنطقة اليومية">
      {/* التوب بار */}
      <div className="vgp-top">
        <div className="vgp-top__icon" aria-hidden="true">🗺️</div>
        <div className="vgp-top__txt">
          <div className="vgp-top__title">{isRep ? 'خطتي اليوم' : 'خطة المناطق اليومية'}</div>
          <div className="vgp-top__sub">
            {isRep ? 'عملاء المنطقة اللي اتحددت لك، مع سبب الزيارة.' : 'حدد لكل مندوب المحافظة اللي هيزورها.'}
          </div>
        </div>
        <div className="vgp-top__spacer" />
        <input type="date" className="vgp-pill vgp-pill--date" value={date} onChange={(e) => setDate(e.target.value || todayStr)} aria-label="تاريخ الخطة" />
        <button type="button" className="vgp-pill vgp-pill--btn" onClick={load} aria-label="تحديث الخطة">
          <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
          تحديث
        </button>
      </div>

      {error && <div className="vgp-err">{error}</div>}

      {/* بطاقة التكليف */}
      {isManager && (
        <div className="vgp-panel">
          <div className="vgp-panel__head">
            <span className="vgp-dot" aria-hidden="true" />
            <h3>كلّف مندوب بمنطقة</h3>
            <small>اختار المندوب، وبعدها المحافظة والمنطقة</small>
          </div>
          <div className="vgp-form">
            <div className="vgp-field">
              <label htmlFor="vgp-rep">المندوب</label>
              <select id="vgp-rep" value={repId} onChange={(e) => setRepId(e.target.value)} aria-label="المندوب">
                <option value="">اختر المندوب</option>
                {repOptions.map((u) => (
                  <option key={u.id} value={u.id}>{u.name}</option>
                ))}
              </select>
            </div>
            <div className="vgp-field">
              <label htmlFor="vgp-gov">المحافظة</label>
              <select id="vgp-gov" value={gov} onChange={(e) => { setGov(e.target.value); setRegion(''); }} aria-label="المحافظة">
                <option value="">{repId ? 'محافظات المندوب' : 'اختر المحافظة'}</option>
                {govOptions.map((g) => (
                  <option key={g.name} value={g.name}>{g.name} ({g.count} عميل)</option>
                ))}
              </select>
            </div>
            <div className="vgp-field">
              <label htmlFor="vgp-region">المنطقة</label>
              <select id="vgp-region" value={region} onChange={(e) => setRegion(e.target.value)} aria-label="المنطقة" disabled={!gov}>
                <option value="">كل مناطق المحافظة</option>
                {regionOptions.map((r) => (
                  <option key={r.name} value={r.name}>{r.name} ({r.count} عميل)</option>
                ))}
              </select>
            </div>
            <div className="vgp-field">
              <label htmlFor="vgp-note">ملاحظة للمندوب (اختياري)</label>
              <input id="vgp-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="ملاحظة للمندوب (اختياري)" aria-label="ملاحظة" />
            </div>
            <button type="button" className="vgp-btn" onClick={addPlan} disabled={!repId || !gov || saving}>
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              {saving ? 'جارٍ الحفظ…' : 'تكليف'}
            </button>
          </div>
          <div className="vgp-weekly">
            <label className="vgp-weekly__t">
              <input type="checkbox" checked={weekly} onChange={(e) => setWeekly(e.target.checked)} /> ثابت كل أسبوع
            </label>
            {weekly && (
              <div className="vgp-days" role="group" aria-label="أيام الأسبوع">
                {DAYS.map((x) => (
                  <button
                    type="button"
                    key={x.d}
                    className={`vgp-day${days.includes(x.d) ? ' is-on' : ''}`}
                    onClick={() => setDays((p) => (p.includes(x.d) ? p.filter((y) => y !== x.d) : [...p, x.d]))}
                  >
                    {x.l}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="vgp-hint">
            {repId && govOptions.length === 0
              ? 'المندوب ده ماعندوش عملاء ليهم محافظة مسجلة.'
              : gov
              ? `${pickedCount} عميل في ${gov}${region ? ` — ${region}` : ''}${repId ? ' على المندوب المختار' : ''}`
              : repId
              ? `${govOptions.length} محافظة على المندوب المختار`
              : 'اختر المندوب عشان تشوف محافظاته ومناطقه وعدد عملائه.'}
          </div>
        </div>
      )}

      {/* أرقام المندوب */}
      {isRep && myPlans.length > 0 && (
        <div className="vgp-band">
          <div className="vgp-stat vgp-stat--blue"><b>{todayStats.total}</b><span>عميل في خطتك</span></div>
          <div className="vgp-stat vgp-stat--green"><b>{todayStats.done}</b><span>تمت زيارتهم</span></div>
          <div className="vgp-stat vgp-stat--amber"><b>{todayStats.total - todayStats.done}</b><span>باقية</span></div>
          <div className="vgp-stat vgp-stat--rose"><b>{Math.round(todayStats.due).toLocaleString('en-US')}</b><span>مستحق تحصيله (ج.م)</span></div>
        </div>
      )}

      {/* جدول الأسبوع */}
      {isRep && (
        <div className="vgp-panel">
          <div className="vgp-panel__head">
            <span className="vgp-dot" aria-hidden="true" />
            <h3>جدول الأسبوع</h3>
          </div>
          <div className="vgp-week" aria-label="جدول الأسبوع">
            {weekRows.map((r, i) => (
              <div className={`vgp-dayc${i === 0 ? ' is-today' : ''}${r.items.length ? ' has' : ''}`} key={r.iso}>
                <div className="vgp-dayc__n">{r.label}</div>
                <div className="vgp-dayc__dt">{r.iso.slice(5)}</div>
                {r.items.length === 0 ? (
                  <div className="vgp-dayc__e">—</div>
                ) : (
                  r.items.map((p) => (
                    <div className="vgp-dayc__p" key={p.id}>{p.governorate}{p.region ? ` • ${p.region}` : ''}</div>
                  ))
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {loading && myPlans.length === 0 && <div className="vgp-empty">جارٍ تحميل الخطة…</div>}
      {!loading && myPlans.length === 0 && !error && (
        <div className="vgp-panel">
          <div className="vgp-empty">
            {isRep ? 'مفيش منطقة متحددة لك في اليوم ده. اسأل المشرف.' : 'مفيش تكليفات في اليوم ده.'}
          </div>
        </div>
      )}

      {/* كارت التكليف + كروت العملاء */}
      {myPlans.map((p) => {
        const list = customersOfPlan(p);
        const done = list.filter((c) => doneOf(c)).length;
        const pct = list.length ? Math.round((done / list.length) * 100) : 0;
        const limit = limits[p.id] || PAGE;
        return (
          <div className="vgp-plan" key={p.id}>
            <div className="vgp-planhead">
              <span className="vgp-gov"><MapPin size={16} aria-hidden="true" /> {p.governorate}{p.region ? ` — ${p.region}` : ''}</span>
              {p.recurring && <span className="vgp-tag vgp-tag--ok">كل {(p.weekdays || []).map(dayName).join(' و ')}</span>}
              {!isRep && <span className="vgp-rep">المندوب: {p.rep_name}</span>}
              <div className="vgp-prog">
                <div className="vgp-bar"><div className="vgp-fill" style={{ width: `${pct}%` }} /></div>
                <span className="vgp-pct">{done} من {list.length} عميل ({pct}%)</span>
              </div>
              {isManager && (
                <button type="button" className="vgp-del" onClick={() => removePlan(p.id)} aria-label="حذف التكليف" title={p.recurring ? 'يحذف الجدول الأسبوعي كله' : undefined}>
                  <X className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              )}
            </div>
            {p.note && <div className="vgp-note">{p.note}{p.assigned_by_name ? ` — ${p.assigned_by_name}` : ''}</div>}

            {list.length === 0 ? (
              <div className="vgp-empty">مفيش عملاء ليهم محافظة "{p.governorate}" على المندوب ده.</div>
            ) : isRep ? (
              <>
                <div className="vgp-grid">
                  {[...list]
                    .map((c) => ({ c, v: doneOf(c), info: smartInfo(c) }))
                    .sort((x, y) => (x.v ? 1 : 0) - (y.v ? 1 : 0) || y.info.score - x.info.score)
                    .slice(0, limit)
                    .map(({ c, v, info }) => {
                      const sel = reasonOf[c.id] || suggest(c);
                      const pinned = typeof c.latitude === 'number' && typeof c.longitude === 'number';
                      const geo = v ? geoStatusBadgeMeta(v.geoVerification?.status) : null;
                      return (
                        <div className={`vgp-cust vgp-cust--${v ? 'done' : info.level}`} key={c.id}>
                          <div className="vgp-cust__top">
                            <div className="vgp-cust__name">{c.storeName || c.name}</div>
                            {!v && (
                              <span className={`vgp-prio vgp-prio--${info.level}`}>
                                {info.level === 'high' ? 'أولوية عالية' : info.level === 'mid' ? 'متوسطة' : 'عادية'}
                              </span>
                            )}
                            {v && <span className="vgp-prio vgp-prio--done">تمت</span>}
                          </div>
                          <div className="vgp-cust__meta">
                            {c.code}{c.region ? ` • ${c.region}` : ''}{c.tier ? ` • ${c.tier}` : ''}
                          </div>
                          <div className="vgp-facts">
                            <div className="vgp-fact vgp-fact--bal">
                              <b>{info.bal > 0 ? Math.round(info.bal).toLocaleString('en-US') : '0'}</b>
                              <span>مستحق (ج.م)</span>
                            </div>
                            <div className="vgp-fact vgp-fact--month">
                              <b>{monthCount(c)}</b>
                              <span>زيارة هذا الشهر</span>
                            </div>
                            <div className="vgp-fact vgp-fact--days">
                              <b>{info.days === null ? '—' : info.days}</b>
                              <span>{info.days === null ? 'لم يُزر' : 'يوم من آخر زيارة'}</span>
                            </div>
                          </div>
                          <div className="vgp-tags">
                            {pinned ? (
                              <span className={`vgp-tag ${c.locationLocked ? 'vgp-tag--ok' : ''}`}>
                                {c.locationLocked ? 'موقع معتمد' : 'موقع مثبّت'}
                              </span>
                            ) : !(c.locationLocked && !canManageLocationLock(role)) ? (
                              <button
                                type="button"
                                className="vgp-tag vgp-tag--warn"
                                disabled={pinningFor === c.id}
                                onClick={() => void pinCustomerLocation(c)}
                                title="تثبيت موقع العميل اختياري — من الكرت مباشرة من غير نموذج"
                              >
                                <MapPin size={11} /> {pinningFor === c.id ? 'جاري التحديد…' : 'تثبيت موقع'}
                              </button>
                            ) : (
                              <span className="vgp-tag vgp-tag--warn">موقع غير مثبّت</span>
                            )}
                            {geo && (
                              <span className={`vgp-tag ${geo.tone === 'ok' ? 'vgp-tag--ok' : geo.tone === 'risk' ? 'vgp-tag--risk' : geo.tone === 'warn' ? 'vgp-tag--warn' : ''}`}>
                                {geo.label}
                              </span>
                            )}
                          </div>
                          {pinMsg[c.id] && (
                            <div className={`text-[11px] font-bold mt-1 ${pinMsg[c.id].startsWith('تم') ? 'text-emerald-700' : 'text-rose-600'}`}>
                              {pinMsg[c.id]}
                            </div>
                          )}
                          {v ? (
                            <div className="vgp-cust__meta">اتزار النهارده ({v.type})</div>
                          ) : (
                            <>
                              <div className="vgp-reasons" role="group" aria-label="إجراء سريع">
                                {REASONS.map((r) => (
                                  <button
                                    type="button"
                                    key={r.id}
                                    className={`vgp-reason vgp-reason--${r.id}${r.id === 'collection' && quickCollectFor === c.id ? ' is-on' : ''}`}
                                    onClick={() => {
                                      if (r.id === 'collection') {
                                        setQuickCollectFor((prev) => (prev === c.id ? null : c.id));
                                        setQuickAmount('');
                                        setQuickMsg((prev) => ({ ...prev, [c.id]: '' }));
                                      } else if (r.id === 'followup') {
                                        setQuickConfirm({ id: c.id, kind: 'followup' });
                                      } else if (r.id === 'absent') {
                                        setQuickConfirm({ id: c.id, kind: 'absent' });
                                      } else {
                                        onStart(c, r.id);
                                      }
                                    }}
                                  >
                                    {r.label}{suggest(c) === r.id ? ' ✦' : ''}
                                  </button>
                                ))}
                              </div>
                              {quickConfirm?.id === c.id && (
                                <div className="flex items-center gap-2 mt-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2">
                                  <span className="flex-1 min-w-0 text-[11px] font-black text-slate-700">
                                    {quickConfirm.kind === 'followup'
                                      ? `تأكيد تسجيل زيارة متابعة لـ«${c.name}»؟`
                                      : `تأكيد تسجيل «العميل غير متواجد» لـ«${c.name}»؟`}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      if (quickConfirm.kind === 'followup') {
                                        saveQuickVisit(c, { type: 'متابعة' });
                                      } else {
                                        saveQuickVisit(c, {
                                          type: 'متابعة',
                                          completionStatus: 'failed',
                                          failureReason: 'العميل غير متواجد',
                                          notes: 'العميل غير متواجد',
                                        });
                                      }
                                      setQuickConfirm(null);
                                    }}
                                    className={`rounded-lg px-3 py-1.5 text-[11px] font-black text-white cursor-pointer transition active:scale-95 ${quickConfirm.kind === 'followup' ? 'bg-violet-600 hover:bg-violet-700' : 'bg-amber-600 hover:bg-amber-700'}`}
                                  >
                                    تأكيد التسجيل
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setQuickConfirm(null)}
                                    className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-[11px] font-black text-slate-600 cursor-pointer"
                                  >
                                    إلغاء
                                  </button>
                                </div>
                              )}
                              {quickCollectFor === c.id && (
                                <div className="flex items-center gap-2 mt-2">
                                  <input
                                    type="text"
                                    inputMode="numeric"
                                    dir="ltr"
                                    value={quickAmount}
                                    onChange={(event) => setQuickAmount(event.target.value.replace(/[^0-9.]/g, ''))}
                                    onFocus={(event) => event.target.select()}
                                    onKeyDown={(event) => { if (event.key === 'Enter') submitQuickCollect(c); }}
                                    className="flex-1 min-w-0 rounded-xl border border-emerald-300 bg-white px-3 py-2 text-sm font-black text-slate-800 text-right"
                                    placeholder="مبلغ التحصيل (ج.م)"
                                    aria-label="مبلغ التحصيل"
                                    autoFocus
                                  />
                                  <button
                                    type="button"
                                    onClick={() => submitQuickCollect(c)}
                                    className="rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white px-3.5 py-2 text-xs font-black cursor-pointer transition active:scale-95"
                                  >
                                    تسجيل
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setQuickCollectFor(null)}
                                    className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-black text-slate-600 cursor-pointer"
                                  >
                                    إلغاء
                                  </button>
                                </div>
                              )}
                              {quickMsg[c.id] && (
                                <div className="text-[11px] font-bold text-rose-600 mt-1">{quickMsg[c.id]}</div>
                              )}
                              <div className="vgp-bottom">
                                {c.phone && (
                                  <a className="vgp-link" href={`tel:${c.phone}`} aria-label="اتصال">
                                    <Phone className="w-3.5 h-3.5" aria-hidden="true" /> اتصال
                                  </a>
                                )}
                                <button type="button" className="vgp-full" onClick={() => onStart(c, sel)}>
                                  زيارة كاملة
                                </button>
                              </div>
                            </>
                          )}
                        </div>
                      );
                    })}
                </div>
                {list.length > limit && (
                  <div className="vgp-more">
                    <button type="button" onClick={() => setLimits((prev) => ({ ...prev, [p.id]: limit + PAGE }))}>
                      عرض المزيد ({list.length - limit})
                    </button>
                  </div>
                )}
              </>
            ) : null}
          </div>
        );
      })}

      {/* قائمة زيارات اليوم */}
      {todayVisits.length > 0 && (
        <div className="vgp-plan">
          <div className="vgp-planhead">
            <span className="vgp-gov">
              زيارات اليوم ({todayVisits.length}){todayVisits.some((u) => !u.planned) ? ` • خارج الجدول: ${todayVisits.filter((u) => !u.planned).length}` : ''}
            </span>
          </div>
          <div className="vgp-visits">
            {todayVisits.map((u, i) => (
              <div className="vgp-visit" key={i}>
                <div className="vgp-visit__n">
                  <b>{u.name}</b>
                  <span>{[u.c?.governorate, u.c?.region].filter(Boolean).join(' • ')}{isManager && u.rep ? ` — ${u.rep}` : ''}</span>
                </div>
                <div className="vgp-tags">
                  {u.f.order && <span className="vgp-tag vgp-tag--ok">أمر بيع</span>}
                  {u.f.collection && <span className="vgp-tag vgp-tag--ok">تحصيل</span>}
                  {u.f.ret && <span className="vgp-tag vgp-tag--risk">مرتجع</span>}
                  {!u.f.order && !u.f.collection && !u.f.ret && <span className="vgp-tag">متابعة</span>}
                  <span className={`vgp-tag ${u.planned ? '' : 'vgp-tag--warn'}`}>{u.planned ? 'ضمن الجدول' : 'خارج الجدول'}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
};

export default VisitAreaPlan;
