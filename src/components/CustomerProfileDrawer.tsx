import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Image as ImageIcon, Plus, X, Camera, RefreshCw, MapPin,
  AlertTriangle, CheckCircle2, Building2, ShoppingCart, Phone,
  TrendingUp, Wallet, CalendarCheck, Users, Maximize2, Trash2,
  FileText, ExternalLink, Navigation, Check, Clock, AlertCircle,
  CreditCard, ChevronRight, Eye, ShieldCheck, Printer, Lock, Unlock, RotateCcw,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { normalizeArabicText } from '../services/arabicMatchingService';
import { calculateCustomerFinancials } from '../services/customerFinancialService';
import { resolveCustomerBalanceValue, resolveCustomerDuesValue } from '../services/customerDues';
import { formatCompactCurrency } from '../services/invoiceService';
import { normalizeCloudinaryConfig, optimizeImageUrl, uploadImageToCloudinary } from '../services/cloudinaryService';
import customerMerchantAvatar from '../assets/images/customer_merchant_avatar_1794559829020.jpg';
import { ItemSalesProfilePanel } from './itemSales/ItemSalesProfilePanel';
import {
  canManageLocationLock,
  requestLiveGps,
  watermarkAndCompressLivePhoto,
} from '../services/geoVerificationService';
import type { Invoice } from '../types';

const MAX_PHOTOS = 3;
const MAX_IMAGE_WIDTH = 1000;
const IMAGE_QUALITY = 0.6;
const MONTHS_AR = ['يناير', 'فبراير', 'مارس', 'إبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];

interface CustomerProfileDrawerProps {
  customer: any;
  isOpen: boolean;
  onClose: () => void;
  onNewOrder?: (cust: any) => void;
  onViewInvoice?: (invoice: Invoice) => void;
}

function fmt(value: number): string {
  return (Number.isFinite(value) ? value : 0).toLocaleString('en-US', { maximumFractionDigits: 0 });
}

/** العنوان ممكن يبقى «اسيوط - اسيوط» (المحافظة مكتوبة مرتين) — نعرضها مرة واحدة. */
function dedupeAddress(raw: string): string {
  const parts = raw.split(/\s*-\s*/).map((s) => s.trim()).filter(Boolean);
  return parts.filter((seg, i) => parts.findIndex((s) => s === seg) === i).join(' - ');
}

function compressImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.readAsDataURL(file);
    reader.onload = (event) => {
      const img = new Image();
      img.src = event.target?.result as string;
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const scale = Math.min(1, MAX_IMAGE_WIDTH / img.width);
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        const ctx = canvas.getContext('2d');
        if (!ctx) return reject(new Error('canvas unavailable'));
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', IMAGE_QUALITY));
      };
      img.onerror = () => reject(new Error('image load failed'));
    };
    reader.onerror = () => reject(new Error('file read failed'));
  });
}

export interface CustomerCardMetrics {
  balance: number;
  overdue: number;
  totalCollections: number;
  totalReturns: number;
  returnsCount: number;
  pendingReturns: number;
}

interface CustomerCardHeadProps {
  customer: any;
  sector: 'home' | 'electrical' | 'default';
  avatarUrl: string;
  photosCount: number;
  metrics: CustomerCardMetrics;
  compact?: boolean;
}

/** كارت العميل v3 — هيدر ملوّن كامل حسب القطاع + الكروت التلاتة تحته */
export const CustomerCardHead: React.FC<CustomerCardHeadProps> = ({
  customer,
  sector,
  avatarUrl,
  photosCount,
  metrics,
  compact = false,
}) => {
  const sectorLabel = sector === 'home' ? 'منزلي' : sector === 'electrical' ? 'كهربائي' : 'عام';
  const repName = customer?.repName || customer?.salesRepName || '';
  const phone = customer?.phone && customer.phone !== '—' ? customer.phone : '';

  return (
    <div className="cc" data-sector={sector}>
      <header className="cc-head">
        <div className="cc-head__row">
          <div className="cc-avatar">
            <img
              src={avatarUrl}
              alt={customer?.name || ''}
              referrerPolicy="no-referrer"
              className="cc-avatar__img"
              onError={(e) => {
                const img = e.currentTarget;
                if (!img.dataset.fallback) {
                  img.dataset.fallback = '1';
                  img.src = customerMerchantAvatar;
                }
              }}
            />
            {photosCount > 1 && <span className="cc-avatar__count">+{photosCount - 1}</span>}
          </div>

          <div className="cc-head__body">
            <h2 className="cc-name" title={customer?.name || ''}>{customer?.name || 'عميل'}</h2>
            <div className="cc-meta">
              <span className="cc-chip">{sectorLabel}</span>
              <span className="cc-code">{customer?.code || '—'}</span>
              <span aria-hidden="true">•</span>
              <span className="cc-branch">{customer?.branchName || customer?.branch || '—'}</span>
            </div>
            {(repName || phone) && (
              <div className="cc-rep">
                {repName && (
                  <span className="cc-rep__item">
                    <Users size={11} />
                    {repName}
                  </span>
                )}
                {phone && (
                  <a href={`tel:${phone}`} className="cc-rep__item cc-rep__phone">
                    <Phone size={11} />
                    {phone}
                  </a>
                )}
              </div>
            )}
          </div>
        </div>
      </header>

      {!compact && (
        <div className="cc-metrics">
          <div className="cc-metric">
            <span className="cc-metric__icon"><Wallet size={15} /></span>
            <span className="cc-metric__text">
              <span className="cc-metric__label">المديونية</span>
              <span className="cc-metric__desc">المستحق الحالي على العميل</span>
              {metrics.overdue > 0 && <span className="cc-metric__flag">متأخر</span>}
            </span>
            <span className="cc-metric__value" title={`${fmt(metrics.balance)} ج.م`}>{formatCompactCurrency(metrics.balance)}</span>
          </div>

          <div className="cc-metric cc-metric--collection">
            <span className="cc-metric__icon"><CreditCard size={15} /></span>
            <span className="cc-metric__text">
              <span className="cc-metric__label">التحصيل</span>
              <span className="cc-metric__desc">إجمالي المحصّل من العميل</span>
            </span>
            <span className="cc-metric__value" title={`${fmt(metrics.totalCollections)} ج.م`}>{formatCompactCurrency(metrics.totalCollections)}</span>
          </div>

          <div className="cc-metric cc-metric--returns">
            <span className="cc-metric__icon"><RotateCcw size={15} /></span>
            <span className="cc-metric__text">
              <span className="cc-metric__label">المرتجعات</span>
              <span className="cc-metric__desc">
                {metrics.returnsCount > 0
                  ? `${metrics.returnsCount} إذن${metrics.pendingReturns > 0 ? ` · ${metrics.pendingReturns} قيد المتابعة` : ''}`
                  : 'لا توجد مرتجعات'}
              </span>
            </span>
            <span className="cc-metric__value" title={`${fmt(metrics.totalReturns)} ج.م`}>{formatCompactCurrency(metrics.totalReturns)}</span>
          </div>
        </div>
      )}
    </div>
  );
};

type TabKey = 'overview' | 'invoices' | 'item-sales' | 'months' | 'visits' | 'gps' | 'photos';

