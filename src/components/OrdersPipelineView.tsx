import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BadgeCheck,
  Ban,
  CheckCircle2,
  ClipboardCheck,
  Clock3,
  Copy,
  ArrowLeftRight,
  CreditCard,
  Eye,
  Check,
  User,
  Store,
  CalendarDays,
  FileSpreadsheet,
  FileText,
  Package,
  RefreshCw,
  Search,
  ShieldCheck,
  Truck,
  Trash2,
  XCircle,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { formatArabicDate, formatCurrency } from '../services/invoiceService';
import { buildShortageReport, downloadShortageReport } from '../services/shortageReportService';
import { fetchInvoiceRowById } from '../services/supabaseService';
import { fetchInvoiceDispatchStatus } from '../services/d365PushQueueService';
import { lookupBarcodesForCodes, type DebugBarcodeRow } from '../services/barcodeLookupService';
import { lifecycleOfInvoice } from '../services/microsoftSyncService';
import {
  ORDER_LIFECYCLE,
  canChangeInvoiceCustomer,
  canEditOrder,
  canForceDeleteDispatchedInvoiceTest,
  canPermanentlyDeleteInvoice,
  type EditCheck,
  type OrderLifecycleState,
} from '../services/orderLifecycle';
import {
  approvalStageLabel,
  dynamicsStatusMeta,
  hasManagementStage,
  hasSupervisorStage,
} from '../services/orderIntegrationPersistence';
import { describeD365OrderStatus } from '../services/d365OrderStatus';
import { CustomerSearchSelect } from './CustomerSearchSelect';
import { buildPreliminaryOrderCopy, buildFinalOrderCopy } from '../services/preliminaryOrderCopy';
import { downloadOrderCopyPDF } from '../services/pdfService';
import { downloadSimpleInvoiceExcel } from '../services/excelService';
import type { Invoice, OrderStatus } from '../types';
import '../styles/orders-card.css';
import '../styles/orders-osama.css';
import '../styles/sector-seg.css';

type StageKey = 'supervisor' | 'admin' | 'prep' | 'delivery' | 'closed' | 'cancelled';

/**
 * خانة بحث الأوامر — معزولة بـ debounce (أداء موبايل):
 * الكتابة فورية محليًا، والفلترة بتنزل للصفحة بعد توقّف الكتابة بـ 250ms،
 * بدل ما كل حرف يعيد رسم 20 كارت أمر كاملين (شريط مراحل + أزرار إجراءات).
 */
const OrdersSearchInput: React.FC<{ onSearch: (v: string) => void }> = ({ onSearch }) => {
  const [local, setLocal] = useState('');
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current); }, []);
  return (
    <input
      value={local}
      onChange={(e) => {
        const v = e.target.value;
        setLocal(v);
        if (timerRef.current) clearTimeout(timerRef.current);
        timerRef.current = setTimeout(() => onSearch(v), 250);
      }}
      placeholder="بحث في الأوامر"
      aria-label="بحث برقم الأمر أو اسم العميل أو المندوب"
      className="tg-input tg-input--search"
    />
  );
};

/**
 * لون هادئ لكل مرحلة من سير الطلب — توكنز الثيم، فالكارت بيبقى فاتح في
 * النهاري وغامق في الليلي مع نص مقروء في الحالتين (بدل الكحلي الثابت).
 */
const STAGE_TONE: Record<StageKey, string> = {
  supervisor: 'tg-stage-card--warn',
  admin: 'tg-stage-card--primary',
  prep: 'tg-stage-card--violet',
  delivery: 'tg-stage-card--secondary',
  closed: 'tg-stage-card--ok',
  cancelled: 'tg-stage-card--risk',
};

const STAGES: { key: StageKey; title: string; desc: string }[] = [
  { key: 'supervisor', title: 'اعتماد المشرف/الفرع', desc: 'المشرف أو مدير الفرع يراجع ويحيل للإدارة' },
  { key: 'admin', title: 'اعتماد الإدارة', desc: 'اعتماد نهائي وإحالة لنظام Dynamics' },
  { key: 'prep', title: 'تجهيز الطلبية', desc: 'تحضير الأصناف ومعالجة التوريد' },
  { key: 'delivery', title: 'توصيل', desc: 'الطلب في الطريق للتسليم' },
  { key: 'closed', title: 'استلام وإغلاق', desc: 'تم التسليم وإقفال الطلب' },
  { key: 'cancelled', title: 'إلغاء الطلب', desc: 'طلبات منتهية بالإلغاء' },
];

function getStage(inv: Invoice): StageKey {
  const s = inv.status as string;
  if (['مرفوضة / ملغاة', 'ملغاة'].includes(s)) return 'cancelled';
  if (['تم التسليم', 'إغلاق الطلبية'].includes(s)) return 'closed';
  if (['قيد التوصيل'].includes(s)) return 'delivery';
  if (['جاري التجهيز', 'جاري تحضير المنتجات', 'تم وصول المنتجات', 'معتمدة', 'معتمدة ومصروفة من المخزن'].includes(s)) return 'prep';
  if (['في انتظار اعتماد الإدارة'].includes(s)) return 'admin';
  // المرحلة الأولى بيقوم بيها المشرف أو مدير الفرع — الحالتين نفس المرحلة.
  if (['قيد مراجعة المشرف', 'معلقة بانتظار اعتماد الفرع', 'قيد المراجعة', 'مسودة'].includes(s)) return 'supervisor';
  // fallback
  if (['مرتجع', 'مرتجع جزئي'].includes(s)) return 'closed';
  return 'supervisor';
}

const canActApprove = (role?: string) => ['supervisor', 'branch_manager', 'admin', 'developer'].includes(role || '');

/* ── شارات الحالة (دورة الحياة / الاعتماد / Dynamics) ──────────────────────
 * أربع درجات لونية واحدة لكل الشارات — القواعد جاهزة من خدمات الدورة،
 * فمفيش نصوص حالة مكررة ولا لون لكل شاشة على حدة. */
type ChipTone = 'ok' | 'warn' | 'risk' | 'muted';

const CHIP_CLS: Record<ChipTone, string> = {
  ok: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-300 dark:border-emerald-400/30',
  warn: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-500/10 dark:text-amber-200 dark:border-amber-400/40',
  risk: 'bg-red-50 text-red-700 border-red-200 dark:bg-red-500/10 dark:text-red-300 dark:border-red-400/30',
  muted: 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-500/10 dark:text-slate-300 dark:border-slate-400/30',
};

/** لون الحالة الفعلية لدورة الحياة — من ORDER_LIFECYCLE (مش نص مكتوب يدويًا). */
/** InvoiceItem → MinimalItem لبناء نسخة العميل. */
function orderItemToCopyInput(it: Invoice['items'][number]) {
  return {
    productCode: it.productCode,
    productName: it.productName,
    color: it.color,
    size: (it as any).size || it.product?.size,
    saleUnit: it.saleUnit,
    cartonCount: it.cartonCount,
    pieceCount: it.pieceCount,
    totalUnits: it.totalUnits,
    totalPieces: it.totalPieces,
    quantityDescription: it.quantityDescription,
    unitPrice: it.unitPrice,
    appliedPrice: it.appliedPrice,
    pricePerCarton: it.pricePerCarton,
    pricePerPiece: it.pricePerPiece,
    totalBeforeTax: it.totalBeforeTax,
    discountAmount: it.discountAmount,
    taxAmount: it.taxAmount,
    netTotal: it.netTotal,
    totalPrice: it.totalPrice,
    barcode: it.barcode,
    product: it.product ? { code: it.product.code, barcode: it.product.barcode, saleUnit: it.product.saleUnit, name: it.product.name } : undefined,
  };
}

function lifecycleTone(state: OrderLifecycleState): ChipTone {
  switch (state) {
    case 'Rejected':
    case 'Cancelled':
    case 'SyncFailed':
      return 'risk';
    case 'Submitted':
    case 'PendingSupervisorApproval':
    case 'PendingManagementApproval':
    case 'CheckingInventory':
    case 'WaitingForStock':
    case 'PartiallyAvailable':
    case 'InvoicePending':
      return 'warn';
    case 'ManagementApproved':
    case 'StockReserved':
    case 'D365OrderCreated':
    case 'Invoiced':
    case 'Completed':
      return 'ok';
    default:
      return 'muted';
  }
}
const canAdminFinal = (role?: string) => ['admin', 'developer', 'technical_support'].includes(role || '');
const canOperate = (role?: string) => ['supervisor', 'branch_manager', 'admin', 'developer', 'warehouse_keeper'].includes(role || '');

/**
 * حالة رفع الأمر إلى Dynamics من بيانات الطلبية نفسها (مفيش مصدر تاني):
 *   uploaded → رقم أمر بيع موجود أو الإرسال مؤكد (ممنوع إعادة إرسال).
 *   sending  → الطلبية في طابور السيرفر.
 *   failed   → فشل أو انقطع (...needs_review) ويحتاج مراجعة/إعادة.
 *   pending  → لم يُرسل بعد.
 */
type DispatchPhase = 'uploaded' | 'sending' | 'unverified' | 'review' | 'failed' | 'pending' | 'not_found';
function dispatchPhase(inv: Invoice): DispatchPhase {
  const st = String(inv.dynamicsStatus || '').toLowerCase();
  if (inv.dynamicsOrderNo || st === 'sent') return 'uploaded';
  if (st === 'sending' || st === 'pending_confirmation') return 'sending';
  // الرفع حصل لكن إنشاء أمر البيع غير مؤكَّد — ممنوع نعامله كأنه «لم يُرسل».
  if (st === 'unverified') return 'unverified';
  // الإرسال انقطع بعد احتمال إنشاء الأوردر: مراجعة يدوية، مفيش إعادة إرسال تلقائية.
  if (st === 'needs_review') return 'review';
  if (st === 'not_found') return 'not_found';
  if (st === 'failed') return 'failed';
  return 'pending';
}

