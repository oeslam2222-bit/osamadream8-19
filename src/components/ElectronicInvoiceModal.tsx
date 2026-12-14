import React, { useEffect, useRef, useState } from 'react';
import { FileSpreadsheet, FileText, Loader2, Package, Printer, Wallet, X } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { STORAGE_KEYS } from '../context/appContextHelpers';
import { fetchInvoiceRowById } from '../services/supabaseService';
import { fetchInvoiceDispatchStatus } from '../services/d365PushQueueService';
import { canSeeD365EditUI } from '../services/d365FeatureFlags';
import { idbGet } from '../services/storageService';
import { formatArabicDate, formatCurrency } from '../services/invoiceService';
import { downloadInvoicePDF } from '../services/pdfService';
import { exportInvoiceForERP } from '../services/excelService';
import { invoiceItemUnitLabel, smallUnitLabel } from '../services/productPricing';
import { normalizeArabicText } from '../services/arabicMatchingService';
import type { Invoice } from '../types';
import '../styles/electronic-invoice.css';

/**
 * معاينة أمر البيع — عارض بسيط: بيانات العميل + بنود الفاتورة + الإجماليات،
 * وتنزيل PDF/Excel وطباعة فقط. (الإجراءات التشغيلية — اعتماد/إرسال/إلغاء/
 * مرتجع — مكانها شاشات الأوامر نفسها، مش هنا.)
 */
interface ElectronicInvoiceModalProps {
  invoice: Invoice | null;
  isOpen: boolean;
  onClose: () => void;
  onEditInvoice?: (invoice: Invoice) => void;
}

/** تدرّج هيدر المودال حسب مرحلة الطلبية — نفس ألوان كروت الأوامر (osama-card). */
function stageHeaderGradient(status?: string): string | undefined {
  const st = String(status || '');
  if (st === 'في انتظار اعتماد الإدارة') return 'linear-gradient(135deg,#1d4ed8,#2563eb)';
  if (['قيد مراجعة المشرف', 'معلقة بانتظار اعتماد الفرع', 'قيد المراجعة', 'مسودة'].includes(st)) {
    return 'linear-gradient(135deg,#b45309,#d97706)';
  }
  if (['معتمدة', 'جاري التجهيز', 'جاري تحضير المنتجات'].includes(st)) return 'linear-gradient(135deg,#6d28d9,#7c3aed)';
  if (['قيد التوصيل', 'تم وصول المنتجات'].includes(st)) return 'linear-gradient(135deg,#0e7490,#0891b2)';
  if (['تم التسليم', 'إغلاق الطلبية', 'معتمدة ومصروفة من المخزن'].includes(st)) return 'linear-gradient(135deg,#047857,#059669)';
  if (['ملغاة', 'مرفوضة / ملغاة', 'مرتجع', 'مرتجع جزئي'].includes(st)) return 'linear-gradient(135deg,#b91c1c,#dc2626)';
  return undefined;
}