export const CustomerProfileDrawer: React.FC<CustomerProfileDrawerProps> = ({
  customer,
  isOpen,
  onClose,
  onNewOrder,
  onViewInvoice,
}) => {
  const {
    currentUser,
    updateCustomer,
    cloudinaryConfig,
    addVisit,
    getVisibleVisits,
    getVisibleInvoices,
    invoices: allCtxInvoices,
  } = useApp();

  const [photos, setPhotos] = useState<string[]>([]);
  const [newFiles, setNewFiles] = useState<File[]>([]);
  const [previews, setPreviews] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  const [gpsLoading, setGpsLoading] = useState(false);
  const [gps, setGps] = useState<{ lat: number; lng: number; acc?: number } | null>(null);
  const [storeFrontPhotoUrl, setStoreFrontPhotoUrl] = useState<string>('');
  const [isCapturingStorePhoto, setIsCapturingStorePhoto] = useState(false);
  const [toast, setToast] = useState<{ ok: boolean; text: string } | null>(null);
  const [tab, setTab] = useState<TabKey>('overview');
  const [showAllVisits, setShowAllVisits] = useState(false);
  const [lightbox, setLightbox] = useState<string | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    bodyRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
  }, [tab]);

  useEffect(() => {
    if (!isOpen || !customer) return;
    setPhotos(Array.isArray(customer.storePhotos) ? customer.storePhotos : []);
    setNewFiles([]);
    setPreviews([]);
    setGps(null);
    setStoreFrontPhotoUrl(customer.locationPhotoUrl || '');
    setToast(null);
    setTab('overview');
    setLightbox(null);
  }, [isOpen, customer]);

  /* ---------- استخراج فواتير العميل الفعلية من الـ Context ---------- */
  const customerInvoices = useMemo<Invoice[]>(() => {
    if (!customer) return [];
    const source: Invoice[] = (getVisibleInvoices ? getVisibleInvoices() : allCtxInvoices) || [];
    const cId = customer.id;
    const cCode = (customer.code || '').trim().toLowerCase();
    const cName = normalizeArabicText(customer.name || '');

    return source.filter((inv) => {
      if (cId && inv.customerId === cId) return true;
      if (cCode && (inv.customerCode || '').trim().toLowerCase() === cCode) return true;
      if (cName && normalizeArabicText(inv.customerName || '') === cName) return true;
      return false;
    }).sort((a, b) => new Date(b.date || b.createdAt || 0).getTime() - new Date(a.date || a.createdAt || 0).getTime());
  }, [customer, getVisibleInvoices, allCtxInvoices]);

  /* ---------- سجل الزيارات الميدانية ---------- */
  const visits = useMemo(() => {
    if (!customer) return [];
    const history = Array.isArray(customer.visitHistory) ? customer.visitHistory : [];
    const cId = customer.id;
    const cCode = (customer.code || '').trim().toLowerCase();
    const cName = normalizeArabicText(customer.name || '');

    try {
      const all = getVisibleVisits ? getVisibleVisits() : [];
      const matched = all.filter((v: any) => {
        if (cId && v.customerId === cId) return true;
        if (cCode && (v.customerCode || '').trim().toLowerCase() === cCode) return true;
        if (cName && normalizeArabicText(v.customerName || '') === cName) return true;
        return false;
      });

      // دمج سجل الزيارات وتجنب التكرار
      const combined = [...matched];
      for (const h of history) {
        if (!combined.some((m) => m.id === h.id || (m.date === h.date && m.time === h.time))) {
          combined.push(h);
        }
      }
      return combined.sort((a, b) => new Date(b.date || 0).getTime() - new Date(a.date || 0).getTime()).slice(0, 20);
    } catch {
      return history.slice(0, 20);
    }
  }, [customer, getVisibleVisits]);

  /* ---------- آخر بيع وآخر تحصيل (من الفواتير والزيارات المحلية) ---------- */
  const lastSale = useMemo(() => customerInvoices[0] || null, [customerInvoices]);
  const lastCollection = useMemo(
    () => visits.find((v) => Number(v.collectedAmount) > 0) || null,
    [visits]
  );

  /* ---------- المبيعات والتحصيلات الشهرية الديناميكية ---------- */
  const monthly = useMemo(() => {
    const rawSales = customer?.monthlySales2026 || {};
    const rawColl = customer?.monthlyCollections2026 || {};
    
    // تجميع المبيعات الفعلية من الفواتير حسب الشهر
    const dynamicSales: Record<number, number> = {};
    const dynamicColl: Record<number, number> = {};

    for (const inv of customerInvoices) {
      const d = new Date(inv.date || inv.createdAt || '');
      const m = isNaN(d.getTime()) ? 0 : d.getMonth() + 1;
      if (m >= 1 && m <= 12) {
        dynamicSales[m] = (dynamicSales[m] || 0) + Number(inv.estimatedGrandTotal || inv.totalAmount || 0);
        if (inv.paymentMethod === 'نقدي (كاش)' || (inv as any).paymentStatus === 'مدفوع') {
          dynamicColl[m] = (dynamicColl[m] || 0) + Number(inv.estimatedGrandTotal || inv.totalAmount || 0);
        }
      }
    }

    // تجميع مبالغ التحصيل من الزيارات الميدانية
    for (const v of visits) {
      const d = new Date(v.date || '');
      const m = isNaN(d.getTime()) ? 0 : d.getMonth() + 1;
      const amt = Number(v.collectedAmount || 0);
      if (m >= 1 && m <= 12 && amt > 0) {
        dynamicColl[m] = (dynamicColl[m] || 0) + amt;
      }
    }

    const rows: { m: number; label: string; sales: number; coll: number }[] = [];
    for (let m = 1; m <= 12; m++) {
      const s = Math.max(
        Number(rawSales[m] ?? rawSales[String(m)] ?? 0) || 0,
        dynamicSales[m] || 0
      );
      const c = Math.max(
        Number(rawColl[m] ?? rawColl[String(m)] ?? 0) || 0,
        dynamicColl[m] || 0
      );
      if (s === 0 && c === 0) continue;
      rows.push({ m, label: MONTHS_AR[m - 1], sales: s, coll: c });
    }
    return rows;
  }, [customer, customerInvoices, visits]);

  const monthlyMax = useMemo(
    () => Math.max(1, ...monthly.map((r) => Math.max(r.sales, r.coll))),
    [monthly]
  );

  /* ---------- الحسابات المالية الإجمالية ---------- */
  const invoiceSalesSum = useMemo(
    () => customerInvoices.reduce((sum, inv) => sum + Number(inv.estimatedGrandTotal || inv.totalAmount || 0), 0),
    [customerInvoices]
  );

  const visitsCollSum = useMemo(
    () => visits.reduce((sum, v) => sum + Number(v.collectedAmount || 0), 0),
    [visits]
  );

  const balance = resolveCustomerBalanceValue(customer);
  const overdue = resolveCustomerDuesValue(customer);
  const limit = Number(customer?.creditLimit ?? 0);
  const exceeded = limit > 0 && (balance + overdue) > limit;
  const sector = customer?.sector;
  const avatarTone = sector === 'home' ? 'home' : sector === 'electrical' ? 'electrical' : 'default';

  const fin = customer ? calculateCustomerFinancials(customer, 'ALL') : null;
  const totalSales = Math.max(fin?.sales2026 || 0, invoiceSalesSum);
  const totalColl = Math.max(Math.abs(fin?.collections2026 || 0), visitsCollSum);
  const customerReturns = useMemo(() => visits.filter((v) => v.isReturn), [visits]);
  const totalReturnsValue = useMemo(
    () => customerReturns.reduce((sum, v) => sum + Number(v.returnValue || 0), 0),
    [customerReturns]
  );
  const pendingReturnsCount = useMemo(
    () => customerReturns.filter((v) => v.returnStatus !== 'مغلق' && v.returnStatus !== 'مرفوض').length,
    [customerReturns]
  );
  const usagePct = limit > 0 ? Math.min(100, Math.round(((balance + overdue) / limit) * 100)) : 0;
  const photosCount = photos.length + newFiles.length;

  /* ---------- GPS وتثبيت الموقع الجغرافي + قفل الاعتماد ---------- */
  const canEditLocationLock = canManageLocationLock(currentUser?.role);
  const isCustomerLocationLocked = Boolean(customer?.locationLocked);

  const requestGps = useCallback(async (): Promise<{ lat: number; lng: number; acc?: number } | null> => {
    const res = await requestLiveGps(15000);
    if (!res.ok) {
      setToast({ ok: false, text: 'error' in res ? res.error : 'تعذر التقاط الموقع' });
      return null;
    }
    const coords = {
      lat: res.coords.latitude,
      lng: res.coords.longitude,
      acc: res.coords.accuracy,
    };
    setGps(coords);
    return coords;
  }, []);

  const handleCaptureStoreFrontPhoto = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !customer) return;

    setIsCapturingStorePhoto(true);
    setToast(null);
    try {
      const liveCoords = gps || (customer.latitude && customer.longitude ? { lat: customer.latitude, lng: customer.longitude } : null);
      const stamped = await watermarkAndCompressLivePhoto(file, {
        customerName: customer.name,
        repName: currentUser?.name || 'المندوب',
        latitude: liveCoords?.lat,
        longitude: liveCoords?.lng,
        reason: 'توثيق واجهة المحل',
      });
      const cfg = normalizeCloudinaryConfig(cloudinaryConfig);
      const uploaded = await uploadImageToCloudinary(stamped, { config: cfg, folder: 'tantawy_store_locations', maxSizeMB: 5 });
      setStoreFrontPhotoUrl(uploaded.url);
      if (customer.latitude && customer.longitude && (!isCustomerLocationLocked || canEditLocationLock)) {
        await updateCustomer({ ...customer, locationPhotoUrl: uploaded.url });
      }
      setToast({ ok: true, text: 'تم التقاط ورفع صورة واجهة المحل المختومة بنجاح' });
      setTimeout(() => setToast(null), 3500);
    } catch (err: any) {
      setToast({ ok: false, text: err?.message || 'تعذر رفع صورة توثيق المحل' });
    } finally {
      setIsCapturingStorePhoto(false);
    }
  };

  const handleToggleLocationLock = async (shouldLock: boolean) => {
    if (!customer || !canEditLocationLock) return;
    setGpsLoading(true);
    try {
      const updated = {
        ...customer,
        locationLocked: shouldLock,
        locationApprovedBy: shouldLock ? (currentUser?.name || 'المشرف') : undefined,
        locationApprovedAt: shouldLock ? new Date().toISOString() : undefined,
      };
      await updateCustomer(updated);
      setToast({
        ok: true,
        text: shouldLock
          ? 'تم اعتماد وقفل موقع العميل 🔒 — لن يتمكن أي مندوب من تغييره'
          : 'تم فتح قفل الموقع مؤقتاً لإعادة التثبيت 🔓',
      });
      setTimeout(() => setToast(null), 4000);
    } catch (err: any) {
      setToast({ ok: false, text: err?.message || 'تعذر تحديث قفل الموقع' });
    } finally {
      setGpsLoading(false);
    }
  };

  const handleVisitWithGps = async () => {
    if (!customer) return;
    if (isCustomerLocationLocked && !canEditLocationLock) {
      setToast({
        ok: false,
        text: 'هذا الموقع معتمد ومقفل من المشرف 🔒. لتغييره يرجى التواصل مع المشرف أو مدير الفرع.',
      });
      return;
    }

    setGpsLoading(true);
    setToast(null);

    const coords = await requestGps();
    if (!coords) {
      setGpsLoading(false);
      return;
    }

    try {
      const nowIso = new Date().toISOString();
      const autoLock = canEditLocationLock;
      const updatedCustomerData = {
        ...customer,
        latitude: coords.lat,
        longitude: coords.lng,
        locationAddress: customer.address || customer.region || customer.branchName || '',
        locationCapturedAt: nowIso,
        locationCapturedBy: currentUser?.name || 'المندوب',
        locationAccuracy: coords.acc,
        locationPhotoUrl: storeFrontPhotoUrl || customer.locationPhotoUrl,
        locationLocked: autoLock ? true : Boolean(customer.locationLocked),
        locationApprovedBy: autoLock ? (currentUser?.name || 'المشرف') : customer.locationApprovedBy,
        locationApprovedAt: autoLock ? nowIso : customer.locationApprovedAt,
      };

      await updateCustomer(updatedCustomerData);

      // تسجيل زيارة توثيقية تلقائية
      if (addVisit && currentUser) {
        addVisit({
          customerId: customer.id,
          customerName: customer.name,
          customerCode: customer.code,
          date: nowIso.slice(0, 10),
          time: new Date().toLocaleTimeString('en-GB', { hour12: false }),
          repId: currentUser.id,
          repName: currentUser.name,
          branchName: customer.branchName || currentUser.branchName || 'الرئيسي',
          sector: customer.sector || 'all',
          supervisorId: currentUser.supervisorId,
          supervisorName: currentUser.supervisorName || 'المشرف',
          type: 'تثبيت موقع',
          outcome: 'تم تثبيت GPS',
          status: 'منفذة',
          collectedAmount: 0,
          location: {
            latitude: coords.lat,
            longitude: coords.lng,
            accuracy: coords.acc,
            timestamp: nowIso,
            mapUrl: `https://www.google.com/maps/search/?api=1&query=${coords.lat},${coords.lng}`,
          },
          geoVerification: {
            status: 'verified',
            distanceMeters: 0,
            accuracyMeters: coords.acc,
            proofPhotoUrl: storeFrontPhotoUrl || customer.locationPhotoUrl,
            verifiedAt: nowIso,
          },
          notes: `تثبيت إحداثيات موقع العميل GPS بدقة ±${Math.round(coords.acc || 0)}م`,
          syncStatus: 'local_only',
        } as any);
      }

      setToast({
        ok: true,
        text: autoLock
          ? `تم تثبيت واعتماد وقفل إحداثيات ${customer.name} بنجاح 🔒`
          : `تم تثبيت إحداثيات ${customer.name} (${coords.lat.toFixed(5)}, ${coords.lng.toFixed(5)}) — بانتظار اعتماد المشرف للقفل`,
      });
      setTimeout(() => setToast(null), 5000);
    } catch (err: any) {
      setToast({ ok: false, text: err?.message || 'حدث خطأ أثناء حفظ الإحداثيات' });
    } finally {
      setGpsLoading(false);
    }
  };

  /* ---------- إدارة ورفع الصور (Cloudinary) ---------- */
  const handleFiles = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []).filter((f) => f.type.startsWith('image/'));
    e.target.value = '';
    if (files.length === 0) return;
    if (photos.length + newFiles.length + files.length > MAX_PHOTOS) {
      setToast({ ok: false, text: `الحد الأقصى ${MAX_PHOTOS} صور فقط لكل عميل` });
      return;
    }
    setNewFiles((prev) => [...prev, ...files]);
    setPreviews((prev) => [...prev, ...files.map((f) => URL.createObjectURL(f))]);
  };

  const removeNewFile = (idx: number) => {
    setNewFiles((prev) => prev.filter((_, i) => i !== idx));
    setPreviews((prev) => prev.filter((_, i) => i !== idx));
  };

  const removeSavedPhoto = async (url: string) => {
    const next = photos.filter((p) => p !== url);
    setPhotos(next);
    await updateCustomer({ ...customer, storePhotos: next });
    setToast({ ok: true, text: 'تم حذف الصورة بنجاح' });
    setTimeout(() => setToast(null), 2500);
  };

  const handleUpload = async () => {
    if (newFiles.length === 0) return;
    setUploading(true);
    try {
      const effectiveCloudinary = normalizeCloudinaryConfig(cloudinaryConfig);
      const cloudName = effectiveCloudinary.cloudName;
      const preset = effectiveCloudinary.uploadPreset;
      if (!cloudName || !preset) {
        setUploading(false);
        setToast({ ok: false, text: 'إعدادات Cloudinary غير مفعّلة في النظام' });
        return;
      }
      const uploaded: string[] = [];
      for (const file of newFiles) {
        const compressed = await compressImage(file);
        const body = new FormData();
        body.append('file', compressed);
        body.append('upload_preset', preset);
        const res = await fetch(`https://api.cloudinary.com/v1_1/${cloudName}/image/upload`, { method: 'POST', body });
        const data = await res.json();
        if (data?.secure_url) uploaded.push(data.secure_url);
      }
      const all = [...photos, ...uploaded];
      await updateCustomer({ ...customer, storePhotos: all });
      setPhotos(all);
      setNewFiles([]);
      setPreviews([]);
      setUploading(false);
      setToast({ ok: true, text: `تم رفع ${uploaded.length} صورة بنجاح` });
      setTimeout(() => setToast(null), 4000);
    } catch (err: any) {
      setUploading(false);
      setToast({ ok: false, text: err?.message || 'فشل رفع الصور' });
    }
  };

  if (!isOpen || !customer) return null;

  const currentLat = gps?.lat ?? customer.latitude;
  const currentLng = gps?.lng ?? customer.longitude;
  const googleMapsUrl = currentLat && currentLng ? `https://www.google.com/maps?q=${currentLat},${currentLng}` : null;

  const tabs: { key: TabKey; label: string; icon: any; count?: number; hint?: string }[] = [
    { key: 'overview', label: 'التفاصيل المالية', icon: Wallet, hint: 'المديونية والتحصيل' },
    { key: 'invoices', label: 'الفواتير', icon: FileText, count: customerInvoices.length },
    { key: 'item-sales', label: 'مبيعات الأصناف', icon: TrendingUp, hint: 'الإجمالي والشهور والعائلات' },
    { key: 'months', label: 'المبيعات الشهرية', icon: TrendingUp, count: monthly.length || undefined },
    { key: 'visits', label: 'الزيارات', icon: CalendarCheck, count: visits.length, hint: 'سجل الزيارات الميدانية' },
    { key: 'gps', label: 'الموقع GPS', icon: MapPin },
    { key: 'photos', label: 'صور المحل', icon: ImageIcon, count: photosCount, hint: 'توثيق صور المحل' },
  ];

  return (
    <div className="fixed inset-0 z-[100] flex items-stretch sm:items-center justify-center p-0 sm:p-4 overflow-hidden" dir="rtl">
      {/* خلفية معتمة منفصلة قابلة للنقر للإغلاق - غير محجوبة وغير متداخلة */}
      <div
        className="fixed inset-0 bg-[#071726]/80 backdrop-blur-sm transition-opacity cursor-pointer"
        onClick={onClose}
        aria-label="إغلاق الخلفية"
      />

      <div className="tg-cp relative z-10 w-full max-w-none sm:max-w-2xl h-[100dvh] sm:h-auto sm:max-h-[92vh] flex flex-col bg-white dark:bg-[#0f172a] rounded-none sm:rounded-[28px] border-0 sm:border border-slate-200 dark:border-slate-800 shadow-[0_25px_70px_rgba(0,0,0,0.55)] overflow-hidden" onClick={(e) => e.stopPropagation()}>
        {/* ====== هيدر بطاقة العميل + الكروت التلاتة ====== */}
        <div className="relative z-10 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="cc-close"
            aria-label="إغلاق"
          >
            <X size={16} />
          </button>
          <CustomerCardHead
            customer={customer}
            sector={avatarTone}
            avatarUrl={photos[0] ? optimizeImageUrl(photos[0], 200, true) : customerMerchantAvatar}
            photosCount={photosCount}
            metrics={{
              balance,
              overdue,
              totalCollections: totalColl,
              totalReturns: totalReturnsValue,
              returnsCount: customerReturns.length,
              pendingReturns: pendingReturnsCount,
            }}
          />
        </div>

        {/* ====== التبويبات ====== */}
        <div className="border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0f172a] sticky top-0 z-10">
          <div className="px-3 sm:px-4 pt-1.5 sm:pt-3 pb-1.5 sm:pb-2">
            <div className="flex items-center justify-between gap-2 mb-1 sm:mb-2">
              <span className="text-[10px] sm:text-[11px] font-black text-slate-600 dark:text-slate-300">أقسام ملف العميل</span>
              <span className="hidden sm:inline text-[10px] font-bold text-slate-400">التفاصيل المالية • الزيارات • صور المحل</span>
            </div>
            <div className="flex gap-1.5 overflow-x-auto pb-1 -mx-1 px-1 sm:grid sm:grid-cols-7 sm:gap-2 sm:overflow-visible sm:mx-0 sm:px-0 tg-cp__tabstrip">
              {tabs.map((t) => {
                const Icon = t.icon;
                const isActive = tab === t.key;
                return (
                  <button
                    key={t.key}
                    type="button"
                    onClick={() => setTab(t.key)}
                    className={`relative shrink-0 min-w-[78px] sm:min-w-0 flex-1 flex flex-col items-center justify-center gap-1 rounded-xl border px-1.5 sm:px-2 py-2 sm:py-2.5 text-center transition min-h-[52px] sm:min-h-[58px] ${
                      isActive
                        ? 'bg-[#0b2337] text-white border-[#0b2337] shadow-sm'
                        : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100 dark:bg-slate-800/60 dark:text-slate-200 dark:border-slate-700'
                    }`}
                    title={t.hint || t.label}
                  >
                    <Icon size={15} />
                    <span className="text-[10px] sm:text-[11px] font-black leading-tight">{t.label}</span>
                    {t.count !== undefined && (
                      <span
                        className={`absolute top-1 left-1 min-w-[17px] h-[17px] px-1 rounded-full text-[9px] font-black inline-flex items-center justify-center ${
                          isActive ? 'bg-white/20 text-white' : 'bg-blue-100 text-blue-700'
                        }`}
                      >
                        {t.count}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* ====== المحتوى الداخلي ====== */}
        <div ref={bodyRef} className="tg-cp__body flex-1 min-h-0 overflow-y-auto overscroll-contain bg-slate-50 dark:bg-[#0b1329] p-3 sm:p-5 pb-6 sm:pb-5 space-y-3 sm:space-y-4">
          {/* التبويب 1: التفاصيل المالية والنظرة العامة */}
          {tab === 'overview' && (
            <div className="space-y-4">
              {/* وصول سريع للأقسام المطلوبة */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <button
                  type="button"
                  onClick={() => setTab('months')}
                  className="qa-card qa-card--sales group"
                >
                  <div className="qa-card__head">
                    <span className="qa-card__icon">
                      <TrendingUp size={15} />
                    </span>
                    <ChevronRight size={14} className="qa-card__chev rotate-180" />
                  </div>
                  <div className="qa-card__title">التفاصيل المالية الشهرية</div>
                  <div className="qa-card__sub">مبيعات وتحصيلات حسب الشهر</div>
                </button>

                <button
                  type="button"
                  onClick={() => setTab('visits')}
                  className="qa-card qa-card--visits group"
                >
                  <div className="qa-card__head">
                    <span className="qa-card__icon">
                      <CalendarCheck size={15} />
                    </span>
                    <span className="qa-card__count">{visits.length}</span>
                  </div>
                  <div className="qa-card__title">سجل الزيارات</div>
                  <div className="qa-card__sub">كل الزيارات الميدانية للعميل</div>
                </button>

                <button
                  type="button"
                  onClick={() => setTab('photos')}
                  className="qa-card qa-card--photos group"
                >
                  <div className="qa-card__head">
                    <span className="qa-card__icon">
                      <ImageIcon size={15} />
                    </span>
                    <span className="qa-card__count">{photosCount}/{MAX_PHOTOS}</span>
                  </div>
                  <div className="qa-card__title">صور المحل</div>
                  <div className="qa-card__sub">توثيق وعرض صور المحل</div>
                </button>
              </div>

              {/* آخر بيع وآخر تحصيل */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div className="tg-card p-3 flex items-center gap-3">
                  <span className="w-10 h-10 rounded-xl bg-[var(--app-accent,#2563EB)]/10 text-[var(--app-accent,#2563EB)] flex items-center justify-center shrink-0">
                    <ShoppingCart size={17} />
                  </span>
                  <div className="min-w-0">
                    <div className="text-[10px] font-bold text-slate-500">آخر بيع</div>
                    {lastSale ? (
                      <>
                        <div className="text-xs font-black text-[var(--app-text)] dark:text-white truncate">{lastSale.invoiceNumber}</div>
                        <div className="text-[10px] tabular-nums text-slate-500">
                          {(lastSale.date || lastSale.createdAt || '').slice(0, 10)} · {fmt(Number(lastSale.estimatedGrandTotal || lastSale.totalAmount || 0))} ج.م
                        </div>
                      </>
                    ) : (
                      <div className="text-xs font-black text-slate-400">لا يوجد بيع مسجل</div>
                    )}
                  </div>
                </div>
                <div className="tg-card p-3 flex items-center gap-3">
                  <span className="w-10 h-10 rounded-xl bg-[var(--app-ok,#0D9488)]/10 text-[var(--app-ok,#0D9488)] flex items-center justify-center shrink-0">
                    <CreditCard size={17} />
                  </span>
                  <div className="min-w-0">
                    <div className="text-[10px] font-bold text-slate-500">آخر تحصيل</div>
                    {lastCollection ? (
                      <>
                        <div className="text-xs font-black text-[var(--app-text)] dark:text-white tabular-nums">
                          {fmt(Number(lastCollection.collectedAmount || 0))} ج.م
                        </div>
                        <div className="text-[10px] tabular-nums text-slate-500">
                          {(lastCollection.date || '').slice(0, 10)} · {lastCollection.repName || '—'}
                        </div>
                      </>
                    ) : (
                      <div className="text-xs font-black text-slate-400">لا يوجد تحصيل مسجل</div>
                    )}
                  </div>
                </div>
              </div>

              {/* التفاصيل المالية — الأرقام الأساسية (المديونية/المتأخرات/المبيعات/التحصيل)
                  بتظهر مرة واحدة في هيدر البطاقة، هنا بنعرض بس البيانات الإضافية
                  اللي مش متكررة: المرتجعات ونسبة التحصيل. */}
              <div
                data-tone={overdue > 0 ? 'risk' : balance > 0 ? 'warn' : 'ok'}
                className="tg-card sc-card p-4"
              >
                <div className="tg-cp__section-title text-[var(--app-text)] dark:text-white font-black mb-3">
                  <RotateCcw size={15} className="text-amber-600" />
                  المرتجعات ونسبة التحصيل
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  <div
                    className={`rounded-xl border p-3 ${
                      customerReturns.length || totalReturnsValue
                        ? 'border-amber-200 bg-amber-50'
                        : 'border-slate-200 bg-slate-50'
                    }`}
                  >
                    <div
                      className={`text-[11px] font-extrabold mb-0.5 flex items-center gap-1 ${
                        customerReturns.length || totalReturnsValue ? 'text-amber-900' : 'text-slate-700'
                      }`}
                    >
                      <RotateCcw size={12} /> المرتجعات ({customerReturns.length})
                    </div>
                    <div
                      className={`text-sm sm:text-base font-black tabular-nums ${
                        customerReturns.length || totalReturnsValue ? 'text-amber-800' : 'text-slate-900'
                      }`}
                    >
                      {totalReturnsValue > 0 ? `${fmt(totalReturnsValue)} ج.م` : `${customerReturns.length} إذن`}
                    </div>
                    {pendingReturnsCount > 0 && (
                      <div className="text-[10px] font-bold text-amber-900 mt-0.5">{pendingReturnsCount} قيد المتابعة</div>
                    )}
                  </div>
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                    <div className="text-[11px] font-extrabold text-slate-700 mb-0.5">نسبة التحصيل / الحد</div>
                    <div className="text-sm sm:text-base font-black text-slate-900 tabular-nums">
                      {totalSales > 0 ? `${Math.min(100, Math.round((totalColl / totalSales) * 100))}%` : '—'}
                      {limit > 0 ? ` · ${fmt(limit)}` : ''}
                    </div>
                  </div>
                </div>
              </div>

              {/* حد الائتمان ومؤشر الاستخدام */}
              {limit > 0 && (
                <div className="tg-card p-4 bg-white dark:bg-[#131e36] border border-slate-200 dark:border-slate-800">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-[11px] font-black text-[var(--app-text)] dark:text-white flex items-center gap-1.5">
                      <CreditCard size={14} className="text-blue-600" />
                      استخدام الحد الائتماني
                    </span>
                    <span className={`text-[11px] font-black ${exceeded ? 'text-rose-600' : 'text-emerald-600'}`}>
                      {usagePct}% {exceeded && '(تجاوز الحد)'}
                    </span>
                  </div>
                  <div className="tg-cp__meter">
                    <div
                      className="tg-cp__meter-fill"
                      style={{
                        width: `${usagePct}%`,
                        background: exceeded
                          ? 'linear-gradient(90deg,#fb7185,#e11d48)'
                          : 'linear-gradient(90deg,#34d399,#059669)',
                      }}
                    />
                  </div>
                  <div className="flex items-center justify-between mt-2 text-[10px] font-bold text-slate-500 dark:text-slate-400">
                    <span>المستخدم: {fmt(balance + overdue)} ج.م</span>
                    <span>المتاح: {fmt(Math.max(0, limit - (balance + overdue)))} ج.م</span>
                  </div>
                </div>
              )}

              {/* بطاقة الموقع الجغرافي وتثبيت GPS */}
              <div className="tg-card p-4 bg-gradient-to-br from-emerald-50/60 to-blue-50/60 dark:from-slate-800 dark:to-slate-800/90 border border-emerald-200 dark:border-slate-700">
                <div className="flex items-center justify-between mb-2.5">
                  <div className="tg-cp__section-title mb-0 text-[var(--app-text)] dark:text-white font-black">
                    <MapPin size={15} className="text-emerald-600 dark:text-emerald-400" />
                    تثبيت موقع العميل بالـ GPS (Google Maps)
                  </div>
                  {googleMapsUrl && (
                    <a
                      href={googleMapsUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-[11px] font-black text-blue-600 dark:text-blue-400 hover:text-blue-800 bg-white dark:bg-slate-700 border border-blue-200 dark:border-slate-600 px-2.5 py-1 rounded-lg shadow-2xs"
                    >
                      <Navigation size={12} />
                      فتح في خرائط Google
                      <ExternalLink size={10} />
                    </a>
                  )}
                </div>

                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="text-[11px] text-slate-600 dark:text-slate-300 font-bold leading-relaxed">
                    {currentLat && currentLng ? (
                      <div className="space-y-1">
                        <div className="flex items-center gap-2">
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-100 dark:bg-emerald-900/40 text-emerald-800 dark:text-emerald-300 text-[11px] font-mono font-bold" dir="ltr">
                            {Number(currentLat).toFixed(5)}, {Number(currentLng).toFixed(5)}
                          </span>
                          <span className="text-emerald-700 dark:text-emerald-400 font-black">موقع مثبت</span>
                        </div>
                        {customer.locationCapturedBy && (
                          <div className="text-[10px] text-slate-500 dark:text-slate-400">
                            تم التثبيت بواسطة: {customer.locationCapturedBy}
                            {customer.locationCapturedAt && ` • ${new Date(customer.locationCapturedAt).toLocaleDateString('ar-EG-u-nu-latn')}`}
                          </div>
                        )}
                      </div>
                    ) : (
                      <p className="text-amber-800 dark:text-amber-300 font-bold">
                        لم يتم تثبيت إحداثيات موقع هذا العميل حتى الآن.
                      </p>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={handleVisitWithGps}
                    disabled={gpsLoading}
                    className="flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700 text-white text-xs font-black shadow-md shadow-emerald-600/20 transition cursor-pointer active:scale-95 disabled:opacity-60 shrink-0"
                  >
                    {gpsLoading ? <RefreshCw size={14} className="animate-spin" /> : <MapPin size={14} />}
                    <span>{gpsLoading ? 'جاري تحديد GPS...' : '📍 أخذ لوكيشن وتثبيت GPS الآن'}</span>
                  </button>
                </div>
              </div>

              {/* بيانات المركز والمسؤولين */}
              <div className="tg-card p-4 bg-white dark:bg-[#131e36] border border-slate-200 dark:border-slate-800">
                <div className="tg-cp__section-title text-[var(--app-text)] dark:text-white font-black">
                  <Building2 size={15} className="text-blue-600" />
                  بيانات العميل والمسؤولين
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6">
                  <div className="tg-cp__row"><span className="tg-cp__row-label">المندوب المسؤول</span><span className="tg-cp__row-value truncate">{customer.salesRepName || customer.repName || 'غير محدد'}</span></div>
                  <div className="tg-cp__row"><span className="tg-cp__row-label">المشرف</span><span className="tg-cp__row-value truncate">{customer.supervisorName || customer.supervisor || 'غير محدد'}</span></div>
                  <div className="tg-cp__row"><span className="tg-cp__row-label">الفرع</span><span className="tg-cp__row-value">{customer.branchName || customer.branch || '—'}</span></div>
                  <div className="tg-cp__row"><span className="tg-cp__row-label">الفئة</span><span className="tg-cp__row-value">{customer.tier || 'عادي'}</span></div>
                  <div className="tg-cp__row"><span className="tg-cp__row-label">عدد الفواتير</span><span className="tg-cp__row-value">{customerInvoices.length} أمر بيع</span></div>
                  <div className="tg-cp__row"><span className="tg-cp__row-label">عدد الزيارات</span><span className="tg-cp__row-value">{visits.length} زيارة</span></div>
                  <div className="tg-cp__row"><span className="tg-cp__row-label">العنوان</span><span className="tg-cp__row-value truncate" title={customer.address || customer.region || ''}>{dedupeAddress(customer.address || customer.region || 'غير محدد')}</span></div>
                  <div className="tg-cp__row"><span className="tg-cp__row-label">المحافظة</span><span className="tg-cp__row-value truncate">{customer.governorate || 'غير محدد'}</span></div>
                </div>
              </div>

              {/* التنبيهات والرسائل */}
              {toast && (
                <div className={`tg-cp__toast ${toast.ok ? 'tg-cp__toast--ok' : 'tg-cp__toast--err'}`}>
                  {toast.ok ? <CheckCircle2 size={15} /> : <AlertTriangle size={15} />}
                  <span>{toast.text}</span>
                </div>
              )}
            </div>
          )}

          {/* التبويب: مبيعات الأصناف (الإجمالي + بالشهور + بالعائلة) */}
          {tab === 'item-sales' && (
            <ItemSalesProfilePanel
              title="مبيعات الأصناف لهذا العميل"
              customerAccount={customer?.code}
              customerName={customer?.name}
            />
          )}

          {/* التبويب 2: أوامر البيع والفواتير */}
          {tab === 'invoices' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <div className="tg-cp__section-title mb-0">
                  <FileText size={15} className="text-blue-600" />
                  أوامر البيع والفواتير السابقة ({customerInvoices.length})
                </div>
                {onNewOrder && (
                  <button
                    type="button"
                    onClick={() => { onClose(); onNewOrder(customer); }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-black transition cursor-pointer shadow-sm"
                  >
                    <Plus size={13} />
                    فاتورة جديدة
                  </button>
                )}
              </div>

              {customerInvoices.length === 0 ? (
                <div className="tg-card p-8 text-center">
                  <div className="mx-auto mb-3 w-12 h-12 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center">
                    <FileText size={22} />
                  </div>
                  <p className="text-xs font-black text-slate-500 mb-2">لا توجد فواتير أو أوامر بيع مسجلة لهذا العميل</p>
                  {onNewOrder && (
                    <button
                      type="button"
                      onClick={() => { onClose(); onNewOrder(customer); }}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-blue-600 text-white text-xs font-bold"
                    >
                      <Plus size={14} />
                      إنشاء أول فاتورة للعميل
                    </button>
                  )}
                </div>
              ) : (
                <div className="space-y-2.5">
                  {customerInvoices.map((inv) => {
                    const isApproved = inv.status === 'معتمدة ومصروفة من المخزن' || (inv.status as string) === 'معتمد';
                    const isPending = inv.status.includes('قيد') || inv.status.includes('معلقة') || inv.status.includes('انتظار');
                    const isPaid = inv.paymentMethod === 'نقدي (كاش)' || (inv as any).paymentStatus === 'مدفوع';

                    return (
                      <div
                        key={inv.id}
                        className="tg-card p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:border-blue-300 transition"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 mb-1 flex-wrap">
                            <span className="font-mono text-xs font-black text-blue-700 bg-blue-50 px-2 py-0.5 rounded-md border border-blue-200">
                              {inv.invoiceNumber}
                            </span>
                            <span className="text-[10px] font-bold text-slate-400">
                              {inv.date || new Date(inv.createdAt || '').toLocaleDateString('ar-EG-u-nu-latn')}
                            </span>
                            <span className={`inline-flex items-center gap-1 text-[10px] font-black px-2 py-0.5 rounded-full ${
                              isApproved ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' :
                              isPending ? 'bg-amber-50 text-amber-700 border border-amber-200' :
                              'bg-rose-50 text-rose-700 border border-rose-200'
                            }`}>
                              {isApproved ? <CheckCircle2 size={10} /> : isPending ? <Clock size={10} /> : <AlertTriangle size={10} />}
                              {inv.status}
                            </span>
                            <span className={`inline-flex items-center gap-1 text-[10px] font-black px-2 py-0.5 rounded-full ${
                              isPaid ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' :
                              'bg-rose-50 text-rose-700 border border-rose-200'
                            }`}>
                              <CreditCard size={10} />
                              {isPaid ? 'مدفوع' : 'غير مدفوع / آجل'}
                            </span>
                          </div>
                          <div className="text-[11px] font-bold text-slate-500">
                            {inv.items?.length || 0} صنف • {inv.totalCartons || 0} كرتونة • مندوب: {inv.repName || '—'}
                          </div>
                        </div>

                        <div className="flex items-center justify-between sm:justify-end gap-3 shrink-0 pt-2 sm:pt-0 border-t sm:border-t-0 border-slate-100">
                          <div className="text-right sm:text-left">
                            <div className="text-sm font-black text-[var(--app-text)] tabular-nums">
                              {fmt(inv.estimatedGrandTotal || inv.totalAmount || 0)} ج.م
                            </div>
                            <div className="text-[9px] font-bold text-slate-400">القيمة الإجمالية</div>
                          </div>

                          {onViewInvoice && (
                            <button
                              type="button"
                              onClick={() => { onClose(); onViewInvoice(inv); }}
                              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-blue-50 hover:text-blue-700 text-slate-700 text-xs font-bold transition cursor-pointer"
                            >
                              <Eye size={13} />
                              عرض
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* التبويب 3: التفاصيل المالية الشهرية */}
          {tab === 'months' && (
            <div className="space-y-4">
              <div className="tg-cp__section-title">
                <TrendingUp size={15} className="text-blue-600" />
                التفاصيل المالية الشهرية (مبيعات وتحصيل)
              </div>

              {monthly.length === 0 ? (
                <div className="tg-card p-8 text-center">
                  <div className="mx-auto mb-3 w-12 h-12 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center">
                    <TrendingUp size={22} />
                  </div>
                  <p className="text-xs font-black text-slate-500">لا توجد مبيعات مسجلة شهرياً لهذا العميل</p>
                </div>
              ) : (
                <>
                  <div className="tg-card overflow-hidden">
                    <div className="grid grid-cols-[72px_1fr_1fr] gap-2 px-3 py-2 bg-slate-50 border-b border-slate-200 text-[10px] font-black text-slate-500">
                      <span>الشهر</span>
                      <span>المبيعات</span>
                      <span>التحصيل</span>
                    </div>
                    <div className="divide-y divide-slate-100">
                      {monthly.map((r) => (
                        <div key={r.m} className="grid grid-cols-[72px_1fr_1fr] gap-2 px-3 py-2.5 items-center">
                          <div className="text-[11px] font-black text-slate-700">{r.label}</div>
                          <div className="min-w-0">
                            <div className="text-[11px] font-black text-blue-700 tabular-nums truncate" title={`${fmt(r.sales)} ج.م`}>{formatCompactCurrency(r.sales)}</div>
                            <div className="mt-1 h-1.5 rounded-full bg-slate-100 overflow-hidden">
                              <div className="h-full rounded-full bg-blue-500" style={{ width: `${Math.max(4, Math.round((r.sales / monthlyMax) * 100))}%` }} />
                            </div>
                          </div>
                          <div className="min-w-0">
                            <div className="text-[11px] font-black text-emerald-700 tabular-nums truncate" title={`${fmt(r.coll)} ج.م`}>{formatCompactCurrency(r.coll)}</div>
                            <div className="mt-1 h-1.5 rounded-full bg-slate-100 overflow-hidden">
                              <div className="h-full rounded-full bg-emerald-500" style={{ width: `${Math.max(4, Math.round((r.coll / monthlyMax) * 100))}%` }} />
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="tg-card p-4">
                    <div className="grid grid-cols-2 gap-3">
                      <div className="rounded-xl bg-blue-50 border border-blue-100 p-3">
                        <div className="text-[10px] font-black text-blue-700">إجمالي مبيعات السنة</div>
                        <div className="text-base font-black text-blue-800 tabular-nums">{fmt(totalSales)} ج.م</div>
                      </div>
                      <div className="rounded-xl bg-emerald-50 border border-emerald-100 p-3">
                        <div className="text-[10px] font-black text-emerald-700">إجمالي تحصيلات السنة</div>
                        <div className="text-base font-black text-emerald-800 tabular-nums">{fmt(totalColl)} ج.م</div>
                      </div>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          {/* التبويب 4: الزيارات الميدانية */}
          {tab === 'visits' && (
            <div className="space-y-3">
              <div className="tg-cp__section-title">
                <CalendarCheck size={15} className="text-emerald-600" />
                آخر الزيارات الميدانية ({Math.min(visits.length, 2)} من {visits.length})
              </div>

              {visits.length === 0 ? (
                <div className="tg-card p-8 text-center">
                  <div className="mx-auto mb-3 w-12 h-12 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center">
                    <CalendarCheck size={22} />
                  </div>
                  <p className="text-xs font-black text-slate-500">لا توجد زيارات مسجلة لهذا العميل</p>
                </div>
              ) : (
                <div className="space-y-2">
                  {(showAllVisits ? visits : visits.slice(0, 2)).map((v: any, idx: number) => (
                    <div key={v.id || idx} className="tg-card p-3 flex items-center justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 mb-0.5 flex-wrap">
                          <span className="text-[11px] font-black text-[var(--app-text)]">{v.date || '—'}</span>
                          <span className="text-[10px] font-bold text-slate-400">{v.time || ''}</span>
                          <span className="text-[10px] font-bold bg-slate-100 text-slate-700 px-2 py-0.5 rounded-full">
                            {v.type || 'زيارة'}
                          </span>
                        </div>
                        <div className="text-[11px] font-bold text-slate-500 truncate">
                          {v.repName || '—'} • {v.outcome || v.status || 'منفذة'}
                        </div>
                        {v.notes && (
                          <div className="text-[10px] text-slate-400 truncate mt-0.5">
                            {v.notes}
                          </div>
                        )}
                      </div>
                      {Number(v.collectedAmount || 0) > 0 && (
                        <div className="text-left shrink-0">
                          <div className="text-[11px] font-black text-emerald-700 tabular-nums">{fmt(v.collectedAmount)} ج.م</div>
                          <div className="text-[9px] font-bold text-slate-400">تحصيل</div>
                        </div>
                      )}
                    </div>
                  ))}
                  {visits.length > 2 && (
                    <button
                      type="button"
                      onClick={() => setShowAllVisits((v) => !v)}
                      className="cp-more-visits"
                    >
                      {showAllVisits ? 'عرض آخر زيارتين فقط' : `عرض كل الزيارات (${visits.length})`}
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {/* التبويب 5: تثبيت الموقع GPS + قفل الاعتماد */}
          {tab === 'gps' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="tg-cp__section-title mb-0">
                  <MapPin size={15} className="text-emerald-600" />
                  تثبيت واعتماد الموقع الجغرافي الأساسي
                </div>
                {currentLat && currentLng && (
                  <span
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-black border ${
                      isCustomerLocationLocked
                        ? 'bg-emerald-50 text-emerald-800 border-emerald-300'
                        : 'bg-amber-50 text-amber-800 border-amber-300'
                    }`}
                  >
                    {isCustomerLocationLocked ? <Lock size={12} /> : <Clock size={12} />}
                    {isCustomerLocationLocked ? 'موقع معتمد ومقفل' : 'بانتظار اعتماد المشرف'}
                  </span>
                )}
              </div>

              <div className="tg-card p-5 space-y-4 text-center">
                <div className={`w-16 h-16 mx-auto rounded-3xl border flex items-center justify-center shadow-inner ${
                  isCustomerLocationLocked
                    ? 'bg-emerald-50 text-emerald-600 border-emerald-200'
                    : 'bg-blue-50 text-blue-600 border-blue-200'
                }`}>
                  {isCustomerLocationLocked ? <Lock size={30} /> : <MapPin size={30} />}
                </div>

                <div>
                  <h3 className="text-sm font-black text-[var(--app-text)]">
                    {currentLat && currentLng
                      ? isCustomerLocationLocked
                        ? 'الموقع الأساسي للعميل معتمد ومقفل'
                        : 'تم تسجيل موقع العميل (غير مقفل بعد)'
                      : 'لم يتم تثبيت الموقع الأساسي للعميل بعد'}
                  </h3>
                  <p className="text-xs text-slate-600 mt-1 max-w-md mx-auto leading-relaxed">
                    {isCustomerLocationLocked
                      ? 'تعتمد جميع الزيارات والتحصيلات والمرتجعات على هذه الإحداثيات (نطاق 200 متر) ولا يمكن تغييرها إلا بواسطة المشرف أو الإدارة.'
                      : 'التقط إحداثيات المحل أثناء تواجدك أمامه مع صورة حية للواجهة بالكاميرا لتوثيق الموقع الأساسي.'}
                  </p>
                </div>

                {currentLat && currentLng && (
                  <div className="bg-slate-50 border border-slate-200 rounded-2xl p-3.5 flex flex-col sm:flex-row items-center justify-between gap-3 text-start">
                    <div className="space-y-0.5">
                      <div className="text-[10px] font-black text-slate-500">الإحداثيات المعتمدة</div>
                      <div className="font-mono text-xs font-black text-slate-900" dir="ltr">
                        {Number(currentLat).toFixed(6)}, {Number(currentLng).toFixed(6)}
                      </div>
                      {customer.locationCapturedBy && (
                        <div className="text-[11px] font-bold text-slate-600">
                          ثبّتها: {customer.locationCapturedBy}
                          {customer.locationAccuracy ? ` • دقة ±${customer.locationAccuracy}م` : ''}
                        </div>
                      )}
                      {isCustomerLocationLocked && customer.locationApprovedBy && (
                        <div className="text-[11px] font-black text-emerald-700">
                          اعتماد وقفل: {customer.locationApprovedBy}
                        </div>
                      )}
                    </div>
                    {googleMapsUrl && (
                      <a
                        href={googleMapsUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-black transition cursor-pointer shadow-sm shrink-0"
                      >
                        <Navigation size={14} />
                        فتح في خرائط Google
                        <ExternalLink size={12} />
                      </a>
                    )}
                  </div>
                )}

                {/* Live Storefront Camera Photo */}
                {(storeFrontPhotoUrl || !isCustomerLocationLocked || canEditLocationLock) && (
                  <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-3 text-right space-y-2">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <span className="text-xs font-black text-slate-800 flex items-center gap-1.5">
                        <Camera size={14} className="text-blue-600" />
                        صورة واجهة المحل الحية (مختومة بالوقت والموقع)
                      </span>
                      {(!isCustomerLocationLocked || canEditLocationLock) && (
                        <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-blue-200 text-blue-700 hover:bg-blue-50 text-[11px] font-black cursor-pointer transition">
                          {isCapturingStorePhoto ? <RefreshCw size={12} className="animate-spin" /> : <Camera size={12} />}
                          <span>{isCapturingStorePhoto ? 'جاري الختم والرفع...' : storeFrontPhotoUrl ? 'إعادة التصوير بالكاميرا' : 'التقاط صورة المحل'}</span>
                          <input
                            type="file"
                            accept="image/*"
                            capture="environment"
                            disabled={isCapturingStorePhoto}
                            onChange={handleCaptureStoreFrontPhoto}
                            className="hidden"
                          />
                        </label>
                      )}
                    </div>
                    {storeFrontPhotoUrl && (
                      <div
                        onClick={() => setLightbox(storeFrontPhotoUrl)}
                        className="relative h-36 rounded-xl overflow-hidden border border-slate-200 cursor-pointer group"
                      >
                        <img src={storeFrontPhotoUrl} alt="صورة واجهة المحل" className="w-full h-full object-cover" />
                        <span className="absolute bottom-1.5 right-1.5 px-2 py-0.5 rounded-md bg-black/70 text-white text-[10px] font-bold">
                          صورة موثقة بالكاميرا — اضغط للتكبير
                        </span>
                      </div>
                    )}
                  </div>
                )}

                {/* Supervisor Lock / Unlock Actions */}
                {currentLat && currentLng && canEditLocationLock && (
                  <div className="flex flex-wrap gap-2">
                    {!isCustomerLocationLocked ? (
                      <button
                        type="button"
                        onClick={() => handleToggleLocationLock(true)}
                        disabled={gpsLoading}
                        className="flex-1 py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black flex items-center justify-center gap-1.5 shadow-sm transition cursor-pointer disabled:opacity-60"
                      >
                        <Lock size={15} />
                        <span>اعتماد وقفل الموقع نهائياً (للمشرف/الإدارة)</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => handleToggleLocationLock(false)}
                        disabled={gpsLoading}
                        className="flex-1 py-2.5 px-4 rounded-xl bg-amber-50 hover:bg-amber-100 border border-amber-300 text-amber-900 text-xs font-black flex items-center justify-center gap-1.5 transition cursor-pointer disabled:opacity-60"
                      >
                        <Unlock size={15} />
                        <span>فتح قفل الموقع مؤقتاً للتعديل</span>
                      </button>
                    )}
                  </div>
                )}

                {/* Capture / Update Button (strictly locked for sales_rep once locked) */}
                {isCustomerLocationLocked && !canEditLocationLock ? (
                  <div className="rounded-2xl bg-amber-50 border border-amber-200 p-3 text-xs font-bold text-amber-900 flex items-center justify-center gap-2">
                    <Lock size={15} className="shrink-0 text-amber-700" />
                    <span>الموقع مقفل ومعتمد ولا يمكن تعديله من حساب المندوب — تواصل مع المشرف عند انتقال المحل.</span>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={handleVisitWithGps}
                    disabled={gpsLoading}
                    className="w-full py-3.5 rounded-2xl bg-gradient-to-r from-emerald-600 via-teal-600 to-emerald-700 hover:from-emerald-700 hover:to-teal-800 text-white text-sm font-black shadow-lg shadow-emerald-600/25 transition active:scale-[0.99] cursor-pointer flex items-center justify-center gap-2 disabled:opacity-60"
                  >
                    {gpsLoading ? <RefreshCw size={18} className="animate-spin" /> : <MapPin size={18} />}
                    <span>
                      {gpsLoading
                        ? 'جاري قراءة الأقمار الصناعية بدقة عالية...'
                        : currentLat && currentLng
                        ? '🔄 تحديث وتثبيت موقع العميل بالـ GPS الآن'
                        : '📍 تثبيت الموقع الأساسي للعميل بالـ GPS الآن'}
                    </span>
                  </button>
                )}
              </div>
            </div>
          )}

          {/* التبويب 6: صور المحل والتوثيق */}
          {tab === 'photos' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div className="tg-cp__section-title mb-0">
                  <span className="w-7 h-7 rounded-lg bg-blue-100 text-blue-700 flex items-center justify-center shrink-0">
                    <ImageIcon size={15} />
                  </span>
                  <span className="text-sm font-black text-[var(--app-text)]">صور المحل</span>
                  <span className="text-[10px] font-black bg-blue-600 text-white rounded-full px-2 py-0.5 tabular-nums">
                    {photosCount}/{MAX_PHOTOS}
                  </span>
                </div>
                {newFiles.length > 0 && (
                  <button
                    type="button"
                    onClick={handleUpload}
                    disabled={uploading}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-black transition cursor-pointer disabled:opacity-60 shadow-sm"
                  >
                    {uploading ? <RefreshCw size={13} className="animate-spin" /> : <Plus size={13} />}
                    {uploading ? 'جاري الرفع...' : `رفع ${newFiles.length}`}
                  </button>
                )}
              </div>

              <div className="tg-cp__gallery">
                {photos.map((url, idx) => (
                  <div key={`saved-${idx}`} className="tg-cp__photo group" onClick={() => setLightbox(url)}>
                    <img src={url} alt={`صورة ${idx + 1}`} loading="lazy" />
                    <button
                      type="button"
                      onClick={(e) => { e.stopPropagation(); removeSavedPhoto(url); }}
                      className="tg-cp__photo-del"
                      title="حذف"
                    >
                      <Trash2 size={12} />
                    </button>
                    <span className="tg-cp__photo-tag">{idx === 0 ? 'الغلاف' : `صورة ${idx + 1}`}</span>
                    <span className="absolute top-1.5 right-1.5 w-6 h-6 rounded-full bg-black/50 text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition">
                      <Maximize2 size={11} />
                    </span>
                  </div>
                ))}

                {previews.map((src, idx) => (
                  <div key={`new-${idx}`} className="tg-cp__photo" style={{ borderColor: '#60a5fa', borderWidth: 2 }}>
                    <img src={src} alt={`معاينة ${idx + 1}`} />
                    <button
                      type="button"
                      onClick={(e) => { e.stopPropagation(); removeNewFile(idx); }}
                      className="tg-cp__photo-del"
                      style={{ opacity: 1 }}
                      title="إزالة"
                    >
                      <X size={12} />
                    </button>
                    <span className="tg-cp__photo-tag" style={{ background: '#0891b2' }}>جديد</span>
                  </div>
                ))}

                {photosCount < MAX_PHOTOS && (
                  <button
                    type="button"
                    onClick={() => document.getElementById('cust-photo-input-2')?.click()}
                    className="tg-cp__photo-add"
                  >
                    <Camera size={22} />
                    <span>إضافة صورة</span>
                  </button>
                )}
              </div>

              <input id="cust-photo-input-2" type="file" accept="image/*" multiple onChange={handleFiles} className="hidden" />

              {photosCount === 0 && (
                <p className="text-xs font-bold text-slate-700 text-center bg-white border border-dashed border-slate-300 rounded-2xl py-5">
                  لا توجد صور لهذا العميل — اضغط "إضافة صورة" لرفع صور المحل (حد {MAX_PHOTOS} صور)
                </p>
              )}

              <p className="text-[11px] font-bold text-slate-500 text-center leading-5">
                الصور تُضغط تلقائياً قبل الرفع لتقليل استهلاك البيانات على Cloudinary.
              </p>
            </div>
          )}
        </div>

        {/* ====== الأزرار السفلية الثابتة ====== */}
        <div className="tg-cp__foot">
          <button
            type="button"
            onClick={handleVisitWithGps}
            disabled={gpsLoading}
            className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black transition cursor-pointer shadow-sm active:scale-95 disabled:opacity-60"
            title="تسجيل زيارة وتثبيت GPS"
          >
            {gpsLoading ? <RefreshCw size={15} className="animate-spin" /> : <MapPin size={15} />}
            <span className="hidden sm:inline">تثبيت GPS</span>
          </button>

          {onNewOrder && (
            <button
              type="button"
              onClick={() => { onClose(); onNewOrder(customer); }}
              className="tg-cp__action tg-cp__action--primary flex-1"
            >
              <ShoppingCart size={15} />
              فاتورة جديدة للعميل
            </button>
          )}
        </div>
      </div>

      {/* ====== عارض الصور Lightbox ====== */}
      {lightbox && (
        <div className="tg-cp__lightbox" onClick={() => setLightbox(null)}>
          <button type="button" className="tg-cp__lightbox-close" onClick={() => setLightbox(null)} aria-label="إغلاق">
            <X size={20} />
          </button>
          <img src={lightbox} alt="صورة العميل" />
        </div>
      )}
    </div>
  );
};

export default CustomerProfileDrawer;
