import React, { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { isBranchMatch, normalizeArabicText } from '../services/arabicMatchingService';
import { normalizeSectorValue, userMatchesSector } from '../services/sectorResolver';
import { supabase } from '../services/supabaseService';
import {
  MapPin,
  Clock,
  Plus,
  Eye,
  X,
  ChevronLeft,
  ChevronRight,
  AlertCircle,
  CheckCircle2,
  Calendar,
  RotateCcw,
  Wallet,
  Search,
  Filter,
  Users,
  RotateCw,
  Building2,
  UserCheck,
  DollarSign,
  Tag,
  ArrowUpDown,
  Phone,
  FileText,
  ExternalLink,
  Navigation2,
  Crosshair,
  Compass,
  Camera,
  Lock,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { formatCurrency } from '../services/invoiceService';
import CustomerWeekForecastCard from './CustomerWeekForecastCard';
import CustomerQuickPopover from './CustomerQuickPopover';
import { normalizeCloudinaryConfig, optimizeImageUrl, uploadImageToCloudinary } from '../services/cloudinaryService';
import defaultStoreAvatar from '../assets/images/store_avatar_1794558443874.jpg';
import {
  calculateDistanceMeters,
  formatDistance,
  canManageLocationLock,
  requestLiveGps,
  verifyVisitLocation,
  watermarkAndCompressLivePhoto,
  geoStatusBadgeMeta,
  LiveGpsReading,
} from '../services/geoVerificationService';
import type { Customer, CustomerVisit } from '../types';
import { EmptyState } from './ui/EmptyState';
import { CustomerSearchSelect } from './CustomerSearchSelect';
import '../styles/visits-gps.css';
import '../styles/visits-polish.css';
import { DebouncedSearchInput } from './DebouncedSearchInput';
// الأقسام الثقيلة (خطة اليوم/خريطة التغطية/تحليلات المناطق) بتتحمّل عند الحاجة
// بدل ما تدخل كلها في حزمة صفحة الزيارات من أول فتح.
const VisitAreaPlan = React.lazy(() => import('./VisitAreaPlan').then((m) => ({ default: m.VisitAreaPlan })));
const VisitAreaAnalytics = React.lazy(() => import('./VisitAreaAnalytics').then((m) => ({ default: m.VisitAreaAnalytics })));
const VisitCoverageTree = React.lazy(() => import('./VisitCoverageTree').then((m) => ({ default: m.VisitCoverageTree })));
const SectionLoading = () => (
  <div className="tg-card p-6 text-center text-xs font-bold text-[var(--app-text-muted)]">جاري التحميل...</div>
);
import { useAreaAnalyticsAccess } from '../services/tabGrantsService';
import type { PlanReason } from './VisitAreaPlan';


/** أسماء ملهاش معنى جاية من الشيت (#N/A، حرف واحد...) — بنشيلها من القوايم */
const isRealName = (v?: string | null): boolean => {
  const t = String(v || '').trim();
  if (t.length < 3) return false;
  if (/^#(N\/A|REF!|VALUE!|NAME\?)/i.test(t)) return false;
  if (/^[\d\s\-_.]+$/.test(t)) return false;
  return true;
};
/** تنظيف اسم محافظة/منطقة للمقارنة والعرض */
const cleanPlace = (v?: string | null): string => {
  const t = String(v || '').replace(/\s+/g, ' ').trim();
  return isRealName(t) || t.length === 2 ? t : '';
};
const WEEKDAYS_AR: [number, string][] = [
  [6, 'السبت'], [0, 'الأحد'], [1, 'الإثنين'], [2, 'الثلاثاء'], [3, 'الأربعاء'], [4, 'الخميس'], [5, 'الجمعة'],
];

const resolveStoreAvatar = (customer?: Partial<Customer> | null): string => {
  const uploaded =
    customer?.locationPhotoUrl ||
    customer?.storePhotos?.[0] ||
    customer?.profileImageUrl ||
    customer?.avatarUrl ||
    '';
  return uploaded ? optimizeImageUrl(uploaded, 160, true) : defaultStoreAvatar;
};

const onStoreAvatarError = (e: React.SyntheticEvent<HTMLImageElement>) => {
  const img = e.currentTarget;
  if (!img.dataset.fallback) {
    img.dataset.fallback = '1';
    img.src = defaultStoreAvatar;
  }
};

import { COMPLETION_STATUS_LABELS, FAILURE_REASONS, POSTPONEMENT_REASONS, VISIT_TYPE_CONFIG, getRequiredVisitFields, getVisitTypeHint } from '../services/visitFormConfig';

const SIMPLE_VISIT_TYPES: { id: string; label: string; color: string }[] = VISIT_TYPE_CONFIG.map((t) => ({
  id: t.id,
  label: t.label,
  color: t.id === 'تحصيل' ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800'
    : t.id === 'طلب بيع' ? 'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/40 dark:text-indigo-300 dark:border-indigo-800'
    : t.id === 'متابعة' ? 'bg-purple-50 text-purple-700 border-purple-200 dark:bg-purple-950/40 dark:text-purple-300 dark:border-purple-800'
    : 'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/40 dark:text-blue-300 dark:border-blue-800',
}));

interface VisitForm {
  customerId: string;
  customerName: string;
  customerCode: string;
  repId: string;
  date: string;
  time: string;
  type: string;
  collectedAmount: number;
  notes: string;
  completionStatus: 'completed' | 'partial' | 'postponed' | 'failed';
  postponementReason: string;
  failureReason: string;
  arrivalAt: string;
  startedAt: string;
  endedAt: string;
  routePlanId: string;
  routeStopOrder: string;
}

export const VisitsDashboard: React.FC = () => {
  const {
    currentUser,
    customers,
    users,
    cloudinaryConfig,
    getVisibleVisits,
    getVisibleCustomers,
    invoices,
    canManageSectorGate,
    activeSectorFilter,
    setActiveSectorFilter,
    effectiveSectorFilter,
    addVisit,
    updateVisit,
    updateCustomer,
  } = useApp();

  const activeSector: 'home' | 'electrical' | 'none' = canManageSectorGate
    ? activeSectorFilter
    : effectiveSectorFilter;

  // استبعاد المرتجعات تماماً من شاشة الزيارات لأن طلب المرتجع له دورته المستقلة
  const visits = useMemo<CustomerVisit[]>(() => {
    const v = getVisibleVisits();
    const arr = Array.isArray(v) ? v : [];
    return arr.filter(
      (visit) =>
        !visit.isReturn &&
        visit.type !== 'مرتجع' &&
        visit.type !== 'فاتورة مرتجع لدي العميل' &&
        visit.outcome !== 'مرتجع لدي العميل' &&
        !visit.returnStatus
    );
  }, [getVisibleVisits]);

  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const [timeFilter, setTimeFilter] = useState<'all' | 'today' | 'week' | 'month'>('month');
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'منفذة' | 'معلقة' | 'ملغاة'>('all');
  const [geoFilter, setGeoFilter] = useState<'all' | 'verified' | 'flagged'>('all');
  const [repFilter, setRepFilter] = useState<string>('all');
  const [branchFilter, setBranchFilter] = useState<string>('all');
  const [govFilter, setGovFilter] = useState<string>('all');
  const [regionFilter, setRegionFilter] = useState<string>('all');
  const [supervisorFilter, setSupervisorFilter] = useState<string>('all');
  const [weekdayFilter, setWeekdayFilter] = useState<string>('all');
  const VISITS_CHUNK = 10;
  const [visibleVisitsCount, setVisibleVisitsCount] = useState(VISITS_CHUNK);

  const [showForm, setShowForm] = useState(false);
  const [selectedVisit, setSelectedVisit] = useState<CustomerVisit | null>(null);
  const [flash, setFlash] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [todayStr] = useState(() => new Date().toISOString().slice(0, 10));

  // Geolocation & Geofencing states
  const [repGps, setRepGps] = useState<LiveGpsReading | null>(null);
  const [isCapturingGps, setIsCapturingGps] = useState(false);
  const [gpsNotice, setGpsNotice] = useState<string | null>(null);
  const [proofPhotoUrl, setProofPhotoUrl] = useState<string>('');
  const [isUploadingProof, setIsUploadingProof] = useState(false);
  const [productPhotos, setProductPhotos] = useState<string[]>([]);
  const [isUploadingProductPhotos, setIsUploadingProductPhotos] = useState(false);
  const [showGpsHistory, setShowGpsHistory] = useState(false);

  const canApproveLocations = canManageLocationLock(currentUser?.role);

  const initialForm: VisitForm = {
    customerId: '',
    customerName: '',
    customerCode: '',
    repId: currentUser?.role === 'sales_rep' ? currentUser.id : '',
    date: todayStr,
    time: '09:00',
    type: 'تحصيل',
    collectedAmount: 0,
    notes: '',
    completionStatus: 'completed',
    postponementReason: '',
    failureReason: '',
    arrivalAt: '',
    startedAt: '',
    endedAt: '',
    routePlanId: '',
    routeStopOrder: '',
  };

  const [form, setForm] = useState<VisitForm>(initialForm);
  // لما الزيارة تبدأ من كارت الخطة: نموذج مبسّط (من غير الشرح الطويل والموقف المالي)
  const [planFlow, setPlanFlow] = useState(false);

  // تبويب تحليلات المناطق: للمشرف/المدير/الإدارة، والإدارة بتتحكم في مين يشوفه
  const canSeeAreas = useAreaAnalyticsAccess(currentUser?.id, currentUser?.role);
  const [viewTab, setViewTab] = useState<'visits' | 'coverage' | 'areas'>('visits');
  // نعرض جدول سطح المكتب أو كروت الموبايل (واحد بس) حسب عرض الشاشة بدل ما نبني الاتنين
  // ونخفيهم بالـCSS — كان بيضاعف عناصر الصفحة مع كل «عرض المزيد».
  const [isDesktopView, setIsDesktopView] = useState<boolean>(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(min-width: 1024px)').matches
      : true
  );
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(min-width: 1024px)');
    const onChange = () => setIsDesktopView(mq.matches);
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);
  const viewTabs = canSeeAreas ? (
    <div className="vap-tabs" role="tablist" aria-label="أقسام الزيارات">
      <button type="button" role="tab" aria-selected={viewTab === 'visits'} className={`vap-tab${viewTab === 'visits' ? ' is-on' : ''}`} onClick={() => setViewTab('visits')}>الزيارات</button>
      <button type="button" role="tab" aria-selected={viewTab === 'coverage'} className={`vap-tab${viewTab === 'coverage' ? ' is-on' : ''}`} onClick={() => setViewTab('coverage')}>خريطة التغطية</button>
      <button type="button" role="tab" aria-selected={viewTab === 'areas'} className={`vap-tab${viewTab === 'areas' ? ' is-on' : ''}`} onClick={() => setViewTab('areas')}>تحليلات المناطق</button>
    </div>
  ) : null;

  // فتح نموذج الزيارة من كارت خطة المنطقة بعد ما السبب يتحدد
  const startPlanVisit = (c: Customer, reason: PlanReason) => {
    const typeMap: Record<PlanReason, string> = { collection: 'تحصيل', order: 'طلب بيع', followup: 'متابعة', return: 'متابعة', absent: 'متابعة' };
    if (reason === 'return') {
      // المرتجع له دورته المستقلة: نفتح شاشة المرتجعات والعميل معبّى، وتتسجل زيارة المرتجع من هناك
      try { sessionStorage.setItem('dream_pending_return_customer', c.id); } catch { /* ignore */ }
      window.dispatchEvent(new CustomEvent('dream:navigate', { detail: { tab: 'returns' } }));
      window.dispatchEvent(new CustomEvent('dream:open-return', { detail: { customerId: c.id } }));
      return;
    }
    const absent = reason === 'absent';
    setForm({
      ...initialForm,
      customerId: c.id,
      customerName: c.name,
      customerCode: c.code,
      type: typeMap[reason],
      completionStatus: absent ? 'failed' : 'completed',
      failureReason: absent ? 'العميل غير متواجد' : '',
      notes: absent ? 'العميل غير متواجد' : '',
    });
    setPlanFlow(true);
    setShowForm(true);
  };

  useEffect(() => {
    if (!showForm) setPlanFlow(false);
  }, [showForm]);

  // بحث وفلترة العملاء داخل مودال تسجيل الزيارة
  const [customerSearch, setCustomerSearch] = useState('');
  const [customerRepFilter, setCustomerRepFilter] = useState('all');
  const [customerBranchFilter, setCustomerBranchFilter] = useState('all');

  const myCustomers = useMemo(() => {
    return getVisibleCustomers();
  }, [customers, users, currentUser, getVisibleCustomers]);

  const customerMap = useMemo(() => {
    const map = new Map<string, Customer>();
    customers.forEach((c) => {
      if (c.id) map.set(c.id, c);
      if (c.code) map.set(`code:${c.code}`, c);
    });
    return map;
  }, [customers]);

  const findCustomerForVisit = (v: Pick<CustomerVisit, 'customerId' | 'customerCode'>): Customer | null => {
    if (v.customerId && customerMap.has(v.customerId)) return customerMap.get(v.customerId)!;
    if (v.customerCode && customerMap.has(`code:${v.customerCode}`)) return customerMap.get(`code:${v.customerCode}`)!;
    return null;
  };

  const selectedCustomerObj = useMemo(() => {
    if (!form.customerId) return null;
    return myCustomers.find((c) => c.id === form.customerId) || null;
  }, [form.customerId, myCustomers]);

  // المناديب المتاحين للفلترة من قائمة العملاء
  const customerRepOptions = useMemo(() => {
    const reps = new Set<string>();
    myCustomers.forEach((c) => {
      const rep = c.salesRepName || c.repName;
      if (rep) reps.add(rep);
    });
    return Array.from(reps).sort((a, b) => a.localeCompare(b, 'ar'));
  }, [myCustomers]);
  const customerBranchOptions = useMemo(() => {
    const branches = new Set<string>();
    myCustomers.forEach((c) => {
      const b = (c.branchName || '').trim();
      if (b) branches.add(b);
    });
    return Array.from(branches).sort((a, b) => a.localeCompare(b, 'ar'));
  }, [myCustomers]);

  // عملاء للمودال: فلتر مندوب + فلتر منطقة + بحث، مرتّبين حسب المديونية (الأعلى أولًا)
  const filteredModalCustomers = useMemo(() => {
    if (!showForm) return [];
    let list = myCustomers;
    if (customerRepFilter !== 'all') {
      list = list.filter((c) => (c.salesRepName || c.repName) === customerRepFilter);
    }
    if (customerBranchFilter !== 'all') {
      list = list.filter((c) => (c.branchName || '') === customerBranchFilter);
    }
    const q = customerSearch.trim().toLowerCase();
    if (q) {
      list = list.filter(
        (c) =>
          (c.name || '').toLowerCase().includes(q) ||
          (c.code || '').toLowerCase().includes(q)
      );
    }
    return [...list].sort((a, b) => (Number(b.currentBalance ?? b.balance ?? 0)) - (Number(a.currentBalance ?? a.balance ?? 0)));
  }, [showForm, myCustomers, customerSearch, customerRepFilter, customerBranchFilter]);

  // Request Rep live GPS position (maximumAge: 0 prohibits stale cache)
  const requestCurrentRepGps = async (): Promise<LiveGpsReading | null> => {
    setIsCapturingGps(true);
    const res = await requestLiveGps(12000);
    setIsCapturingGps(false);
    if (!res.ok) {
      setGpsNotice('error' in res ? res.error : 'تعذر التقاط الموقع');
      return null;
    }
    setRepGps(res.coords);
    setGpsNotice(null);
    return res.coords;
  };

  useEffect(() => {
    if (showForm) {
      setProofPhotoUrl('');
      setProductPhotos([]);
      setFormErrors([]);
      setGpsNotice(null);
      requestCurrentRepGps().catch(() => {});
    }
  }, [showForm]);

  const liveGeoCheck = useMemo(() => {
    if (!showForm || !selectedCustomerObj) {
      return {
        status: 'unverified' as const,
        distanceMeters: undefined,
        accuracyMeters: undefined,
        speedKmh: undefined,
        flags: [],
        verifiedAt: '',
        requiresLivePhoto: false,
        requiresSupervisorReview: false,
        label: '',
      };
    }
    return verifyVisitLocation({
      repGps,
      customer: selectedCustomerObj,
      repVisits: visits,
      repId: form.repId || currentUser?.id,
    });
  }, [showForm, repGps, selectedCustomerObj, visits, form.repId, currentUser?.id]);

  const handleCaptureProofPhoto = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !selectedCustomerObj) return;
    setIsUploadingProof(true);
    setGpsNotice(null);
    try {
      const stamped = await watermarkAndCompressLivePhoto(file, {
        customerName: selectedCustomerObj.name,
        repName: currentUser?.name || 'المندوب',
        latitude: repGps?.latitude,
        longitude: repGps?.longitude,
        distanceMeters: liveGeoCheck.distanceMeters,
        reason: liveGeoCheck.status === 'outside_range' ? 'خارج النطاق' : 'إثبات ميداني',
      });
      const cfg = normalizeCloudinaryConfig(cloudinaryConfig);
      const uploaded = await uploadImageToCloudinary(stamped, { config: cfg, folder: 'tantawy_visit_proofs', maxSizeMB: 5 });
      setProofPhotoUrl(uploaded.url);
    } catch (err: any) {
      setGpsNotice(err?.message || 'تعذر رفع صورة الإثبات الميداني');
    } finally {
      setIsUploadingProof(false);
    }
  };

  const handleCaptureProductPhotos = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length === 0) return;
    setIsUploadingProductPhotos(true);
    setGpsNotice(null);
    try {
      const cfg = normalizeCloudinaryConfig(cloudinaryConfig);
      const urls: string[] = [];
      for (const file of files.slice(0, 6)) {
        const uploaded = await uploadImageToCloudinary(file, { config: cfg, folder: 'tantawy_visit_products', maxSizeMB: 5 });
        urls.push(uploaded.url);
      }
      setProductPhotos((prev) => [...prev, ...urls].slice(0, 10));
    } catch (err: any) {
      setGpsNotice(err?.message || 'تعذر رفع صور المنتجات');
    } finally {
      setIsUploadingProductPhotos(false);
    }
  };

  // Pin customer GPS into customer record (respecting supervisor lock)
  const handlePinCustomerLocation = async () => {
    if (!selectedCustomerObj) return;
    if (selectedCustomerObj.locationLocked && !canApproveLocations) {
      setGpsNotice('موقع العميل معتمد ومقفل 🔒 من المشرف ولا يمكن تغييره من حساب المندوب.');
      return;
    }
    setGpsNotice('جاري قراءة الأقمار الصناعية وتحديد موقع المتجر بدقة...');
    const coords = await requestCurrentRepGps();
    if (!coords) return;

    const prevLat = selectedCustomerObj.latitude;
    const prevLng = selectedCustomerObj.longitude;
    let movedMeters: number | null = null;
    if (typeof prevLat === 'number' && typeof prevLng === 'number') {
      const R = 6371000;
      const dLat = ((coords.latitude - prevLat) * Math.PI) / 180;
      const dLng = ((coords.longitude - prevLng) * Math.PI) / 180;
      const a = Math.sin(dLat/2)**2 + Math.cos((prevLat*Math.PI)/180)*Math.cos((coords.latitude*Math.PI)/180)*Math.sin(dLng/2)**2;
      movedMeters = Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a)));
    }

    const historyEntry = {
      latitude: coords.latitude,
      longitude: coords.longitude,
      accuracy: coords.accuracy,
      capturedAt: coords.timestamp,
      capturedBy: currentUser?.name || 'المندوب',
      capturedByRole: currentUser?.role || '',
      previousLatitude: prevLat,
      previousLongitude: prevLng,
      reason: movedMeters != null ? `تحديث موقع (إزاحة تقريبية ${movedMeters}م)` : 'تثبيت موقع مبدئي',
      source: 'visit' as const,
    };

    const updatedCustomer: Customer = {
      ...selectedCustomerObj,
      latitude: coords.latitude,
      longitude: coords.longitude,
      locationAccuracy: coords.accuracy,
      locationAddress: selectedCustomerObj.address || selectedCustomerObj.region || selectedCustomerObj.branchName || '',
      locationCapturedAt: coords.timestamp,
      locationCapturedBy: currentUser?.name || 'المندوب',
      locationPhotoUrl: proofPhotoUrl || selectedCustomerObj.locationPhotoUrl,
      locationLocked: canApproveLocations ? true : Boolean(selectedCustomerObj.locationLocked),
      locationApprovedBy: canApproveLocations ? (currentUser?.name || 'المشرف') : selectedCustomerObj.locationApprovedBy,
      locationApprovedAt: canApproveLocations ? coords.timestamp : selectedCustomerObj.locationApprovedAt,
      locationPinHistory: [...(selectedCustomerObj.locationPinHistory || []), historyEntry].slice(-50),
    };

    updateCustomer(updatedCustomer);
    const sudden = movedMeters != null && movedMeters > 1000;
    setGpsNotice(
      (canApproveLocations
        ? `تم تثبيت واعتماد وقفل موقع ${selectedCustomerObj.name} بنجاح 🔒`
        : `تم تثبيت موقع ${selectedCustomerObj.name} (${coords.latitude.toFixed(5)}, ${coords.longitude.toFixed(5)}) — بانتظار اعتماد المشرف للقفل`) +
      (movedMeters != null ? ` | تغير عن السابق: ~${movedMeters}م` : '') +
      (sudden ? ' ⚠️ تنبيه: تغيّر موقع مفاجئ/كبير — يُنصح بالمراجعة' : '')
    );
  };

  const [formErrors, setFormErrors] = useState<string[]>([]);

  const validateForm = (): boolean => {
    const errors: string[] = [];
    if (!form.customerId) errors.push('يرجى اختيار العميل');
    const req = getRequiredVisitFields(form.type);
    if (req.includes('collectedAmount') && form.collectedAmount <= 0) errors.push('يرجى إدخال مبلغ التحصيل');
    if (form.completionStatus === 'postponed' && !form.postponementReason) errors.push('يرجى اختيار سبب التأجيل');
    if (form.completionStatus === 'failed' && !form.failureReason) errors.push('يرجى اختيار سبب عدم الإتمام');
    const isOffline = typeof navigator !== 'undefined' && !navigator.onLine;
    setFormErrors(errors);
    return errors.length === 0;
  };

  const submit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!validateForm()) return;

    const r = users.find((u) => u.id === form.repId);
    const c = myCustomers.find((x) => x.id === form.customerId);

    // STRICT ANTI-SPOOF: Never silently copy customer coordinates when rep GPS is missing
    const visitLocation = repGps
      ? {
          latitude: repGps.latitude,
          longitude: repGps.longitude,
          accuracy: repGps.accuracy,
          timestamp: repGps.timestamp,
          address: c?.address || c?.region || '',
          mapUrl: `https://www.google.com/maps/search/?api=1&query=${repGps.latitude},${repGps.longitude}`,
        }
      : undefined;

    const isOfflineDeferredPhoto =
      !proofPhotoUrl &&
      (liveGeoCheck.requiresLivePhoto || (!repGps && currentUser?.role === 'sales_rep'));

    const finalGeoVerification = {
      status: liveGeoCheck.status,
      distanceMeters: liveGeoCheck.distanceMeters,
      accuracyMeters: liveGeoCheck.accuracyMeters,
      speedKmh: liveGeoCheck.speedKmh,
      flags: isOfflineDeferredPhoto
        ? Array.from(new Set([...liveGeoCheck.flags, 'no_photo_review']))
        : liveGeoCheck.flags,
      proofPhotoUrl: proofPhotoUrl || undefined,
      verifiedAt: liveGeoCheck.verifiedAt,
    };

    const toIso = (hhmm: string) => {
      if (!hhmm) return undefined;
      const d = new Date(`${form.date}T${hhmm}:00`);
      return isNaN(d.getTime()) ? undefined : d.toISOString();
    };
    const arrivalIso = toIso(form.arrivalAt);
    const startedIso = toIso(form.startedAt);
    const endedIso = toIso(form.endedAt);
    const anchor = arrivalIso || startedIso;
    let actualDurationMinutes: number | undefined;
    if (anchor && endedIso) {
      const diff = (new Date(endedIso).getTime() - new Date(anchor).getTime()) / 60000;
      if (isFinite(diff) && diff >= 0) actualDurationMinutes = Math.round(diff);
    }
    const completionToStatus: Record<string, string> = { completed: 'منفذة', partial: 'منفذة', postponed: 'مجدولة', failed: 'لم تتم' };

    const result = addVisit({
      customerId: form.customerId,
      customerName: c?.name || form.customerName || '',
      customerCode: c?.code || form.customerCode || '',
      date: form.date,
      // وقت الزيارة بيتسجل لحظة ضغط «إرسال» (بدل إدخاله يدويًا كمرجع)
      time: new Date().toTimeString().slice(0, 5),
      repId: r?.id || currentUser?.id || '',
      repName: r?.name || currentUser?.name || '',
      branchName: r?.branchName || c?.branchName || '',
      sector: r?.sector || c?.sector || currentUser?.sector || undefined,
      supervisorId: r?.supervisorId,
      supervisorName: r?.supervisorName || '',
      status: (completionToStatus[form.completionStatus] || 'منفذة') as any,
      type: form.type as any,
      outcome:
        form.completionStatus === 'postponed' ? 'تأجيل سداد' :
        form.completionStatus === 'failed' ? 'أخرى' :
        form.type === 'تحصيل' ? 'تم التحصيل' :
        form.type === 'طلب بيع' ? 'تم عمل طلبية' : 'متابعة فقط',
      collectedAmount: form.collectedAmount,
      notes: form.notes,
      location: visitLocation,
      geoVerification: finalGeoVerification,
      reviewStatus: (liveGeoCheck.requiresSupervisorReview || isOfflineDeferredPhoto) ? 'pending' : 'approved',
      reviewNote: isOfflineDeferredPhoto
        ? 'زيارة غير موثّقة بالموقع (بدون GPS كافٍ) — بانتظار مراجعة المشرف'
        : undefined,
      productPhotos: productPhotos.length ? productPhotos : undefined,
      completionStatus: form.completionStatus,
      postponementReason: form.completionStatus === 'postponed' ? form.postponementReason : undefined,
      failureReason: form.completionStatus === 'failed' ? form.failureReason : undefined,
      arrivalAt: arrivalIso,
      startedAt: startedIso,
      endedAt: endedIso,
      actualDurationMinutes,
      routePlanId: form.routePlanId || undefined,
      routeStopOrder: form.routeStopOrder ? Number(form.routeStopOrder) : undefined,
      dynamicFields: {
        visitPurpose: form.type,
        completionStatus: form.completionStatus,
        postponementReason: form.postponementReason || undefined,
        failureReason: form.failureReason || undefined,
      },
    } as any);

    if (!result.success) {
      setFlash({ tone: 'error', text: result.message });
      return;
    }

    setShowForm(false);
    setForm(initialForm);
    setFormErrors([]);
    setProofPhotoUrl('');
    setProductPhotos([]);
    setRepGps(null);
    setGpsNotice('');

    setFlash({
      tone: 'success',
      text: liveGeoCheck.requiresSupervisorReview
        ? 'تم تسجيل الزيارة وإرسالها لمراجعة المشرف بسبب التحقق الجغرافي ⚠️'
        : 'تم تسجيل الزيارة وتوثيق الموقع بنجاح ✅',
    });
    setTimeout(() => setFlash(null), 4000);
  };

  // ===== بيانات مساعدة للفلاتر: عميل الزيارة ومشرف المندوب =====
  const customerIndex = useMemo(() => {
    const byId = new Map<string, Customer>();
    const byCode = new Map<string, Customer>();
    myCustomers.forEach((c) => {
      if (c.id) byId.set(String(c.id), c);
      if (c.code) byCode.set(String(c.code), c);
    });
    return { byId, byCode };
  }, [myCustomers]);
  const visitCustomer = React.useCallback(
    (v: CustomerVisit): Customer | undefined =>
      (v.customerId ? customerIndex.byId.get(String(v.customerId)) : undefined) ||
      (v.customerCode ? customerIndex.byCode.get(String(v.customerCode)) : undefined),
    [customerIndex]
  );
  const supervisorByRep = useMemo(() => {
    const byId = new Map<string, string>();
    const byName = new Map<string, string>();
    const nameOf = new Map<string, string>();
    (users || []).forEach((u) => nameOf.set(u.id, u.name));
    (users || []).forEach((u) => {
      if (u.role !== 'sales_rep') return;
      const sup = u.supervisorName || (u.supervisorId ? nameOf.get(u.supervisorId) : '') || '';
      if (!sup) return;
      byId.set(u.id, sup);
      if (u.name) byName.set(u.name.trim(), sup);
    });
    return { byId, byName };
  }, [users]);
  const visitSupervisor = React.useCallback(
    (v: CustomerVisit): string =>
      (v.supervisorName && v.supervisorName.trim()) ||
      (v.repId ? supervisorByRep.byId.get(v.repId) : '') ||
      (v.repName ? supervisorByRep.byName.get(v.repName.trim()) : '') ||
      '',
    [supervisorByRep]
  );

  // Filter pipeline
  const filtered = useMemo(() => {
    let result = visits;

    if (deferredSearch.trim()) {
      const q = deferredSearch.trim().toLowerCase();
      result = result.filter(
        (v) =>
          v.customerName?.toLowerCase().includes(q) ||
          v.customerCode?.toLowerCase().includes(q) ||
          v.repName?.toLowerCase().includes(q) ||
          v.branchName?.toLowerCase().includes(q) ||
          v.notes?.toLowerCase().includes(q)
      );
    }

    const now = new Date();
    if (timeFilter === 'today') {
      const today = now.toISOString().slice(0, 10);
      result = result.filter((v) => v.date === today);
    } else if (timeFilter === 'week') {
      const weekAgo = new Date(now);
      weekAgo.setDate(now.getDate() - 7);
      result = result.filter((v) => new Date(v.date) >= weekAgo);
    } else if (timeFilter === 'month') {
      const monthAgo = new Date(now);
      monthAgo.setMonth(now.getMonth() - 1);
      result = result.filter((v) => new Date(v.date) >= monthAgo);
    }

    if (typeFilter !== 'all') {
      result = result.filter((v) => {
        const t = v.type || '';
        if (typeFilter === 'تحصيل') return t.includes('تحصيل');
        if (typeFilter === 'طلب بيع') return t.includes('طلب بيع') || t.includes('بيغ') || v.outcome?.includes('طلبية');
        if (typeFilter === 'دورية') return t.includes('دورية');
        if (typeFilter === 'متابعة') return t.includes('متابعة');
        return t === typeFilter;
      });
    }

    if (statusFilter !== 'all') {
      result = result.filter((v) => {
        if (statusFilter === 'معلقة') {
          return (v.status as string) === 'معلقة' || v.status === 'مجدولة' || v.status === 'لم تتم';
        }
        return (v.status as string) === statusFilter;
      });
    }

    if (repFilter !== 'all') {
      result = result.filter((v) => v.repName === repFilter || v.repId === repFilter);
    }
    if (branchFilter !== 'all') {
      result = result.filter((v) => (v.branchName || '') === branchFilter);
    }
    // المحافظة والمنطقة من بيانات العميل (الزيارة نفسها مافيهاش محافظة)
    if (govFilter !== 'all' || regionFilter !== 'all') {
      result = result.filter((v) => {
        const c = visitCustomer(v);
        if (!c) return false;
        if (govFilter !== 'all' && cleanPlace(c.governorate) !== govFilter) return false;
        if (regionFilter !== 'all' && cleanPlace(c.region || c.district) !== regionFilter) return false;
        return true;
      });
    }
    if (supervisorFilter !== 'all') {
      result = result.filter((v) => visitSupervisor(v) === supervisorFilter);
    }
    if (weekdayFilter !== 'all') {
      const wd = Number(weekdayFilter);
      result = result.filter((v) => {
        const d = String(v.date || '').slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
        return new Date(`${d}T12:00:00`).getDay() === wd;
      });
    }

    // عزل قطاعي صارم — منزلي أو كهرباء فقط (ممنوع دمج القطاعين).
    if (activeSector === 'none') {
      result = [];
    } else {
      const sectorRepIds = new Set(
        users
          .filter((u) => userMatchesSector(u, activeSector))
          .map((u) => u.id)
      );
      result = result.filter((v) => {
        const vs = normalizeSectorValue((v as any).sector);
        if (vs === activeSector || vs === 'both' || vs === 'all') return true;
        return Boolean(v.repId && sectorRepIds.has(v.repId));
      });
    }

    if (geoFilter === 'verified') {
      result = result.filter((v) => v.geoVerification?.status === 'verified' || (v.location?.latitude && v.geoVerification?.status !== 'outside_range' && v.geoVerification?.status !== 'suspected_spoof'));
    } else if (geoFilter === 'flagged') {
      result = result.filter(
        (v) =>
          v.geoVerification?.status === 'outside_range' ||
          v.geoVerification?.status === 'suspected_spoof' ||
          v.geoVerification?.status === 'low_accuracy' ||
          v.reviewStatus === 'pending'
      );
    }

    return result;
  }, [
    visits,
    deferredSearch,
    timeFilter,
    typeFilter,
    statusFilter,
    geoFilter,
    repFilter,
    activeSector,
    branchFilter,
    govFilter,
    regionFilter,
    supervisorFilter,
    weekdayFilter,
    visitCustomer,
    visitSupervisor,
    users,
  ]);

  // Statistics
  const stats = useMemo(() => {
    const total = filtered.length;
    const completed = filtered.filter((v) => v.status === 'منفذة').length;
    const gpsVerified = filtered.filter(
      (v) => v.geoVerification?.status === 'verified' || Boolean(v.location?.latitude && v.location?.longitude)
    ).length;
    const flaggedCount = visits.filter(
      (v) =>
        v.geoVerification?.status === 'outside_range' ||
        v.geoVerification?.status === 'suspected_spoof' ||
        v.reviewStatus === 'pending'
    ).length;
    const collectionVisits = filtered.filter(
      (v) => v.type?.includes('تحصيل') || Number(v.collectedAmount || 0) > 0
    );
    const totalCollected = collectionVisits.reduce(
      (s, v) => s + Number(v.collectedAmount || 0),
      0
    );

    return {
      total,
      completed,
      gpsVerified,
      flaggedCount,
      collectionCount: collectionVisits.length,
      totalCollected,
    };
  }, [filtered, visits]);

  const paginated = filtered.slice(0, visibleVisitsCount);
  // للأدوار الواسعة: ما نعرضش سجل الزيارات كله إلا بعد اختيار مندوب/فرع أو بحث — عشان ما نثقّلش الصفحة
  const needsVisitFilter =
    currentUser?.role !== 'sales_rep' &&
    repFilter === 'all' &&
    branchFilter === 'all' &&
    govFilter === 'all' &&
    regionFilter === 'all' &&
    supervisorFilter === 'all' &&
    weekdayFilter === 'all' &&
    !String(deferredSearch || '').trim();

  useEffect(() => {
    setVisibleVisitsCount(VISITS_CHUNK);
  }, [search, timeFilter, typeFilter, statusFilter, geoFilter, repFilter, activeSector, visits.length]);

  // المناديب: من الزيارات + من عملاء النطاق (عشان مندوب ما زارش لسه يظهر في الفلتر)
  const repOptions = useMemo(() => {
    const reps = new Set<string>();
    visits.forEach((v) => { if (v.repName) reps.add(v.repName); });
    myCustomers.forEach((c) => {
      const r = c.salesRepName || c.repName;
      if (r) reps.add(r);
    });
    return Array.from(reps)
      .filter((r) => isRealName(r))
      .sort((a, b) => a.localeCompare(b, 'ar'));
  }, [visits, myCustomers]);

  // عملاء لم تتم زيارتهم هذا الشهر — «أولوية زيارات اليوم»: أعلى 10 بترتيب ذكي
  // مقفول افتراضيًا — بيظهر بس لما المندوب يدوس عليه (تخفيف زحمة الشاشة).
  const [showUnvisited, setShowUnvisited] = useState(false);
  const [showMoreFilters, setShowMoreFilters] = useState(false);
  const [unvisitedLimit, setUnvisitedLimit] = useState(10);
  /** أولوية الزيارة: مديونية + مدة بدون زيارة + تصنيف العميل (نفس منطق خطة المنطقة) */
  const TIER_W: Record<string, number> = { 'مميز': 15, 'راقي': 10, 'متوسط': 5 };
  const unvisitedCustomers = useMemo(() => {
    const monthPrefix = new Date().toISOString().slice(0, 7);
    const visitedIds = new Set<string>();
    const visitedCodes = new Set<string>();
    // آخر زيارة لكل عميل (لحساب مدة التأخير)
    const lastVisitAt = new Map<string, string>();
    visits.forEach((v) => {
      const d = String(v.date || '');
      if (d.startsWith(monthPrefix)) {
        if (v.customerId) visitedIds.add(v.customerId);
        if (v.customerCode) visitedCodes.add(v.customerCode);
      }
      if (v.customerId) {
        const prev = lastVisitAt.get(v.customerId);
        if (!prev || d > prev) lastVisitAt.set(v.customerId, d);
      }
      if (v.customerCode) {
        const key = `code:${v.customerCode}`;
        const prev = lastVisitAt.get(key);
        if (!prev || d > prev) lastVisitAt.set(key, d);
      }
    });
    const repKey = repFilter === 'all' ? '' : normalizeArabicText(repFilter);
    const q = normalizeArabicText(String(deferredSearch || ''));
    const now = Date.now();
    return myCustomers
      .filter((c) => {
        if (visitedIds.has(c.id) || (c.code && visitedCodes.has(c.code))) return false;
        if (repKey) {
          const r = normalizeArabicText(c.salesRepName || c.repName || '');
          if (r !== repKey) return false;
        }
        if (q) {
          const hay = normalizeArabicText(`${c.name || ''} ${c.storeName || ''} ${c.code || ''} ${c.branchName || ''}`);
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .map((c) => {
        const lastRaw =
          lastVisitAt.get(c.id) || (c.code ? lastVisitAt.get(`code:${c.code}`) : undefined);
        const days = lastRaw
          ? Math.max(0, Math.floor((now - new Date(lastRaw).getTime()) / 86400000))
          : null;
        const bal = Number(c.balance) || 0;
        const score =
          (bal > 0 ? 40 + Math.min(bal / 1000, 30) : 0) +
          (days === null ? 30 : Math.min(days, 60) * 0.5) +
          (TIER_W[String(c.tier || '')] || 0) +
          (c.isKeyAccount ? 10 : 0);
        const level: 'high' | 'mid' | 'low' = score >= 60 ? 'high' : score >= 30 ? 'mid' : 'low';
        return { customer: c, days, score, level };
      })
      // المنطقة أولًا (المندوب يمشي منطقة منطقة في خط سير واحد)، وبعدها الأولوية.
      .sort((a, b) => {
        const areaA = normalizeArabicText(String(a.customer.governorate || a.customer.region || a.customer.branchName || ''));
        const areaB = normalizeArabicText(String(b.customer.governorate || b.customer.region || b.customer.branchName || ''));
        return areaA.localeCompare(areaB, 'ar') || b.score - a.score || (Number(b.customer.balance) || 0) - (Number(a.customer.balance) || 0);
      });
  }, [visits, myCustomers, repFilter, deferredSearch]);
  /** عدد عملاء كل منطقة في قائمة الأولوية — لعنوان مجموعة المنطقة. */
  const unvisitedAreaCounts = useMemo(() => {
    const counts = new Map<string, number>();
    unvisitedCustomers.forEach(({ customer: c }) => {
      const k = normalizeArabicText(String(c.governorate || c.region || c.branchName || 'بدون منطقة'));
      counts.set(k, (counts.get(k) || 0) + 1);
    });
    return counts;
  }, [unvisitedCustomers]);
  // تغطية المندوبين هذا الشهر: عملاء اتزاروا ÷ عملاء المندوب (الأقل تغطية الأول)
  const [showCoverage, setShowCoverage] = useState(true);
  const repCoverage = useMemo(() => {
    if (!showCoverage || currentUser?.role === 'sales_rep') return [] as { name: string; total: number; visited: number; pct: number }[];
    const monthPrefix = new Date().toISOString().slice(0, 7);
    const visitedIds = new Set<string>();
    const visitedCodes = new Set<string>();
    visits.forEach((v) => {
      if (!String(v.date || '').startsWith(monthPrefix)) return;
      if (v.customerId) visitedIds.add(v.customerId);
      if (v.customerCode) visitedCodes.add(v.customerCode);
    });
    const map = new Map<string, { name: string; total: number; visited: number }>();
    myCustomers.forEach((c) => {
      const name = (c.salesRepName || c.repName || '').trim();
      if (!name) return;
      const row = map.get(name) || { name, total: 0, visited: 0 };
      row.total += 1;
      if (visitedIds.has(c.id) || (c.code && visitedCodes.has(c.code))) row.visited += 1;
      map.set(name, row);
    });
    return Array.from(map.values())
      .map((r) => ({ ...r, pct: r.total > 0 ? Math.round((r.visited / r.total) * 100) : 0 }))
      .sort((a, b) => a.pct - b.pct || b.total - a.total);
  }, [showCoverage, visits, myCustomers, currentUser?.role]);
  // ── بروفايلات المناديب (للمدير): اختيار مندوب من كرته + ملخص اليوم ──
  const isManagerView = currentUser?.role !== 'sales_rep';
  const [todayPlans, setTodayPlans] = useState<any[]>([]);
  useEffect(() => {
    if (!isManagerView) return;
    let cancelled = false;
    (async () => {
      try {
        const weekday = new Date().getDay();
        let res: any = await supabase
          .from('visit_area_plans')
          .select('*')
          .or(`recurring.eq.true,plan_date.eq.${todayStr}`);
        if (res?.error && /recurring|column/i.test(res.error.message || '')) {
          res = await supabase.from('visit_area_plans').select('*').eq('plan_date', todayStr);
        }
        if (cancelled || res?.error) return;
        const rows = (res.data || []) as any[];
        setTodayPlans(rows.filter((p) => !p.recurring || (p.weekdays || []).includes(weekday)));
      } catch {
        // من غير خطط: بنعرض مناطق عملاء المندوب من بياناتهم المحلية
      }
    })();
    return () => { cancelled = true; };
  }, [isManagerView, todayStr]);

  const rawVisitsAll = useMemo(() => {
    const v = getVisibleVisits();
    return (Array.isArray(v) ? v : []) as CustomerVisit[];
  }, [getVisibleVisits]);

  const repProfileRows = useMemo(() => {
    if (!isManagerView) return [] as any[];
    const role = currentUser?.role || '';
    const repUsers = (users || []).filter((u: any) => u.role === 'sales_rep');
    let scopedReps = repUsers;
    if (role === 'supervisor') {
      const own = repUsers.filter((u: any) => u.supervisorId === currentUser?.id);
      scopedReps = own.length
        ? own
        : repUsers.filter((u: any) => currentUser?.branchName && isBranchMatch(u.branchName, currentUser.branchName, { allowUnassigned: false }));
    } else if (role === 'branch_manager') {
      scopedReps = repUsers.filter(
        (u: any) => currentUser?.branchName && isBranchMatch(u.branchName, currentUser.branchName, { allowUnassigned: false }),
      );
    }
    // القطاعين منفصلين: مدير منزلي ما يشوفش مناديب كهربا والعكس.
    // القطاع بييجي من حقل المندوب أو من اسمه («مندوب المنيا منزلي 1» / «كهربا 1»)
    // والمجهول القطاع ما بيعدّيش — ما فيش ظهور مشترك للقطاعين أبدًا.
    const wantSector = activeSector === 'home' || activeSector === 'electrical' ? activeSector : null;
    if (wantSector) {
      scopedReps = scopedReps.filter((u: any) => userMatchesSector(u, wantSector));
    }
    const covByName = new Map(repCoverage.map((r) => [normalizeArabicText(r.name), r.pct]));
    const matchRep = (v: CustomerVisit, rep: any) =>
      Boolean((rep.id && v.repId === rep.id) || normalizeArabicText(v.repName || '') === normalizeArabicText(rep.name || ''));
    const isReturnVisit = (v: CustomerVisit) =>
      Boolean(v.isReturn || v.type === 'مرتجع' || v.outcome === 'مرتجع لدي العميل' || (v as any).returnStatus);
    return scopedReps
      .map((rep: any) => {
        const today = rawVisitsAll.filter(
          (v) => String(v.date || '').slice(0, 10) === todayStr && matchRep(v, rep),
        );
        const custs = myCustomers.filter(
          (c) => normalizeArabicText(c.salesRepName || c.repName || '') === normalizeArabicText(rep.name || ''),
        );
        const govSet = new Map<string, string>();
        custs.forEach((c) => {
          const g = String(c.governorate || c.region || '').trim();
          if (g) govSet.set(normalizeArabicText(g), g);
        });
        const plan = todayPlans.find(
          (p: any) => p.rep_id === rep.id || normalizeArabicText(p.rep_name || '') === normalizeArabicText(rep.name || ''),
        );
        const salesToday = (invoices || []).filter(
          (inv: any) =>
            String(inv.date || inv.createdAt || '').slice(0, 10) === todayStr &&
            ((rep.id && inv.repId === rep.id) || normalizeArabicText(inv.repName || '') === normalizeArabicText(rep.name || '')),
        ).length;
        return {
          rep,
          name: rep.name,
          todayCount: today.length,
          collected: today.reduce((s, v) => s + (Number(v.collectedAmount) || 0), 0),
          collections: today.filter((v) => Number(v.collectedAmount || 0) > 0).length,
          followups: today.filter(
            (v) => !isReturnVisit(v) && !(Number(v.collectedAmount) > 0) && v.completionStatus !== 'failed',
          ).length,
          absents: today.filter((v) => v.completionStatus === 'failed').length,
          returns: today.filter(isReturnVisit).length,
          sales: salesToday,
          coveragePct: covByName.get(normalizeArabicText(rep.name)) ?? 0,
          governorates: Array.from(govSet.values()).slice(0, 3),
          todayPlanLabel: plan ? `${plan.governorate || ''}${plan.region ? ' — ' + plan.region : ''}`.trim() : '',
          todayCustomers: today.map((v) => v.customerName || '').filter(Boolean).slice(0, 8),
        };
      })
      .sort((a: any, b: any) => b.todayCount - a.todayCount || b.collected - a.collected);
  }, [isManagerView, currentUser, users, rawVisitsAll, myCustomers, repCoverage, todayPlans, todayStr, invoices, activeSector]);

  const todaySummary = useMemo(
    () =>
      repProfileRows.reduce(
        (acc: any, r: any) => ({
          employees: acc.employees + 1,
          visits: acc.visits + r.todayCount,
          collections: acc.collections + r.collections,
          collectedAmount: acc.collectedAmount + r.collected,
          followups: acc.followups + r.followups,
          absents: acc.absents + r.absents,
          returns: acc.returns + r.returns,
          sales: acc.sales + r.sales,
        }),
        { employees: 0, visits: 0, collections: 0, collectedAmount: 0, followups: 0, absents: 0, returns: 0, sales: 0 },
      ),
    [repProfileRows],
  );

  const [coverageAll, setCoverageAll] = useState(false);
  const branchOptions = useMemo(() => {
    const set = new Set<string>();
    visits.forEach((v) => { if (v.branchName) set.add(v.branchName); });
    myCustomers.forEach((c) => { if (c.branchName) set.add(c.branchName); });
    return Array.from(set).filter(isRealName).sort((a, b) => a.localeCompare(b, 'ar'));
  }, [visits, myCustomers]);

  // المحافظات والمناطق من عملاء النطاق (بتتقيد بالفرع والمندوب المختارين) + عدد العملاء
  const placeScope = useMemo(
    () =>
      myCustomers.filter(
        (c) =>
          (branchFilter === 'all' || c.branchName === branchFilter) &&
          (repFilter === 'all' || (c.salesRepName || c.repName) === repFilter)
      ),
    [myCustomers, branchFilter, repFilter]
  );
  const govOptions = useMemo(() => {
    const m = new Map<string, number>();
    placeScope.forEach((c) => {
      const g = cleanPlace(c.governorate);
      if (g) m.set(g, (m.get(g) || 0) + 1);
    });
    return Array.from(m.entries()).sort((a, b) => b[1] - a[1]);
  }, [placeScope]);
  const regionOptions = useMemo(() => {
    const m = new Map<string, number>();
    placeScope.forEach((c) => {
      if (govFilter !== 'all' && cleanPlace(c.governorate) !== govFilter) return;
      const r = cleanPlace(c.region || c.district);
      if (r) m.set(r, (m.get(r) || 0) + 1);
    });
    return Array.from(m.entries()).sort((a, b) => b[1] - a[1]);
  }, [placeScope, govFilter]);
  const supervisorOptions = useMemo(() => {
    const set = new Set<string>();
    supervisorByRep.byId.forEach((s) => set.add(s));
    visits.forEach((v) => { if (v.supervisorName) set.add(v.supervisorName); });
    return Array.from(set).filter(isRealName).sort((a, b) => a.localeCompare(b, 'ar'));
  }, [supervisorByRep, visits]);
  // لو المنطقة المختارة مش في المحافظة الجديدة نصفّرها
  useEffect(() => {
    if (regionFilter !== 'all' && !regionOptions.some(([r]) => r === regionFilter)) setRegionFilter('all');
  }, [regionOptions, regionFilter]);

  const hasActiveFilters =
    search.trim() !== '' ||
    timeFilter !== 'month' ||
    typeFilter !== 'all' ||
    statusFilter !== 'all' ||
    geoFilter !== 'all' ||
    repFilter !== 'all' ||
    branchFilter !== 'all' ||
    govFilter !== 'all' ||
    regionFilter !== 'all' ||
    supervisorFilter !== 'all' ||
    weekdayFilter !== 'all';

  const extraFiltersCount =
    (branchFilter !== 'all' ? 1 : 0) + (repFilter !== 'all' ? 1 : 0) + (geoFilter !== 'all' ? 1 : 0) +
    (govFilter !== 'all' ? 1 : 0) + (regionFilter !== 'all' ? 1 : 0) + (supervisorFilter !== 'all' ? 1 : 0) + (weekdayFilter !== 'all' ? 1 : 0);

  const resetFilters = () => {
    setSearch('');
    setTimeFilter('month');
    setTypeFilter('all');
    setStatusFilter('all');
    setGeoFilter('all');
    setRepFilter('all');
    setBranchFilter('all');
    setGovFilter('all');
    setRegionFilter('all');
    setSupervisorFilter('all');
    setWeekdayFilter('all');
  };

  if (canSeeAreas && viewTab === 'coverage') {
    return (
      <div className="tg-dash cr-page vp-page space-y-4" dir="rtl">
        {viewTabs}
        <React.Suspense fallback={<SectionLoading />}>
          <VisitCoverageTree />
        </React.Suspense>
      </div>
    );
  }

  if (canSeeAreas && viewTab === 'areas') {
    return (
      <div className="tg-dash cr-page vp-page space-y-4" dir="rtl">
        {viewTabs}
        <React.Suspense fallback={<SectionLoading />}>
          <VisitAreaAnalytics todayStr={todayStr} />
        </React.Suspense>
      </div>
    );
  }

  return (
    <div className="tg-dash cr-page vp-page space-y-4" dir="rtl">
      {viewTabs}
      {/* Flash message (توحيد مع tg-toast) */}
      {flash && (
        <div className="tg-toast">
          <div className={`tg-toast-item tg-toast--${flash.tone === 'success' ? 'ok' : 'err'}`}>
            {flash.tone === 'success' ? (
              <CheckCircle2 className="w-4 h-4 flex-shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 flex-shrink-0" />
            )}
            <span>{flash.text}</span>
            <button onClick={() => setFlash(null)} className="ml-auto text-white/80 hover:text-white">
              <X className="w-3 h-3" />
            </button>
          </div>
        </div>
      )}

      {/* الهيدر — هوية التطبيق */}
      <section className="ds-pagehead">
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
          <div>
            <div className="text-[11px] font-bold text-[#a9c8e4] mb-1 tracking-wider uppercase">
              رئيسية <span className="mx-1 text-[#7fc0ff]">›</span> الزيارات الميدانية
            </div>
            <div className="flex items-center gap-2">
              <div className="w-10 h-10 rounded-xl bg-white/10 text-white flex items-center justify-center shrink-0 shadow-xs border border-white/20">
                <MapPin className="w-5 h-5" />
              </div>
              <div>
                <h1 className="text-xl sm:text-2xl font-black text-white flex items-center gap-2 flex-wrap">
                  لوحة الزيارات
                  <span className="inline-flex items-center rounded-full bg-white/15 border border-white/20 px-2.5 py-0.5 text-[11px] font-black text-white">
                    {filtered.length} زيارة
                  </span>
                </h1>
                <p className="text-xs text-[#c3d9ec] mt-0.5">متابعة الزيارات الميدانية والتحصيلات وتوثيق المواقع لفرق المبيعات.</p>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={resetFilters}
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/20 bg-white/10 hover:bg-white/20 text-white font-black px-3.5 py-2.5 text-xs transition cursor-pointer"
              title="إعادة تعيين الفلاتر"
            >
              <RotateCw className="w-4 h-4" />
              <span className="hidden sm:inline">تحديث</span>
            </button>
            <button
              type="button"
              onClick={() => setShowForm(true)}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-black px-4 py-2.5 text-xs shadow-sm transition cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>تسجيل زيارة جديدة</span>
            </button>
          </div>
        </div>
      </section>

      <React.Suspense fallback={<SectionLoading />}>
        <VisitAreaPlan todayStr={todayStr} onStart={startPlanVisit} />
      </React.Suspense>

      {/* بروفايلات المناديب (للمدير): اختيار مندوب من كرته + ملخص اليوم */}
      {isManagerView && repProfileRows.length > 0 && (
        <section className="tg-card p-4 space-y-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="tg-cp__section-title mb-0">
              <Users size={15} className="text-blue-600" />
              بروفايلات المناديب — دوس على بروفايل لفلترة يومه
            </div>
            {repFilter !== 'all' && (
              <button type="button" onClick={() => setRepFilter('all')} className="ord-btn ord-btn--ghost">
                عرض الكل
              </button>
            )}
          </div>
          <div className="vrp-row">
            {repProfileRows.map((r) => {
              const active = repFilter === r.name;
              return (
                <button key={r.rep.id} type="button" onClick={() => setRepFilter(active ? 'all' : r.name)} className={`vrp-card${active ? ' is-on' : ''}`} aria-pressed={active}>
                  <span className="vrp-av" aria-hidden="true">{(r.name || 'م').trim().charAt(0)}</span>
                  <span className="vrp-name">{r.name}</span>
                  <span className="vrp-meta">{r.rep.branchName || '—'}</span>
                  <span className="vrp-count"><b>{r.todayCount}</b> زيارة اليوم</span>
                  <span className="vrp-plan">{r.todayPlanLabel || r.governorates.join(' • ') || 'بدون منطقة محددة'}</span>
                  <span className="vrp-cov" aria-hidden="true"><span style={{ width: `${Math.min(100, r.coveragePct)}%` }} /></span>
                  <span className="vrp-covpct">تغطية الشهر {r.coveragePct}%</span>
                </button>
              );
            })}
          </div>
          {repFilter !== 'all' && (() => {
            const sel = repProfileRows.find((r) => r.name === repFilter);
            if (!sel) return null;
            return (
              <div className="vrp-detail">
                <div className="font-black text-sm">{sel.name} — ملخص اليوم ({todayStr})</div>
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] font-bold text-[var(--app-text-muted)]">
                  <span>منطقة اليوم: <b className="text-[var(--app-text)]">{sel.todayPlanLabel || sel.governorates.join(' • ') || 'غير محددة'}</b></span>
                  <span>زيارات: <b className="text-[var(--app-text)]">{sel.todayCount}</b></span>
                  <span>تحصيل: <b className="text-[var(--app-text)]">{sel.collections}</b> ({formatCurrency(sel.collected)})</span>
                  <span>متابعة: <b className="text-[var(--app-text)]">{sel.followups}</b></span>
                  <span>مغلق/غياب: <b className="text-[var(--app-text)]">{sel.absents}</b></span>
                  <span>مرتجع: <b className="text-[var(--app-text)]">{sel.returns}</b></span>
                  <span>فواتير بيع: <b className="text-[var(--app-text)]">{sel.sales}</b></span>
                </div>
                {sel.todayCustomers.length > 0 && (
                  <div className="text-[11px] font-bold text-[var(--app-text-muted)]">عملاء اليوم: {sel.todayCustomers.join(' • ')}</div>
                )}
              </div>
            );
          })()}
          <div className="vrp-summary">
            <span>الموظفون <b>{todaySummary.employees}</b></span>
            <span>زيارات اليوم <b>{todaySummary.visits}</b></span>
            <span>تحصيل <b>{todaySummary.collections}</b> ({formatCurrency(todaySummary.collectedAmount)})</span>
            <span>متابعات <b>{todaySummary.followups}</b></span>
            <span>مغلق/غير متواجد <b>{todaySummary.absents}</b></span>
            <span>مرتجعات <b>{todaySummary.returns}</b></span>
            <span>فواتير بيع <b>{todaySummary.sales}</b></span>
          </div>
        </section>
      )}

      {/* بطاقات المؤشرات — التصميم الجديد (كروت ملونة، أرقام كبيرة) */}
      <div className="grid gap-4 rounded-2xl p-4 md:p-6 grid-cols-2 keep-grid sm:grid-cols-2 md:grid-cols-4 lg:grid-cols-4">
        <div className="tg-kpi tg-kpi--blue">
          <div className="tg-kpi__top">
            <span className="tg-kpi__icon"><Calendar size={20} /></span>
          </div>
          <span className="tg-kpi__value tabular-nums">{stats.total.toLocaleString('en-US')}</span>
          <span className="tg-kpi__label">إجمالي الزيارات</span>
          <span className="tg-kpi__hint">زيارة مسجلة بالمنظومة</span>
        </div>
        <div className="tg-kpi tg-kpi--emerald">
          <div className="tg-kpi__top">
            <span className="tg-kpi__icon"><CheckCircle2 size={20} /></span>
          </div>
          <span className="tg-kpi__value tabular-nums">{stats.completed.toLocaleString('en-US')}</span>
          <span className="tg-kpi__label">الزيارات المنفذة</span>
          <span className="tg-kpi__hint">زيارات ناجحة ومكتملة</span>
        </div>
        <div className="tg-kpi tg-kpi--amber">
          <div className="tg-kpi__top">
            <span className="tg-kpi__icon"><MapPin size={20} /></span>
          </div>
          <span className="tg-kpi__value tabular-nums">{stats.gpsVerified.toLocaleString('en-US')}</span>
          <span className="tg-kpi__label">زيارات موثقة (GPS)</span>
          <span className="tg-kpi__hint">نسبة التوثيق: {stats.total > 0 ? Math.round((stats.gpsVerified / stats.total) * 100) : 0}%</span>
        </div>
        <div className="tg-kpi tg-kpi--red">
          <div className="tg-kpi__top">
            <span className="tg-kpi__icon"><Wallet size={20} /></span>
          </div>
          <span className="tg-kpi__value tabular-nums" style={{ fontSize: 20 }}>{formatCurrency(stats.totalCollected)}</span>
          <span className="tg-kpi__label">التحصيلات</span>
          <span className="tg-kpi__hint">{stats.collectionCount} عملية تحصيل مسجلة</span>
        </div>
      </div>

      {/* Filter and Search Bar */}
      <section className="tg-card vp-filters-card p-4 sm:p-5 space-y-3">
        <div className="vis-toolbar flex flex-col md:flex-row md:flex-wrap items-stretch md:items-center gap-3">
          {/* Main search input */}
          <div className="relative min-w-0 flex-1 md:basis-[280px]">
            <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none z-[1]" />
            <DebouncedSearchInput
              type="text"
              value={search}
              onChange={setSearch}
              placeholder="ابحث بالاسم، كود العميل، المندوب، الفرع، أو الملاحظات..."
              className="tg-input pr-10"
              delay={250}
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 p-1"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* Time range selector */}
          <div className="vis-seg flex items-center gap-1 bg-slate-100 dark:bg-slate-800 p-1 rounded-2xl shrink-0 max-w-full overflow-x-auto">
            <button
              type="button"
              onClick={() => {
                setTimeFilter('today');
              }}
              className={`px-3 py-1.5 rounded-xl text-xs font-black transition-all ${
                timeFilter === 'today'
                  ? 'bg-white text-[var(--app-text)] shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900'
              }`}
            >
              اليوم
            </button>
            <button
              type="button"
              onClick={() => {
                setTimeFilter('week');
              }}
              className={`px-3 py-1.5 rounded-xl text-xs font-black transition-all ${
                timeFilter === 'week'
                  ? 'bg-white text-[var(--app-text)] shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900'
              }`}
            >
              هذا الأسبوع
            </button>
            <button
              type="button"
              onClick={() => {
                setTimeFilter('month');
              }}
              className={`px-3 py-1.5 rounded-xl text-xs font-black transition-all ${
                timeFilter === 'month'
                  ? 'bg-white text-[var(--app-text)] shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900'
              }`}
            >
              آخر شهر
            </button>
            <button
              type="button"
              onClick={() => {
                setTimeFilter('all');
              }}
              className={`px-3 py-1.5 rounded-xl text-xs font-black transition-all ${
                timeFilter === 'all'
                  ? 'bg-white text-[var(--app-text)] shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900'
              }`}
            >
              كل الفترات
            </button>
          </div>

          <button
            type="button"
            onClick={() => setShowMoreFilters((v) => !v)}
            aria-expanded={showMoreFilters || extraFiltersCount > 0}
            className="vp-morebtn shrink-0 inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-black cursor-pointer"
          >
            <Filter className="w-3.5 h-3.5" />
            <span>فلاتر إضافية</span>
            {extraFiltersCount > 0 && <span className="vp-morebtn__n">{extraFiltersCount}</span>}
          </button>
        </div>

        {/* Secondary filters row */}
        <div className="vp-filters grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 pt-3 border-t border-[var(--tg-line)] text-xs" data-more={showMoreFilters || extraFiltersCount > 0 ? 'on' : 'off'}>
          {/* Visit Type */}
          <div>
            <label className="block text-[11px] font-bold text-slate-600 mb-1">نوع الزيارة</label>
            <select
              value={typeFilter}
              onChange={(e) => {
                setTypeFilter(e.target.value);
              }}
              className="tg-select"
            >
              <option value="all">كل الأنواع</option>
              <option value="تحصيل">تحصيل 💰</option>
              <option value="دورية">زيارة دورية 📋</option>
              <option value="طلب بيع">طلب بيع وتوريد 📦</option>
              <option value="متابعة">متابعة حساب 👥</option>
            </select>
          </div>

          {/* Status */}
          <div>
            <label className="block text-[11px] font-bold text-slate-600 mb-1">الحالة</label>
            <select
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value as any);
              }}
              className="tg-select"
            >
              <option value="all">كل الحالات</option>
              <option value="منفذة">منفذة ✅</option>
              <option value="معلقة">معلقة / مجدولة ⏳</option>
              <option value="ملغاة">ملغاة ❌</option>
            </select>
          </div>

          {/* Sector — للإدارة العليا فقط (باقي الأدوار مقفولة على قطاع حسابها) */}
          {canManageSectorGate && (
          <div>
            <label className="block text-[11px] font-bold text-slate-600 mb-1">القطاع</label>
            <select
              value={activeSectorFilter}
              onChange={(e) => {
                setActiveSectorFilter(e.target.value as 'home' | 'electrical');
              }}
              className="tg-select"
            >
              <option value="home">منزلي 🏠</option>
              <option value="electrical">كهرباء ⚡</option>
            </select>
          </div>
          )}

          {currentUser?.role !== 'sales_rep' && (
          <>
          {/* Branch / Region */}
          <div className="vp-extra">
            <label className="block text-[11px] font-bold text-slate-600 mb-1">الفرع</label>
            <select
              value={branchFilter}
              onChange={(e) => {
                setBranchFilter(e.target.value);
              }}
              className="tg-select"
            >
              <option value="all">كل الفروع</option>
              {branchOptions.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </div>
          {/* Sales Rep */}
          <div className="vp-extra">
            <label className="block text-[11px] font-bold text-slate-600 mb-1">المندوب</label>
            <select
              value={repFilter}
              onChange={(e) => {
                setRepFilter(e.target.value);
              }}
              className="tg-select"
            >
              <option value="all">كل المناديب</option>
              {repOptions.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </div>
          {/* المشرف */}
          {supervisorOptions.length > 0 && (
          <div className="vp-extra">
            <label className="block text-[11px] font-bold text-slate-600 mb-1">المشرف</label>
            <select value={supervisorFilter} onChange={(e) => setSupervisorFilter(e.target.value)} className="tg-select">
              <option value="all">كل المشرفين</option>
              {supervisorOptions.map((name) => (
                <option key={name} value={name}>{name}</option>
              ))}
            </select>
          </div>
          )}
          </>
          )}

          {/* المحافظة */}
          <div className="vp-extra">
            <label className="block text-[11px] font-bold text-slate-600 mb-1">المحافظة</label>
            <select value={govFilter} onChange={(e) => { setGovFilter(e.target.value); setRegionFilter('all'); }} className="tg-select">
              <option value="all">كل المحافظات</option>
              {govOptions.map(([name, n]) => (
                <option key={name} value={name}>{name} ({n})</option>
              ))}
            </select>
          </div>
          {/* المنطقة */}
          <div className="vp-extra">
            <label className="block text-[11px] font-bold text-slate-600 mb-1">المنطقة</label>
            <select value={regionFilter} onChange={(e) => setRegionFilter(e.target.value)} className="tg-select">
              <option value="all">{govFilter === 'all' ? 'كل المناطق' : `كل مناطق ${govFilter}`}</option>
              {regionOptions.map(([name, n]) => (
                <option key={name} value={name}>{name} ({n})</option>
              ))}
            </select>
          </div>
          {/* يوم الأسبوع */}
          <div className="vp-extra">
            <label className="block text-[11px] font-bold text-slate-600 mb-1">يوم الأسبوع</label>
            <select value={weekdayFilter} onChange={(e) => setWeekdayFilter(e.target.value)} className="tg-select">
              <option value="all">كل الأيام</option>
              {WEEKDAYS_AR.map(([d, l]) => (
                <option key={d} value={String(d)}>{l}</option>
              ))}
            </select>
          </div>

          {/* Geo Verification Filter */}
          <div className="vp-extra">
            <label className="block text-[11px] font-bold text-slate-600 mb-1">توثيق الموقع (GPS)</label>
            <select
              value={geoFilter}
              onChange={(e) => setGeoFilter(e.target.value as any)}
              className="tg-select"
            >
              <option value="all">كل الزيارات</option>
              <option value="verified">موثقة بالنطاق ✅</option>
              <option value="flagged">تحتاج مراجعة ({stats.flaggedCount}) ⚠️</option>
            </select>
          </div>

          {/* Clear Filters */}
          <div className="flex items-end col-span-2 sm:col-span-1">
            {hasActiveFilters ? (
              <button
                type="button"
                onClick={resetFilters}
                className="w-full h-[38px] rounded-xl border border-[var(--tg-line)] bg-white text-[var(--app-text)] font-bold hover:bg-[var(--app-card-secondary)] transition active:scale-95 flex items-center justify-center gap-1.5"
              >
                <X className="w-3.5 h-3.5" />
                <span>مسح الفلاتر</span>
              </button>
            ) : (
              <div className="w-full h-[38px] flex items-center justify-center text-[var(--tg-muted)] font-medium text-[11px]">
                جميع الفلاتر افتراضية
              </div>
            )}
          </div>
        </div>
      </section>

      {/* أولوية زيارات اليوم — أعلى 10 عملاء بدون زيارة بترتيب ذكي */}
      <section className="vp-unv vp-prio rounded-2xl p-3 sm:p-4 space-y-3">
        <button
          type="button"
          onClick={() => { setShowUnvisited((v) => !v); setUnvisitedLimit(10); }}
          className="w-full flex items-center justify-between gap-2 text-right cursor-pointer"
          aria-expanded={showUnvisited}
        >
          <span className="vp-unv__t font-black text-sm">
            <Users className="w-4 h-4" />
            أولوية زيارات اليوم{showUnvisited ? ` (${unvisitedCustomers.length.toLocaleString('en-US')})` : ''}
          </span>
          <span className="vp-unv__a text-xs font-black">{showUnvisited ? 'إخفاء ▲' : 'عرض القائمة ▼'}</span>
        </button>
        {showUnvisited && (
          <div className="space-y-2">
            <p className="text-[11px] font-bold text-slate-500">
              مرتبة بالمنطقة أولاً ثم الأولوية (المديونية + مدة بدون زيارة + تصنيف العميل) — امشِ منطقة منطقة.
              {repFilter === 'all' ? ' كل المناديب — اختار مندوباً من الفلتر أعلاه.' : ` عملاء المندوب: ${repFilter}`}
              {search ? ' • مفلتر بالبحث' : ''}
            </p>
            {unvisitedCustomers.length === 0 ? (
              <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-4 text-center text-sm font-extrabold text-emerald-800">كل العملاء اتزاروا بهذا الفلتر ✓</div>
            ) : (
              <div className="space-y-2">
                {unvisitedCustomers.slice(0, unvisitedLimit).map(({ customer: c, days, score, level }, idx, arr) => {
                  const area = String(c.governorate || c.region || c.branchName || 'بدون منطقة').trim();
                  const prevArea = idx > 0
                    ? String(arr[idx - 1].customer.governorate || arr[idx - 1].customer.region || arr[idx - 1].customer.branchName || 'بدون منطقة').trim()
                    : '';
                  const showAreaHeader = normalizeArabicText(area) !== normalizeArabicText(prevArea);
                  return (
                  <React.Fragment key={c.id}>
                    {showAreaHeader && (
                      <div className="flex items-center gap-1.5 text-[11px] font-black text-slate-500 pt-1">
                        <MapPin size={12} />
                        <span>{area}</span>
                        <span className="font-bold text-slate-400">({unvisitedAreaCounts.get(normalizeArabicText(area)) || 0})</span>
                      </div>
                    )}
                  <div className="vp-prio__row" data-level={level}>
                    <div className="vp-prio__rank" aria-hidden="true">
                      <span>{score >= 60 ? '🔥' : score >= 30 ? '⭐' : '•'}</span>
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-black text-sm text-slate-900 truncate">{c.name}</span>
                        <span className={`vp-prio__lvl vp-prio__lvl--${level}`}>
                          {level === 'high' ? 'أولوية عالية' : level === 'mid' ? 'أولوية متوسطة' : 'أولوية خفيفة'}
                        </span>
                      </div>
                      <div className="text-xs font-bold text-slate-600">
                        <span className="font-mono">{c.code}</span>{c.branchName ? ` • ${c.branchName}` : ''}{(c.salesRepName || c.repName) ? ` • ${c.salesRepName || c.repName}` : ''}
                      </div>
                      <div className="text-[11px] font-bold text-slate-500 mt-0.5">
                        {days === null ? 'لم تُزار من قبل' : `آخر زيارة من ${days} يوم`}
                        {Number(c.balance) > 0 ? ` • مديونية ${Math.round(Number(c.balance)).toLocaleString('en-US')} ج.م` : ' • بدون مديونية'}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => startPlanVisit(c, 'followup')}
                      className="vp-prio__go"
                    >
                      سجّل زيارة
                    </button>
                  </div>
                  </React.Fragment>
                  );
                })}
                {unvisitedLimit < unvisitedCustomers.length && (
                  <button type="button" onClick={() => setUnvisitedLimit((n) => n + 10)} className="w-full py-2.5 rounded-xl border border-slate-300 bg-white text-xs font-black text-slate-800 hover:bg-slate-50 cursor-pointer">
                    عرض المزيد ({(unvisitedCustomers.length - unvisitedLimit).toLocaleString('en-US')} متبقي)
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </section>

      {/* تغطية المندوبين */}
      {currentUser?.role !== 'sales_rep' && (
        <section className="vp-cov rounded-2xl p-3 sm:p-4 space-y-3">
          <button type="button" onClick={() => setShowCoverage((v) => !v)} className="w-full flex items-center justify-between gap-2 text-right cursor-pointer" aria-expanded={showCoverage}>
            <span className="vp-cov__t font-black text-sm"><UserCheck className="w-4 h-4" />تغطية المندوبين هذا الشهر <small>(الأقل تغطية أولًا)</small></span>
            <span className="vp-cov__a text-xs font-black">{showCoverage ? 'إخفاء ▲' : 'عرض ▼'}</span>
          </button>
          {showCoverage && (
            repCoverage.length === 0 ? (
              <div className="text-xs font-bold vp-cov__empty">لا توجد بيانات مناديب لحساب التغطية.</div>
            ) : (
              <>
                <div className="vp-cov__grid">
                  {(coverageAll ? repCoverage : repCoverage.slice(0, 8)).map((r) => (
                    <div key={r.name} className="vp-cov__row" data-tone={r.pct >= 60 ? 'ok' : r.pct >= 30 ? 'warn' : 'risk'}>
                      <div className="vp-cov__top"><span className="vp-cov__n">{r.name}</span><span className="vp-cov__p">{r.pct}% · {r.visited}/{r.total}</span></div>
                      <div className="vp-cov__bar"><span style={{ width: `${Math.min(100, r.pct)}%` }} /></div>
                    </div>
                  ))}
                </div>
                {repCoverage.length > 8 && (
                  <button type="button" onClick={() => setCoverageAll((v) => !v)} className="vp-morebtn px-3 py-1.5 rounded-xl text-xs font-black cursor-pointer">
                    {coverageAll ? 'عرض أقل' : `عرض كل المناديب (${repCoverage.length})`}
                  </button>
                )}
              </>
            )
          )}
        </section>
      )}

      {/* Main Results Container */}
      <div className="space-y-4">
        {needsVisitFilter ? (
          <div className="tg-card p-6 sm:p-8 text-center border border-amber-200 bg-amber-50/40 dark:bg-amber-900/10 dark:border-amber-700/40">
            <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300 border border-amber-200 dark:border-amber-700/40">
              <Filter className="w-6 h-6" />
            </div>
            <h3 className="text-base font-black text-slate-900 dark:text-white">اختار فلتر لعرض سجل الزيارات</h3>
            <p className="mt-1.5 text-sm font-bold text-slate-600 dark:text-slate-300 max-w-xl mx-auto">
              علشان الصفحة تفضل خفيفة وواضحة، سجل الزيارات هيظهر بعد اختيار <span className="text-slate-900 dark:text-white font-black">مندوب</span> أو <span className="text-slate-900 dark:text-white font-black">فرع</span> أو كتابة <span className="text-slate-900 dark:text-white font-black">بحث</span> فوق.
            </p>
          </div>
        ) : (
          <>
        {/* Count Bar */}
        <div className="flex items-center justify-between text-xs font-bold text-slate-600 px-1">
          <span>
            عرض {paginated.length} من أصل {filtered.length} زيارة مطابقة
          </span>
        </div>

        {/* 1. Desktop & Laptop View: Table موحد (مخفي على الموبايل/التابلت) */}
        {isDesktopView && (
        <div className="vp-table-wrap hidden lg:block w-full overflow-hidden">
          <table className="tg-table w-full text-right text-xs">
            <thead className="bg-[var(--tg-card-2)] text-[var(--app-text)] font-black sticky top-0 z-10">
              <tr>
                <th className="w-12">#</th>
                <th>العميل والمنطقة</th>
                <th className="w-28">كود العميل</th>
                <th className="w-36">تاريخ وتوقيت الزيارة</th>
                <th className="text-center w-28">نوع الزيارة</th>
                <th className="w-28">المبلغ المحصل</th>
                <th className="text-center w-24">القطاع</th>
                <th className="w-32">المندوب</th>
                <th className="text-center w-24">الحالة</th>
                <th className="text-center w-24">الإجراء</th>
              </tr>
            </thead>
            <tbody>
              {paginated.map((v, idx) => {
                const globalIdx = idx + 1;
                const isCollection = v.type?.includes('تحصيل') || Number(v.collectedAmount || 0) > 0;
                const isReturn = v.type?.includes('مرتجع') || v.outcome?.includes('مرتجع');

                return (
                  <tr
                    key={v.id || idx}
                    data-tone={v.status === 'منفذة' ? 'ok' : v.status === 'لم تتم' || v.status === 'ملغاة' ? 'risk' : 'warn'}
                    className="vp-tr transition group cursor-pointer"
                    onClick={() => setSelectedVisit(v)}
                  >
                    <td className="p-3 text-center font-black text-slate-600">
                      {globalIdx}
                    </td>

                    <td className="p-3 text-right">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <img
                          src={resolveStoreAvatar(findCustomerForVisit(v))}
                          alt={v.customerName || 'متجر العميل'}
                          referrerPolicy="no-referrer"
                          onError={onStoreAvatarError}
                          className="w-10 h-10 rounded-xl object-cover border border-slate-200 bg-slate-50 shadow-xs shrink-0"
                        />
                        <div className="min-w-0">
                          <div className="font-black text-slate-900 dark:text-white text-sm group-hover:text-[#2563eb] transition truncate">
                            {v.customerName || 'عميل بدون اسم'}
                          </div>
                          <div className="text-[11px] text-slate-600 flex items-center gap-1 mt-0.5">
                            <Building2 className="w-3 h-3 text-slate-400" />
                            <span>{v.branchName || 'فرع الشركة'}</span>
                          </div>
                        </div>
                      </div>
                    </td>

                    <td>
                      <span className="inline-block px-2.5 py-1 rounded-lg bg-[var(--app-card-secondary)] text-[var(--app-text)] font-mono text-[11px] font-black border border-[var(--tg-line)]">
                        {v.customerCode || '—'}
                      </span>
                    </td>

                    <td className="p-3 text-right">
                      <div className="font-bold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                        <Calendar className="w-3.5 h-3.5 text-slate-400" />
                        <span>{v.date}</span>
                      </div>
                      <div className="text-[10px] text-slate-500 flex items-center gap-1.5 mt-0.5">
                        <Clock className="w-3 h-3" />
                        <span>{v.time || '09:00 ص'}</span>
                      </div>
                    </td>

                    <td>
                      <span className={`tg-badge tg-badge--${isCollection ? 'ok' : isReturn ? 'risk' : 'blue'}`}>
                        {v.type || 'دورية'}
                      </span>
                    </td>

                    <td className="p-3 text-right font-black">
                      {isCollection && Number(v.collectedAmount || 0) > 0 ? (
                        <div className="text-emerald-600 dark:text-emerald-400 font-mono font-black text-sm">
                          {formatCurrency(Number(v.collectedAmount))} <span className="text-[10px] font-normal">ج.م</span>
                        </div>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>

                    <td className="text-center">
                      <span className={`tg-badge tg-badge--${v.sector === 'electrical' ? 'warn' : 'blue'}`}>
                        {v.sector === 'electrical' ? '⚡ كهرباء' : '🏠 منزلي'}
                      </span>
                    </td>

                    <td className="p-3 text-right">
                      <div className="font-bold text-slate-800 dark:text-slate-200 truncate max-w-[130px]">
                        {v.repName || 'مندوب الفرع'}
                      </div>
                    </td>

                    <td className="text-center">
                      <div className="flex flex-col items-center gap-1">
                        <span className={`tg-badge tg-badge--${v.status === 'منفذة' ? 'ok' : (v.status as string) === 'معلقة' || v.status === 'مجدولة' || v.status === 'لم تتم' ? 'warn' : 'gray'}`}>
                          {v.status || 'منفذة'}
                        </span>
                        {v.geoVerification?.status && (() => {
                          const meta = geoStatusBadgeMeta(v.geoVerification.status);
                          return (
                            <span className={`tg-badge tg-badge--${meta.tone}`}>
                              {meta.label}
                              {v.geoVerification.distanceMeters !== undefined ? ` (${formatDistance(v.geoVerification.distanceMeters)})` : ''}
                            </span>
                          );
                        })()}
                      </div>
                    </td>

                    <td className="p-3 text-center" onClick={(e) => e.stopPropagation()}>
                      <button
                        type="button"
                        onClick={() => setSelectedVisit(v)}
                        className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-black text-[#1d4ed8] bg-[var(--app-primary-tint)] border border-[#bfdbfe] hover:bg-[#dbeafe] transition active:scale-95 cursor-pointer shadow-xs"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        <span>عرض</span>
                      </button>
                    </td>
                  </tr>
                );
              })}

              {paginated.length === 0 && (
                <tr>
                  <td colSpan={10} className="py-12 text-center">
                    <EmptyState
                      type="visits"
                      title="لا توجد زيارات مسجلة"
                      description="لم يتم العثور على أي زيارات مطابقة للبحث أو الفلاتر المحددة."
                      action={
                        <button
                          type="button"
                          onClick={() => setShowForm(true)}
                          className="px-5 py-2.5 rounded-2xl bg-[#0b2337] hover:bg-[#123a52] text-white font-black text-xs transition active:scale-95 inline-flex items-center gap-2"
                        >
                          <Plus className="w-4 h-4" />
                          <span>تسجيل زيارة جديدة الآن</span>
                        </button>
                      }
                    />
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        )}

        {/* 2. Mobile & Tablet Card Layout (Optimized for touches, readable Arabic typography) */}
        {!isDesktopView && (
        <div className="lg:hidden space-y-3">
          {paginated.map((v, idx) => {
            const isCollection = v.type?.includes('تحصيل') || Number(v.collectedAmount || 0) > 0;
            const isReturn = v.type?.includes('مرتجع') || v.outcome?.includes('مرتجع');
            const collectedValue = Number(v.collectedAmount || 0);
            // حالة الزيارة بنفس منطق باقي الكروت: منفذة منتظمة، معلقة/مجدولة متأخرة، لم تتم متعثرة
            const visitTone =
              v.status === 'منفذة'
                ? 'ok'
                : v.status === 'لم تتم' || v.status === 'ملغاة'
                  ? 'risk'
                  : 'warn';

            return (
              <div
                key={v.id || idx}
                data-tone={visitTone}
                className="visit-card sc-card tg-card p-4 sm:p-5 space-y-3 active:scale-[0.99] transition"
                onClick={() => setSelectedVisit(v)}
              >
                {/* Header: Customer Store Avatar + Name + Status Badge */}
                <div className="flex items-start justify-between gap-2.5">
                  <img
                    src={resolveStoreAvatar(findCustomerForVisit(v))}
                    alt={v.customerName || 'متجر العميل'}
                    referrerPolicy="no-referrer"
                    onError={onStoreAvatarError}
                    className="w-11 h-11 rounded-2xl object-cover border border-slate-200 bg-slate-50 shadow-xs shrink-0 mt-0.5"
                  />
                  <div className="min-w-0 flex-1">
                    <h3 className="font-black text-slate-900 dark:text-white text-base leading-tight truncate">
                      {v.customerName || 'عميل بدون اسم'}
                    </h3>
                    <div className="flex items-center gap-2 mt-1 flex-wrap">
                      <span className="inline-block px-2 py-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 font-mono text-[11px] font-black border border-slate-300">
                        {v.customerCode || '—'}
                      </span>
                      <span className="text-xs text-slate-600 font-bold flex items-center gap-1">
                        <Building2 className="w-3 h-3 text-slate-400" />
                        {v.branchName || 'فرع الشركة'}
                      </span>
                      <span className={`tg-badge tg-badge--${v.sector === 'electrical' ? 'warn' : 'blue'}`}>
                        {v.sector === 'electrical' ? '⚡ كهرباء' : '🏠 منزلي'}
                      </span>
                      {v.geoVerification?.status ? (() => {
                        const meta = geoStatusBadgeMeta(v.geoVerification.status);
                        return (
                          <span className={`tg-badge tg-badge--${meta.tone} flex items-center gap-1`}>
                            <MapPin className="w-2.5 h-2.5" />
                            <span>
                              {meta.label}
                              {v.geoVerification.distanceMeters !== undefined ? ` (${formatDistance(v.geoVerification.distanceMeters)})` : ''}
                            </span>
                          </span>
                        );
                      })() : v.location?.latitude && v.location?.longitude && (
                        <a
                          href={v.location.mapUrl || `https://www.google.com/maps/search/?api=1&query=${v.location.latitude},${v.location.longitude}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          className="tg-badge tg-badge--blue flex items-center gap-1 hover:opacity-90 transition"
                        >
                          <MapPin className="w-2.5 h-2.5" />
                          <span>GPS موثق</span>
                        </a>
                      )}
                    </div>
                  </div>

                  <span className={`shrink-0 tg-badge tg-badge--${v.status === 'منفذة' ? 'ok' : (v.status as string) === 'معلقة' || v.status === 'مجدولة' || v.status === 'لم تتم' ? 'warn' : 'gray'}`}>
                    {v.status || 'منفذة'}
                  </span>
                </div>

                {/* Key Metrics Row — بنود ملوّنة بنفس نظام كارت العميل */}
                <div className="sc-rows sc-rows--2">
                  <div
                    className={`sc-cell ${
                      isReturn ? 'sc-row--returns' : isCollection ? 'sc-row--collect' : 'sc-row--clear'
                    }`}
                  >
                    <div className="sc-cell__label">
                      <span
                        className={`sc-icon ${
                          isReturn ? 'sc-icon--returns' : isCollection ? 'sc-icon--collect' : 'sc-icon--clear'
                        }`}
                      >
                        {isReturn ? <RotateCcw className="h-3.5 w-3.5" /> : <Tag className="h-3.5 w-3.5" />}
                      </span>
                      <span>نوع الزيارة</span>
                    </div>
                    <div className="sc-cell__value">{v.type || 'دورية'}</div>
                  </div>

                  <div className={`sc-cell ${collectedValue > 0 ? 'sc-row--collect' : 'sc-row--clear'}`}>
                    <div className="sc-cell__label">
                      <span className={`sc-icon ${collectedValue > 0 ? 'sc-icon--collect' : 'sc-icon--clear'}`}>
                        <Wallet className="h-3.5 w-3.5" />
                      </span>
                      <span>المبلغ المحصل</span>
                    </div>
                    <div
                      className={`sc-cell__value ${
                        collectedValue > 0 ? 'sc-cell__value--money' : 'sc-cell__value--muted'
                      }`}
                    >
                      {collectedValue > 0 ? `${formatCurrency(collectedValue)} ج.م` : '—'}
                    </div>
                  </div>
                </div>

                {/* Date & Rep Row */}
                <div className="flex items-center justify-between text-xs text-[var(--tg-muted)] font-bold pt-3 border-t border-[var(--tg-line)]">
                  <div className="flex items-center gap-2">
                    <Calendar className="w-3.5 h-3.5 text-[var(--tg-muted)]" />
                    <span className="text-[var(--app-text)]">{v.date}</span>
                    <span className="text-[var(--tg-muted)]">•</span>
                    <Clock className="w-3 h-3 text-[var(--tg-muted)]" />
                    <span className="text-[var(--app-text)]">{v.time || '09:00 ص'}</span>
                  </div>
                  <div className="flex items-center gap-1 text-[var(--app-text)]">
                    <UserCheck className="w-3.5 h-3.5 text-emerald-600" />
                    <span>{v.repName || 'المندوب'}</span>
                  </div>
                </div>

                {/* Action button */}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedVisit(v);
                  }}
                  className="sc-btn sc-btn--primary w-full min-h-[44px] rounded-2xl font-black text-xs flex items-center justify-center gap-2 transition active:scale-95"
                >
                  <Eye className="w-4 h-4 text-white" />
                  <span>عرض التفاصيل الكاملة</span>
                </button>
              </div>
            );
          })}

          {paginated.length === 0 && (
            <div className="tg-empty-state">
              <div className="tg-empty-state__icon">
                <MapPin className="w-8 h-8" />
              </div>
              <h3 className="tg-empty-state__title">لا توجد زيارات</h3>
              <p className="tg-empty-state__sub">
                لم يتم العثور على أي زيارات مطابقة للبحث أو الفلاتر المحددة.
              </p>
              <button
                type="button"
                onClick={() => setShowForm(true)}
                className="mt-6 inline-flex items-center gap-2 rounded-xl bg-gradient-to-br from-blue-600 to-blue-500 text-white font-black px-4 py-2.5 shadow-lg shadow-blue-500/25 hover:from-blue-500 hover:to-blue-600 transition shadow-sm cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>تسجيل زيارة جديدة الآن</span>
              </button>
            </div>
          )}
        </div>
        )}

        {/* Pagination Strip */}
        <div className="tg-card p-4 sm:p-5 flex flex-col sm:flex-row items-center justify-between gap-4 select-none">
          <div className="flex items-center gap-2.5 text-xs font-bold text-[var(--tg-muted)]">
            <span>عرض {paginated.length} من {filtered.length} زيارة</span>
          </div>
          {visibleVisitsCount < filtered.length && (
            <button
              type="button"
              onClick={() => setVisibleVisitsCount((c) => c + VISITS_CHUNK)}
              className="min-h-[40px] px-4 py-2 rounded-xl text-xs font-black bg-[#0b2337] hover:bg-[#123a52] text-white shadow-sm transition cursor-pointer"
            >
              عرض المزيد ({filtered.length - paginated.length} متبقي)
            </button>
          )}
        </div>
          </>
        )}
      </div>

      {/* Modal: New Visit Registration */}
      {showForm && (
        <div
          className="fixed inset-0 vp-overlay flex items-center justify-center p-3 sm:p-4 z-50 animate-in fade-in"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setShowForm(false);
          }}
        >
          <form
            role="dialog"
            aria-modal="true"
            aria-label="تسجيل زيارة جديدة"
            onSubmit={submit}
            className="vp-modal relative z-[60] rounded-3xl p-5 sm:p-7 w-full max-w-full sm:max-w-lg max-h-[92vh] overflow-y-auto"
            dir="rtl"
          >
            <div className="flex justify-between items-center mb-5 pb-3 border-b border-slate-100 dark:border-slate-800">
              <div className="flex items-center gap-2.5">
                <div className="w-10 h-10 rounded-2xl bg-[var(--app-primary-tint)] text-[#2563eb] flex items-center justify-center">
                  <MapPin className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-lg font-black text-slate-900 dark:text-white">تسجيل زيارة جديدة</h2>
                  <p className="text-[11px] font-bold text-slate-600">توثيق الزيارة وحركات التحصيل والمرتجعات</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowForm(false)}
                className="w-9 h-9 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-400 hover:text-slate-600 flex items-center justify-center transition active:scale-95"
                aria-label="إغلاق"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-4">
              {/* Customer selection — بحث موحّد بالاسم/الكود/الهاتف */}
              <CustomerSearchSelect
                label="العميل المستهدف"
                required
                customers={myCustomers}
                valueId={form.customerId || null}
                showRepFilter
                showBranchFilter
                sortBy="balance_desc"
                placeholder="ابحث باسم العميل أو الكود أو الهاتف..."
                onSelect={(c) => {
                  setForm({
                    ...form,
                    customerId: c.id,
                    customerName: c.name || '',
                    customerCode: c.code || '',
                  });
                }}
                onClear={() => {
                  setForm({
                    ...form,
                    customerId: '',
                    customerName: '',
                    customerCode: '',
                  });
                }}
              />

              {/* Customer financial standing if selected */}
              {form.customerId && (
                <div className={`vis-box vis-fin${planFlow ? ' vis-fin--hide' : ''}`}>
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-xs font-black text-slate-700 dark:text-slate-300">
                      موقف العميل المالي الحالي
                    </span>
                    <span className="text-[10px] font-bold text-[#2563eb]">بيانات لحظية</span>
                  </div>
                  <div className="grid grid-cols-3 gap-2 text-center text-xs">
                    <div className="vis-fin__tile">
                      <div className="text-[10px] text-slate-600 font-black">الرصيد الحالي</div>
                      <div className="font-black text-slate-900 dark:text-white mt-0.5">
                        {formatCurrency(
                          myCustomers.find((x) => x.id === form.customerId)?.currentBalance ??
                            myCustomers.find((x) => x.id === form.customerId)?.balance ??
                            0
                        )}
                      </div>
                    </div>
                    <div className="vis-fin__tile">
                      <div className="text-[10px] text-slate-600 font-black">الحد الائتماني</div>
                      <div className="font-black text-slate-900 dark:text-white mt-0.5">
                        {formatCurrency(
                          myCustomers.find((x) => x.id === form.customerId)?.creditLimit ?? 0
                        )}
                      </div>
                    </div>
                    <div className="vis-fin__tile">
                      <div className="text-[10px] text-slate-600 font-black">المديونية</div>
                      <div className="font-black text-rose-600 mt-0.5">
                        {formatCurrency(
                          myCustomers.find((x) => x.id === form.customerId)?.overdueBalance ?? 0
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* بوب أوب سريع عن العميل اللي رايحله: مديونية، آخر زيارة، آخر طلبية، وزرار البروفايل */}
              {selectedCustomerObj && <CustomerQuickPopover key={selectedCustomerObj.id} customer={selectedCustomerObj} />}

              {/* المتوقع تحصيله من العميل (شهري وأسبوعي) */}
              {selectedCustomerObj && <CustomerWeekForecastCard customer={selectedCustomerObj} />}

              {/* GPS Geofencing, Anti-Spoof & Live Camera Proof */}
              {selectedCustomerObj && (
                <div className={`vis-box vis-gps space-y-3${planFlow ? ' vis-gps--compact' : ''}`}>
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-2">
                      <div className="w-7 h-7 rounded-lg bg-[#2563eb] text-white flex items-center justify-center shadow-xs">
                        <MapPin className="w-4 h-4" />
                      </div>
                      <span className="text-xs font-black text-[var(--app-text)]">
                        تحديد وتوثيق موقع الزيارة (GPS)
                      </span>
                    </div>
                    {selectedCustomerObj.latitude && selectedCustomerObj.longitude ? (
                      <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-black border ${
                        selectedCustomerObj.locationLocked
                          ? 'bg-emerald-100 text-emerald-800 border-emerald-300'
                          : 'bg-blue-100 text-blue-800 border-blue-300'
                      }`}>
                        {selectedCustomerObj.locationLocked ? <Lock className="w-3 h-3" /> : <CheckCircle2 className="w-3 h-3" />}
                        {selectedCustomerObj.locationLocked ? 'موقع معتمد ومقفل' : 'موقع مسجل'}
                      </span>
                    ) : (
                      <span className="px-2.5 py-0.5 rounded-full text-[10px] font-black bg-amber-100 text-amber-800 border border-amber-300">
                        العميل غير مثبت 📍
                      </span>
                    )}
                  </div>

                  {/* Live Anti-Spoof Status Banner */}
                  {repGps ? (
                    <div className={`p-3 rounded-xl border text-xs font-bold space-y-1.5 ${
                      liveGeoCheck.status === 'verified'
                        ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                        : liveGeoCheck.status === 'suspected_spoof'
                        ? 'bg-rose-50 border-rose-300 text-rose-900'
                        : liveGeoCheck.status === 'outside_range'
                        ? 'bg-amber-50 border-amber-300 text-amber-900'
                        : 'bg-white border-slate-200 text-slate-800'
                    }`}>
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-1.5 font-black">
                          {liveGeoCheck.status === 'verified' ? (
                            <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
                          ) : (
                            <ShieldAlert className="w-4 h-4 text-rose-600 shrink-0" />
                          )}
                          <span>{liveGeoCheck.label}</span>
                        </div>
                        {repGps.accuracy !== undefined && (
                          <span className="text-[11px] font-mono bg-white/90 dark:bg-slate-800/90 text-[var(--app-text)] px-2 py-0.5 rounded-md border border-slate-200 dark:border-slate-700">
                            دقة ±{repGps.accuracy}م
                          </span>
                        )}
                      </div>
                      {liveGeoCheck.speedKmh && liveGeoCheck.speedKmh > 130 && (
                        <div className="text-[11px] text-rose-800 font-bold">
                          تنبيه: سرعة انتقال غير منطقية عن آخر زيارة ({liveGeoCheck.speedKmh} كم/ساعة).
                        </div>
                      )}
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => requestCurrentRepGps()}
                      disabled={isCapturingGps}
                      className="vis-btn vis-btn--soft"
                    >
                      <Navigation2 className={`w-3.5 h-3.5 ${isCapturingGps ? 'animate-spin' : ''}`} />
                      <span>{isCapturingGps ? 'جاري قراءة GPS الحي...' : 'تحديث قراءة GPS الحية للتحقق'}</span>
                    </button>
                  )}

                  {/* إحداثيات GPS واضحة للمندوب */}
                  {repGps && (
                    <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3 text-[11px] font-bold text-emerald-900 space-y-1">
                      <div className="flex items-center gap-1.5 font-black"><MapPin className="w-3.5 h-3.5" /> إحداثيات الزيارة المسجّلة</div>
                      <div dir="ltr" className="font-mono text-[11px]">Lat: {repGps.latitude.toFixed(6)} · Lng: {repGps.longitude.toFixed(6)}</div>
                      <div>الدقة: {Math.round(repGps.accuracy || 0)}م · الوقت: {repGps.timestamp ? new Date(repGps.timestamp).toLocaleTimeString('ar-EG-u-nu-latn') : '—'}</div>
                      {typeof liveGeoCheck.distanceMeters === 'number' && <div>المسافة من العميل: {formatDistance(liveGeoCheck.distanceMeters)}</div>}
                    </div>
                  )}

                  {/* صورة إثبات (اختياري) */}
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-[11px] font-black text-slate-800">صورة إثبات الزيارة (اختياري)</div>
                      {proofPhotoUrl && <span className="text-[10px] font-bold text-emerald-700">تم إرفاق الصورة ✅</span>}
                    </div>
                    <div className="text-[10px] font-bold text-slate-500">استخدمها عند عدم توفر GPS أو عند اختلاف الموقع — الصورة بتتضغط قبل الرفع لتوفير الباقة.</div>
                    <div className="flex flex-wrap items-center gap-2">
                      <label className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-[11px] font-black cursor-pointer border ${isUploadingProof ? 'bg-slate-200 text-slate-500 border-slate-300' : 'bg-white text-slate-800 border-slate-300 hover:bg-slate-100'}`}>
                        <Camera className="w-3.5 h-3.5" />
                        <span>{isUploadingProof ? 'جاري الرفع...' : proofPhotoUrl ? 'تغيير الصورة' : 'التقاط/رفع صورة'}</span>
                        <input type="file" accept="image/*" capture="environment" className="hidden" disabled={isUploadingProof} onChange={handleCaptureProofPhoto} />
                      </label>
                      {proofPhotoUrl && (
                        <button type="button" onClick={() => setProofPhotoUrl('')} className="text-[11px] font-bold text-rose-600 hover:underline">إزالة الصورة</button>
                      )}
                    </div>
                    {proofPhotoUrl && <img src={proofPhotoUrl} alt="صورة إثبات الزيارة" className="w-full max-h-44 object-cover rounded-xl border border-slate-200" loading="lazy" />}
                  </div>

                  {(liveGeoCheck.requiresLivePhoto || !repGps) && (
                    <div className="visit-note-warn rounded-xl border p-3 text-[11px] font-bold leading-6">
                      {!repGps
                        ? 'لم يتم التقاط موقعك. تقدر تسجّل الزيارة، وستظهر للمشرف كزيارة غير موثّقة بالموقع للمراجعة.'
                        : liveGeoCheck.status === 'suspected_spoof'
                          ? 'تم رصد اشتباه في إشارة الـ GPS — ستُسجَّل الزيارة وتُحوَّل لمراجعة المشرف.'
                          : `أنت خارج نطاق المتجر (${formatDistance(liveGeoCheck.distanceMeters ?? 0)}) — ستُسجَّل الزيارة وتُحوَّل لمراجعة المشرف.`}
                    </div>
                  )}

                  {/* Primary Customer Pinning (only if not yet pinned OR supervisor/manager override) */}
                  {!selectedCustomerObj.latitude || !selectedCustomerObj.longitude ? (
                    <button
                      type="button"
                      onClick={handlePinCustomerLocation}
                      disabled={isCapturingGps}
                      className="vis-btn vis-btn--primary"
                    >
                      <MapPin className={`w-4 h-4 ${isCapturingGps ? 'animate-bounce' : ''}`} />
                      <span>{isCapturingGps ? 'جاري التثبيت...' : '📍 تثبيت هذا الموقع كـ "الموقع الأساسي للعميل"'}</span>
                    </button>
                  ) : !selectedCustomerObj.locationLocked || canApproveLocations ? (
                    <button
                      type="button"
                      onClick={handlePinCustomerLocation}
                      disabled={isCapturingGps}
                      className="text-[11px] font-bold text-slate-600 hover:text-[#1d4ed8] underline block text-center w-full cursor-pointer"
                    >
                      {canApproveLocations
                        ? '🔒 تحديث واعتماد الموقع الأساسي للعميل بموقعي الحالي'
                        : '🔄 تحديث الموقع الأساسي للعميل (غير مقفل بعد)'}
                    </button>
                  ) : (
                    <div className="text-[11px] font-bold text-slate-600 flex items-center justify-center gap-1">
                      <Lock className="w-3 h-3 text-emerald-700" />
                      <span>الموقع الأساسي مقفل ومعتمد — لا يمكن تغييره من حساب المندوب</span>
                    </div>
                  )}

                  {gpsNotice && (
                    <div className="vis-note">
                      {gpsNotice}
                    </div>
                  )}

                  {/* سجل تاريخ GPS بسيط + اعتماد المشرف */}
                  <div className="vis-hist space-y-2">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <button type="button" onClick={() => setShowGpsHistory(v => !v)} className="vis-hist__toggle">
                        <Clock className="w-3.5 h-3.5" /> {showGpsHistory ? 'إخفاء سجل تثبيتات الموقع' : 'عرض سجل تثبيتات الموقع'}
                        <span className="text-[10px] font-bold text-slate-500">({(selectedCustomerObj.locationPinHistory || []).length})</span>
                      </button>
                      {canApproveLocations && selectedCustomerObj.latitude && selectedCustomerObj.longitude && (
                        <button
                          type="button"
                          onClick={() => {
                            const now = new Date().toISOString();
                            updateCustomer({
                              ...selectedCustomerObj,
                              locationLocked: true,
                              locationApprovedBy: currentUser?.name || 'المشرف',
                              locationApprovedAt: now,
                            });
                            setGpsNotice(`تم اعتماد وقفل موقع ${selectedCustomerObj.name} بواسطة ${currentUser?.name || 'المشرف'} ✅`);
                          }}
                          className="text-[11px] font-black px-2.5 py-1.5 rounded-lg bg-emerald-600 text-white hover:bg-emerald-700"
                        >
                          اعتماد/قفل الموقع الحالي
                        </button>
                      )}
                    </div>
                    {typeof selectedCustomerObj.latitude === 'number' && typeof selectedCustomerObj.longitude === 'number' && (selectedCustomerObj.locationPinHistory || []).length > 0 && (() => {
                      const last = (selectedCustomerObj.locationPinHistory || []).slice(-1)[0];
                      const prev = last?.previousLatitude != null && last?.previousLongitude != null ? { lat: last.previousLatitude, lng: last.previousLongitude } : null;
                      if (!prev) return null;
                      // simple alert indicator if last move recorded in reason text contains large meters is not needed; show last change summary
                      return <div className="text-[10px] font-bold text-slate-600">آخر تثبيت: {last.capturedAt ? new Date(last.capturedAt).toLocaleString('ar-EG-u-nu-latn') : '—'} · بواسطة: {last.capturedBy || '—'} {last.reason ? `· ${last.reason}` : ''}</div>;
                    })()}
                    {showGpsHistory && (
                      <div className="max-h-40 overflow-auto space-y-1.5 border-t border-slate-100 pt-2">
                        {(selectedCustomerObj.locationPinHistory || []).length === 0 ? (
                          <div className="text-[11px] font-bold text-slate-500">لا يوجد سجل تثبيتات سابق لهذا العميل.</div>
                        ) : (
                          [...(selectedCustomerObj.locationPinHistory || [])].reverse().slice(0, 10).map((h, idx) => {
                            const moved = (typeof h.previousLatitude === 'number' && typeof h.previousLongitude === 'number')
                              ? (() => { const R=6371000; const dLat=((h.latitude-h.previousLatitude)*Math.PI)/180; const dLng=((h.longitude-h.previousLongitude)*Math.PI)/180; const a=Math.sin(dLat/2)**2+Math.cos(h.previousLatitude*Math.PI/180)*Math.cos(h.latitude*Math.PI/180)*Math.sin(dLng/2)**2; return Math.round(R*2*Math.atan2(Math.sqrt(a),Math.sqrt(1-a))); })()
                              : null;
                            const big = moved != null && moved > 1000;
                            return (
                              <div key={idx} className={`rounded-lg border p-2 text-[10px] ${big ? 'border-amber-300 bg-amber-50' : 'border-slate-200 bg-slate-50'}`}>
                                <div className="font-black text-slate-800">{h.capturedAt ? new Date(h.capturedAt).toLocaleString('ar-EG-u-nu-latn') : '—'} · {h.capturedBy || '—'} ({h.capturedByRole || '—'})</div>
                                <div className="text-slate-600 font-bold mt-0.5" dir="ltr">({h.latitude?.toFixed?.(5)}, {h.longitude?.toFixed?.(5)}) {h.accuracy ? `±${Math.round(h.accuracy)}m` : ''}</div>
                                <div className={`mt-0.5 font-bold ${big ? 'text-amber-800' : 'text-slate-600'}`}>{moved != null ? `تغيّر تقريبي: ${moved}م` : 'تثبيت مبدئي'} {big ? '⚠️ تغيّر كبير' : ''}</div>
                              </div>
                            );
                          })
                        )}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Type and Date */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block">
                  <span className="text-xs font-bold text-[var(--app-text)] block mb-1">
                    نوع الزيارة *
                  </span>
                  <select
                    value={form.type}
                    onChange={(e) => setForm({ ...form, type: e.target.value })}
                    className="w-full rounded-2xl border border-slate-300 dark:border-slate-700 px-3 py-3 text-xs sm:text-sm font-bold bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#2563eb]"
                  >
                    {SIMPLE_VISIT_TYPES.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block">
                  <span className="text-xs font-bold text-[var(--app-text)] block mb-1">
                    تاريخ الزيارة
                  </span>
                  <input
                    type="date"
                    value={form.date}
                    onChange={(e) => setForm({ ...form, date: e.target.value })}
                    className="w-full rounded-2xl border border-slate-300 dark:border-slate-700 px-3 py-2.5 text-xs sm:text-sm font-bold bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#2563eb]"
                  />
                </label>
              </div>

              {/* حالة الإتمام وأسباب موحّدة (ديناميكية حسب النتيجة) */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block sm:col-span-2">
                  <span className="text-xs font-bold text-[var(--app-text)] block mb-1">حالة إتمام الزيارة</span>
                  <select value={form.completionStatus} onChange={(e) => setForm({ ...form, completionStatus: e.target.value as any, postponementReason: '', failureReason: '' })} className="w-full rounded-2xl border border-slate-300 dark:border-slate-700 px-3 py-3 text-xs sm:text-sm font-bold bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#2563eb]">
                    <option value="completed">منفذة/مكتملة</option>
                    <option value="partial">منفذة جزئيًا</option>
                    <option value="postponed">مؤجلة</option>
                    <option value="failed">لم تتم</option>
                  </select>
                </label>
              </div>

              {getVisitTypeHint(form.type) && (
                <div className="text-[11px] font-bold text-blue-700 dark:text-blue-200 bg-blue-50 dark:bg-blue-950/40 border border-blue-100 dark:border-blue-800/60 rounded-xl px-3 py-2">إرشاد بسيط لنوع الزيارة: {getVisitTypeHint(form.type)}</div>
              )}

              {form.completionStatus === 'postponed' && (
                <label className="block">
                  <span className="text-xs font-bold text-amber-700 dark:text-amber-300 block mb-1">سبب التأجيل (موحّد) *</span>
                  <select value={form.postponementReason} onChange={(e)=>setForm({...form, postponementReason:e.target.value})} className="w-full rounded-2xl border border-amber-300 dark:border-amber-700 px-3 py-2.5 text-xs sm:text-sm font-bold bg-amber-50/40 dark:bg-amber-950/30 text-slate-900 dark:text-amber-100">
                    <option value="">اختر السبب...</option>
                    {POSTPONEMENT_REASONS.map(r => <option key={r} value={r}>{r}</option>)}
                  </select>
                </label>
              )}
              {form.completionStatus === 'failed' && (
                <label className="block">
                  <span className="text-xs font-bold text-rose-700 dark:text-rose-300 block mb-1">سبب عدم الإتمام (موحّد) *</span>
                  <select value={form.failureReason} onChange={(e)=>setForm({...form, failureReason:e.target.value})} className="w-full rounded-2xl border border-rose-300 dark:border-rose-700 px-3 py-2.5 text-xs sm:text-sm font-bold bg-rose-50/40 dark:bg-rose-950/30 text-slate-900 dark:text-rose-100">
                    <option value="">اختر السبب...</option>
                    {FAILURE_REASONS.map(r => <option key={r} value={r}>{r}</option>)}
                  </select>
                </label>
              )}

              {/* تتبع وقتي فعلي (وصول/بدء/إنهاء) ومسار — مخفي بقرار الإدارة */}
              {false && (
              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3 space-y-2">
                <div className="text-xs font-black text-slate-800">تتبع زمني فعلي (وصول/بدء/إنهاء) ومسار اليوم</div>
                <div className="grid grid-cols-3 gap-2">
                  <label className="block"><span className="text-[10px] font-bold text-slate-600 block mb-1">وقت الوصول</span><input type="time" value={form.arrivalAt} onChange={e=>setForm({...form, arrivalAt:e.target.value})} className="w-full rounded-xl border border-slate-300 px-2 py-2 text-xs font-bold bg-white" /></label>
                  <label className="block"><span className="text-[10px] font-bold text-slate-600 block mb-1">وقت البدء</span><input type="time" value={form.startedAt} onChange={e=>setForm({...form, startedAt:e.target.value})} className="w-full rounded-xl border border-slate-300 px-2 py-2 text-xs font-bold bg-white" /></label>
                  <label className="block"><span className="text-[10px] font-bold text-slate-600 block mb-1">وقت الإنهاء</span><input type="time" value={form.endedAt} onChange={e=>setForm({...form, endedAt:e.target.value})} className="w-full rounded-xl border border-slate-300 px-2 py-2 text-xs font-bold bg-white" /></label>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <label className="block"><span className="text-[10px] font-bold text-slate-600 block mb-1">معرّف مسار اليوم (اختياري)</span><input type="text" value={form.routePlanId} onChange={e=>setForm({...form, routePlanId:e.target.value})} placeholder="ROUTE-..." className="w-full rounded-xl border border-slate-300 px-2.5 py-2 text-xs font-bold bg-white" /></label>
                  <label className="block"><span className="text-[10px] font-bold text-slate-600 block mb-1">ترتيب المحطة (اختياري)</span><input type="number" value={form.routeStopOrder} onChange={e=>setForm({...form, routeStopOrder:e.target.value})} placeholder="1" className="w-full rounded-xl border border-slate-300 px-2.5 py-2 text-xs font-bold bg-white" /></label>
                </div>
                <div className="text-[10px] font-bold text-slate-500">تُحسب المدة الفعلية تلقائيًا عند إدخال أوقات الوصول/البدء/الإنهاء. عرض المسار على الخريطة يتطلب تفعيل طبقة الخرائط لاحقًا.</div>
              </div>
              )}

              {/* Time & Collected Amount */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="hidden sm:block" />
                {form.type === 'تحصيل' && (
                  <label className="block">
                    <span className="text-xs text-emerald-700 dark:text-emerald-400 font-black block mb-1">
                      مبلغ التحصيل (ج.م) *
                    </span>
                    <input
                      type="number"
                      value={form.collectedAmount || ''}
                      onChange={(e) => setForm({ ...form, collectedAmount: Number(e.target.value) })}
                      placeholder="0.00"
                      className="w-full rounded-2xl border border-emerald-300 dark:border-emerald-700 px-3 py-2.5 text-sm font-black bg-white dark:bg-slate-800 text-emerald-800 dark:text-emerald-300 focus:outline-none focus:ring-2 focus:ring-emerald-500 font-mono"
                    />
                  </label>
                )}
              </div>

              {/* Notes */}
              <label className="block">
                <span className="text-xs font-bold text-[var(--app-text)] block mb-1">
                  ملاحظات وإفادة الزيارة
                </span>
                <textarea
                  value={form.notes}
                  onChange={(e) => setForm({ ...form, notes: e.target.value })}
                  rows={2}
                  className="w-full rounded-2xl border border-slate-300 dark:border-slate-700 px-3 py-2.5 text-xs sm:text-sm font-bold bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#2563eb]"
                  placeholder="سجل تفاصيل المقابلة، البضاعة المطلوبة، أو سبب التأجيل..."
                />
              </label>

              {formErrors.length > 0 && (
                <div className="p-3 rounded-2xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-300 text-xs font-bold space-y-1">
                  {formErrors.map((err, i) => (
                    <div key={i} className="flex items-center gap-1.5">
                      <AlertCircle className="w-3.5 h-3.5" />
                      <span>{err}</span>
                    </div>
                  ))}
                </div>
              )}

              <button
                type="submit"
                disabled={isUploadingProof || isUploadingProductPhotos}
                className="vp-submit w-full min-h-[46px] text-white font-black text-sm rounded-2xl transition-all active:scale-[0.98] flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
              >
                <Clock className="w-4 h-4 text-[#7fc0ff]" />
                <span>{isUploadingProof ? 'جاري رفع صورة الإثبات...' : 'حفظ وتوثيق الزيارة'}</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal: Visit Full Details */}
      {selectedVisit && (
        <div
          className="fixed inset-0 vp-overlay flex items-center justify-center p-3 sm:p-4 z-50 animate-in fade-in"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setSelectedVisit(null);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="تفاصيل الزيارة الميدانية"
            className="vp-modal relative z-[60] rounded-3xl p-5 sm:p-7 w-full max-w-full sm:max-w-lg max-h-[92vh] overflow-y-auto"
            dir="rtl"
          >
            <div className="flex justify-between items-center mb-5 pb-3 border-b border-slate-100 dark:border-slate-800">
              <div className="flex items-center gap-2.5">
                <div className="w-10 h-10 rounded-2xl bg-[var(--app-primary-tint)] text-[#2563eb] flex items-center justify-center">
                  <FileText className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-lg font-black text-slate-900 dark:text-white">تفاصيل الزيارة الميدانية</h2>
                  <p className="text-[11px] font-bold text-slate-600">سجل الزيارة الموثق بالمنظومة</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedVisit(null)}
                className="w-9 h-9 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-400 hover:text-slate-600 flex items-center justify-center transition active:scale-95"
                aria-label="إغلاق"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3.5">
              {/* Customer and rep */}
              <div className="grid grid-cols-2 gap-3">
                <div className="p-3.5 rounded-2xl border border-slate-300 bg-slate-50/70 dark:bg-slate-800/50 flex items-center gap-2.5">
                  <img
                    src={resolveStoreAvatar(findCustomerForVisit(selectedVisit))}
                    alt={selectedVisit.customerName || 'متجر العميل'}
                    referrerPolicy="no-referrer"
                    onError={onStoreAvatarError}
                    className="w-11 h-11 rounded-xl object-cover border border-slate-200 bg-white shrink-0"
                  />
                  <div className="min-w-0">
                    <span className="text-[10px] text-slate-600 font-black block mb-0.5">العميل</span>
                    <div className="font-black text-slate-900 dark:text-white text-sm truncate">{selectedVisit.customerName}</div>
                    <div className="text-[11px] font-mono font-bold text-[#2563eb] mt-0.5">
                      {selectedVisit.customerCode || 'بدون كود'}
                    </div>
                  </div>
                </div>

                <div className="p-3.5 rounded-2xl border border-slate-300 bg-slate-50/70 dark:bg-slate-800/50">
                  <span className="text-[10px] text-slate-600 font-black block mb-1">المندوب القائم بالزيارة</span>
                  <div className="font-black text-slate-900 dark:text-white text-sm">{selectedVisit.repName || 'المندوب'}</div>
                  <div className="text-[11px] text-slate-500 font-bold mt-0.5">{selectedVisit.branchName || 'فرع الشركة'}</div>
                </div>
              </div>

              {/* Timestamp & Type */}
              <div className="grid grid-cols-2 gap-3">
                <div className="p-3.5 rounded-2xl border border-slate-300 bg-slate-50/70 dark:bg-slate-800/50">
                  <span className="text-[10px] text-slate-600 font-black block mb-1">التاريخ والتوقيت</span>
                  <div className="font-black text-slate-900 dark:text-white text-sm">{selectedVisit.date}</div>
                  <div className="text-[11px] text-slate-400 mt-0.5">{selectedVisit.time || '09:00 ص'}</div>
                </div>

                <div className="p-3.5 rounded-2xl border border-slate-300 bg-slate-50/70 dark:bg-slate-800/50">
                  <span className="text-[10px] text-slate-600 font-black block mb-1">نوع وحالة الزيارة</span>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="px-2.5 py-0.5 rounded-full text-[11px] font-black bg-blue-50 text-blue-800 dark:bg-blue-950/40 dark:text-blue-300 border border-blue-200 dark:border-blue-800">
                      {selectedVisit.type}
                    </span>
                    <span className="px-2.5 py-0.5 rounded-full text-[11px] font-black bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                      {selectedVisit.status || 'منفذة'}
                    </span>
                  </div>
                </div>
              </div>

              {/* Sector & Amount */}
              <div className="grid grid-cols-2 gap-3">
                <div className="p-3.5 rounded-2xl border border-slate-300 bg-slate-50/70 dark:bg-slate-800/50">
                  <span className="text-[10px] text-slate-600 font-black block mb-1">القطاع</span>
                  <span
                    className={`inline-block px-2.5 py-1 rounded-xl text-xs font-black border ${
                      selectedVisit.sector === 'electrical'
                        ? 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300'
                        : 'bg-blue-50 text-blue-800 border-blue-200 dark:bg-blue-950/40 dark:text-blue-300'
                    }`}
                  >
                    {selectedVisit.sector === 'electrical' ? '⚡ قطاع الكهرباء' : '🏠 قطاع المنزلي'}
                  </span>
                </div>

                <div className="p-3.5 rounded-2xl border border-slate-300 bg-slate-50/70 dark:bg-slate-800/50">
                  <span className="text-[10px] text-slate-600 font-black block mb-1">المبلغ المحصل</span>
                  {selectedVisit.collectedAmount && selectedVisit.collectedAmount > 0 ? (
                    <div className="font-mono font-black text-emerald-600 dark:text-emerald-400 text-base">
                      {formatCurrency(selectedVisit.collectedAmount)} <span className="text-xs font-normal">ج.م</span>
                    </div>
                  ) : (
                    <span className="text-slate-500 font-bold text-sm">—</span>
                  )}
                </div>
              </div>

              {/* GPS Geolocation & Anti-Spoof Verification */}
              {(selectedVisit.location?.latitude || selectedVisit.geoVerification) && (
                <div className="p-3.5 rounded-2xl border border-[#bfdbfe] bg-[var(--app-primary-tint)] space-y-2.5">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="text-[11px] text-[#1d4ed8] font-black flex items-center gap-1">
                      <MapPin className="w-3.5 h-3.5" />
                      التحقق الجغرافي للزيارة (GPS)
                    </span>
                    {selectedVisit.geoVerification?.status && (() => {
                      const meta = geoStatusBadgeMeta(selectedVisit.geoVerification.status);
                      return (
                        <span className={`tg-badge tg-badge--${meta.tone}`}>
                          {meta.label}
                          {selectedVisit.geoVerification.distanceMeters !== undefined
                            ? ` • ${formatDistance(selectedVisit.geoVerification.distanceMeters)}`
                            : ''}
                        </span>
                      );
                    })()}
                  </div>

                  {selectedVisit.location?.latitude && selectedVisit.location?.longitude && (
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="text-xs font-mono font-bold text-slate-800">
                        {selectedVisit.location.latitude.toFixed(5)}, {selectedVisit.location.longitude.toFixed(5)}
                        {selectedVisit.location.accuracy ? ` (±${Math.round(selectedVisit.location.accuracy)}م)` : ''}
                      </div>
                      <a
                        href={selectedVisit.location.mapUrl || `https://www.google.com/maps/search/?api=1&query=${selectedVisit.location.latitude},${selectedVisit.location.longitude}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-[11px] font-black text-[#1d4ed8] hover:underline flex items-center gap-1"
                      >
                        <span>عرض على الخريطة</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    </div>
                  )}

                  {selectedVisit.geoVerification?.proofPhotoUrl && (
                    <div className="rounded-xl overflow-hidden border border-slate-200 bg-white">
                      <img
                        src={selectedVisit.geoVerification.proofPhotoUrl}
                        alt="صورة إثبات الزيارة"
                        className="w-full max-h-48 object-cover"
                      />
                    </div>
                  )}

                  {!!(selectedVisit as any).productPhotos?.length && (
                    <div className="space-y-2">
                      <div className="text-[11px] font-black text-slate-700">صور المنتجات ({(selectedVisit as any).productPhotos.length})</div>
                      <div className="grid grid-cols-3 gap-2">
                        {((selectedVisit as any).productPhotos as string[]).map((url: string, idx: number) => (
                          <a key={idx} href={url} target="_blank" rel="noreferrer" className="block h-20 rounded-xl overflow-hidden border border-slate-200 bg-white">
                            <img src={url} alt={`منتج ${idx + 1}`} className="w-full h-full object-cover" />
                          </a>
                        ))}
                      </div>
                    </div>
                  )}

                  {canApproveLocations && selectedVisit.reviewStatus && selectedVisit.reviewStatus !== 'approved' && (
                    <div className="flex gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          const updated = {
                            ...selectedVisit,
                            reviewStatus: 'approved' as const,
                            reviewedByName: currentUser?.name || 'المشرف',
                            reviewedAt: new Date().toISOString(),
                            reviewNote: 'تمت مراجعة الموقع وإثبات الكاميرا واعتماد الزيارة',
                          };
                          updateVisit(updated);
                          setSelectedVisit(updated);
                          setFlash({ tone: 'success', text: 'تم اعتماد الزيارة بعد مراجعة الموقع ✅' });
                          setTimeout(() => setFlash(null), 3500);
                        }}
                        className="flex-1 py-2 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black cursor-pointer transition"
                      >
                        اعتماد الزيارة ✅
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const updated = {
                            ...selectedVisit,
                            reviewStatus: 'needs_fix' as const,
                            reviewedByName: currentUser?.name || 'المشرف',
                            reviewedAt: new Date().toISOString(),
                            reviewNote: 'مخالفة موقع أو عدم تطابق الإحداثيات',
                          };
                          updateVisit(updated);
                          setSelectedVisit(updated);
                          setFlash({ tone: 'error', text: 'تم تسجيل ملاحظة مخالفة موقع على الزيارة ⚠️' });
                          setTimeout(() => setFlash(null), 3500);
                        }}
                        className="flex-1 py-2 px-3 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-black cursor-pointer transition"
                      >
                        مخالفة موقع ⚠️
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Notes */}
              {selectedVisit.notes && (
                <div className="p-3.5 rounded-2xl border border-slate-300 bg-slate-50/70 dark:bg-slate-800/50">
                  <span className="text-[10px] text-slate-600 font-black block mb-1">ملاحظات وإفادة الزيارة</span>
                  <p className="text-xs sm:text-sm font-semibold text-slate-800 dark:text-slate-200 leading-relaxed whitespace-pre-wrap">
                    {selectedVisit.notes}
                  </p>
                </div>
              )}
            </div>

            <div className="mt-6 flex justify-end">
              <button
                type="button"
                onClick={() => setSelectedVisit(null)}
                className="w-full sm:w-auto px-7 py-2.5 rounded-2xl bg-[#0b2337] hover:bg-[#123a52] text-white font-black text-xs transition cursor-pointer"
              >
                إغلاق
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
