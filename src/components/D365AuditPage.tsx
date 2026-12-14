import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ClipboardCheck, Download, Lock, Search } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { D365_EDIT_UI_ENABLED } from '../services/d365FeatureFlags';
import { editDynamicsOrder, fetchInvoiceDispatchStatus, type DynamicsEditChange } from '../services/d365PushQueueService';
import { fetchInvoiceRowById, supabase } from '../services/supabaseService';
import { invoiceItemUnitLabel } from '../services/productPricing';
import { formatCurrency } from '../services/invoiceService';
import {
  findDuplicateBarcodes,
  findDuplicateCodes,
  findMissingBarcodes,
  matchAuditLines,
  type AuditDynLine,
  type AuditLocalLine,
} from '../services/d365AuditMatching';
import type { Invoice } from '../types';

/**
 * صفحة مطابقة Dynamics للمطور/الدعم الفني فقط (تاب مقفول في allowedTabs
 * وبوابة أدوار هنا كمان). قراءة فقط: مقارنة أصناف التطبيق بأصناف Dynamics
 * سطر بسطر + فحص تكرار الأكواد/الباركودات في الكتالوج.
 */

const RESULT_BADGE: Record<string, string> = {
  matched: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  unconfirmed: 'bg-sky-50 text-sky-700 border-sky-200',
  barcode_diff: 'bg-amber-50 text-amber-700 border-amber-200',
  code_diff: 'bg-amber-50 text-amber-700 border-amber-200',
  unit_diff: 'bg-amber-50 text-amber-700 border-amber-200',
  qty_diff: 'bg-amber-50 text-amber-700 border-amber-200',
  price_diff: 'bg-amber-50 text-amber-700 border-amber-200',
  missing_in_dynamics: 'bg-rose-50 text-rose-700 border-rose-200',
  extra_in_dynamics: 'bg-indigo-50 text-indigo-700 border-indigo-200',
};