export const OrdersPipelineView: React.FC<{
  onViewInvoice?: (inv: Invoice) => void;
  onEditInvoice?: (inv: Invoice) => void;
  onOpenNewOrder?: () => void;
}> = ({ onViewInvoice, onEditInvoice, onOpenNewOrder }) => {
  const {
    invoices,
    getVisibleInvoices,
    currentUser,
    approveOrder,
    updateOrderStatus,
    rejectOrder,
    dispatchOrderToMicrosoft,
    lookupDynamicsOrder,
    confirmResendDynamicsOrder,
    reassignInvoiceCustomer,
    duplicateInvoiceToCustomer,
    permanentlyDeleteInvoice,
    forceDeleteDispatchedInvoice,
    getVisibleCustomers,
    refreshInvoicesNow,
    isOffline,
    offlineQueueCount,
    products,
    activeSectorFilter,
    setActiveSectorFilter,
    canManageSectorGate,
  } = useApp() as any;

  const [search, setSearch] = useState('');
  // الفلترة والترتيب بيتموا على القيمة المؤجلة عشان الكتابة في البحث تفضل سريعة
  // مع آلاف الأوامر — النتيجة بتظهر بعد لحظة قصيرة.
  const deferredSearch = useDeferredValue(search);
  // فتح طلبية من صفحة متابعة Dynamics: البحث مسبق التعبئة برقم الطلبية.
  useEffect(() => {
    try {
      const prefill = localStorage.getItem('orders_search_prefill');
      if (prefill) {
        localStorage.removeItem('orders_search_prefill');
        setSearch(prefill);
      }
    } catch { /* ignore */ }
  }, []);
  const [activeStage, setActiveStage] = useState<StageKey | 'all'>('all');
  const [toast, setToast] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [cancelFor, setCancelFor] = useState<string | null>(null);
  const [cancelReason, setCancelReason] = useState('إلغاء الطلب');
  const [deliverWarnFor, setDeliverWarnFor] = useState<string | null>(null);
  const [custTransferFor, setCustTransferFor] = useState<{ invoiceId: string; mode: 'reassign' | 'duplicate' } | null>(null);
  const [permDeleteFor, setPermDeleteFor] = useState<string | null>(null);
  const [forceDeleteFor, setForceDeleteFor] = useState<string | null>(null);
  const [hydratedItemsById, setHydratedItemsById] = useState<Record<string, any[]>>({});
  // تشخيص المطور وقت الفشل: باركودات الأصناف من الأساس المعتمد (RPC محمي بالدور).
  const [devBarcodeFor, setDevBarcodeFor] = useState<string | null>(null);
  const [devBarcodes, setDevBarcodes] = useState<Record<string, DebugBarcodeRow[]>>({});
  const [devBarcodeLoading, setDevBarcodeLoading] = useState(false);

  const base: Invoice[] = useMemo(() => {
    // includeArchived=true لما يبعت المستخدم بحث (باش يرجع الفواتير المؤرشفة
    // اللي من غيرها ما يشوفهاش — تختفي المنفّذة من القائمة النشطة).
    const list = typeof getVisibleInvoices === 'function' ? getVisibleInvoices(!!deferredSearch.trim()) : (invoices || []);
    return Array.isArray(list) ? list : [];
  }, [getVisibleInvoices, invoices, deferredSearch]);

  const filtered = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    return base
      .filter((inv) => {
        const st = getStage(inv);
        if (activeStage !== 'all' && st !== activeStage) return false;
        if (!q) return true;
        const hay = `${inv.invoiceNumber || ''} ${inv.customerName || ''} ${inv.repName || ''} ${inv.branchName || ''} ${(inv as any).customerCode || ''}`.toLowerCase();
        return hay.includes(q);
      })
      .sort((a, b) => String(b.date || b.createdAt || '').localeCompare(String(a.date || a.createdAt || '')));
  }, [base, deferredSearch, activeStage]);

  const counts = useMemo(() => {
    const c: Record<StageKey, number> = { supervisor: 0, admin: 0, prep: 0, delivery: 0, closed: 0, cancelled: 0 };
    base.forEach((inv) => { c[getStage(inv)]++; });
    return c;
  }, [base]);

  const openValue = useMemo(() => base.filter(i => !['closed','cancelled'].includes(getStage(i))).reduce((s,i)=>s + Number(i.estimatedGrandTotal || i.totalAmount || 0), 0), [base]);

  // أداء: القائمة بترندر أول 20 أمر بس، والباقي بزر «عرض المزيد».
  // كل كارت في القائمة بيشتمل على شريط المراحل + أزرار الإجراءات،
  // فعرض مئات الأوامر مرة واحدة كان بيثقل الصفحة بوضوح.
  const PAGE_SIZE = 20;
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [deferredSearch, activeStage]);
  const visibleList = useMemo(() => filtered.slice(0, visibleCount), [filtered, visibleCount]);
  const hiddenCount = Math.max(0, filtered.length - visibleCount);

  const ensureInvoiceItems = async (inv: Invoice): Promise<Invoice> => {
    const existing = Array.isArray((inv as any).items) && (inv as any).items.length > 0 ? (inv as any).items : hydratedItemsById[inv.id];
    if (Array.isArray(existing) && existing.length > 0) return { ...inv, items: existing } as any;
    try {
      const row: any = await fetchInvoiceRowById(inv.id);
      if (!row) return inv;
      const items = Array.isArray(row.items)
        ? row.items
        : typeof row.items === 'string'
          ? (() => { try { return JSON.parse(row.items); } catch { return []; } })()
          : [];
      const arr = Array.isArray(items) ? items : [];
      setHydratedItemsById((prev) => ({ ...prev, [inv.id]: arr }));
      return { ...inv, items: arr } as any;
    } catch {
      return inv;
    }
  };


  const openView = async (inv: Invoice) => {
    if (!onViewInvoice) return;
    const full = await ensureInvoiceItems(inv);
    onViewInvoice(full);
  };
  const openEdit = async (inv: Invoice) => {
    if (!onEditInvoice) return;
    const full = await ensureInvoiceItems(inv);
    onEditInvoice(full);
  };

  const say = (msg: string) => { setToast(msg); setTimeout(()=>setToast(null), 4000); };

  /**
   * تجميع نواقص أكتوبر من الأوامر المعروضة وتصديرها كملف إكسل:
   * ورقة ملخصة (المطلوب فعلياً لكل صنف مقابل رصيد المخزن الرئيسي) + تفاصيل + حسب المندوب.
   */
  const handleShortageExport = async () => {
    setBusy('shortage-report');
    try {
      const report = buildShortageReport(base, Array.isArray(products) ? products : [], {});
      if (!report.summary || report.summary.length === 0) {
        say('لا توجد نواقص مفتوحة مطلوبة من مخزن أكتوبر حالياً');
        return;
      }
      await downloadShortageReport(report, 'نواقص أكتوبر');
      say(`تم تصدير ${report.summary.length.toLocaleString('ar-EG-u-nu-latn')} صنف ناقص إلى إكسل`);
    } catch {
      say('تعذر تصدير تقرير نواقص أكتوبر');
    } finally {
      setBusy(null);
    }
  };

  const run = async (id: string, fn: () => any) => {
    setBusy(id);
    try { return await fn(); } finally { setBusy(null); }
  };

  const doApprove = (inv: Invoice) => run(inv.id, async () => {
    const res = await approveOrder?.(inv.id);
    say(res?.message || (res?.success ? 'تم الاعتماد' : 'تعذر الاعتماد'));
  });

  // خطوة الرفع الفعلية: تبعت الأمر المعتمد إلى Dynamics (السيرفر بيرفض أي دور غير admin/developer
  // أو أي طلبية من غير اعتماد إدارة مسجّل).
  const doSendToDynamics = (inv: Invoice) => run(inv.id, async () => {
    const res = await dispatchOrderToMicrosoft?.(inv.id);
    say(res?.message || (res?.success ? 'تم إرسال الطلبية إلى النظام' : 'تعذر إرسال الطلبية'));
  });

  // مراجعة Dynamics بعد انقطاع الإرسال: فحص وجود الأمر بالمرجع، أو تأكيد إعادة الإرسال.
  const doLookupDynamics = (inv: Invoice) => run(inv.id, async () => {
    const res = await lookupDynamicsOrder?.(inv.id);
    say(res?.message || 'تم الفحص');
  });

  const doConfirmResend = (inv: Invoice) => run(inv.id, async () => {
    const res = await confirmResendDynamicsOrder?.(inv.id);
    say(res?.message || (res?.success ? 'تمت إعادة الإرسال' : 'تعذر إعادة الإرسال'));
  });

  // تشخيص المطور وقت الفشل: جلب الباركودات المعتمدة لأكواد أصناف الطلبية
  // من الأساس السري (RPC بيرفض أي دور غير developer) لمقارنة الكود/الوحدة/الباركود.
  const loadDevBarcodes = (inv: Invoice) => run(inv.id, async () => {
    setDevBarcodeLoading(true);
    try {
      const full = await ensureInvoiceItems(inv);
      const lines: any[] = Array.isArray((full as any).items) ? (full as any).items : [];
      const codes = lines.flatMap((it) => [String(it.productCode || ''), String(it.unifiedCode || '')]);
      const rows = await lookupBarcodesForCodes(codes);
      if (rows === null) {
        say('دالة تشخيص الباركودات غير منفّذة بعد — شغّل supabase/add_d365_dev_barcodes.sql');
        return;
      }
      setDevBarcodes((prev) => ({ ...prev, [inv.id]: rows }));
      setDevBarcodeFor((cur) => (cur === inv.id ? null : inv.id));
    } finally {
      setDevBarcodeLoading(false);
    }
  });

  const doReject = (inv: Invoice, reason: string) => run(inv.id, async () => {
    if (typeof rejectOrder === 'function') {
      const res = await rejectOrder(inv.id, reason || 'مرفوض');
      say(res?.message || (res?.success ? 'تم الرفض/الإلغاء' : 'تعذر التنفيذ'));
    } else {
      const res = await updateOrderStatus?.(inv.id, 'مرفوضة / ملغاة' as OrderStatus, reason || 'مرفوض');
      say(res?.message || (res?.success ? 'تم الإلغاء' : 'تعذر التنفيذ'));
    }
  });

  const doStatus = (inv: Invoice, status: OrderStatus, okMsg: string) => run(inv.id, async () => {
    const res = await updateOrderStatus?.(inv.id, status);
    say(res?.message || (res?.success ? okMsg : 'تعذر تحديث الحالة'));
  });

  const role = currentUser?.role as string | undefined;
  // إنشاء الطلبات مسموح للمندوب ومدير الفرع والمشرف (والإدارة صاحبة الصلاحية الكاملة).
  // أمين المخزن دوره الصرف والتجهيز فقط — ما يشوفش زرار «أمر جديد».
  const canCreateOrder = ['sales_rep', 'branch_manager', 'supervisor', 'admin', 'developer'].includes(role || '');
  const openCount = base.length - counts.closed - counts.cancelled;
  // «بانتظار اعتمادي» بحسب الدور — المشرف/مدير الفرع/الإدارة لكل واحد مرحلته.
  const myPendingCount =
    role === 'admin' || role === 'developer' ? counts.admin
    : counts.supervisor; // المشرف ومدير الفرع يتقاسموا المرحلة الأولى

  const hasPendingShortage = (inv: Invoice) => Boolean((inv.hasOctoberShortages || inv.hasShortageSplit) && !inv.octoberSupplyDispatched);
  // 1B: الإلغاء مسموح حتى ما قبل الاستلام والإغلاق (يُمنع فقط بعد إغلاق الطلبية نهائيًا)
  const canCancelInv = (inv: Invoice) => {
    const st = getStage(inv);
    if (st === 'cancelled') return false;
    if ((inv.status as string) === 'إغلاق الطلبية') return false;
    return true;
  };

  const stageBadge = (inv: Invoice) => {
    const st = getStage(inv);
    return <span className="ord-badge">{STAGES.find(x=>x.key===st)?.title}</span>;
  };

  const alerts = (inv: Invoice) => {
    const tags: React.ReactNode[] = [];
    if (inv.creditLimitExceeded || inv.creditOverrideStatus === 'pending' || inv.creditOverrideRequested) {
      tags.push(<span key="cr" className="text-[10px] font-extrabold px-2 py-0.5 rounded-md bg-red-50 text-red-700 border border-red-200">تجاوز/استثناء ائتماني</span>);
    }
    if ((inv.hasOctoberShortages || inv.hasShortageSplit) && !(inv.octoberSupplyDispatched)) {
      tags.push(<span key="sh" className="text-[10px] font-extrabold px-2 py-0.5 rounded-md bg-amber-50 text-amber-800 border border-amber-200">نواقص/توريد أكتوبر (معلّق)</span>);
    }
    if ((inv as any).syncStatus === 'pending_sync' || (inv as any).syncStatus === 'local_only') {
      tags.push(<span key="sy" className="text-[10px] font-extrabold px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 border border-slate-200">محفوظ محليًا</span>);
    }
    return tags;
  };

  /* ── بوابة التعديل الموحّد ──────────────────────────────────────────────
   * نفس قواعد `services/orderLifecycle.canEditOrder` — مش قرار الواجهة:
   *   • قبل الاعتماد النهائي: المالك (المندوب) والمشرف/الإدارة.
   *   • بعد الاعتماد النهائي: الإدارة بإذن صريح (مشتق من الدور هنا).
   *   • أمر منفَّذ في Dynamics: المطور فقط + إعادة مزامنة.
   *   • فاتورة صادرة/مستلمة: لا تعديل إطلاقًا (أمر تعديل من النظام المالي). */
  const editGate = (inv: Invoice): EditCheck => {
    const lc = lifecycleOfInvoice(inv);
    const isOwner =
      role === 'sales_rep' &&
      ((inv as any).repId === currentUser?.id ||
        (!(inv as any).repId && (inv.repName || '').trim() === (currentUser?.name || '').trim()));
    return canEditOrder(lc, role, {
      isOwner,
      canEditFinalApproved: role === 'admin' || role === 'developer',
      canEditExecutedOrders: role === 'developer',
    });
  };

  /** زر التعديل: مقفول بوضوح والضغط عليه يعرض سبب الرفض بالعربي (مش زر معطّل صامت). */
  const editButton = (inv: Invoice) => {
    if (!onEditInvoice) return null;
    const gate = editGate(inv);
    if (gate.allowed) {
      return (
        <button type="button" disabled={busy === inv.id} onClick={() => { void openEdit(inv); }} className="ord-btn ord-btn--ghost">
          <ClipboardCheck size={13} />تعديل
        </button>
      );
    }
    return (
      <button
        type="button"
        onClick={() => say(gate.reason)}
        title={gate.reason}
        aria-disabled="true"
        className="ord-btn ord-btn--ghost opacity-60 cursor-not-allowed"
      >
        <ClipboardCheck size={13} />تعديل
      </button>
    );
  };

  /** نسخة مبدئية للعميل (PDF غير-فاتورة، أسعار متزامنة، قبل اعتماد الإدارة).
   *  البنود بتتحمّل من السيرفر الأول (الكارت الخفيف في القائمة من غير بنود) —
   *  من غير التحميل كانت الطباعة بتطلع فاضية. */
  const printPreliminaryCopy = async (inv: Invoice) => {
    try {
      const full = await ensureInvoiceItems(inv);
      const items = (full.items || []) as any[];
      if (items.length === 0) {
        say('بنود هذا الطلب غير محمّلة من النظام — تحقق من الاتصال ثم حاول مرة أخرى (لن تُطبع نسخة فاضية).');
        return;
      }
      const copy = buildPreliminaryOrderCopy({
        customerName: full.customerName || '',
        customerCode: (full as any).customerCode,
        orderNumber: full.invoiceNumber || '',
        items: items.map(orderItemToCopyInput),
        awaitingAdminApproval: true,
      });
      await downloadOrderCopyPDF(copy);
    } catch (e) { say(`تعذّر توليد PDF المبدئي: ${(e as Error)?.message || e}`); }
  };

  /** النسخة النهائية المعتمدة بعد مراجعة Dynamics (ليست فاتورة رسمية). */
  const printFinalCopy = async (inv: Invoice) => {
    try {
      const full = await ensureInvoiceItems(inv);
      const fullItems = (full.items || []) as any[];
      if (fullItems.length === 0) {
        say('بنود هذا الطلب غير محمّلة من النظام — تحقق من الاتصال ثم حاول مرة أخرى (لن تُطبع نسخة فاضية).');
        return;
      }
      const preliminary = buildPreliminaryOrderCopy({
        customerName: full.customerName || '', orderNumber: full.invoiceNumber || '',
        items: fullItems.map(orderItemToCopyInput), awaitingAdminApproval: false,
      });
      // البنود الحقيقية المسجلة في Dynamics من رد الفلو (المحفوظ في طابور السيرفر)
      // — لو موجودة بنستخدمها للمراجعة صنف صنف، وإلا بنود التطبيق كاحتياط.
      let serverLines: any[] = [];
      let serverTotal: number | undefined;
      let serverSalesOrder: string | undefined;
      try {
        const st = await fetchInvoiceDispatchStatus(full.id);
        if (Array.isArray(st?.lines)) serverLines = st.lines;
        if (st?.order_total !== null && st?.order_total !== undefined) serverTotal = Number(st.order_total);
        if (st?.sales_order) serverSalesOrder = String(st.sales_order);
      } catch {
        // احتياط: بنود التطبيق
      }
      const lines = serverLines.length > 0
        ? serverLines.map((l: any) => ({
            itemNumber: String(l.item_number ?? l.itemNumber ?? ''),
            quantity: Number(l.ordered_sales_quantity ?? l.quantity ?? 0),
            salesUnit: String(l.unit ?? ''),
            salesPrice: Number(l.unit_price ?? l.salesPrice ?? 0),
            lineAmount: Number(l.line_amount ?? l.amount ?? 0),
            lineDescription: String(l.description ?? ''),
            salesOrderLineStatus: String(l.status ?? l.sales_order_line_status ?? '').trim() || undefined,
            color: String(l.color ?? '').trim() || undefined,
            size: String(l.size ?? '').trim() || undefined,
            currencyCode: 'EGP',
          }))
        : fullItems.map((it) => ({
            itemNumber: it.productCode, quantity: it.totalUnits ?? it.totalPieces ?? (it.cartonCount + (it.pieceCount || 0)),
            salesUnit: it.saleUnit, salesPrice: it.unitPrice ?? it.appliedPrice ?? it.pricePerCarton ?? it.pricePerPiece ?? 0,
            lineAmount: it.netTotal ?? it.totalPrice ?? it.totalBeforeTax ?? 0, lineDescription: it.productName, currencyCode: 'EGP',
          }));
      const copy = buildFinalOrderCopy({
        preliminary, customerName: full.customerName || '', orderNumber: full.invoiceNumber || '',
        salesOrderNumber: serverSalesOrder || full.dynamicsOrderNo, lines,
        totalAmount: serverTotal ?? (full as any).dynamicsGrandTotal ?? full.estimatedGrandTotal ?? full.totalAmount,
        // الباركود لا يُطبع على نسخة العميل إطلاقًا (لا للعميل ولا للمندوب).
        showBarcode: false,
      });
      await downloadOrderCopyPDF(copy);
    } catch (e) { say(`تعذّر توليد PDF النهائي: ${(e as Error)?.message || e}`); }
  };

  /** شارت الحالة الدائم: دورة الحياة + الاعتماد (1/2 و2/2) + حالة Dynamics. */
  const statusChips = (inv: Invoice) => {
    const lc = lifecycleOfInvoice(inv);
    const meta = ORDER_LIFECYCLE[lc];
    const isDraft = lc === 'Draft';
    const sup = hasSupervisorStage(inv);
    const mgmt = hasManagementStage(inv);
    const dyn = dynamicsStatusMeta(inv.dynamicsStatus);
    const liveD365 = describeD365OrderStatus(inv.d365Status);
    const dynLabel = liveD365 ? liveD365.label : dyn.label;
    const dynTone: ChipTone = !liveD365
      ? dyn.tone === 'ok' ? 'ok' : dyn.tone === 'warn' ? 'warn' : dyn.tone === 'risk' ? 'risk' : 'muted'
      : liveD365.tone === 'ok' ? 'ok' : liveD365.tone === 'warn' ? 'warn' : liveD365.tone === 'risk' ? 'risk' : 'muted';
    const pill = (key: string, text: string, tone: ChipTone, title?: string) => (
      <span
        key={key}
        title={title}
        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10px] font-extrabold leading-snug ${CHIP_CLS[tone]}`}
      >
        {text}
      </span>
    );
    return (
      <div className="flex flex-wrap gap-1.5 px-1 pb-0.5" aria-label="حالة الاعتماد والتكامل">
        {pill('lc', meta.label, lifecycleTone(lc), meta.hint)}
        {pill('sup', `المشرف: ${approvalStageLabel(sup, { isDraft })}`, sup ? 'ok' : 'muted', 'المرحلة 1/2 — المشرف أو مدير الفرع')}
        {pill('mgmt', `الإدارة: ${approvalStageLabel(mgmt, { isDraft })}`, mgmt ? 'ok' : 'muted', 'المرحلة 2/2 — الإدارة (admin/developer)')}
        {/* شارة Dynamics مالهاش معنى قبل الاعتماد النهائي — تظهر من لحظة الاعتماد أو لما يكون فيه بيانات إرسال. */}
        {(mgmt || Boolean(inv.dynamicsStatus) || Boolean(inv.dynamicsOrderNo)) &&
          pill('dyn', dynLabel, dynTone, inv.dynamicsError || liveD365?.hint || dyn.label)}
        {inv.dynamicsOrderNo && pill('sno', `تم الرفع على Dynamics · ${inv.dynamicsOrderNo}`, 'ok', 'رقم أمر البيع داخل Dynamics 365')}
        {(() => {
          // حالة أمر البيع الكلية من حالات سطور Dynamics المسجلة على الطلبية نفسها.
          const sts = (inv.d365Lines || []).map((l: any) => String(l?.status || '').trim().toLowerCase()).filter(Boolean);
          if (!sts.length) return null;
          const label = sts.every((s) => s.includes('invoic'))
            ? 'تمت الفوترة النهائية'
            : sts.every((s) => s.includes('deliver') || s.includes('invoic'))
              ? 'تم الشحن'
              : sts.some((s) => s.includes('deliver') || s.includes('invoic'))
                ? 'شحن جزئي'
                : sts.some((s) => s.includes('backorder'))
                  ? 'محجوز (فاتورة حجز)'
                  : null;
          if (!label) return null;
          const tone: ChipTone = label === 'تمت الفوترة النهائية' || label === 'تم الشحن' ? 'ok' : 'warn';
          return pill('dynord', label, tone, 'حالة أمر البيع في Dynamics مشتقة من حالات سطوره');
        })()}
      </div>
    );
  };

  /** تفاصيل الاعتماد والفحص والحجز وDynamics داخل كارت التفاصيل الموسّع. */
  const integrationInfo = (inv: Invoice) => {
    const lc = lifecycleOfInvoice(inv);
    const liveD365 = describeD365OrderStatus(inv.d365Status);
    const sup = hasSupervisorStage(inv);
    const mgmt = hasManagementStage(inv);
    const resv = inv.reservationStatus;
    const resvLabel =
      resv === 'reserved' ? 'محجوز فعلاً في Dynamics'
      : resv === 'failed' ? 'فشل الحجز'
      : resv === 'released' ? 'حُرّر الحجز'
      : 'لم يبدأ الحجز';
    const stockLabel =
      inv.stockCheckStatus === 'ok' ? 'تم الفحص ✅'
      : inv.stockCheckStatus === 'checking' ? 'جاري الفحص'
      : inv.stockCheckStatus === 'partial' ? 'توفر جزئي'
      : inv.stockCheckStatus === 'waiting' ? 'بانتظار التوفر'
      : '—';
    return (
      <>
        <div>دورة الحياة: <b className="text-[var(--tg-ink)]">{ORDER_LIFECYCLE[lc].label}</b></div>
        <div>
          اعتماد المشرف: <b className={sup ? 'text-emerald-700 dark:text-emerald-300' : 'text-[var(--tg-ink)]'}>{approvalStageLabel(sup)}</b>
          {sup && inv.supervisorApprovedByName ? ` — ${inv.supervisorApprovedByName}` : ''}
        </div>
        <div>
          اعتماد الإدارة: <b className={mgmt ? 'text-emerald-700 dark:text-emerald-300' : 'text-[var(--tg-ink)]'}>{approvalStageLabel(mgmt)}</b>
          {mgmt && inv.managementApprovedByName ? ` — ${inv.managementApprovedByName}` : ''}
        </div>
        <div>فحص المخزون: <b className="text-[var(--tg-ink)]">{stockLabel}</b></div>
        <div>
          حجز المخزون: <b className={resv === 'reserved' ? 'text-emerald-700 dark:text-emerald-300' : resv === 'failed' ? 'text-rose-700 dark:text-rose-300' : 'text-[var(--tg-ink)]'}>{resvLabel}</b>
          {inv.reservationNo ? ` — ${inv.reservationNo}` : ''}
          {typeof inv.reservationQty === 'number' ? ` (${inv.reservationQty})` : ''}
          {inv.reservationWarehouse ? ` • مخزن: ${inv.reservationWarehouse}` : ''}
        </div>
        {inv.dynamicsOrderNo && (
          <div>
            الرفع: <b className="text-[var(--tg-ink)]">تم الرفع على Dynamics · <span dir="ltr">{inv.dynamicsOrderNo}</span></b>
            {liveD365 && <span className="text-[var(--tg-muted)]"> • {liveD365.label}</span>}
          </div>
        )}
        {typeof inv.dynamicsGrandTotal === 'number' && inv.dynamicsGrandTotal > 0 && (
          <div>إجمالي Dynamics (المصدر النهائي): <b className="text-[var(--tg-ink)]">{formatCurrency(inv.dynamicsGrandTotal)}</b></div>
        )}
        {inv.dynamicsInvoiceNo && (
          <div>
            فاتورة Dynamics: <b className="text-[var(--tg-ink)]">{inv.dynamicsInvoiceNo}</b>
            {inv.dynamicsInvoiceDate ? ` • ${inv.dynamicsInvoiceDate}` : ''}
            {typeof inv.dynamicsInvoiceAmount === 'number' ? ` • ${formatCurrency(inv.dynamicsInvoiceAmount)}` : ''}
          </div>
        )}
        {inv.dynamicsInvoicePdfUrl && (
          <div>
            <a
              href={inv.dynamicsInvoicePdfUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="font-extrabold text-[var(--tg-primary)] underline"
            >
              فتح فاتورة PDF
            </a>
          </div>
        )}
        {inv.dynamicsError && (
          <div className="text-rose-700 dark:text-rose-300">آخر خطأ إرسال: <b>{inv.dynamicsError}</b></div>
        )}
      </>
    );
  };

  const actionArea = (inv: Invoice) => {
    const st = getStage(inv);
    const b = (label: string, onClick: () => void, cls: string, icon?: React.ReactNode, disabled?: boolean) => (
      <button disabled={disabled || busy===inv.id} onClick={onClick} className={`ord-btn ${/text-white/.test(cls) ? 'ord-btn--primary' : /text-rose/.test(cls) ? 'ord-btn--danger' : 'ord-btn--ghost'}`}>{icon}{label}</button>
    );
    const cancelBtn = () => (canCancelInv(inv) && canActApprove(role))
      ? b('إلغاء الطلب', () => { setCancelFor(inv.id); setCancelReason('إلغاء الطلب'); }, 'bg-[var(--app-card)] text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-400/30 hover:bg-rose-50 dark:hover:bg-rose-500/10', <Ban size={14}/>)
      : null;

    // المندوب يقدر يلغي طلبه هو بس وهو لسه عند المشرف (قبل الاعتماد)
    const isOwnRep = role === 'sales_rep' &&
      ((inv as any).repId === currentUser?.id || (!(inv as any).repId && (inv.repName || '').trim() === (currentUser?.name || '').trim()));
    const repCancelBtn = () => (st === 'supervisor' && isOwnRep)
      ? b('إلغاء طلبي', () => { setCancelFor(inv.id); setCancelReason('إلغاء الطلب'); }, 'bg-[var(--app-card)] text-rose-700 border-rose-200', <Ban size={14}/>)
      : null;

    // تبديل عميل الطلبية / نسخها لعميل آخر — قبل اعتماد الإدارة والرفع فقط.
    const transferBtns = () => canChangeInvoiceCustomer(inv) ? (<>
      {b('تبديل العميل', () => setCustTransferFor({ invoiceId: inv.id, mode: 'reassign' }), 'text-sky-700', <ArrowLeftRight size={14}/>)}
      {b('نسخ لعميل آخر', () => setCustTransferFor({ invoiceId: inv.id, mode: 'duplicate' }), 'text-violet-700', <Copy size={14}/>)}
    </>) : null;

    // حذف نهائي: إدارة/مشرف فقط، وقبل الرفع لـDynamics فقط (مع تأكيد تحت).
    const permDeleteBtn = () => canPermanentlyDeleteInvoice(inv, role)
      ? b('حذف نهائي', () => setPermDeleteFor(inv.id), 'text-rose-700', <Trash2 size={14}/>)
      : null;

    // حذف قسري تجريبي: للمطور فقط ولطلبية مرفوعة فعلًا (لها SO) — تنظيف تجارب.
    const forceDeleteBtn = () => canForceDeleteDispatchedInvoiceTest(inv, role)
      ? b('حذف تجريبي قسري', () => setForceDeleteFor(inv.id), 'text-rose-700', <Trash2 size={14}/>)
      : null;

    if (st === 'cancelled') return <div className="text-xs font-bold text-slate-500">طلب منتهٍ — {inv.cancellationReason || inv.status}</div>;

    if (st === 'supervisor') {
      return <div className="flex flex-wrap gap-2">
        {canActApprove(role) && b('اعتماد المرحلة الأولى (1/2)', () => doApprove(inv), 'bg-emerald-600 text-white border-emerald-600 hover:bg-emerald-700', <BadgeCheck size={14}/>)}
        {cancelBtn()}
        {repCancelBtn()}
        {transferBtns()}
        {permDeleteBtn()}
        {forceDeleteBtn()}
        {editButton(inv)}
        {onViewInvoice && b('عرض', () => { void openView(inv); }, 'bg-[var(--app-card)] text-[var(--tg-ink)] border-[var(--tg-line)] hover:bg-[var(--app-card-hover)]', <Eye size={14}/>)}
      </div>;
    }
    if (st === 'admin') {
      return <div className="flex flex-wrap gap-2">
        {role === 'developer'
          ? b('اعتماد المطور وإرسال لـ Dynamics', () => doApprove(inv), 'bg-emerald-600 text-white border-emerald-600 hover:bg-emerald-700', <ShieldCheck size={14}/>)
          : canAdminFinal(role)
            ? b('اعتماد الإدارة (2/2)', () => doApprove(inv), 'bg-emerald-600 text-white border-emerald-600 hover:bg-emerald-700', <ShieldCheck size={14}/>)
            : <span className="text-xs font-extrabold text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2 py-1">بانتظار اعتماد الإدارة</span>}
        {canAdminFinal(role) && cancelBtn()}
        {transferBtns()}
        {permDeleteBtn()}
        {forceDeleteBtn()}
        {onViewInvoice && b('عرض', () => { void openView(inv); }, 'bg-[var(--app-card)] text-[var(--tg-ink)] border-[var(--tg-line)] hover:bg-[var(--app-card-hover)]', <Eye size={14}/>)}
      </div>;
    }
    if (st === 'prep') {
      const toDelivery = () => {
        if (hasPendingShortage(inv)) { setDeliverWarnFor(inv.id); return; }
        doStatus(inv, 'قيد التوصيل' as OrderStatus, 'تم تحويل الطلب إلى توصيل');
      };
      const phase = dispatchPhase(inv);
      // خطوة «إرسال الطلبية للنظام»: بعد الاعتماد النهائي بس، وللإدارة/المطورين فقط
      // (السيرفر بيرفض أي دور تاني).
      // نفس قاعدة شاشة الفاتورة الإلكترونية: الإرسال متاح لـ(pending | failed) فقط.
      // (sending | unverified | needs_review) معناها إن الرفع حصل أو ممكن يكون حصل،
      // فمفيش إعادة إرسال من هنا عشان مايتعملش أمر بيع مكرر في Dynamics.
      const dynNote =
        phase === 'sending' ? 'جاري إرسال الطلبية للنظام…'
          : phase === 'unverified' ? 'أُرسل — بانتظار تأكيد Dynamics'
            : null;
      // انقطاع بعد احتمال إنشاء الأمر: ممنوع إعادة إرسال عمياء — فحص بالمرجع الأول،
      // ولو مش موجود تأكيد صريح يعيد الإرسال مرة واحدة.
      const reviewStep = phase === 'review' ? (
        <span key="review" className="inline-flex flex-wrap items-center gap-2">
          <span className="text-xs font-extrabold rounded-lg px-2 py-1 border text-amber-800 dark:text-amber-200 bg-amber-50 dark:bg-amber-500/10 border-amber-200 dark:border-amber-400/30">
            الإرسال انقطع — يحتاج مراجعة في Dynamics (قد يكون الأمر اتعمل فعلاً)
          </span>
          {canAdminFinal(role) && (
            <>
              {b('فحص وجود الأمر في Dynamics', () => doLookupDynamics(inv), 'bg-[var(--app-card)] text-indigo-700 dark:text-indigo-300 border-indigo-300 dark:border-indigo-500/40 hover:bg-indigo-50 dark:hover:bg-indigo-500/10', <Search size={14} />)}
              {b('تأكيد: غير موجود — إعادة إرسال', () => {
                if (window.confirm(`تأكيد أن أمر البيع للطلبية #${inv.invoiceNumber} غير موجود في Dynamics؟ سيتم إرسال طلبية واحدة جديدة، وإعادة المحاولة بعد كده بتتطلب فحص جديد.`)) doConfirmResend(inv);
              }, 'bg-amber-600 text-white border-amber-600 hover:bg-amber-700', <ShieldCheck size={14} />)}
            </>
          )}
        </span>
      ) : null;
      // فحص أكد عدم الوجود: إعادة الإرسال مسموحة للإدارة بس وبعد تأكيد صريح.
      const notFoundStep = phase === 'not_found' ? (
        <span key="notfound" className="inline-flex flex-wrap items-center gap-2">
          <span className="text-xs font-extrabold rounded-lg px-2 py-1 border text-amber-800 dark:text-amber-200 bg-amber-50 dark:bg-amber-500/10 border-amber-200 dark:border-amber-400/30">
            لا يوجد أمر بيع في Dynamics بهذا المرجع
          </span>
          {canAdminFinal(role) && b('إعادة إرسال الطلبية', () => {
            if (window.confirm('لا يوجد أمر بيع في Dynamics بهذا المرجع — هل تريد إعادة الإرسال؟')) doConfirmResend(inv);
          }, 'bg-amber-600 text-white border-amber-600 hover:bg-amber-700', <ShieldCheck size={14} />)}
        </span>
      ) : null;
      // خطأ واضح (4xx): رسالة الخطأ بس — إعادة الإرسال ممنوعة (الاستثناء الوحيد:
      // خطأ إعداد D365_FLOW_URL يعني الطلب ما اتبعتش أصلًا).
      const failedIsConfigError = /D365_FLOW_URL|غير مضبوط/.test(String((inv as any).dynamicsError || ''));
      // فشل تحقق محلي (باركود/بيانات) قبل أي اتصال بـDynamics: إعادة الإرسال
      // بعد التصحيح آمنة — مفيش أمر بيع اتعمل أصلًا فمفيش تكرار ممكن.
      const failedIsLocalValidation = /باركود|BARCODE|كود الصنف مفقود|الكمية لازم|وحدة البيع غير معروفة|اسم الصنف مفقود|اعتماد الإدارة غير مسجّل/.test(String((inv as any).dynamicsError || ''));
      const failedStep = phase === 'failed' && !failedIsConfigError ? (
        <span key="failed" className="inline-flex flex-wrap items-center gap-2 text-xs font-extrabold rounded-lg px-2 py-1 border text-rose-800 dark:text-rose-200 bg-rose-50 dark:bg-rose-500/10 border-rose-200 dark:border-rose-400/30">
          {(inv as any).dynamicsError || 'فشل الإرسال إلى Dynamics'}
          {failedIsLocalValidation && canAdminFinal(role) && b('إعادة إرسال الطلبية للنظام', () => {
            if (window.confirm(`خطأ التحقق كان محليًا قبل الإرسال (لم يُنشأ أمر بيع). تأكيد إعادة إرسال الطلبية #${inv.invoiceNumber} بعد تصحيح البيانات؟`)) doSendToDynamics(inv);
          }, 'bg-amber-600 text-white border-amber-600 hover:bg-amber-700', <ShieldCheck size={14} />)}
          {failedIsLocalValidation && role === 'developer' && b(
            devBarcodeFor === inv.id ? 'إخفاء الباركودات' : '🔍 باركودات الأصناف (للمطور)',
            () => loadDevBarcodes(inv),
            'bg-[var(--app-card)] text-indigo-700 dark:text-indigo-300 border-indigo-300 dark:border-indigo-500/40 hover:bg-indigo-50 dark:hover:bg-indigo-500/10',
            <Search size={14} />,
            devBarcodeLoading,
          )}
        </span>
      ) : null;
      const dispatchStep =
        phase === 'uploaded' ? null
        : reviewStep ? reviewStep
        : notFoundStep ? notFoundStep
        : failedStep ? failedStep
        : dynNote ? (
            <span key="send" className={`text-xs font-extrabold rounded-lg px-2 py-1 border ${phase === 'review' ? 'text-amber-800 dark:text-amber-200 bg-amber-50 dark:bg-amber-500/10 border-amber-200 dark:border-amber-400/30' : 'text-[var(--tg-muted)] bg-[var(--app-card)] border-[var(--tg-line)]'}`}>{dynNote}</span>
          ) : canAdminFinal(role) ? (
            b(
              phase === 'failed' ? 'إعادة إرسال الطلبية للنظام' : 'إرسال الطلبية للنظام',
              () => {
                const ask = phase === 'failed'
                  ? `إعادة إرسال الطلبية #${inv.invoiceNumber} إلى Dynamics؟ راجع الخطأ السابق أولاً (قد يكون الأمر اتكوّن فعلاً).`
                  : `إرسال الطلبية #${inv.invoiceNumber} إلى Dynamics وإنشاء أمر بيع فعلي؟`;
                if (window.confirm(ask)) doSendToDynamics(inv);
              },
              phase === 'failed'
                ? 'bg-[var(--app-card)] text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-400/30 hover:bg-rose-50 dark:hover:bg-rose-500/10'
                : 'bg-indigo-600 text-white border-indigo-600 hover:bg-indigo-700',
              <ShieldCheck size={14}/>,
            )
          ) : (
            <span key="send" className={`text-xs font-extrabold rounded-lg px-2 py-1 border ${phase === 'failed' ? 'text-rose-800 dark:text-rose-200 bg-rose-50 dark:bg-rose-500/10 border-rose-200 dark:border-rose-400/30' : 'text-[var(--tg-muted)] bg-[var(--app-card)] border-[var(--tg-line)]'}`}>
              {phase === 'failed' ? 'إرسال النظام فشل — بانتظار الإدارة' : 'بانتظار إرسال الإدارة إلى النظام'}
            </span>
          );
      return <div className="flex flex-wrap gap-2">
        {dispatchStep}
        {canOperate(role) && b('تجهيز الطلبية', () => doStatus(inv, 'جاري التجهيز' as OrderStatus, 'تم تحويل الطلب إلى تجهيز الطلبية'), 'bg-blue-600 text-white border-blue-600 hover:bg-blue-700', <Package size={14}/>)}
        {canOperate(role) && b('توصيل', toDelivery, 'bg-[#102b4e] text-white border-[#102b4e] hover:bg-[#16365f]', <Truck size={14}/>)}
        {cancelBtn()}
        {permDeleteBtn()}
        {forceDeleteBtn()}
        {onViewInvoice && b('عرض', () => { void openView(inv); }, 'bg-[var(--app-card)] text-[var(--tg-ink)] border-[var(--tg-line)] hover:bg-[var(--app-card-hover)]', <Eye size={14}/>)}
        {devBarcodeFor === inv.id && (
          <div className="w-full mt-1 rounded-xl border border-indigo-200 dark:border-indigo-500/40 overflow-hidden">
            <div className="bg-indigo-50 dark:bg-indigo-500/10 px-3 py-1.5 text-[11px] font-black text-indigo-900 dark:text-indigo-200 flex items-center justify-between gap-2 flex-wrap">
              <span>🔍 باركودات الأصناف من الأساس المعتمد (للمطور فقط — غير مرئي لباقي الأدوار)</span>
              <span className="text-[10px] font-bold">RPC: d365_debug_barcodes</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-right text-[11px]">
                <thead className="bg-slate-900 text-white font-bold">
                  <tr>
                    <th className="p-2 text-center">م</th>
                    <th className="p-2 text-right">كود الصنف</th>
                    <th className="p-2 text-right">الباركود</th>
                    <th className="p-2 text-center">الوحدة</th>
                    <th className="p-2 text-center">الحالة</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--tg-line)]">
                  {(devBarcodes[inv.id] || []).map((r, i) => (
                    <tr key={i} className={i % 2 === 0 ? 'bg-[var(--app-card)]' : ''}>
                      <td className="p-2 text-center font-mono text-[10px] text-[var(--tg-muted)]">{i + 1}</td>
                      <td className="p-2 font-black font-mono">{r.productCode}</td>
                      <td className="p-2 font-mono font-bold">{r.barcode || '—'}</td>
                      <td className="p-2 text-center font-bold">{r.unit || '—'}</td>
                      <td className="p-2 text-center">
                        {r.isActive
                          ? <span className="px-1.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 font-black text-[9px]">✅ نشط</span>
                          : <span className="px-1.5 py-0.5 rounded-full bg-slate-100 text-slate-600 border border-slate-200 font-black text-[9px]">معطّل</span>}
                      </td>
                    </tr>
                  ))}
                  {(devBarcodes[inv.id] || []).length === 0 && (
                    <tr>
                      <td colSpan={5} className="p-3 text-center font-black text-rose-700 dark:text-rose-300">
                        ❌ مفيش أي صف باركود مسجّل لهذه الأكواد في الأساس المعتمد — (نفس سبب رفض الإرسال)
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            <div className="px-3 py-1.5 text-[10px] font-bold text-[var(--tg-muted)] bg-[var(--app-card)] border-t border-[var(--tg-line)]">
              المقارنة: كود الصنف في الطلبية ↔ الكود المسجّل هنا. لو الكود الموحد (الألوان) مش موجود صفّه — سجّله من «سجل أصناف Dynamics» أو أعد رفع الشيت.
            </div>
          </div>
        )}
      </div>;
    }
    if (st === 'delivery') {
      return <div className="flex flex-wrap gap-2">
        {canOperate(role) && b('تم التسليم', () => doStatus(inv, 'تم التسليم' as OrderStatus, 'تم تأكيد التسليم'), 'bg-indigo-600 text-white border-indigo-600 hover:bg-indigo-700', <Truck size={14}/>)}
        {canOperate(role) && b('استلام وإغلاق الطلب', () => { if (window.confirm('تأكيد استلام الطلب وإغلاقه نهائيًا؟ بعد الإغلاق لا يمكن الإلغاء.')) doStatus(inv, 'إغلاق الطلبية' as OrderStatus, 'تم استلام الطلب وإغلاقه'); }, 'bg-emerald-600 text-white border-emerald-600 hover:bg-emerald-700', <CheckCircle2 size={14}/>)}
        {cancelBtn()}
        {onViewInvoice && b('عرض', () => { void openView(inv); }, 'bg-[var(--app-card)] text-[var(--tg-ink)] border-[var(--tg-line)] hover:bg-[var(--app-card-hover)]', <Eye size={14}/>)}
      </div>;
    }
    if (st === 'closed') {
      const finalClosed = (inv.status as string) === 'إغلاق الطلبية';
      const delivered = (inv.status as string) === 'تم التسليم';
      return <div className="flex flex-wrap gap-2 items-center">
        {!finalClosed && canOperate(role) && b('استلام وإغلاق الطلب', () => { if (window.confirm('تأكيد استلام الطلب وإغلاقه نهائيًا؟')) doStatus(inv, 'إغلاق الطلبية' as OrderStatus, 'تم إغلاق الطلب'); }, 'bg-emerald-600 text-white border-emerald-600 hover:bg-emerald-700', <CheckCircle2 size={14}/>)}
        {finalClosed && <span className="text-xs font-extrabold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-2 py-1 inline-flex items-center gap-1"><CheckCircle2 size={13}/>تم الاستلام والإغلاق</span>}
        {delivered && !finalClosed && <span className="text-xs font-extrabold text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2 py-1">تم التسليم — بانتظار الإغلاق</span>}
        {!finalClosed && cancelBtn()}
        {onViewInvoice && b('عرض', () => { void openView(inv); }, 'bg-[var(--app-card)] text-[var(--tg-ink)] border-[var(--tg-line)] hover:bg-[var(--app-card-hover)]', <Eye size={14}/>)}
      </div>;
    }
    return null;
  };

  const flowSteps = (inv: Invoice) => {
    const st = getStage(inv);
    const order: StageKey[] = ['supervisor','admin','prep','delivery','closed'];
    const idx = st === 'cancelled' ? -1 : order.indexOf(st);
    return (
      <div>
        <ol className="ord-trk" aria-label="مراحل الطلب">
          {order.map((k, i) => {
            const active = i === idx;
            const done = idx > i || st === 'closed';
            return (
              <li key={k} data-k={k} className={`ord-n${active ? ' is-now' : ''}${done ? ' is-done' : ''}`} aria-current={active ? 'step' : undefined}>
                <span className="ord-dot">{done ? <Check size={12} strokeWidth={3} aria-hidden="true" /> : i + 1}</span>
                <span className="ord-nl">{STAGES.find(x=>x.key===k)?.title}</span>
              </li>
            );
          })}
        </ol>
        {st === 'cancelled' && <span className="ord-cancelled">ملغى/مرفوض</span>}
      </div>
    );
  };

  return (
    <div className="w-full max-w-[1480px] mx-auto p-3 md:p-5 space-y-4" dir="rtl">
      {toast && <div className="fixed top-4 left-1/2 -translate-x-1/2 z-[70] bg-slate-900 text-white px-4 py-2.5 rounded-xl shadow-lg text-sm font-bold">{toast}</div>}

      <section className="ds-pagehead">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="ds-crumb text-[11px] font-bold mb-1">
              الطلبات <span className="mx-1">›</span> <strong>أوامر البيع</strong>
            </div>
            <div className="flex items-center gap-2">
              <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl bg-white/10 text-white flex items-center justify-center shrink-0 border border-white/20">
                <FileText className="w-4 h-4 sm:w-5 sm:h-5" />
              </div>
              <div className="min-w-0">
                <h1 className="text-lg sm:text-2xl font-black text-white leading-tight">أوامر البيع والاعتمادات</h1>
                <p className="ds-pagehead__hint text-xs mt-0.5 max-w-2xl leading-relaxed">
                  المسار: المشرف أو مدير الفرع ← الإدارة ← تجهيز ← توصيل ← إغلاق.
                </p>
              </div>
            </div>
          </div>
          <div className={`shrink-0 inline-flex items-center gap-1.5 text-[10px] sm:text-xs font-extrabold border rounded-full px-2.5 py-1 ${isOffline ? 'bg-red-500/20 border-red-300/40 text-red-100' : (offlineQueueCount||0)>0 ? 'bg-amber-500/20 border-amber-300/40 text-amber-100' : 'bg-emerald-500/20 border-emerald-300/40 text-emerald-100'}`}>
            <span className="w-1.5 h-1.5 rounded-full bg-current" />
            <span>{isOffline ? 'أوفلاين' : (offlineQueueCount||0)>0 ? `${offlineQueueCount} معلّق` : 'متزامن'}</span>
          </div>
        </div>

        <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.7fr)_minmax(0,1fr)] gap-1.5 sm:gap-2 mt-3 sm:max-w-[620px]">
          <div className="ord-hk ord-hk--sales rounded-xl border border-white/20 bg-white/10 px-2.5 py-1.5">
            <div className="text-[10px] font-bold text-[#a9c8e4] leading-tight">أوامر مفتوحة</div>
            <div className="text-[13px] sm:text-xl font-black text-white leading-tight tabular-nums">{openCount}</div>
          </div>
          <div className="ord-hk ord-hk--collection rounded-xl border border-white/20 bg-white/10 px-2.5 py-1.5">
            <div className="text-[10px] font-bold text-[#a9c8e4] leading-tight">قيمة مفتوحة</div>
            <div className="text-[13px] sm:text-xl font-black text-white leading-tight tabular-nums truncate">{formatCurrency(openValue)}</div>
          </div>
          <div className="ord-hk ord-hk--warn rounded-xl border border-white/20 bg-white/10 px-2.5 py-1.5">
            <div className="text-[10px] font-bold text-[#a9c8e4] leading-tight">بانتظار اعتمادي</div>
            <div className="text-[13px] sm:text-xl font-black text-[#f3d59a] leading-tight tabular-nums">{myPendingCount}</div>
          </div>
        </div>
      </section>

      {/* فصل القطاعات — للإدارة والمطور فقط (منزلي / كهرباء، من غير «كل القطاعات») */}
      {canManageSectorGate && (
        <div className="tg-card !p-2 flex items-center gap-2 flex-wrap">
          <span className="text-[11px] font-black text-[var(--tg-muted)]">القطاع:</span>
          <div className="tg-seg" role="group" aria-label="القطاع">
            <button
              type="button"
              onClick={() => setActiveSectorFilter('home')}
              aria-pressed={activeSectorFilter === 'home'}
              className={`tg-seg__btn tg-seg__btn--home${activeSectorFilter === 'home' ? ' is-on' : ''}`}
            >
              🏠 منزلي
            </button>
            <button
              type="button"
              onClick={() => setActiveSectorFilter('electrical')}
              aria-pressed={activeSectorFilter === 'electrical'}
              className={`tg-seg__btn tg-seg__btn--elec${activeSectorFilter === 'electrical' ? ' is-on' : ''}`}
            >
              ⚡ كهرباء
            </button>
          </div>
        </div>
      )}

      <div className="tg-card ord-filters">
        <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2 sm:flex sm:flex-wrap sm:items-center">
          <div className="orders-search relative min-w-0 col-start-1 row-start-1">
            <Search size={15} className="absolute right-3 top-1/2 -translate-y-1/2 text-[var(--tg-muted)]"/>
            <OrdersSearchInput onSearch={setSearch}/>
          </div>
          <button onClick={()=>refreshInvoicesNow?.()} title="تحديث" className="ord-tb ord-tb--refresh col-start-2 row-start-1 sm:order-3 shrink-0 inline-flex items-center justify-center gap-1.5 h-11 px-3 rounded-xl border border-[var(--tg-line)] bg-[var(--app-card)] text-[var(--tg-ink)] text-xs font-extrabold hover:bg-[var(--app-card-hover)]">
            <RefreshCw size={15}/>تحديث
          </button>
          <button
            onClick={handleShortageExport}
            disabled={busy === 'shortage-report'}
            title="تجميع نواقص أكتوبر وتصديرها إكسل"
            className="ord-tb ord-tb--short col-span-2 row-start-3 sm:col-auto sm:row-auto sm:order-3 shrink-0 inline-flex items-center justify-center gap-1.5 h-11 px-3 rounded-xl border border-amber-300 dark:border-amber-400/40 bg-amber-50 dark:bg-amber-500/10 text-amber-900 dark:text-amber-200 text-xs font-extrabold hover:bg-amber-100 disabled:opacity-60"
          >
            <FileSpreadsheet size={15}/>
            {busy === 'shortage-report' ? 'جاري التصدير…' : 'نواقص أكتوبر (إكسل)'}
          </button>
          <div className="min-w-0 col-start-1 row-start-2 sm:shrink-0 sm:w-[190px] sm:order-2">
            <select value={activeStage} onChange={e=>setActiveStage(e.target.value as any)} className="tg-select">
              <option value="all">كل المراحل ({base.length})</option>
              {STAGES.map(s => <option key={s.key} value={s.key}>{s.title} ({counts[s.key]})</option>)}
            </select>
          </div>
          {canCreateOrder && onOpenNewOrder && <button onClick={onOpenNewOrder} className="ord-tb ord-tb--new col-start-2 row-start-2 sm:order-4 shrink-0 inline-flex items-center justify-center gap-1.5 h-11 px-4 rounded-xl bg-[#102b4e] text-white text-xs font-extrabold hover:bg-[#16365f]"><FileText size={15}/>أمر جديد</button>}
        </div>
      </div>

      {/* stage summary */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between px-0.5 text-[10.5px] font-bold text-[var(--tg-muted)]">
          <span>سير الطلب: من الاعتماد إلى التسليم</span>
          <span className="tabular-nums">{base.length.toLocaleString('ar-EG-u-nu-latn')} أمر</span>
        </div>
        <div className="grid grid-cols-3 xl:grid-cols-6 gap-1.5 sm:gap-2">
          {STAGES.map((s, index) => {
            const on = activeStage === s.key;
            return (
              <button
                key={s.key}
                onClick={() => setActiveStage(on ? 'all' : s.key)}
                aria-pressed={on}
                className={`tg-stage-card text-right p-2.5 sm:p-3 rounded-xl sm:rounded-2xl border transition ${STAGE_TONE[s.key]} ${
                  on ? 'border-current shadow-md' : 'hover:shadow-sm'
                }`}
              >
                <div className="flex items-start justify-between gap-1">
                  <span className="text-[10px] sm:text-[11px] font-extrabold leading-tight line-clamp-2 min-h-[26px] sm:min-h-[30px]">
                    {s.title}
                  </span>
                  <span className="tg-stage-card__num shrink-0 w-5 h-5 rounded-md grid place-items-center text-[10px] font-black tabular-nums">
                    {index + 1}
                  </span>
                </div>
                <div className="text-lg sm:text-xl font-black leading-none mt-1 tabular-nums">
                  {counts[s.key]}
                </div>
                <div className="tg-stage-card__desc hidden sm:block text-[9.5px] font-bold mt-1 leading-tight line-clamp-2">
                  {s.desc}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* list */}
      <div className="space-y-3">
        {visibleList.map(inv => {
          const st = getStage(inv);
          const val = Number(inv.estimatedGrandTotal || inv.totalAmount || 0);
          return (
            <article key={inv.id} data-stage={st} className="tg-card ord-card overflow-hidden">
              <div className="ord-hd">
                <div className="ord-hd__r1">
                  <span className="ord-av" aria-hidden="true">{(inv.customerName || 'ع').trim().charAt(0)}</span>
                  <div className="ord-hd__main">
                    <div className="ord-hd__name">{inv.customerName || 'عميل'}</div>
                    <div className="ord-hd__no" dir="ltr">#{inv.invoiceNumber}</div>
                  </div>
                  {stageBadge(inv)}
                </div>
                <div className="ord-chips">
                  <span><User size={13} aria-hidden="true" />{inv.repName || '—'}</span>
                  <span><Store size={13} aria-hidden="true" />{inv.branchName || '—'}</span>
                  <span><CalendarDays size={13} aria-hidden="true" />{inv.date ? formatArabicDate(inv.date) : '—'}</span>
                  {alerts(inv)}
                </div>
                {statusChips(inv)}
              </div>

              <div className="ord-bd">
              <div className="ord-am">
                <span>إجمالي الطلب · {(
                  Array.isArray((inv as any).items) && (inv as any).items.length > 0 ? (inv as any).items.length
                  : Array.isArray(hydratedItemsById[inv.id]) && hydratedItemsById[inv.id].length > 0 ? hydratedItemsById[inv.id].length
                  : '—'
                )} صنف</span>
                <b>{formatCurrency(val)}</b>
              </div>

              {flowSteps(inv)}
              <div>{actionArea(inv)}</div>
              <div className="flex flex-wrap gap-2">
                {(st === 'supervisor' || st === 'admin') && (
                  <button type="button" onClick={() => { void printPreliminaryCopy(inv); }} className="ord-btn ord-btn--ghost" title="نسخة مبدئية للعميل — ليست فاتورة ضريبية ولا سعرًا نهائيًا ملزمًا">
                    <FileText size={13}/>تأكيد طلب مبدئي (PDF)
                  </button>
                )}
                {inv.dynamicsOrderNo && (
                  <button type="button" onClick={() => { void printFinalCopy(inv); }} className="ord-btn ord-btn--ghost" title="النسخة النهائية المعتمدة بعد مراجعة Dynamics — ليست فاتورة رسمية">
                    <FileText size={13}/>النسخة النهائية المعتمدة (PDF)
                  </button>
                )}
                <button type="button" onClick={() => { downloadSimpleInvoiceExcel(inv); }} className="ord-btn ord-btn--ghost" title="فاتورة Excel مبسطة: وحدة/عدد/مبلغ قطعة/مبلغ شدة/إجمالي — بلا باركود وبلا تنسيق فخم">
                  <FileSpreadsheet size={13}/>Excel مبسط
                </button>
              </div>




                {cancelFor === inv.id && (
                  <div className="bg-rose-50 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-400/30 rounded-xl p-3 space-y-2">
                    <div className="text-xs font-extrabold text-rose-800 dark:text-rose-200">تأكيد إلغاء الطلب</div>
                    <input value={cancelReason} onChange={e=>setCancelReason(e.target.value)} className="w-full border border-rose-200 dark:border-rose-400/30 rounded-lg px-3 py-2 text-sm font-bold bg-[var(--app-card)] text-[var(--tg-ink)]" placeholder="سبب الإلغاء" />
                    <div className="flex gap-2">
                      <button disabled={busy===inv.id} onClick={()=>{ doReject(inv, cancelReason); setCancelFor(null); }} className="px-3 py-2 rounded-lg bg-rose-600 text-white text-xs font-extrabold disabled:opacity-50">تأكيد الإلغاء</button>
                      <button onClick={()=>setCancelFor(null)} className="px-3 py-2 rounded-lg border border-[var(--tg-line)] text-xs font-extrabold bg-[var(--app-card)] text-[var(--tg-ink)]">تراجع</button>
                    </div>
                  </div>
                )}
                {deliverWarnFor === inv.id && (
                  <div className="bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-400/30 rounded-xl p-3 space-y-2">
                    <div className="text-xs font-extrabold text-amber-900 dark:text-amber-200 flex items-center gap-1.5"><AlertTriangle size={14}/>نواقص/توريد أكتوبر غير مكتمل</div>
                    <div className="text-xs font-bold text-amber-800 dark:text-amber-200/90">يوجد نواقص أو توريد من أكتوبر لم يكتمل بعد. السياسة الحالية تسمح بالتحويل إلى "توصيل" مع متابعة التوريد (تسليم جزئي/لاحق) — هل تريد المتابعة؟</div>
                    <div className="flex gap-2">
                      <button disabled={busy===inv.id} onClick={()=>{ doStatus(inv, 'قيد التوصيل' as OrderStatus, 'تم تحويل الطلب إلى توصيل مع وجود نواقص معلّقة'); setDeliverWarnFor(null); }} className="px-3 py-2 rounded-lg bg-[#102b4e] text-white text-xs font-extrabold disabled:opacity-50">متابعة إلى توصيل</button>
                      <button onClick={()=>setDeliverWarnFor(null)} className="px-3 py-2 rounded-lg border border-amber-300 dark:border-amber-400/40 text-xs font-extrabold bg-[var(--app-card)] text-amber-900 dark:text-amber-200">تراجع</button>
                    </div>
                  </div>
                )}
                {custTransferFor?.invoiceId === inv.id && (
                  <div className="bg-sky-50 dark:bg-sky-500/10 border border-sky-200 dark:border-sky-400/30 rounded-xl p-3 space-y-2">
                    <div className="text-xs font-extrabold text-sky-900 dark:text-sky-200">
                      {custTransferFor.mode === 'reassign'
                        ? `تبديل عميل الطلبية #${inv.invoiceNumber} — اختر العميل الصحيح:`
                        : `نسخ الطلبية #${inv.invoiceNumber} إلى عميل آخر — اختر العميل:`}
                    </div>
                    <CustomerSearchSelect
                      customers={getVisibleCustomers()}
                      valueId={null}
                      onSelect={(c) => {
                        const res = custTransferFor.mode === 'reassign'
                          ? reassignInvoiceCustomer(inv.id, c)
                          : duplicateInvoiceToCustomer(inv.id, c);
                        say(res.message);
                        setCustTransferFor(null);
                      }}
                      placeholder="ابحث بالاسم، كود العميل، أو الهاتف..."
                      compact
                    />
                    <button onClick={() => setCustTransferFor(null)} className="px-3 py-2 rounded-lg border border-[var(--tg-line)] text-xs font-extrabold bg-[var(--app-card)] text-[var(--tg-ink)]">تراجع</button>
                  </div>
                )}
                {permDeleteFor === inv.id && (
                  <div className="bg-rose-50 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-400/30 rounded-xl p-3 space-y-2">
                    <div className="text-xs font-extrabold text-rose-800 dark:text-rose-200">تأكيد الحذف النهائي للطلبية #{inv.invoiceNumber}؟</div>
                    <div className="text-[11px] font-bold text-rose-700 dark:text-rose-300/90">سيتم حذفها نهائيًا من النظام والسيرفر ولن يمكن استرجاعها. الطلبية لم تُرفع إلى Microsoft Dynamics 365.</div>
                    <div className="flex gap-2">
                      <button disabled={busy===inv.id} onClick={async () => { const res = await permanentlyDeleteInvoice(inv.id); say(res.message); setPermDeleteFor(null); }} className="px-3 py-2 rounded-lg bg-rose-600 text-white text-xs font-extrabold disabled:opacity-50">حذف نهائي</button>
                      <button onClick={() => setPermDeleteFor(null)} className="px-3 py-2 rounded-lg border border-[var(--tg-line)] text-xs font-extrabold bg-[var(--app-card)] text-[var(--tg-ink)]">تراجع</button>
                    </div>
                  </div>
                )}
                {forceDeleteFor === inv.id && (
                  <div className="bg-rose-50 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-400/30 rounded-xl p-3 space-y-2">
                    <div className="text-xs font-extrabold text-rose-800 dark:text-rose-200">حذف تجريبي قسري للطلبية #{inv.invoiceNumber}؟</div>
                    <div className="text-[11px] font-bold text-rose-700 dark:text-rose-300/90">الطلبية دي مرفوعة فعلًا على Microsoft Dynamics برقم أمر بيع {inv.dynamicsOrderNo || ''}. الحذف من التطبيق مش هيمسح أمر البيع في Dynamics — لازم تلغيه/تمسحه هناك كمان. ده للتنظيف التجريبي بس، ولن يمكن استرجاع الطلبية من التطبيق بعد الحذف.</div>
                    <div className="flex gap-2">
                      <button disabled={busy===inv.id} onClick={async () => { const res = await forceDeleteDispatchedInvoice(inv.id); say(res.message); setForceDeleteFor(null); }} className="px-3 py-2 rounded-lg bg-rose-600 text-white text-xs font-extrabold disabled:opacity-50">حذف من التطبيق</button>
                      <button onClick={() => setForceDeleteFor(null)} className="px-3 py-2 rounded-lg border border-[var(--tg-line)] text-xs font-extrabold bg-[var(--app-card)] text-[var(--tg-ink)]">تراجع</button>
                    </div>
                  </div>
                )}


              </div>
            </article>
          );
        })}
        {hiddenCount > 0 && (
          <button
            type="button"
            onClick={() => setVisibleCount((c) => c + PAGE_SIZE)}
            className="w-full py-3 rounded-2xl border border-[var(--tg-line)] bg-[var(--app-card)] text-[var(--tg-primary)] text-xs font-black hover:bg-[var(--app-card-hover)] transition"
          >
            عرض المزيد ({hiddenCount.toLocaleString('ar-EG-u-nu-latn')} أمر متبقي من {filtered.length.toLocaleString('ar-EG-u-nu-latn')})
          </button>
        )}
        {filtered.length === 0 && (
          <div className="text-center p-8 rounded-2xl border border-dashed border-[var(--tg-line)] bg-[var(--app-card)] text-[var(--tg-muted)] font-bold">لا توجد أوامر مطابقة</div>
        )}
      </div>
    </div>
  );
};

export default OrdersPipelineView;