export const ElectronicInvoiceModal: React.FC<ElectronicInvoiceModalProps> = ({
  invoice,
  isOpen,
  onClose,
}) => {
  const { companyInfo, getCompanyInfoForBranch, invoices, currentUser, lookupDynamicsOrder } = useApp() as any;
  const [activeInvoice, setActiveInvoice] = useState<Invoice | null>(invoice);
  const [itemsLoading, setItemsLoading] = useState(false);
  const [busy, setBusy] = useState<'pdf' | 'excel' | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showFinancials, setShowFinancials] = useState(false);
  // فاتورة Dynamics المعتمدة: بنود/إجمالي/رقم SO كما هما مسجلان فعليًا (من طابور السيرفر).
  const [dynLines, setDynLines] = useState<any[] | null>(null);
  const [dynTotal, setDynTotal] = useState<number | null>(null);
  const [dynSalesOrder, setDynSalesOrder] = useState<string | null>(null);
  const [dynBusy, setDynBusy] = useState(false);
  const [dynNotice, setDynNotice] = useState<string | null>(null);
  const dynSnapshotRef = useRef<string | null>(null);

  // مزامنة الـprop مع الحفاظ على البنود المحمّلة (القائمة بتتحدث في الخلفية
  // بنسخ فاضية البنود — ما نمسحش اللي اتحمّل).
  useEffect(() => {
    setActiveInvoice((prev) => {
      if (!invoice) return invoice;
      if (
        prev &&
        prev.id === invoice.id &&
        Array.isArray(prev.items) && prev.items.length > 0 &&
        (!Array.isArray(invoice.items) || invoice.items.length === 0)
      ) {
        return { ...invoice, items: prev.items };
      }
      return invoice;
    });
  }, [invoice]);

  // تحميل البنود عند الفتح: نسخة السياق المحلية ← السيرفر ← طابور المعلّقة.
  const invoiceId = invoice?.id;
  useEffect(() => {
    if (!isOpen || !invoiceId) return;
    const base = activeInvoice || invoice;
    if (base && Array.isArray(base.items) && base.items.length > 0) return;
    let cancelled = false;
    setItemsLoading(true);
    (async () => {
      try {
        const applyItems = (items: Invoice['items']) => {
          if (cancelled || !items?.length) return false;
          setActiveInvoice((prev) => {
            const target = prev && prev.id === invoiceId ? prev : invoice;
            if (!target || target.id !== invoiceId) return prev;
            return { ...target, items } as Invoice;
          });
          return true;
        };

        const local = (invoices || []).find((i) => i.id === invoiceId);
        if (applyItems(local?.items)) return;

        const row: any = await fetchInvoiceRowById(invoiceId);
        if (cancelled || !row) {
          // آخر احتياط: طابور الفواتير المعلّقة محليًا (لسه ما اتزامنتش للسيرفر)
          const pending = await idbGet<Invoice[]>(STORAGE_KEYS.PENDING_INVOICES).catch(() => null);
          const found = pending?.find((i) => i.id === invoiceId);
          applyItems(found?.items);
          return;
        }
        const items = Array.isArray(row.items)
          ? row.items
          : typeof row.items === 'string'
            ? (() => { try { return JSON.parse(row.items); } catch { return []; } })()
            : [];
        if (!applyItems(items)) {
          const pending = await idbGet<Invoice[]>(STORAGE_KEYS.PENDING_INVOICES).catch(() => null);
          const found = pending?.find((i) => i.id === invoiceId);
          applyItems(found?.items);
        }
      } catch {
        // تجاهل: بنعرض الموجود مع رسالة حالة واضحة تحت
      } finally {
        if (!cancelled) setItemsLoading(false);
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, invoiceId]);

  // سحب بنود Dynamics المعتمدة من طابور السيرفر عند وجود أمر بيع مسجل.
  const dynInvoiceId = invoice?.id;
  const dynOrderNo = (activeInvoice || invoice)?.dynamicsOrderNo;
  const dynStatus = String((activeInvoice || invoice)?.dynamicsStatus || '').toLowerCase();
  const canSeeBarcodeInModal = currentUser?.role === 'developer';
  const loadDynStatus = async (announceChange: boolean): Promise<boolean> => {
    if (!dynInvoiceId) return false;
    try {
      const st = await fetchInvoiceDispatchStatus(dynInvoiceId);
      if (!st) return false;
      const rawLines: any[] = Array.isArray(st.lines) ? st.lines : [];
      // الباركود للمطور بس: بنشيله محليًا لأي دور تاني (دفاع إضافي فوق حماية السيرفر).
      const lines = canSeeBarcodeInModal
        ? rawLines
        : rawLines.map((l: any) => { const { barcode, ...rest } = l || {}; return rest; });
      const total = st.order_total !== null && st.order_total !== undefined ? Number(st.order_total) : null;
      const so = st.sales_order ? String(st.sales_order) : null;
      const snapshot = JSON.stringify({ lines, total, so });
      const changed = dynSnapshotRef.current !== null && dynSnapshotRef.current !== snapshot;
      dynSnapshotRef.current = snapshot;
      setDynLines(lines);
      setDynTotal(total);
      setDynSalesOrder(so);
      if (announceChange && changed) {
        setDynNotice('🔔 وصل تحديث جديد من Dynamics وتم تحديث البنود والإجمالي أعلاه.');
      }
      return changed;
    } catch {
      return false;
    }
  };
  useEffect(() => {
    if (!isOpen || !dynInvoiceId) return;
    if (!dynOrderNo && !['sent', 'needs_review', 'pending_confirmation', 'unverified'].includes(dynStatus)) {
      setDynLines(null);
      setDynTotal(null);
      setDynSalesOrder(null);
      dynSnapshotRef.current = null;
      return;
    }
    dynSnapshotRef.current = null;
    let cancelled = false;
    void loadDynStatus(false).then(() => { if (cancelled) return; });
    // استطلاع صامت: أي تعديل بيتم على Dynamics/من التطبيق بيظهر هنا بإشعار.
    // التاب في الخلفية = مفيش استطلاع (بيوفّر استهلاك Supabase لو المودال اتساب مفتوح).
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void loadDynStatus(true);
    }, 30_000);
    return () => { cancelled = true; clearInterval(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, dynInvoiceId, dynOrderNo, dynStatus]);

  // «تحديث من Dynamics»: فحص فعلي بالمرجع + إعادة قراءة البنود + حكم المطابقة.
  const refreshDynamics = async () => {
    if (!dynInvoiceId || dynBusy || typeof lookupDynamicsOrder !== 'function') return;
    setDynBusy(true);
    setDynNotice(null);
    try {
      const before = dynSnapshotRef.current;
      const res: any = await lookupDynamicsOrder(dynInvoiceId);
      const changed = await loadDynStatus(false);
      if (res?.found === true) {
        setDynNotice(changed || before !== dynSnapshotRef.current
          ? '✅ تم التحديث من Dynamics — البنود والإجمالي محدثان الآن.'
          : '✅ لا يوجد اختلاف — فاتورة التطبيق مطابقة لـ Dynamics بالكامل.');
      } else if (res?.found === false) {
        setDynNotice('لا يوجد أمر بيع في Dynamics بهذا المرجع بعد — الفحص هيبان عند الإنشاء.');
      } else {
        setDynNotice(res?.message || 'تعذر التحديث الآن — حاول مرة أخرى.');
        await loadDynStatus(false);
      }
    } finally {
      setDynBusy(false);
    }
  };

  const currentInv = activeInvoice || invoice;
  const effectiveCompanyInfo = currentInv && getCompanyInfoForBranch
    ? getCompanyInfoForBranch(currentInv.branchName)
    : companyInfo;
  const items = currentInv?.items || [];

  const say = (msg: string) => {
    setNotice(msg);
    setTimeout(() => setNotice(null), 4000);
  };

  const guardItemsReady = (): boolean => {
    if (items.length === 0) {
      say(itemsLoading ? 'جاري تحميل بنود الفاتورة…' : 'بنود هذه الفاتورة غير متاحة بعد — أعد فتح المعاينة.');
      return false;
    }
    return true;
  };

  const handleDownloadPDF = async () => {
    if (!currentInv || !guardItemsReady()) return;
    setBusy('pdf');
    try {
      await downloadInvoicePDF(currentInv);
      say(`تم تنزيل ملف PDF للفاتورة #${currentInv.invoiceNumber} بنجاح!`);
    } catch (e) {
      console.error('Download PDF error:', e);
      say('تعذّر توليد ملف PDF — حاول مرة أخرى.');
    } finally {
      setBusy(null);
    }
  };

  const handleDownloadExcel = () => {
    if (!currentInv || !guardItemsReady()) return;
    setBusy('excel');
    try {
      exportInvoiceForERP(currentInv);
      say(`تم تنزيل ملف Excel للفاتورة #${currentInv.invoiceNumber} بنجاح!`);
    } catch (e) {
      console.error('Download Excel error:', e);
      say('تعذّر توليد ملف Excel — حاول مرة أخرى.');
    } finally {
      setBusy(null);
    }
  };

  const handlePrint = () => {
    const source = document.getElementById('printable-invoice');
    if (!source) {
      window.print();
      return;
    }
    const printRoot = document.createElement('div');
    printRoot.id = 'invoice-print-root';
    [
      { label: 'نسخة العميل', internal: false },
      { label: 'نسخة المندوب', internal: true },
    ].forEach(({ label, internal }) => {
      const copy = source.cloneNode(true) as HTMLElement;
      copy.removeAttribute('id');
      copy.classList.add('invoice-print-copy');
      copy.dataset.copyLabel = label;
      if (!internal) copy.querySelectorAll('[data-internal-only]').forEach((node) => node.remove());
      printRoot.appendChild(copy);
    });
    document.body.appendChild(printRoot);
    const cleanup = () => {
      printRoot.remove();
      window.removeEventListener('afterprint', cleanup);
    };
    window.addEventListener('afterprint', cleanup);
    window.print();
    window.setTimeout(cleanup, 1000);
  };

  if (!isOpen || !currentInv) return null;

  const smallLabel = (it: Invoice['items'][number]) => smallUnitLabel(it.smallUnit);
  const smallAbbr = (it: Invoice['items'][number]) => (smallUnitLabel(it.smallUnit) === 'طقم' ? 'ط' : 'ق');
  const countText = [
    currentInv.totalCartons ? `${currentInv.totalCartons} كرتونة` : '',
    currentInv.totalPieces ? `${currentInv.totalPieces} وحدة` : '',
  ].filter(Boolean).join(' • ');

  // حالة أمر البيع الإجمالية من حالات سطور Dynamics + أسطر ناقصة في Dynamics.
  const dynLineStatusLabel = (s?: string): string => {
    const v = String(s || '').trim().toLowerCase();
    if (!v) return '—';
    if (v.includes('invoic')) return 'تمت الفوترة النهائية';
    if (v.includes('deliver')) return 'تم الشحن للعميل';
    if (v.includes('backorder')) return 'محجوز — لم يُشحن بعد';
    if (v.includes('open')) return 'مفتوح';
    return String(s).trim();
  };
  const dynStatuses = (dynLines || []).map((l: any) => String(l.status ?? '').trim().toLowerCase());
  const dynOrderStatusLabel = dynLines && dynLines.length > 0
    ? dynStatuses.every((s) => s.includes('invoic'))
      ? 'تمت الفوترة النهائية في Dynamics'
      : dynStatuses.every((s) => s.includes('deliver') || s.includes('invoic'))
        ? 'تم الشحن للعميل'
        : dynStatuses.some((s) => s.includes('deliver') || s.includes('invoic'))
          ? 'شحن جزئي'
          : dynStatuses.some((s) => s.includes('backorder'))
            ? 'محجوز (فاتورة حجز)'
            : null
    : null;

  // ── مطابقة متدرجة: كود+وحدة+لون+حجم ← كود+وحدة ← كود ← كود موحد ← اسم (احتياط) ──
  const dynMatchNorm = (s?: string | null): string =>
    normalizeArabicText(String(s || '')).trim().toLowerCase();
  const dynCodeNorm = (s?: string | null): string =>
    String(s || '').trim().replace(/^#/, '').toLowerCase();
  const dynUnitNorm = (s?: string | null): string => {
    const raw = String(s || '');
    if (/طقم|set/i.test(raw)) return 'set';
    if (/قطعة|قطع|حبة|piece/i.test(raw)) return 'piece';
    if (/كرتونة|كرتون|carton/i.test(raw)) return 'carton';
    return dynMatchNorm(raw);
  };
  const localMatchRows = items.map((it) => ({
    raw: it,
    code: dynCodeNorm(it.productCode),
    unified: dynCodeNorm((it as any).unifiedCode),
    name: dynMatchNorm(it.productName),
    color: dynMatchNorm(it.color || (it as any).product?.color),
    size: dynMatchNorm((it as any).size || (it as any).product?.size),
    barcode: String((it as any).barcode || (it as any).product?.barcode || '').trim(),
    unit: dynUnitNorm(invoiceItemUnitLabel(it)),
    qty: Number((it as any).totalUnits ?? (it as any).totalPieces ?? (((it as any).cartonCount || 0) + ((it as any).pieceCount || 0))),
    price: Number((it as any).unitPrice ?? (it as any).appliedPrice ?? (it as any).pricePerPiece ?? NaN),
  }));
  const dynColorSizePresent =
    (dynLines || []).some((l: any) => l.color || l.size) ||
    localMatchRows.some((r) => r.color || r.size);
  const dynBarcodePresent =
    (dynLines || []).some((l: any) => l.barcode) ||
    localMatchRows.some((r) => r.barcode);
  const usedLocalIdx = new Set<number>();
  const dynMatches: Array<{
    localIdx: number | null;
    matchedBy: string;
    qtyDiff: boolean;
    priceDiff: boolean;
  }> = (dynLines || []).map((l: any) => {
    const code = dynCodeNorm(l.item_number ?? l.itemNumber);
    const unit = dynUnitNorm(l.unit);
    const color = dynMatchNorm(l.color);
    const size = dynMatchNorm(l.size);
    const name = dynMatchNorm(l.description);
    const dynQty = Number(l.ordered_sales_quantity ?? l.quantity ?? NaN);
    const dynPrice = Number(l.unit_price ?? NaN);
    const findIdx = (pred: (r: (typeof localMatchRows)[number]) => boolean): number => {
      for (let i = 0; i < localMatchRows.length; i++) {
        if (!usedLocalIdx.has(i) && pred(localMatchRows[i])) return i;
      }
      return -1;
    };
    const colorSizeOk = (r: (typeof localMatchRows)[number]) =>
      (!color || !r.color || color === r.color) && (!size || !r.size || size === r.size);
    const dynBarcode = String(l.barcode ?? '').trim();
    // الباركود أولًا: فريد لكل مقاس/متغير — بيحسم السطر الصح حتى لو الكود متكرر.
    let idx = dynBarcode ? findIdx((r) => r.barcode === dynBarcode) : -1;
    let matchedBy = 'barcode';
    if (idx < 0) { idx = findIdx((r) => r.code === code && r.unit === unit && colorSizeOk(r)); matchedBy = 'code+unit'; }
    if (idx < 0) { idx = findIdx((r) => r.unified === code && code !== '' && r.unit === unit && colorSizeOk(r)); matchedBy = 'unified+unit'; }
    if (idx < 0) { idx = findIdx((r) => r.code === code && r.unit === unit); matchedBy = 'code+unit'; }
    if (idx < 0) { idx = findIdx((r) => r.code === code); matchedBy = 'code'; }
    if (idx < 0 && name) { idx = findIdx((r) => r.name === name && colorSizeOk(r)); matchedBy = 'name'; }
    if (idx < 0 && name) { idx = findIdx((r) => r.name !== '' && (r.name.includes(name) || name.includes(r.name))); matchedBy = 'name~'; }
    if (idx < 0) return { localIdx: null, matchedBy: '', qtyDiff: false, priceDiff: false };
    usedLocalIdx.add(idx);
    const loc = localMatchRows[idx];
    return {
      localIdx: idx,
      matchedBy,
      qtyDiff: Number.isFinite(dynQty) && Number.isFinite(loc.qty) && Math.abs(dynQty - loc.qty) > 0.001,
      priceDiff: Number.isFinite(dynPrice) && Number.isFinite(loc.price) && Math.abs(dynPrice - loc.price) > 0.01,
    };
  });
  const missingLocalIdxs = localMatchRows
    .map((_, i) => i)
    .filter((i) => !usedLocalIdx.has(i));
  const dynMatchSummary = {
    matched: dynMatches.filter((m) => m.localIdx !== null && !m.qtyDiff && !m.priceDiff).length,
    diffs: dynMatches.filter((m) => m.localIdx !== null && (m.qtyDiff || m.priceDiff)).length,
    extra: dynMatches.filter((m) => m.localIdx === null).length,
    missing: missingLocalIdxs.length,
  };
  // إجمالي Dynamics: من رد الفلو/الطلبية، أو مجموع البنود (سعر×كمية احتياط/سطر).
  const dynLineAmount = (l: any): number => {
    const la = Number(l?.line_amount);
    if (Number.isFinite(la)) return la;
    const p = Number(l?.unit_price);
    const q = Number(l?.ordered_sales_quantity ?? l?.quantity);
    return Number.isFinite(p) && Number.isFinite(q) ? p * q : 0;
  };
  const dynSumLines = (dynLines || []).reduce((s: number, l: any) => s + dynLineAmount(l), 0);
  const dynGrandTotal: number | null =
    dynTotal ?? currentInv?.dynamicsGrandTotal ?? (dynLines && dynLines.length > 0 ? dynSumLines : null);
  // تفاصيل المطابقة (باركود/كود/وحدة/مسمى سطر بسطر) للمطور فقط — للتأكد من صحة الأصناف والباركودات.
  // باقي الأدوار بيشوفوا الشريط المبسط بس (رقم أمر البيع + الإجمالي + حكم: مطابقة/اختلاف).
  const isDeveloperView = currentUser?.role === 'developer';
  const showDynPanel = Boolean(
    isDeveloperView &&
    ((dynLines && dynLines.length > 0) || dynSalesOrder || currentInv?.dynamicsOrderNo || dynGrandTotal !== null),
  );

  // لقطة الموقف المالي وقت إصدار الفاتورة (من بيانات العميل في الشيت)
  const balanceBefore = Number(currentInv.customerBalanceBefore || 0);
  const grandTotal = Number(currentInv.estimatedGrandTotal || 0);
  const balanceAfter = balanceBefore + grandTotal;
  const creditLimit = Number(currentInv.customerCreditLimit || 0);
  const overdueAmount = Number(currentInv.customerOverdueBalance || 0);
  const downPayment = Number(currentInv.requiredDownPayment || 0);

  return (
    <div className="fixed inset-0 z-50 flex p-2 sm:p-4 bg-black/60 overflow-hidden" onClick={onClose}>
      <div
        className="m-auto bg-[var(--einv-paper)] text-[var(--einv-ink)] w-full max-w-4xl max-h-full flex flex-col rounded-2xl shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="معاينة أمر البيع"
      >
        {/* ===== الهيدر ===== */}
        <div
          className="shrink-0 flex items-start justify-between gap-3 px-4 sm:px-6 pt-4 pb-3 border-b border-[var(--einv-line)]"
          style={stageHeaderGradient(currentInv.status)
            ? { background: stageHeaderGradient(currentInv.status), color: '#ffffff' }
            : undefined}
        >
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-base sm:text-lg font-black">معاينة أمر البيع</h3>
              <span
                className="text-[11px] font-black font-mono bg-[var(--einv-chip)] border border-[var(--einv-line)] rounded-full px-2.5 py-0.5"
                style={stageHeaderGradient(currentInv.status)
                  ? { background: 'rgba(255,255,255,.18)', borderColor: 'rgba(255,255,255,.35)', color: '#ffffff' }
                  : undefined}
              >
                #{currentInv.invoiceNumber}
              </span>
              <span
                className="text-[10px] font-extrabold bg-[var(--einv-chip)] border border-[var(--einv-line)] rounded-full px-2 py-0.5"
                style={stageHeaderGradient(currentInv.status)
                  ? { background: 'rgba(255,255,255,.18)', borderColor: 'rgba(255,255,255,.35)', color: '#ffffff' }
                  : undefined}
              >
                {currentInv.status}
              </span>
              {currentInv.dynamicsOrderNo && (
                <span className="text-[10px] font-extrabold bg-emerald-50 text-emerald-700 border border-emerald-200 rounded-full px-2 py-0.5">
                  Dynamics: {currentInv.dynamicsOrderNo}
                </span>
              )}
            </div>
            <p
              className="text-[11px] font-bold text-[var(--einv-muted)] mt-1 truncate"
              style={stageHeaderGradient(currentInv.status) ? { color: 'rgba(255,255,255,.88)' } : undefined}
            >
              العميل: <b>{currentInv.customerName || '—'}</b>
              {currentInv.customerCode ? ` • كود: ${currentInv.customerCode}` : ''}
              {currentInv.branchName ? ` • ${currentInv.branchName}` : ''}
              {` • ${formatArabicDate(currentInv.date)}`}
              {currentInv.repName ? ` • المندوب: ${currentInv.repName}` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق"
            className="shrink-0 w-9 h-9 rounded-xl bg-[var(--einv-chip)] border border-[var(--einv-line)] flex items-center justify-center cursor-pointer hover:opacity-80 transition"
            style={stageHeaderGradient(currentInv.status)
              ? { background: 'rgba(255,255,255,.16)', borderColor: 'rgba(255,255,255,.35)', color: '#ffffff' }
              : undefined}
          >
            <X size={17} />
          </button>
        </div>

        {/* ===== جسم الفاتورة (قابل للطباعة) — منطقة تمرير داخلية ===== */}
        <div className="overflow-y-auto flex-1 min-h-0">
        <div id="printable-invoice" className="px-4 sm:px-6 py-4">
          <div className="flex items-center justify-between gap-3 pb-3 border-b-2 border-[var(--einv-line)]">
            <div>
              <div className="font-black text-sm">{effectiveCompanyInfo?.nameArabic || effectiveCompanyInfo?.name || 'شركة دريم للتجارة والتوزيع'}</div>
              <div className="text-[10px] font-bold text-[var(--einv-muted)]">
                س.ت: {effectiveCompanyInfo?.commercialRegister || '184920 - الجيزة'}
                {' '}• ب.ض: {effectiveCompanyInfo?.taxNumber || '200-482-991'}
                {' '}• الخط الساخن: {effectiveCompanyInfo?.customerService || '19000'}
              </div>
            </div>
            <div className="text-left shrink-0">
              <div className="text-[10px] font-bold text-[var(--einv-muted)]">رقم أمر البيع</div>
              <div className="font-black font-mono text-sm">{currentInv.invoiceNumber}</div>
            </div>
          </div>

          {/* بنود الفاتورة — جدول للشاشات الكبيرة */}
          <div className="einv-items-scroll hidden sm:block mt-3 border border-[var(--einv-line)] rounded-2xl overflow-x-auto overflow-y-auto max-h-[44dvh]">
            <table className="w-full text-right text-xs">
              <thead className="bg-slate-900 text-white font-bold">
                <tr>
                  <th className="p-2.5 text-center w-8">م</th>
                  <th className="p-2.5 text-right">كود الصنف</th>
                  <th className="p-2.5 text-right">الصنف</th>
                  <th className="p-2.5 text-center">الوحدة</th>
                  <th className="p-2.5 text-center">الشدة</th>
                  <th className="p-2.5 text-center">الكمية</th>
                  <th className="p-2.5 text-left">سعر الوحدة</th>
                  <th className="p-2.5 text-left">الإجمالي</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--einv-line)]">
                {items.map((item, index) => {
                  const cQty = item.cartonQuantity || 1;
                  const pPrice = item.pricePerPiece || (cQty > 0 ? Math.round((item.pricePerCarton / cQty) * 100) / 100 : item.pricePerCarton);
                  return (
                    <tr key={index} className={index % 2 === 0 ? 'bg-[var(--einv-paper)]' : 'bg-[var(--einv-card)]'}>
                      <td className="p-2.5 text-center font-mono text-[11px] text-[var(--einv-soft)]">{index + 1}</td>
                      <td className="p-2.5 font-black font-mono">
                        {item.productCode}
                        {item.unifiedCode ? <span className="block text-[10px] font-bold text-[var(--einv-muted)]">#{String(item.unifiedCode).replace(/^#/, '')}</span> : null}
                      </td>
                      <td className="p-2.5 font-bold">
                        {item.productName}
                        {item.color ? <span className="text-[11px] font-medium text-[var(--einv-muted)]"> ({item.color})</span> : null}
                      </td>
                      <td className="p-2.5 text-center font-bold">{invoiceItemUnitLabel(item)}</td>
                      <td className="p-2.5 text-center font-bold">{cQty} {smallAbbr(item)}</td>
                      <td className="p-2.5 text-center font-black">
                        {item.cartonCount > 0 ? `${item.cartonCount} ك` : ''}
                        {item.cartonCount > 0 && item.pieceCount > 0 ? ' + ' : ''}
                        {item.pieceCount > 0 ? `${item.pieceCount} ${smallAbbr(item)}` : ''}
                        {!item.cartonCount && !item.pieceCount ? '—' : ''}
                      </td>
                      <td className="p-2.5 text-left font-mono">{formatCurrency(pPrice)}</td>
                      <td className="p-2.5 text-left font-black font-mono">{formatCurrency(item.netTotal)}</td>
                    </tr>
                  );
                })}
                {items.length === 0 && (
                  <tr>
                    <td colSpan={8} className="p-6 text-center text-[var(--einv-muted)] font-bold text-xs">
                      {itemsLoading ? 'جاري تحميل بنود الفاتورة…' : 'لا توجد بنود مسجلة لهذه الفاتورة'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {/* بنود الفاتورة — كروت للموبايل */}
          <div className="einv-items-scroll sm:hidden mt-3 space-y-2 max-h-[44dvh] overflow-y-auto pe-1">
            {items.map((item, index) => (
              <div key={index} className="border border-[var(--einv-line)] rounded-xl p-3 bg-[var(--einv-card)]">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-black text-xs">{item.productName}</span>
                  <span className="font-mono font-black text-xs">{formatCurrency(item.netTotal)}</span>
                </div>
                <div className="text-[10px] font-bold text-[var(--einv-muted)] mt-1">
                  كود: <span className="font-mono">{item.productCode}</span>
                  {' '}• الكمية: {item.cartonCount > 0 ? `${item.cartonCount} ك` : ''}{item.cartonCount > 0 && item.pieceCount > 0 ? ' + ' : ''}{item.pieceCount > 0 ? `${item.pieceCount} ${smallLabel(item)}` : ''}
                  {' '}• الوحدة: {invoiceItemUnitLabel(item)}
                  {' '}• سعر {smallLabel(item)}: {formatCurrency(item.pricePerPiece || 0)}
                </div>
              </div>
            ))}
            {items.length === 0 && (
              <div className="border border-dashed border-[var(--einv-line)] rounded-xl p-5 text-center text-[var(--einv-muted)] font-bold text-xs">
                {itemsLoading
                  ? <span className="inline-flex items-center gap-2"><Loader2 size={14} className="animate-spin" /> جاري تحميل بنود الفاتورة…</span>
                  : 'لا توجد بنود مسجلة لهذه الفاتورة'}
              </div>
            )}
          </div>

          {/* الإجماليات */}
          <div className="mt-4 flex flex-col items-end gap-1 text-xs font-bold">
            {countText && <div className="text-[var(--einv-muted)]">إجمالي الكميات: <b className="text-[var(--einv-ink)]">{countText}</b></div>}
            <div>المجموع الفرعي: <b className="font-mono">{formatCurrency(currentInv.subtotal || 0)}</b></div>
            {(currentInv.discountAmount || 0) > 0 && (
              <div>الخصم: <b className="font-mono text-emerald-700">− {formatCurrency(currentInv.discountAmount || 0)}</b></div>
            )}
            {(currentInv.taxAmount || 0) > 0 && (
              <div>الضريبة: <b className="font-mono">{formatCurrency(currentInv.taxAmount || 0)}</b></div>
            )}
            <div className="text-base font-black mt-1">
              الإجمالي المستحق: <span className="font-mono text-emerald-700">{formatCurrency(currentInv.estimatedGrandTotal || 0)}</span>
            </div>
          </div>

          {/* شريط حالة Dynamics المبسط — بيظهر للمندوب والمشرف والإدارة (من غير باركود/تفاصيل مطابقة). */}
          {(currentInv.dynamicsOrderNo || dynSalesOrder) && (
            <div className="mt-4 rounded-2xl border border-emerald-300 bg-emerald-50 dark:bg-emerald-500/10 px-3 py-2 flex items-center justify-between gap-2 flex-wrap">
              <div className="text-[11px] font-black text-emerald-900 dark:text-emerald-200">
                ✅ أمر بيع Dynamics: <span className="font-mono">{dynSalesOrder || currentInv.dynamicsOrderNo}</span>
                {dynGrandTotal !== null && <> • الإجمالي المعتمد: <b className="font-mono">{formatCurrency(dynGrandTotal)}</b></>}
                {dynOrderStatusLabel && <> • {dynOrderStatusLabel}</>}
                {dynLines && dynLines.length > 0 && (
                  <> • {dynMatchSummary.diffs === 0 && dynMatchSummary.missing === 0 && dynMatchSummary.extra === 0
                    ? 'الفاتورة مطابقة بالكامل مع Dynamics ✅ لا يوجد اختلاف'
                    : '⚠️ توجد فروق عن Dynamics — راجع الإدارة'}</>
                )}
              </div>
              {canSeeD365EditUI(currentUser?.role) && (currentUser?.role === 'admin' || currentUser?.role === 'developer') && currentInv.dynamicsOrderNo && (
                <button
                  type="button"
                  onClick={() => {
                    try { localStorage.setItem('d365_audit_open_order', currentInv.id); } catch { /* ignore */ }
                    window.dispatchEvent(new CustomEvent('tantawy:navigate-audit'));
                    onClose();
                  }}
                  className="px-3 py-1.5 rounded-xl bg-blue-600 text-white text-[11px] font-black shrink-0"
                >
                  ✏️ تعديل أمر البيع في Dynamics
                </button>
              )}
              <button type="button" disabled={dynBusy} onClick={() => void refreshDynamics()} className="px-3 py-1.5 rounded-xl bg-emerald-600 text-white text-[11px] font-black disabled:opacity-50 shrink-0">
                {dynBusy ? 'جاري التحديث…' : '🔄 تحديث من Dynamics'}
              </button>
            </div>
          )}
          {dynNotice && (
            <div className="mt-2 text-[11px] font-bold rounded-xl border border-indigo-200 bg-indigo-50 dark:bg-indigo-500/10 text-indigo-900 dark:text-indigo-200 px-3 py-2">
              {dynNotice}
            </div>
          )}

          {/* فاتورة Dynamics المعتمدة (تفاصيل المطابقة للمطور بس): البنود والإجمالي كما هما مسجلان فعليًا على أمر البيع،
              مع مطابقة كل سطر بالمبدئي فوق (سعر/كمية). فاتورة الحجز الرسمية بتتبع لاحقًا من النظام. */}
          {showDynPanel && (
            <div className="mt-4 border border-emerald-300 rounded-2xl overflow-hidden">
              <div className="bg-emerald-50 px-3 py-2 flex items-center justify-between gap-2 flex-wrap">
                <div className="text-xs font-black text-emerald-900">
                  فاتورة Dynamics المعتمدة والمسجلة للعميل
                  {(dynSalesOrder || currentInv.dynamicsOrderNo) && (
                    <span className="font-mono font-black"> • {(dynSalesOrder || currentInv.dynamicsOrderNo)}</span>
                  )}
                </div>
                <div className="text-[10px] font-bold text-emerald-700 flex items-center gap-2 flex-wrap">
                  {dynOrderStatusLabel && (
                    <span className="px-2 py-0.5 rounded-full bg-white border border-emerald-300 text-emerald-800 font-black">{dynOrderStatusLabel}</span>
                  )}
                  {dynGrandTotal !== null && <span>إجمالي Dynamics: {formatCurrency(dynGrandTotal)}</span>}
                </div>
              </div>
              {dynLines && dynLines.length > 0 && (
                <div className="px-3 py-1.5 bg-[var(--einv-card)] border-b border-[var(--einv-line)] text-[10.5px] font-black flex flex-wrap gap-x-3 gap-y-1">
                  <span className="text-emerald-700">✅ أسطر متطابقة: {dynMatchSummary.matched}</span>
                  <span className="text-amber-700">⚠️ فروق (كمية/سعر): {dynMatchSummary.diffs}</span>
                  <span className="text-rose-700">❌ ناقص في Dynamics: {dynMatchSummary.missing}</span>
                  <span className="text-indigo-700">➕ موجود في Dynamics فقط: {dynMatchSummary.extra}</span>
                </div>
              )}
              {dynLines && dynLines.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="w-full text-right text-[11px]">
                  <thead className="bg-slate-900 text-white font-bold">
                    <tr>
                      <th className="p-2 text-center">م</th>
                      <th className="p-2 text-right">كود الصنف</th>
                      <th className="p-2 text-right">الصنف</th>
                      {dynColorSizePresent && <th className="p-2 text-center">اللون</th>}
                      {dynColorSizePresent && <th className="p-2 text-center">الحجم</th>}
                      {dynBarcodePresent && <th className="p-2 text-center">باركود</th>}
                      <th className="p-2 text-center">الوحدة</th>
                      <th className="p-2 text-center">الكمية (تطبيق / Dynamics)</th>
                      <th className="p-2 text-left">السعر (تطبيق / Dynamics)</th>
                      <th className="p-2 text-left">الإجمالي</th>
                      <th className="p-2 text-center">حالة الصنف</th>
                      <th className="p-2 text-center">المطابقة بالمبدئي</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--einv-line)]">
                    {dynLines.map((l: any, i: number) => {
                      const code = String(l.item_number ?? l.itemNumber ?? '').trim();
                      const match = dynMatches[i];
                      const localRow = match && match.localIdx !== null ? localMatchRows[match.localIdx] : null;
                      const local = localRow?.raw ?? null;
                      const dynQty = Number(l.ordered_sales_quantity ?? l.quantity ?? NaN);
                      const dynPrice = Number(l.unit_price ?? NaN);
                      const localPrice = localRow ? localRow.price : NaN;
                      const localQty = localRow ? localRow.qty : NaN;
                      const priceDiff = Boolean(match?.priceDiff);
                      const qtyDiff = Boolean(match?.qtyDiff);
                      const dynBarcode = String(l.barcode ?? '').trim();
                      const localBarcode = String(localRow?.barcode ?? '').trim();
                      const barcodeDiff = Boolean(dynBarcode && localBarcode && dynBarcode !== localBarcode);
                      const codeOfLocal = localRow ? String((localRow.raw as any).productCode || '').trim() : '';
                      const codeDiff = Boolean(local && code && codeOfLocal && code.toLowerCase() !== codeOfLocal.toLowerCase());
                      const badge = !local
                        ? <span className="px-1.5 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200 font-black text-[9px]">➕ موجود في Dynamics فقط</span>
                        : barcodeDiff
                          ? <span className="px-1.5 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200 font-black text-[9px]">⚠️ الكود مطابق والباركود مختلف</span>
                          : codeDiff
                            ? <span className="px-1.5 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200 font-black text-[9px]">⚠️ الباركود مطابق والكود مختلف</span>
                            : priceDiff || qtyDiff
                              ? <span className="px-1.5 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200 font-black text-[9px]">⚠️ {[qtyDiff ? 'فرق كمية' : '', priceDiff ? 'فرق سعر' : ''].filter(Boolean).join(' + ')}</span>
                              : match?.matchedBy === 'name' || match?.matchedBy === 'name~'
                                ? <span className="px-1.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 font-black text-[9px]">✅ مطابق بالاسم</span>
                                : <span className="px-1.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 font-black text-[9px]">✅ مطابق</span>;
                      const reason = !local
                        ? 'موجودة في Dynamics ومش في طلب التطبيق'
                        : barcodeDiff
                          ? 'الكود متطابق والباركود مختلف — غالبًا مقاس/متغير تاني: راجع الصنف في التطبيق'
                          : codeDiff
                            ? 'الباركود متطابق والكود مختلف — كود الصنف في التطبيق غلط'
                            : qtyDiff || priceDiff
                              ? [qtyDiff ? 'الكمية المسجلة مختلفة' : '', priceDiff ? 'السعر المسجل مختلف' : ''].filter(Boolean).join(' + ')
                              : match?.matchedBy === 'name' || match?.matchedBy === 'name~'
                                ? 'اتطابقت بالاسم (الكود/الوحدة مختلفين)'
                                : 'اتسجلت مطابقة';
                      return (
                        <tr key={i} className={i % 2 === 0 ? 'bg-[var(--einv-paper)]' : 'bg-[var(--einv-card)]'}>
                          <td className="p-2 text-center font-mono text-[10px] text-[var(--einv-soft)]">{i + 1}</td>
                          <td className="p-2 font-black font-mono">{code || '—'}</td>
                          <td className="p-2 font-bold">{String(l.description ?? '')}</td>
                          {dynColorSizePresent && (
                            <>
                              <td className="p-2 text-center font-bold">{String(l.color ?? localRow?.color ?? '—') || '—'}</td>
                              <td className="p-2 text-center font-bold">{String(l.size ?? localRow?.size ?? '—') || '—'}</td>
                            </>
                          )}
                          {dynBarcodePresent && (
                            <td className="p-2 text-center font-mono text-[10px]">{String(l.barcode ?? localRow?.barcode ?? '—').trim() || '—'}</td>
                          )}
                          <td className="p-2 text-center font-bold">{String(l.unit ?? '—')}</td>
                          <td className="p-2 text-center font-black" title="كمية التطبيق / كمية Dynamics">
                            {local ? `${Number.isFinite(localQty) ? localQty : '—'} / ${Number.isFinite(dynQty) ? dynQty : '—'}` : (Number.isFinite(dynQty) ? dynQty : '—')}
                          </td>
                          <td className="p-2 text-left font-mono" title="سعر التطبيق / سعر Dynamics">
                            {local && Number.isFinite(localPrice)
                              ? `${formatCurrency(localPrice)} / ${formatCurrency(Number.isFinite(dynPrice) ? dynPrice : 0)}`
                              : formatCurrency(Number.isFinite(dynPrice) ? dynPrice : 0)}
                          </td>
                          <td className="p-2 text-left font-black font-mono">{formatCurrency(Number(l.line_amount ?? 0))}</td>
                          <td className="p-2 text-center font-bold">{dynLineStatusLabel(l.status)}</td>
                          <td className="p-2 text-center">
                            {badge}
                            <div className="text-[9px] font-bold text-[var(--einv-muted)] mt-0.5">{reason}</div>
                          </td>
                        </tr>
                      );
                    })}
                    {missingLocalIdxs.map((idx, i) => {
                      const it = items[idx];
                      const locRow = localMatchRows[idx];
                      return (
                      <tr key={`missing-${i}`} className="bg-rose-50/60">
                        <td className="p-2 text-center font-mono text-[10px] text-[var(--einv-soft)]">—</td>
                        <td className="p-2 font-black font-mono">{it.productCode}</td>
                        <td className="p-2 font-bold">{it.productName}</td>
                        {dynColorSizePresent && (
                          <>
                            <td className="p-2 text-center font-bold">{locRow?.color || '—'}</td>
                            <td className="p-2 text-center font-bold">{locRow?.size || '—'}</td>
                          </>
                        )}
                        {dynBarcodePresent && (
                          <td className="p-2 text-center font-mono text-[10px]">{locRow?.barcode || '—'}</td>
                        )}
                        <td className="p-2 text-center font-bold">{invoiceItemUnitLabel(it)}</td>
                        <td className="p-2 text-center font-black">{Number((it as any).totalUnits ?? (it as any).totalPieces ?? (((it as any).cartonCount || 0) + ((it as any).pieceCount || 0))) || '—'} / —</td>
                        <td className="p-2 text-left font-mono">{formatCurrency(Number((it as any).unitPrice ?? (it as any).appliedPrice ?? (it as any).pricePerPiece ?? 0))} / —</td>
                        <td className="p-2 text-left font-black font-mono">{formatCurrency(Number((it as any).netTotal ?? 0))}</td>
                        <td className="p-2 text-center font-bold">—</td>
                        <td className="p-2 text-center">
                          <span className="px-1.5 py-0.5 rounded-full bg-rose-50 text-rose-700 border border-rose-200 font-black text-[9px]">❌ ناقص في Dynamics</span>
                          <div className="text-[9px] font-bold text-rose-600 mt-0.5">
                            {!it.productCode ? 'بدون كود صنف' : !locRow?.barcode ? 'بدون باركود مسجل — غالبًا اترفضت عند الإنشاء' : 'لم تظهر في بنود Dynamics المرجعة — راجع فلو الإنشاء'}
                          </div>
                        </td>
                      </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              ) : (
                <div className="px-3 py-3 text-[11px] font-bold text-[var(--einv-muted)] bg-[var(--einv-card)]">
                  بنود Dynamics وإجماليها لم يرجعا من الفلو بعد (وصل رقم الأمر بس) — دوس «فحص في Dynamics» من خط الطلبات مرة تانية لجلب البنود المسجلة فعليًا.
                </div>
              )}
              {dynGrandTotal !== null && (
                <div className="px-3 py-2 flex items-center justify-between gap-2 flex-wrap bg-[var(--einv-card)] border-t border-[var(--einv-line)] text-[11px] font-black">
                  <span>إجمالي التطبيق (مبدئي): <b className="font-mono">{formatCurrency(currentInv.estimatedGrandTotal || 0)}</b></span>
                  <span>إجمالي Dynamics: <b className="font-mono text-emerald-700">{formatCurrency(dynGrandTotal)}</b></span>
                  <span className={Math.abs(dynGrandTotal - (currentInv.estimatedGrandTotal || 0)) > 0.001 ? 'text-rose-700' : 'text-emerald-700'}>
                    الفرق: {formatCurrency(dynGrandTotal - (currentInv.estimatedGrandTotal || 0))}
                  </span>
                </div>
              )}
              <div className="px-3 py-1.5 text-[9.5px] font-bold text-[var(--einv-muted)] bg-[var(--einv-card)]">
                دي البنود والإجمالي كما هما مسجلان فعليًا على أمر البيع في Dynamics (فاتورة الحجز المعتمدة). البنود فوق دي النسخة المبدئية من التطبيق قبل الاعتماد — الفاتورة النهائية المسجلة بتتعمل في Dynamics عند الترحيل (Invoice ← Post) وتظهر حالتها «تمت الفوترة النهائية» هنا.
              </div>
            </div>
          )}
        </div>

        {showFinancials && (
          <div className="px-4 sm:px-6 pb-4" data-internal-only>
            <div className="rounded-2xl border border-[var(--einv-line)] bg-[var(--einv-card)] p-3">
              <div className="text-[11px] font-black mb-2 flex items-center gap-1.5">
                <Wallet size={13} /> الموقف المالي للعميل
              </div>
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 text-center">
                <div className="rounded-xl bg-[var(--einv-chip)] px-2 py-2">
                  <div className="text-[9.5px] font-bold text-[var(--einv-muted)]">طريقة الدفع</div>
                  <div className="text-xs font-black mt-0.5">{currentInv.paymentMethod || '—'}</div>
                </div>
                <div className="rounded-xl bg-[var(--einv-chip)] px-2 py-2">
                  <div className="text-[9.5px] font-bold text-[var(--einv-muted)]">المديونية قبل الفاتورة</div>
                  <div className="text-xs font-black mt-0.5 font-mono">{formatCurrency(balanceBefore)}</div>
                </div>
                <div className="rounded-xl bg-[var(--einv-chip)] px-2 py-2">
                  <div className="text-[9.5px] font-bold text-[var(--einv-muted)]">قيمة الفاتورة</div>
                  <div className="text-xs font-black mt-0.5 font-mono">{formatCurrency(grandTotal)}</div>
                </div>
                <div className="rounded-xl bg-[var(--einv-chip)] px-2 py-2">
                  <div className="text-[9.5px] font-bold text-[var(--einv-muted)]">المديونية بعد الفاتورة</div>
                  <div className="text-xs font-black mt-0.5 font-mono">{formatCurrency(balanceAfter)}</div>
                </div>
              </div>
              <div className="flex flex-wrap gap-x-4 gap-y-1 mt-2 text-[10.5px] font-bold text-[var(--einv-muted)]">
                <span>الحد الائتماني: <b className="text-[var(--einv-ink)]">{creditLimit > 0 ? formatCurrency(creditLimit) : 'كاش فقط (لا يوجد حد)'}</b></span>
                {overdueAmount > 0 && (
                  <span>متأخرات مستحقة: <b className="text-[var(--einv-ink)]">{formatCurrency(overdueAmount)}</b></span>
                )}
                {Boolean(currentInv.creditLimitExceeded) && (
                  <span className="text-rose-700">تجاوز الائتمان{downPayment > 0 ? ` — مطلوب مقدم ${formatCurrency(downPayment)}` : ''}</span>
                )}
              </div>
              {currentInv.notes && (
                <div className="text-[11px] font-bold text-[var(--einv-muted)] mt-2">ملاحظات: {currentInv.notes}</div>
              )}
            </div>
          </div>
        )}
        </div>

        {/* ===== أزرار التنزيل والطباعة ===== */}
        <div className="shrink-0 px-4 sm:px-6 py-3 border-t border-[var(--einv-line)] flex items-center gap-2 flex-wrap">
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void handleDownloadPDF()}
            className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-black cursor-pointer transition disabled:opacity-60"
          >
            {busy === 'pdf' ? <Loader2 size={14} className="animate-spin" /> : <FileText size={14} />}
            تحميل PDF
          </button>
          <button
            type="button"
            disabled={busy !== null}
            onClick={handleDownloadExcel}
            className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black cursor-pointer transition disabled:opacity-60"
          >
            {busy === 'excel' ? <Loader2 size={14} className="animate-spin" /> : <FileSpreadsheet size={14} />}
            تحميل Excel
          </button>
          <button
            type="button"
            onClick={handlePrint}
            className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-900 text-white text-xs font-black cursor-pointer transition"
          >
            <Printer size={14} />
            طباعة
          </button>
          <button
            type="button"
            onClick={() => setShowFinancials((v) => !v)}
            aria-expanded={showFinancials}
            className={`inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl text-xs font-black cursor-pointer transition border ${showFinancials ? 'bg-slate-800 text-white border-slate-800' : 'bg-[var(--einv-chip)] text-[var(--einv-ink)] border-[var(--einv-line)] hover:opacity-80'}`}
          >
            <Wallet size={14} />
            الموقف المالي
          </button>
          <span className="flex-1" />
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl border border-[var(--einv-line)] bg-[var(--app-card)] text-[var(--einv-ink)] text-xs font-black cursor-pointer hover:opacity-80 transition"
          >
            إغلاق
          </button>
        </div>

        {notice && (
          <div className="mx-4 sm:mx-6 mb-4 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 px-3 py-2 text-[11px] font-black flex items-center gap-2">
            <Package size={14} className="shrink-0" />
            <span>{notice}</span>
          </div>
        )}
      </div>
    </div>
  );
};

export default ElectronicInvoiceModal;