function downloadCsv(filename: string, rows: (string | number)[][]) {
  const esc = (v: string | number) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const csv = '\uFEFF' + rows.map((r) => r.map(esc).join(',')).join('\r\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

const qtyInSaleUnit = (it: any): number => {
  const unit = invoiceItemUnitLabel(it);
  if (unit === 'كرتونة') {
    if (Number(it.cartonCount) > 0) return Number(it.cartonCount);
    const q = Number(it.cartonQuantity) || 1;
    const total = Number(it.totalUnits ?? it.totalPieces ?? 0);
    return q > 0 ? total / q : total;
  }
  return Number(it.totalUnits ?? it.totalPieces ?? ((it.cartonCount || 0) + (it.pieceCount || 0))) || 0;
};

export const D365AuditPage: React.FC = () => {
  const { currentUser, invoices, products, recordAuditLog } = useApp() as any;
  const role = String(currentUser?.role || '');
  const isDeveloperView = role === 'developer' || role === 'technical_support';

  const [tab, setTab] = useState<'orders' | 'catalog' | 'items'>('orders');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [repFilter, setRepFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [audit, setAudit] = useState<{
    locals: AuditLocalLine[];
    dyns: AuditDynLine[];
    salesOrder: string | null;
    orderTotal: number | null;
    inv: Invoice;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [catalogSearch, setCatalogSearch] = useState('');
  // سجل أصناف Dynamics الواردة (باركود+كود+مسمى+وحدة) — مطابقة/جديد/اختلاف.
  const [itemsRows, setItemsRows] = useState<any[]>([]);
  const [itemsLoading, setItemsLoading] = useState(false);
  const [itemStatusFilter, setItemStatusFilter] = useState<'all' | 'verified' | 'new' | 'conflict' | 'missing_in_dynamics'>('all');
  const [itemNoImageOnly, setItemNoImageOnly] = useState(false);
  const [itemSearch, setItemSearch] = useState('');
  const [itemMsg, setItemMsg] = useState<string | null>(null);
  // وضع تعديل جماعي: مسودة لكل سطر + حذف/إضافة معلّقة + تأكيد بملخص وسبب إجباري.
  const [editBusy, setEditBusy] = useState(false);
  const [editMsg, setEditMsg] = useState<string | null>(null);
  const [editMode, setEditMode] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, { qty: string; price: string; unit: string }>>({});
  const [deletedIds, setDeletedIds] = useState<string[]>([]);
  const [pendingAdds, setPendingAdds] = useState<Array<{ code: string; qty: string; unit: string }>>([]);
  const [addCode, setAddCode] = useState('');
  const [addQty, setAddQty] = useState('1');
  const [addUnit, setAddUnit] = useState('قطعة');
  const [editLog, setEditLog] = useState<any[]>([]);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [editReason, setEditReason] = useState('');
  // التعديل/الحذف على أمر البيع مخفي مؤقتًا لحد اختبار الدورة على طلبية حقيقية — المطور بس دلوقتي.
  const canEditDynamics = role === 'developer' || (D365_EDIT_UI_ENABLED && role === 'admin');

  const enterEditMode = () => {
    if (!audit) return;
    const d: Record<string, { qty: string; price: string; unit: string }> = {};
    audit.dyns.forEach((l) => {
      if (l.lineId) d[l.lineId] = { qty: String(l.quantity ?? ''), price: String(l.unitPrice ?? ''), unit: String(l.unit || 'قطعة') };
    });
    setDrafts(d);
    setDeletedIds([]);
    setPendingAdds([]);
    setEditReason('');
    setEditMsg(null);
    setEditMode(true);
  };

  const buildBatchChanges = (): DynamicsEditChange[] => {
    if (!audit) return [];
    const out: DynamicsEditChange[] = [];
    audit.dyns.forEach((l) => {
      if (!l.lineId) return;
      if (deletedIds.includes(l.lineId)) {
        out.push({ action: 'delete', line_id: l.lineId });
        return;
      }
      const d = drafts[l.lineId];
      if (!d) return;
      const qty = d.qty === '' ? Number(l.quantity ?? 0) : Number(d.qty);
      const price = d.price === '' ? Number(l.unitPrice ?? 0) : Number(d.price);
      const changed =
        qty !== Number(l.quantity ?? NaN) || price !== Number(l.unitPrice ?? NaN) || (d.unit || '') !== (l.unit || '');
      if (changed) {
        out.push({ action: 'update', line_id: l.lineId, quantity: qty, price, unit: d.unit || undefined });
      }
    });
    pendingAdds.forEach((a) => {
      const prod: any = productByCode.get(a.code);
      out.push({
        action: 'add',
        item_number: a.code,
        // الباركود في الواجهة للمطور بس — والسيرفر بيجيبه من الكتالوج لو مش مبعوت.
        barcode: role === 'developer' ? (String(prod?.barcode || '').trim() || undefined) : undefined,
        quantity: Number(a.qty) || undefined,
        unit: a.unit || undefined,
        // من غير price عمدًا: Dynamics بيحسب السعر لوحده.
      });
    });
    return out;
  };

  const batchSummary = (): { lines: string[]; expectedTotal: string } => {
    if (!audit) return { lines: [], expectedTotal: '—' };
    const lines: string[] = [];
    let expected = dynGrandTotal ?? 0;
    let hasUnknownAddPrice = false;
    audit.dyns.forEach((l) => {
      if (!l.lineId) return;
      const oldAmt = Number(l.lineAmount ?? (Number(l.quantity ?? 0) * Number(l.unitPrice ?? 0)));
      if (deletedIds.includes(l.lineId)) {
        lines.push(`حذف ${l.itemNumber} (${l.lineId})`);
        expected -= oldAmt;
        return;
      }
      const d = drafts[l.lineId];
      if (!d) return;
      const qty = d.qty === '' ? Number(l.quantity ?? 0) : Number(d.qty);
      const price = d.price === '' ? Number(l.unitPrice ?? 0) : Number(d.price);
      if (qty !== Number(l.quantity ?? NaN) || price !== Number(l.unitPrice ?? NaN) || (d.unit || '') !== (l.unit || '')) {
        lines.push(`${l.itemNumber}: كمية ${l.quantity ?? '—'} ← ${qty}، سعر ${l.unitPrice ?? '—'} ← ${price}، وحدة ${l.unit || '—'} ← ${d.unit}`);
        expected += qty * price - oldAmt;
      }
    });
    pendingAdds.forEach((a) => {
      const prod: any = productByCode.get(a.code);
      const p = a.unit === 'كرتونة' ? Number(prod?.cartonPrice ?? prod?.appliedPrice ?? NaN) : Number(prod?.piecePrice ?? prod?.appliedPrice ?? NaN);
      lines.push(`إضافة ${a.code} (${prod?.name || ''}) × ${a.qty} ${a.unit}`);
      if (Number.isFinite(p)) expected += Number(a.qty || 0) * p;
      else hasUnknownAddPrice = true;
    });
    return { lines, expectedTotal: `${formatCurrency(expected)}${hasUnknownAddPrice ? ' (أسعار الإضافات يحسبها Dynamics)' : ''}` };
  };

  const submitBatch = async () => {
    if (!audit || editBusy || !editReason.trim()) return;
    const reason = editReason.trim();
    const changes = buildBatchChanges();
    if (!changes.length) {
      setEditMsg('لا توجد تعديلات للإرسال — غيّر كمية/سعر أو احذف/أضف صنفًا أولاً.');
      return;
    }
    setEditBusy(true);
    setEditMsg(null);
    try {
      const res = await editDynamicsOrder(audit.inv.id, changes, reason);
      const reasonText = (r: (typeof res.results)[number]): string => {
        const m = String(r.message || '');
        if (r.status === 'ok') return 'تم ✅';
        if (r.status === 'unknown') return 'جاري التأكد من Dynamics…';
        if (/line_not_editable|بدأ تنفيذه|لا يمكن تعديله/i.test(m)) return 'الصنف بدأ تنفيذه في Dynamics ولا يمكن تعديله';
        if (/unknown_action/i.test(m)) return 'عملية غير معروفة';
        if (/order_not_found|غير موجود في Dynamics بهذا المرجع/i.test(m)) return 'أمر البيع غير موجود في Dynamics بهذا المرجع';
        return m || 'Dynamics رفض التعديل — راجع النتيجة';
      };
      const lines = res.results.map(
        (r) => `${r.status === 'ok' ? '✅' : r.status === 'unknown' ? '❓' : '❌'} ${r.action}${r.line_id ? ` ${r.line_id}` : ''}${r.item_number ? ` ${r.item_number}` : ''}: ${reasonText(r)}`,
      );
      if (res.state === 'unknown') lines.push('جاري التأكد من Dynamics… (النتيجة الفعلية ظهرت في البنود المحدثة بالأسفل)');
      setEditMsg([res.message, ...lines].filter(Boolean).join(' • '));
      // سجل تدقيق: مين عدّل وإمتى وإيه اللي اتغير (نتيجة كل تعديل).
      try {
        recordAuditLog?.({
          userId: currentUser?.id || 'developer',
          userName: currentUser?.name || 'المطور',
          userRole: currentUser?.role || 'developer',
          branchName: audit.inv.branchName,
          action: 'dynamics_auto_sync',
          actionTitle: `تعديل أمر البيع #${audit.inv.invoiceNumber}${res.salesOrder ? ` (${res.salesOrder})` : ''} في Dynamics`,
          details: `السبب: ${reason}${lines.length ? ` | ${lines.join(' | ')}` : ` | ${res.message}`}`,
          invoiceId: audit.inv.id,
          invoiceNumber: audit.inv.invoiceNumber,
          badgeType: res.state === 'edited' ? 'success' : res.state === 'unknown' ? 'warning' : 'danger',
        });
      } catch { /* السجل اختياري */ }
      setConfirmOpen(false);
      setEditMode(false);
      // تحديث البنود من Dynamics تاني عشان المقارنة تعكس اللي اتنفذ فعليًا.
      await openOrder(audit.inv);
    } finally {
      setEditBusy(false);
    }
  };

  const repOptions = useMemo(() => {
    const set = new Set<string>();
    (invoices || []).forEach((i: any) => { if (i.repName) set.add(i.repName); });
    return Array.from(set).sort();
  }, [invoices]);

  // فتح طلبية جاية من مودال الفاتورة (زرار تعديل أمر البيع).
  useEffect(() => {
    try {
      const oid = localStorage.getItem('d365_audit_open_order');
      if (!oid) return;
      localStorage.removeItem('d365_audit_open_order');
      const inv = (invoices || []).find((i: any) => i.id === oid);
      if (inv) void openOrder(inv);
    } catch { /* ignore */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invoices]);

  const filteredOrders = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (invoices || [])
      .filter((inv: any) => {
        const d = String(inv.date || inv.createdAt || '').slice(0, 10);
        if (dateFrom && d < dateFrom) return false;
        if (dateTo && d > dateTo) return false;
        if (repFilter !== 'all' && inv.repName !== repFilter) return false;
        if (q) {
          const hay = `${inv.invoiceNumber || ''} ${inv.customerName || ''} ${inv.dynamicsOrderNo || ''}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a: any, b: any) => String(b.date || b.createdAt || '').localeCompare(String(a.date || a.createdAt || '')));
  }, [invoices, dateFrom, dateTo, repFilter, search]);

  const productByCode = useMemo(() => {
    const map = new Map<string, any>();
    (products || []).forEach((p: any) => {
      const code = String(p?.code || '').trim();
      if (code && !map.has(code)) map.set(code, p);
    });
    return map;
  }, [products]);

  const openOrder = async (inv: any) => {
    setSelectedId(inv.id);
    setLoading(true);
    setAudit(null);
    try {
      let items: any[] = Array.isArray(inv.items) && inv.items.length ? inv.items : [];
      if (!items.length) {
        const row: any = await fetchInvoiceRowById(inv.id).catch(() => null);
        const raw = row?.items;
        items = Array.isArray(raw) ? raw : typeof raw === 'string' ? (() => { try { return JSON.parse(raw); } catch { return []; } })() : [];
      }
      const st: any = await fetchInvoiceDispatchStatus(inv.id).catch(() => null);
      const dynRaw: any[] = Array.isArray(st?.lines) ? st.lines : [];
      const locals: AuditLocalLine[] = items.map((it: any) => {
        const prod = productByCode.get(String(it.productCode || '').trim());
        return {
          code: String(it.productCode || ''),
          barcode: String(it.barcode || it.product?.barcode || prod?.barcode || '').trim() || undefined,
          name: String(it.productName || it.product?.name || ''),
          color: String(it.color || it.product?.color || prod?.color || '').trim() || undefined,
          size: String(it.size || it.product?.size || prod?.size || '').trim() || undefined,
          unit: invoiceItemUnitLabel(it),
          qty: qtyInSaleUnit(it),
          price: Number(it.unitPrice ?? it.appliedPrice ?? it.pricePerPiece ?? 0),
          total: Number(it.netTotal ?? 0),
        };
      });
      const dyns: AuditDynLine[] = dynRaw.map((l: any) => ({
        itemNumber: String(l.item_number ?? l.itemNumber ?? ''),
        barcode: String(l.barcode ?? '').trim() || undefined,
        description: String(l.description ?? ''),
        quantity: Number(l.ordered_sales_quantity ?? l.quantity ?? NaN),
        unit: String(l.unit ?? ''),
        unitPrice: Number(l.unit_price ?? NaN),
        lineAmount: Number(l.line_amount ?? NaN),
        status: String(l.status ?? '').trim() || undefined,
        size: String(l.size ?? '').trim() || undefined,
        variantId: String(l.variant_id ?? l.variantId ?? '').trim() || undefined,
        lineId: String(l.line_id ?? l.lineId ?? '').trim() || undefined,
      }));
      setAudit({
        locals,
        dyns,
        salesOrder: st?.sales_order ? String(st.sales_order) : (inv.dynamicsOrderNo || null),
        orderTotal: st?.order_total !== null && st?.order_total !== undefined ? Number(st.order_total) : null,
        inv,
      });
      // سجل تعديلات Dynamics لهذه الطلبية (admin/developer بس عبر RLS).
      try {
        const { data: edits } = await supabase
          .from('d365_order_edits')
          .select('*')
          .eq('order_id', inv.id)
          .order('created_at', { ascending: false })
          .limit(20);
        setEditLog(Array.isArray(edits) ? edits : []);
      } catch {
        setEditLog([]);
      }
    } finally {
      setLoading(false);
    }
  };

  const auditRows = useMemo(() => (audit ? matchAuditLines(audit.locals, audit.dyns) : []), [audit]);
  const dynSum = useMemo(
    () =>
      (audit?.dyns || []).reduce((s, l) => {
        const la = Number(l.lineAmount);
        if (Number.isFinite(la)) return s + la;
        const p = Number(l.unitPrice);
        const q = Number(l.quantity);
        return s + (Number.isFinite(p) && Number.isFinite(q) ? p * q : 0);
      }, 0),
    [audit],
  );
  const dynGrandTotal = audit ? (audit.orderTotal ?? (audit.dyns.length ? dynSum : null)) : null;
  const appTotal = audit ? Number((audit.inv as any).estimatedGrandTotal || audit.locals.reduce((s, l) => s + (l.total || 0), 0)) : 0;

  const exportOrderCsv = () => {
    if (!audit) return;
    const rows: (string | number)[][] = [
      ['مطابقة Dynamics — طلبية التطبيق', audit.inv.invoiceNumber || ''],
      ['رقم أمر البيع', audit.salesOrder || ''],
      ['العميل', audit.inv.customerName || ''],
      [],
      ['كود التطبيق', 'باركود التطبيق', 'اسم التطبيق', 'اللون', 'المقاس', 'الوحدة', 'كمية التطبيق', 'سعر التطبيق', 'ItemNumber Dynamics', 'باركود Dynamics', 'المقاس Dynamics', 'الوصف Dynamics', 'الوحدة Dynamics', 'كمية Dynamics', 'سعر Dynamics', 'حالة الصنف', 'النتيجة', 'السبب'],
      ...auditRows.map((r) => [
        r.local?.code || '', r.local?.barcode || '', r.local?.name || '', r.local?.color || '', r.local?.size || '',
        r.local?.unit || '', r.local?.qty ?? '', r.local?.price ?? '',
        r.dyn?.itemNumber || '', r.dyn?.barcode || '', r.dyn?.size || r.dyn?.variantId || '', r.dyn?.description || '',
        r.dyn?.unit || '', r.dyn?.quantity ?? '', r.dyn?.unitPrice ?? '', r.dyn?.status || r.dyn?.status || '',
        r.label, r.reason,
      ]),
      [],
      ['إجمالي التطبيق', appTotal, 'إجمالي Dynamics', dynGrandTotal ?? '', 'الفرق', dynGrandTotal !== null ? dynGrandTotal - appTotal : ''],
    ];
    downloadCsv(`مطابقة_${audit.inv.invoiceNumber || 'order'}.csv`, rows);
  };

  // ── فحص الكتالوج ──
  const catalogProducts = useMemo(
    () =>
      (products || []).map((p: any) => ({
        code: String(p.code || ''),
        barcode: String(p.barcode || '').trim() || undefined,
        name: String(p.name || ''),
        size: String(p.size || '').trim() || undefined,
        color: String(p.color || '').trim() || undefined,
        unifiedCode: String(p.unifiedCode || '').trim() || undefined,
      })),
    [products],
  );
  const filteredCatalog = useMemo(() => {
    const q = catalogSearch.trim().toLowerCase();
    if (!q) return catalogProducts;
    return catalogProducts.filter(
      (p) => p.code.toLowerCase().includes(q) || (p.barcode || '').includes(q) || p.name.toLowerCase().includes(q),
    );
  }, [catalogProducts, catalogSearch]);
  const dupCodes = useMemo(() => findDuplicateCodes(filteredCatalog), [filteredCatalog]);
  const dupBarcodes = useMemo(() => findDuplicateBarcodes(filteredCatalog), [filteredCatalog]);
  const noBarcode = useMemo(() => findMissingBarcodes(filteredCatalog), [filteredCatalog]);

  // ── سجل أصناف Dynamics ──
  const loadItems = async () => {
    // السجل فيه باركودات/أكواد للمقارنة — للمطور فقط (نفس قفل الـ RLS على السيرفر).
    if (role !== 'developer') {
      setItemsRows([]);
      return;
    }
    setItemsLoading(true);
    setItemMsg(null);
    try {
      const { data, error } = await supabase
        .from('d365_verified_items')
        .select('id,barcode,item_number,name,unit_raw,unit,size,color,image_url,status,origin,diff_detail,seen_count,last_seen_at')
        .order('last_seen_at', { ascending: false })
        .limit(500);
      if (error) throw new Error(error.message);
      setItemsRows(data || []);
    } catch (e: any) {
      setItemsRows([]);
      setItemMsg(
        /d365_verified_items|schema cache|42P01/i.test(String(e?.message || ''))
          ? 'جداول سجل الأصناف لسه ما اتعملتش — شغّل supabase/add_d365_item_registry.sql في Supabase أولاً.'
          : `تعذر تحميل سجل الأصناف: ${e?.message || e}`,
      );
    } finally {
      setItemsLoading(false);
    }
  };

  useEffect(() => {
    if (tab === 'items') void loadItems();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  const approveItem = async (it: any) => {
    setItemMsg('جاري الاعتماد…');
    const { error } = await supabase.rpc('approve_d365_item', {
      p_barcode: it.barcode,
      p_item_number: it.item_number,
      p_unit: it.unit,
    });
    if (error) {
      setItemMsg(`تعذر الاعتماد: ${error.message}`);
      return;
    }
    setItemMsg('تم الاعتماد ✅ — الباركود والكود والوحدة اتسجلوا معتمدين في قاعدة البيانات');
    void loadItems();
  };

  const filteredItems = useMemo(() => {
    const q = itemSearch.trim().toLowerCase();
    return itemsRows.filter((it) => {
      if (itemStatusFilter !== 'all' && it.status !== itemStatusFilter) return false;
      if (itemNoImageOnly && String(it.image_url || '').trim()) return false;
      if (!q) return true;
      return `${it.item_number || ''} ${it.barcode || ''} ${it.name || ''}`.toLowerCase().includes(q);
    });
  }, [itemsRows, itemStatusFilter, itemSearch, itemNoImageOnly]);

  const itemCounts = useMemo(
    () => ({
      verified: itemsRows.filter((r) => r.status === 'verified').length,
      new: itemsRows.filter((r) => r.status === 'new').length,
      conflict: itemsRows.filter((r) => r.status === 'conflict').length,
      missing: itemsRows.filter((r) => r.status === 'missing_in_dynamics').length,
    }),
    [itemsRows],
  );

  const exportItemsCsv = () => {
    const statusLabel = (s: string) =>
      s === 'verified'
        ? 'معتمد (مطابق)'
        : s === 'new'
          ? 'جديد'
          : s === 'missing_in_dynamics'
            ? 'مش في Dynamics'
            : 'اختلاف';
    const originLabel = (o: string) =>
      o === 'catalog' ? 'كتالوج Dynamics' : o === 'app_only' ? 'في التطبيق بس' : 'من سطور بيع';
    const rows: (string | number)[][] = [
      ['الحالة', 'المصدر', 'الكود', 'الباركود', 'المسمى', 'الوحدة', 'المقاس', 'اللون', 'رابط الصورة', 'الصورة موجودة؟', 'مرات الظهور', 'آخر ظهور', 'الاختلافات'],
      ...filteredItems.map((it) => [
        statusLabel(String(it.status || '')),
        originLabel(String(it.origin || '')),
        it.item_number || '',
        it.barcode || '',
        it.name || '',
        it.unit || it.unit_raw || '',
        it.size || '',
        it.color || '',
        it.image_url || '',
        String(it.image_url || '').trim() ? 'نعم' : 'لا — من غير صورة',
        it.seen_count ?? '',
        it.last_seen_at || '',
        Array.isArray(it.diff_detail?.diffs) ? it.diff_detail.diffs.join(' • ') : '',
      ]),
    ];
    downloadCsv('سجل_أصناف_Dynamics.csv', rows);
  };

  const exportCatalogCsv = () => {
    const rows: (string | number)[][] = [
      ['فحص كتالوج المنتجات — قسم', 'المفتاح', 'الكود', 'الباركود', 'الاسم', 'المقاس', 'اللون', 'الكود الموحد'],
      ...dupCodes.flatMap((g) => g.rows.map((r) => ['أكواد مكررة', g.key, r.code, r.barcode || '', r.name, r.size || '', r.color || '', r.unifiedCode || ''])),
      ...dupBarcodes.flatMap((g) => g.rows.map((r) => ['باركودات مكررة', g.key, r.code, r.barcode || '', r.name, r.size || '', r.color || '', r.unifiedCode || ''])),
      ...noBarcode.map((r) => ['بدون باركود', '', r.code, '', r.name, r.size || '', r.color || '', r.unifiedCode || '']),
    ];
    downloadCsv('فحص_الكتالوج.csv', rows);
  };

  if (!isDeveloperView) {
    return (
      <div className="p-6 text-center">
        <Lock className="mx-auto mb-2" size={28} />
        <div className="font-black text-sm">صفحة مطابقة Dynamics للمطور / الدعم الفني فقط</div>
      </div>
    );
  }

  const th = 'p-2 text-center bg-slate-900 text-white font-bold';
  const td = 'p-2 border-b border-[var(--app-border)]';

  return (
    <div className="p-3 sm:p-4 space-y-3" dir="rtl">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <h2 className="font-black text-base flex items-center gap-2">
          <ClipboardCheck size={18} className="text-blue-600" />
          مطابقة Dynamics — للمطور
          <span className="text-[10px] font-black px-2 py-0.5 rounded-full bg-amber-50 dark:bg-amber-500/10 text-amber-700 dark:text-amber-300 border border-amber-300">
            🏆 تم الربط الرسمي مع Microsoft Dynamics 365
          </span>
        </h2>
        <span className="text-[10px] font-bold text-[var(--app-text-muted)]">المطابقة والفلاتر قراءة فقط — التعديل من وضع التعديل تحت وبعد تأكيد بسبب إجباري</span>
      </div>

      <div className="flex gap-1.5">
        <button type="button" onClick={() => setTab('orders')} className={`px-3 py-1.5 rounded-xl text-xs font-black border ${tab === 'orders' ? 'bg-blue-600 text-white border-blue-600' : 'bg-[var(--app-card)] text-[var(--app-text)] border-[var(--app-border)]'}`}>
          مطابقة الطلبيات
        </button>
        <button type="button" onClick={() => setTab('catalog')} className={`px-3 py-1.5 rounded-xl text-xs font-black border ${tab === 'catalog' ? 'bg-blue-600 text-white border-blue-600' : 'bg-[var(--app-card)] text-[var(--app-text)] border-[var(--app-border)]'}`}>
          فحص الكتالوج (أكواد وباركودات مكررة)
        </button>
        {role === 'developer' && (
          <button type="button" onClick={() => setTab('items')} className={`px-3 py-1.5 rounded-xl text-xs font-black border ${tab === 'items' ? 'bg-blue-600 text-white border-blue-600' : 'bg-[var(--app-card)] text-[var(--app-text)] border-[var(--app-border)]'}`}>
            سجل أصناف Dynamics (باركود/كود/وحدة)
          </button>
        )}
        <button
          type="button"
          onClick={() => (tab === 'orders' ? exportOrderCsv() : tab === 'items' ? exportItemsCsv() : exportCatalogCsv())}
          disabled={tab === 'orders' && !audit}
          className="ms-auto inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-black bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50"
        >
          <Download size={14} /> تصدير CSV
        </button>
      </div>

      {tab === 'orders' ? (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-2">
            <label className="text-[11px] font-black flex flex-col gap-1">
              من تاريخ
              <input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} className="tg-input" />
            </label>
            <label className="text-[11px] font-black flex flex-col gap-1">
              إلى تاريخ
              <input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} className="tg-input" />
            </label>
            <label className="text-[11px] font-black flex flex-col gap-1">
              المندوب
              <select value={repFilter} onChange={(e) => setRepFilter(e.target.value)} className="tg-input">
                <option value="all">كل المناديب</option>
                {repOptions.map((r) => <option key={r} value={r}>{r}</option>)}
              </select>
            </label>
            <label className="text-[11px] font-black flex flex-col gap-1 col-span-2">
              بحث (رقم طلبية / عميل / SO)
              <span className="relative">
                <Search size={14} className="absolute top-2.5 start-2 text-slate-400" />
                <input type="text" value={search} onChange={(e) => setSearch(e.target.value)} className="tg-input ps-8" placeholder="DRM-…" />
              </span>
            </label>
          </div>

          <div className="grid lg:grid-cols-[320px_1fr] gap-3 items-start">
            <div className="tg-card p-2 max-h-[70vh] overflow-y-auto">
              {filteredOrders.length === 0 && <div className="p-3 text-xs font-bold text-[var(--app-text-muted)]">لا توجد طلبيات بالفلاتر الحالية</div>}
              {filteredOrders.slice(0, 200).map((inv: any) => (
                <button
                  key={inv.id}
                  type="button"
                  onClick={() => void openOrder(inv)}
                  className={`w-full text-start p-2 rounded-xl border mb-1.5 ${selectedId === inv.id ? 'border-blue-500 bg-blue-50/60 dark:bg-blue-500/10' : 'border-[var(--app-border)] hover:bg-[var(--app-card-secondary)]'}`}
                >
                  <span className="block text-xs font-black font-mono" dir="ltr">{inv.invoiceNumber}</span>
                  <span className="block text-[11px] font-bold truncate">{inv.customerName || '—'}</span>
                  <span className="block text-[10px] font-bold text-[var(--app-text-muted)]">
                    {inv.repName || '—'} • {String(inv.date || '').slice(0, 10)}
                    {inv.dynamicsOrderNo ? ` • ${inv.dynamicsOrderNo}` : ''}
                  </span>
                </button>
              ))}
            </div>

            <div className="tg-card p-3 min-h-[300px]">
              {loading && <div className="text-xs font-black text-center py-10">جاري تحميل بنود Dynamics…</div>}
              {!loading && !audit && <div className="text-xs font-bold text-[var(--app-text-muted)] text-center py-10">اختار طلبية من القائمة لعرض المقارنة</div>}
              {!loading && audit && (
                <>
                  <div className="flex items-center justify-between gap-2 flex-wrap mb-2">
                    <div className="font-black text-sm">
                      {audit.inv.invoiceNumber}
                      {audit.salesOrder && <span className="font-mono text-emerald-700"> • {audit.salesOrder}</span>}
                    </div>
                    <div className="text-[11px] font-black flex items-center gap-2 flex-wrap">
                      <span>
                        إجمالي التطبيق: <b className="font-mono">{formatCurrency(appTotal)}</b>
                        {' '}• إجمالي Dynamics: <b className="font-mono text-emerald-700">{dynGrandTotal !== null ? formatCurrency(dynGrandTotal) : '—'}</b>
                        {dynGrandTotal !== null && (
                          <span className={Math.abs(dynGrandTotal - appTotal) > 0.001 ? ' text-rose-700' : ' text-emerald-700'}>
                            {' '}• الفرق: {formatCurrency(dynGrandTotal - appTotal)}
                          </span>
                        )}
                      </span>
                      {audit.salesOrder && canEditDynamics && !editMode && (
                        <button type="button" onClick={enterEditMode} className="px-3 py-1.5 rounded-xl bg-blue-600 text-white text-[11px] font-black hover:bg-blue-700">
                          ✏️ تعديل أمر البيع في Dynamics
                        </button>
                      )}
                    </div>
                  </div>
                  {audit.dyns.length === 0 ? (
                    <div className="text-xs font-bold text-amber-700 bg-amber-50 border border-amber-200 rounded-xl p-3">
                      بنود Dynamics لم ترجع لهذه الطلبية بعد (الحالة: {String((audit.inv as any).dynamicsStatus || '—')}) — اعمل فحص من خط الطلبات الأول.
                    </div>
                  ) : (
                    <>
                    <div className="px-2 py-1.5 mb-2 rounded-xl bg-[var(--app-card-secondary)] border border-[var(--app-border)] text-[10.5px] font-black flex flex-wrap gap-x-3 gap-y-1">
                      <span className="text-emerald-700">✅ الكود والباركود متطابقان: {auditRows.filter((r) => r.codeMatch === true && r.barcodeMatch === true).length}</span>
                      <span className="text-amber-700">⚠️ الكود فقط مطابق (الباركود مختلف/ناقص): {auditRows.filter((r) => r.codeMatch === true && r.barcodeMatch !== true).length}</span>
                      <span className="text-amber-700">⚠️ الباركود فقط مطابق (الكود مختلف): {auditRows.filter((r) => r.codeMatch === false && r.barcodeMatch === true).length}</span>
                      <span className="text-rose-700">❌ الكود والباركود مختلفان: {auditRows.filter((r) => r.codeMatch === false && r.barcodeMatch === false).length}</span>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-[11px]">
                        <thead>
                          <tr>
                            <th className={th}>كود التطبيق</th>
                            <th className={th}>باركود التطبيق</th>
                            <th className={th}>اسم التطبيق</th>
                            <th className={th}>كمية/سعر التطبيق</th>
                            <th className={th}>ItemNumber Dynamics</th>
                            <th className={th}>باركود Dynamics</th>
                            <th className={th}>المقاس</th>
                            <th className={th}>الوصف</th>
                            <th className={th}>كمية/سعر Dynamics</th>
                            <th className={th}>حالة الصنف</th>
                            <th className={th}>النتيجة</th>
                            <th className={th}>إجراء (Dynamics)</th>
                          </tr>
                        </thead>
                        <tbody>
                          {auditRows.map((r, i) => (
                            <tr key={i} className={i % 2 ? 'bg-[var(--app-card-secondary)]' : ''}>
                              <td className={`${td} font-mono font-black text-center`}>{r.local?.code || '—'}</td>
                              <td className={`${td} font-mono text-center`}>{r.local?.barcode || '—'}</td>
                              <td className={td}>{r.local?.name || '—'}</td>
                              <td className={`${td} text-center font-bold`}>
                                {r.local ? `${r.local.qty} × ${formatCurrency(r.local.price)} (${r.local.unit})` : '—'}
                              </td>
                              <td className={`${td} font-mono font-black text-center`}>{r.dyn?.itemNumber || '—'}</td>
                              <td className={`${td} font-mono text-center`}>{r.dyn?.barcode || '—'}</td>
                              <td className={`${td} text-center`}>{r.dyn?.size || r.dyn?.variantId || r.local?.size || '—'}</td>
                              <td className={td}>{r.dyn?.description || '—'}</td>
                              <td className={`${td} text-center font-bold`}>
                                {r.dyn ? `${r.dyn.quantity ?? '—'} × ${formatCurrency(Number(r.dyn.unitPrice ?? 0))} (${r.dyn.unit || '—'})` : '—'}
                              </td>
                              <td className={`${td} text-center font-bold`}>{r.dyn?.status || '—'}</td>
                              <td className={td}>
                                <span className={`inline-block px-1.5 py-0.5 rounded-full border text-[9px] font-black ${RESULT_BADGE[r.kind] || ''}`}>{r.label}</span>
                                <div className="text-[9px] font-bold text-[var(--app-text-muted)] mt-0.5">{r.reason}</div>
                                {r.action && r.action !== '—' && (
                                  <div className="text-[9px] font-black text-indigo-700 dark:text-indigo-300 mt-0.5">{r.action}</div>
                                )}
                              </td>
                              <td className={`${td} text-center`}>
                                {!editMode ? (
                                  <span className="text-[9px] font-bold text-[var(--app-text-muted)]">—</span>
                                ) : !r.dyn ? (
                                  <span className="text-[9px] font-bold text-[var(--app-text-muted)]">—</span>
                                ) : !r.dyn.lineId ? (
                                  <span className="text-[9px] font-bold text-[var(--app-text-muted)]">بدون line_id — أضفه في فلو الفحص (InventoryLotId)</span>
                                ) : (() => {
                                  const st = String(r.dyn.status || '').toLowerCase();
                                  const started = st.includes('deliver') || st.includes('invoic');
                                  if (started) {
                                    return <span className="text-[9px] font-bold text-[var(--app-text-muted)]">بدأ تنفيذه في Dynamics — التعديل من النظام يدويًا</span>;
                                  }
                                  const lid = r.dyn.lineId;
                                  const d = drafts[lid] || { qty: String(r.dyn.quantity ?? ''), price: String(r.dyn.unitPrice ?? ''), unit: String(r.dyn.unit || 'قطعة') };
                                  const isDeleted = deletedIds.includes(lid);
                                  return (
                                    <span className="inline-flex items-center gap-1 flex-wrap justify-center">
                                      <input
                                        type="number" min="0" step="1" disabled={isDeleted || editBusy}
                                        value={d.qty}
                                        onChange={(e) => setDrafts((prev) => ({ ...prev, [lid]: { ...d, qty: e.target.value } }))}
                                        className="w-14 tg-input !py-1 !px-1.5 text-[11px]" title="الكمية"
                                      />
                                      <input
                                        type="number" min="0" step="0.01" disabled={isDeleted || editBusy}
                                        value={d.price}
                                        onChange={(e) => setDrafts((prev) => ({ ...prev, [lid]: { ...d, price: e.target.value } }))}
                                        className="w-16 tg-input !py-1 !px-1.5 text-[11px]" title="السعر"
                                      />
                                      <select
                                        value={d.unit}
                                        disabled={isDeleted || editBusy}
                                        onChange={(e) => setDrafts((prev) => ({ ...prev, [lid]: { ...d, unit: e.target.value } }))}
                                        className="tg-input !py-1 !px-1.5 text-[11px]" title="الوحدة"
                                      >
                                        <option value="قطعة">قطعة</option>
                                        <option value="طقم">طقم</option>
                                        <option value="كرتونة">كرتونة</option>
                                        <option value="دستة">دستة</option>
                                      </select>
                                      {isDeleted ? (
                                        <button type="button" disabled={editBusy} onClick={() => setDeletedIds((prev) => prev.filter((x) => x !== lid))} className="px-2 py-1 rounded-lg bg-amber-50 dark:bg-amber-500/10 text-amber-700 border border-amber-200 text-[10px] font-black disabled:opacity-50">
                                          تراجع عن الحذف
                                        </button>
                                      ) : (
                                        <button type="button" disabled={editBusy} onClick={() => setDeletedIds((prev) => [...prev, lid])} className="px-2 py-1 rounded-lg bg-rose-50 dark:bg-rose-500/10 text-rose-700 border border-rose-200 text-[10px] font-black disabled:opacity-50">
                                          حذف
                                        </button>
                                      )}
                                    </span>
                                  );
                                })()}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    </>
                  )}
                  {editMsg && (
                    <div className="mt-2 text-[11px] font-bold rounded-xl border border-indigo-200 bg-indigo-50 dark:bg-indigo-500/10 text-indigo-900 dark:text-indigo-200 px-3 py-2">
                      {editMsg}
                    </div>
                  )}
                  {editLog.length > 0 && (
                    <div className="mt-3 border-t border-[var(--app-border)] pt-2">
                      <div className="text-[11px] font-black mb-1.5">سجل تعديلات Dynamics لهذه الطلبية</div>
                      <div className="space-y-1 max-h-40 overflow-y-auto">
                        {editLog.map((e: any) => (
                          <div key={e.id} className="text-[10px] font-bold text-[var(--app-text-muted)] border border-[var(--app-border)] rounded-lg px-2 py-1.5">
                            <b className="text-[var(--app-text)]">{String(e.created_at || '').slice(0, 16).replace('T', ' ')}</b>
                            {' '}• {e.requested_by || '—'} • السبب: {e.reason || '—'} • HTTP {e.http_status ?? '—'}
                            <div className="font-mono" dir="ltr">{JSON.stringify(e.changes ?? [])}</div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                  {audit.salesOrder && editMode && canEditDynamics && (
                    <form
                      className="mt-3 flex items-end gap-2 flex-wrap border-t border-[var(--app-border)] pt-3"
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (!addCode) return;
                        setPendingAdds((prev) => [...prev, { code: addCode, qty: addQty || '1', unit: addUnit }]);
                        setAddCode('');
                        setAddQty('1');
                      }}
                    >
                      <label className="text-[11px] font-black flex flex-col gap-1">
                        إضافة صنف من الكتالوج
                        <select value={addCode} onChange={(e) => setAddCode(e.target.value)} className="tg-input min-w-[200px]" required>
                          <option value="">اختار الصنف…</option>
                          {(products || []).map((p: any) => (
                            <option key={p.id || p.code} value={p.code}>{p.code} — {p.name}</option>
                          ))}
                        </select>
                      </label>
                      <label className="text-[11px] font-black flex flex-col gap-1">
                        الكمية
                        <input type="number" min="0" step="1" value={addQty} onChange={(e) => setAddQty(e.target.value)} className="tg-input w-20" required />
                      </label>
                      <label className="text-[11px] font-black flex flex-col gap-1">
                        الوحدة
                        <select value={addUnit} onChange={(e) => setAddUnit(e.target.value)} className="tg-input">
                          <option value="قطعة">قطعة</option>
                          <option value="طقم">طقم</option>
                          <option value="كرتونة">كرتونة</option>
                          <option value="دستة">دستة</option>
                        </select>
                      </label>
                      <button type="submit" disabled={editBusy || !addCode} className="px-3 py-2 rounded-xl bg-emerald-600 text-white text-xs font-black disabled:opacity-50">
                        إضافة للقائمة
                      </button>
                    </form>
                  )}
                  {editMode && pendingAdds.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {pendingAdds.map((a, i) => (
                        <span key={i} className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-200 text-[10px] font-black">
                          ➕ {a.code} × {a.qty} {a.unit}
                          <button type="button" onClick={() => setPendingAdds((prev) => prev.filter((_, x) => x !== i))} className="text-rose-600 font-black">✕</button>
                        </span>
                      ))}
                    </div>
                  )}
                  {editMode && canEditDynamics && audit.salesOrder && (
                    <div className="mt-3 flex items-center gap-2 flex-wrap border-t border-[var(--app-border)] pt-3">
                      <button
                        type="button"
                        disabled={editBusy}
                        onClick={() => { setEditReason(''); setConfirmOpen(true); }}
                        className="px-3 py-2 rounded-xl bg-blue-600 text-white text-xs font-black disabled:opacity-50"
                      >
                        مراجعة وإرسال التعديلات ({buildBatchChanges().length})
                      </button>
                      <button type="button" disabled={editBusy} onClick={() => { setEditMode(false); setDeletedIds([]); setPendingAdds([]); }} className="px-3 py-2 rounded-xl bg-[var(--app-card-secondary)] text-xs font-black disabled:opacity-50">
                        إلغاء وضع التعديل
                      </button>
                      <span className="text-[10px] font-bold text-[var(--app-text-muted)]">الباركود وسعر الإضافة بيتمّا من السيرفر/Dynamics — الإرسال مرة واحدة لكل التعديلات</span>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </>
      ) : tab === 'catalog' ? (
        <div className="space-y-4">
          <label className="text-[11px] font-black flex flex-col gap-1 max-w-sm">
            بحث في الكتالوج (كود / باركود / اسم)
            <input type="text" value={catalogSearch} onChange={(e) => setCatalogSearch(e.target.value)} className="tg-input" placeholder="اكتب للبحث…" />
          </label>
          <div className="text-[10px] font-bold text-[var(--app-text-muted)]">
            الكتالوج المعروض حسب قطاع التطبيق الحالي — بدّل القطاع من الهيدر لو عايز تشوف القطاع التاني.
          </div>

          <section className="tg-card p-3">
            <h3 className="font-black text-sm mb-2 flex items-center gap-2">
              <AlertTriangle size={15} className="text-amber-600" />
              أكواد مكررة ({dupCodes.length}) — نفس الكود لأكتر من صف
            </h3>
            {dupCodes.length === 0 && <div className="text-xs font-bold text-emerald-700">مفيش أكواد مكررة في النطاق الحالي ✅</div>}
            <div className="space-y-2">
              {dupCodes.map((g) => (
                <div key={g.key} className="border border-[var(--app-border)] rounded-xl overflow-hidden">
                  <div className="px-2 py-1 bg-amber-50 dark:bg-amber-500/10 text-[11px] font-black font-mono" dir="ltr">{g.key} ({g.rows.length})</div>
                  <table className="w-full text-[11px]">
                    <thead><tr><th className={th}>الباركود</th><th className={th}>الاسم</th><th className={th}>المقاس</th><th className={th}>اللون</th><th className={th}>الكود الموحد</th></tr></thead>
                    <tbody>
                      {g.rows.map((r, i) => (
                        <tr key={i}><td className={`${td} font-mono text-center`}>{r.barcode || '—'}</td><td className={td}>{r.name}</td><td className={`${td} text-center`}>{r.size || '—'}</td><td className={`${td} text-center`}>{r.color || '—'}</td><td className={`${td} font-mono text-center`}>{r.unifiedCode || '—'}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ))}
            </div>
          </section>

          <section className="tg-card p-3">
            <h3 className="font-black text-sm mb-2 flex items-center gap-2">
              <AlertTriangle size={15} className="text-rose-600" />
              باركودات مكررة ({dupBarcodes.length}) — خطأ أكيد: الباركود لازم يكون فريد
            </h3>
            {dupBarcodes.length === 0 && <div className="text-xs font-bold text-emerald-700">مفيش باركودات مكررة ✅</div>}
            <div className="space-y-2">
              {dupBarcodes.map((g) => (
                <div key={g.key} className="border border-rose-200 rounded-xl overflow-hidden">
                  <div className="px-2 py-1 bg-rose-50 dark:bg-rose-500/10 text-[11px] font-black font-mono" dir="ltr">{g.key} ({g.rows.length})</div>
                  <table className="w-full text-[11px]">
                    <thead><tr><th className={th}>الكود</th><th className={th}>الاسم</th><th className={th}>المقاس</th><th className={th}>اللون</th><th className={th}>الكود الموحد</th></tr></thead>
                    <tbody>
                      {g.rows.map((r, i) => (
                        <tr key={i}><td className={`${td} font-mono text-center`}>{r.code}</td><td className={td}>{r.name}</td><td className={`${td} text-center`}>{r.size || '—'}</td><td className={`${td} text-center`}>{r.color || '—'}</td><td className={`${td} font-mono text-center`}>{r.unifiedCode || '—'}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ))}
            </div>
          </section>

          <section className="tg-card p-3">
            <h3 className="font-black text-sm mb-2">منتجات بدون باركود ({noBarcode.length})</h3>
            {noBarcode.length === 0 && <div className="text-xs font-bold text-emerald-700">كل المنتجات ليها باركود ✅</div>}
            <div className="overflow-x-auto max-h-[40vh] overflow-y-auto">
              <table className="w-full text-[11px]">
                <thead><tr><th className={th}>الكود</th><th className={th}>الاسم</th><th className={th}>المقاس</th><th className={th}>اللون</th><th className={th}>الكود الموحد</th></tr></thead>
                <tbody>
                  {noBarcode.slice(0, 300).map((r, i) => (
                    <tr key={i}><td className={`${td} font-mono text-center`}>{r.code}</td><td className={td}>{r.name}</td><td className={`${td} text-center`}>{r.size || '—'}</td><td className={`${td} text-center`}>{r.color || '—'}</td><td className={`${td} font-mono text-center`}>{r.unifiedCode || '—'}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      ) : role !== 'developer' ? (
        <div className="tg-card p-6 text-center">
          <Lock className="mx-auto mb-2" size={28} />
          <div className="font-black text-sm">سجل أصناف Dynamics ومقارنة الباركود/الكود/الوحدة/المسمى للمطور فقط</div>
          <div className="text-[11px] font-bold text-[var(--app-text-muted)] mt-1">للتأكد من صحة الأصناف والباركودات ومطابقتها بين التطبيق وDynamics.</div>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="text-[11px] font-bold text-[var(--app-text-muted)]">
            الكتالوج المعتمد: الباركود هو الأساس، ومعاه الكود والمسمى والوحدة والمقاس ولينك الصورة — جاي من جدول باركود Dynamics (كل صنف بكل باركوداته) ومن سطور أوامر البيع المفتوحة.
            «معتمد» = مطابق أو اتأكد، «جديد» = في Dynamics ومش في التطبيق، «اختلاف» = حاجة مختلفة بين التطبيق وDynamics راجع واعتمد الصح، «مش في Dynamics» = في التطبيق بس وغالبًا الباركود غلط.
          </div>

          <div className="flex gap-1.5 flex-wrap items-center">
            <span className="px-2 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-black">معتمد/مطابق: {itemCounts.verified}</span>
            <span className="px-2 py-1 rounded-full bg-sky-50 text-sky-700 border border-sky-200 text-[10px] font-black">جديد: {itemCounts.new}</span>
            <span className="px-2 py-1 rounded-full bg-rose-50 text-rose-700 border border-rose-200 text-[10px] font-black">اختلاف: {itemCounts.conflict} ⚠️</span>
            <span className="px-2 py-1 rounded-full bg-amber-50 text-amber-700 border border-amber-300 text-[10px] font-black">مش في Dynamics: {itemCounts.missing} ❓</span>
            <select value={itemStatusFilter} onChange={(e) => setItemStatusFilter(e.target.value as any)} className="tg-input !py-1.5 text-[11px]">
              <option value="all">كل الحالات</option>
              <option value="verified">معتمد/مطابق</option>
              <option value="new">جديد</option>
              <option value="conflict">اختلاف</option>
              <option value="missing_in_dynamics">مش في Dynamics</option>
            </select>
            <input type="search" value={itemSearch} onChange={(e) => setItemSearch(e.target.value)} placeholder="بحث كود/باركود/اسم…" className="tg-input !py-1.5 text-[11px] w-44" />
            <label className="inline-flex items-center gap-1 text-[11px] font-black">
              <input type="checkbox" checked={itemNoImageOnly} onChange={(e) => setItemNoImageOnly(e.target.checked)} />
              من غير صورة بس
            </label>
            <button type="button" onClick={() => void loadItems()} disabled={itemsLoading} className="ms-auto px-3 py-1.5 rounded-xl bg-blue-600 text-white text-[11px] font-black disabled:opacity-50">
              {itemsLoading ? 'جاري التحميل…' : 'تحديث'}
            </button>
          </div>

          {itemMsg && (
            <div className="rounded-xl border border-[var(--app-border)] bg-[var(--app-card-secondary)] text-[11px] font-black px-3 py-2 flex items-center gap-2">
              <AlertTriangle size={14} /> {itemMsg}
            </div>
          )}

          <div className="tg-card overflow-x-auto">
            <table className="w-full text-[11px]">
              <thead>
                <tr>
                  <th className={th}>الحالة</th>
                  <th className={th}>الكود</th>
                  <th className={th}>الباركود</th>
                  <th className={th}>المسمى</th>
                  <th className={th}>الوحدة</th>
                  <th className={th}>المقاس / اللون</th>
                  <th className={th}>الصورة</th>
                  <th className={th}>مرات الظهور</th>
                  <th className={th}>آخر ظهور</th>
                  <th className={th}>الاختلافات (مسجل × وارد)</th>
                  <th className={th}>الإجراء</th>
                </tr>
              </thead>
              <tbody>
                {itemsLoading && (
                  <tr><td colSpan={11} className="p-4 text-center font-bold">جاري تحميل سجل الأصناف…</td></tr>
                )}
                {!itemsLoading && filteredItems.length === 0 && (
                  <tr><td colSpan={11} className="p-4 text-center font-bold text-[var(--app-text-muted)]">لا توجد أصناف مسجلة بعد — هتظهر بعد أول مزامنة d365-sync</td></tr>
                )}
                {filteredItems.map((it) => {
                  const diffs: string[] = Array.isArray(it.diff_detail?.diffs) ? it.diff_detail.diffs : [];
                  const existing = it.diff_detail?.existing;
                  const statusBadge =
                    it.status === 'verified'
                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                      : it.status === 'new'
                        ? 'bg-sky-50 text-sky-700 border-sky-200'
                        : it.status === 'missing_in_dynamics'
                          ? 'bg-amber-50 text-amber-700 border-amber-300'
                          : 'bg-rose-50 text-rose-700 border-rose-200';
                  const statusLabel =
                    it.status === 'verified'
                      ? 'معتمد ✅'
                      : it.status === 'new'
                        ? 'جديد 🆕'
                        : it.status === 'missing_in_dynamics'
                          ? 'مش في Dynamics ❓'
                          : 'اختلاف ⚠️';
                  const originLabel =
                    it.origin === 'catalog'
                      ? 'كتالوج Dynamics'
                      : it.origin === 'app_only'
                        ? 'في التطبيق بس'
                        : it.origin === 'sales_lines'
                          ? 'من سطور بيع'
                          : '';
                  const canApprove = Boolean(it.barcode) && ['طقم', 'قطعة', 'كرتونة'].includes(String(it.unit || ''));
                  return (
                    <tr key={it.id} className={it.status === 'conflict' ? 'bg-rose-50/60 dark:bg-rose-500/5' : it.status === 'missing_in_dynamics' ? 'bg-amber-50/60 dark:bg-amber-500/5' : ''}>
                      <td className={`${td} text-center`}>
                        <span className={`px-1.5 py-0.5 rounded-full border text-[9px] font-black ${statusBadge}`}>{statusLabel}</span>
                        {originLabel && <div className="text-[9px] font-bold text-[var(--app-text-muted)] mt-0.5">{originLabel}</div>}
                      </td>
                      <td className={`${td} font-mono font-black text-center`}>{it.item_number}</td>
                      <td className={`${td} font-mono text-center`}>{it.barcode || '—'}</td>
                      <td className={td}>{it.name || '—'}</td>
                      <td className={`${td} text-center font-bold`}>{it.unit || it.unit_raw || '—'}</td>
                      <td className={`${td} text-center`}>{[it.size, it.color].filter(Boolean).join(' / ') || '—'}</td>
                      <td className={`${td} text-center`}>
                        {it.image_url && /^https?:\/\//i.test(String(it.image_url)) ? (
                          <img src={it.image_url} alt="" className="w-8 h-8 object-cover rounded mx-auto" loading="lazy" />
                        ) : String(it.image_url || '').trim() ? (
                          '—'
                        ) : (
                          <span className="text-[9px] font-black text-amber-700">من غير صورة</span>
                        )}
                      </td>
                      <td className={`${td} text-center font-black`}>{it.seen_count ?? 1}</td>
                      <td className={`${td} text-center`}>{it.last_seen_at ? String(it.last_seen_at).slice(0, 16).replace('T', ' ') : '—'}</td>
                      <td className={td}>
                        {diffs.length > 0 ? (
                          <div className="space-y-0.5">
                            {existing && (
                              <div className="text-[10px] font-bold text-[var(--app-text-muted)]">
                                المسجل: {existing.code || '—'} • {existing.name || '—'} • {existing.unit || '—'}
                              </div>
                            )}
                            {diffs.map((d, i) => (
                              <div key={i} className="text-rose-700 font-bold">{d}</div>
                            ))}
                          </div>
                        ) : (
                          <span className="text-emerald-700 font-bold">مطابق للمسجل</span>
                        )}
                      </td>
                      <td className={`${td} text-center`}>
                        {it.status === 'verified' ? (
                          <span className="text-[10px] font-black text-emerald-700">معتمد</span>
                        ) : it.status === 'missing_in_dynamics' ? (
                          <span className="text-[10px] font-black text-amber-700" title="الباركود ده مش موجود في كتالوج Dynamics — راجعه قبل أي اعتماد">راجع الباركود</span>
                        ) : (
                          <button
                            type="button"
                            disabled={!canApprove}
                            title={canApprove ? 'اعتماد هذا الباركود+الكود+الوحدة كمعتمد في قاعدة البيانات' : 'محتاج باركود ووحدة معتمدة (طقم/قطعة/كرتونة)'}
                            onClick={() => void approveItem(it)}
                            className="px-2 py-1 rounded-lg bg-blue-600 text-white text-[10px] font-black disabled:opacity-40"
                          >
                            اعتماد الصح
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {confirmOpen && audit && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-3" onClick={() => !editBusy && setConfirmOpen(false)}>
          <div className="tg-card w-full max-w-md p-4 space-y-3" onClick={(e) => e.stopPropagation()}>
            <div className="font-black text-sm">تأكيد تعديل أمر البيع في Dynamics</div>
            <div className="text-xs font-bold rounded-xl border border-[var(--app-border)] bg-[var(--app-card-secondary)] px-3 py-2 space-y-1 max-h-44 overflow-y-auto">
              {batchSummary().lines.length === 0 ? (
                <div>لا توجد تعديلات.</div>
              ) : (
                batchSummary().lines.map((l, i) => <div key={i}>{l}</div>)
              )}
            </div>
            <div className="text-xs font-black">
              الإجمالي المتوقع بعد التعديل: <b className="font-mono text-emerald-700">{batchSummary().expectedTotal}</b>
            </div>
            <label className="text-[11px] font-black flex flex-col gap-1">
              سبب التعديل (إجباري)
              <textarea
                value={editReason}
                onChange={(e) => setEditReason(e.target.value)}
                className="tg-input min-h-[64px]"
                placeholder="مثال: تصحيح كمية حسب طلب العميل…"
              />
            </label>
            <div className="flex gap-2 justify-end">
              <button type="button" disabled={editBusy} onClick={() => setConfirmOpen(false)} className="px-3 py-2 rounded-xl bg-[var(--app-card-secondary)] text-xs font-black disabled:opacity-50">
                إلغاء
              </button>
              <button
                type="button"
                disabled={editBusy || !editReason.trim() || buildBatchChanges().length === 0}
                onClick={() => void submitBatch()}
                className="px-3 py-2 rounded-xl bg-blue-600 text-white text-xs font-black disabled:opacity-50"
              >
                {editBusy ? 'جاري التنفيذ…' : 'تنفيذ التعديلات في Dynamics'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
