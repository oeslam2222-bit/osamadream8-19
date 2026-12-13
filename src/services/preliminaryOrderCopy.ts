/**
 * نسخة العميل المبدئية / النهائية لأمر البيع — **وحدة نقية**.
 * ══════════════════════════════════════════════════════════════════════════
 * القرار التصميمي المعتمد:
 *
 *   المرحلة 1 — **نسخة مبدئية للعميل** قبل اعتماد الإدارة:
 *     أسعار متزامنة من النظام + كميات + إجماليات + PDF.
 *     **ليست فاتورة ضريبية. ليست سعراً نهائيًا ملزمًا.** العنوان «تأكيد طلب
 *     بيع مبدئي / نسخة مبدئية للعميل» + «في انتظار اعتماد الإدارة».
 *     (متسق مع `canIssueInvoice`: «تأكيد الطلب / Proforma مسموح — الفاتورة
 *     المالية لا» + «لا فاتورة قبل الاعتماد النهائي».)
 *
 *   المرحلة 2 — **مراجعة الأسعار بعد الرفع**: بعد اعتماد الإدارة + إنشاء
 *     Header/Lines في Dynamics، نقرأ `SalesPrice` / `SalesUnitSymbol` /
 *     `LineAmount` المُعادة فعلاً، نقارنها بالسعر المبدئي المحفوظ، ونُظهر
 *     الفرق (سعر العميل / مجموعة الأسعار / الوحدة / الكمية / اتفاقيات / الخصومات
 *     / تاريخ الشحن) ونحدّث النسخة. **المصدر النهائي Dynamics**
 *     (`dynamicsPriceSource='dynamics'`).
 *
 *   المرحلة 3 — **الفاتورة الرسمية** بعد تأكيد التسليم + ترحيل الفاتورة في
 *     Dynamics: سحب PDF الرسمي + ربطه بالطلب (`dynamicsInvoiceNo`/`...PdfUrl`).
 *
 * الباركود **لا يُطبع على نسخة العميل** إلا لو القالب طالبه صراحةً.
 */

export const PRELIMINARY_COPY_TITLE = 'تأكيد طلب بيع مبدئي';
export const PRELIMINARY_COPY_SUBTITLE = 'نسخة مبدئية للعميل';
export const PRELIMINARY_COPY_BADGE = 'في انتظار اعتماد الإدارة';
export const FINAL_COPY_TITLE = 'النسخة النهائية المعتمدة';
export const FINAL_COPY_BADGE = 'معتمدة';
export const OFFICIAL_INVOICE_TITLE = 'فاتورة ضريبية';

export const PRELIMINARY_DISCLAIMER =
  'الأسعار مبدئية وفق بيانات النظام وقت إعداد الطلب، ويتم تأكيدها بعد اعتماد الطلب واحتساب سطور البيع في Dynamics 365. ' +
  'هذه ليست فاتورة ضريبية ولا سعرًا نهائيًا ملزمًا، وقد تتغير حسب العميل أو مجموعة الأسعار أو الوحدة أو الكمية أو اتفاقيات الأسعار أو الخصومات أو تاريخ الشحن. ' +
  'بعد الاعتماد تُصدر فاتورة الحجز من النظام (Dynamics 365) وتُرسل لكم، والبنود والأسعار المعتمدة نهائيًا هي المسجلة على أمر البيع.';

export const FINAL_PRICE_NOTE =
  'هذه الفاتورة المعتمدة والمسجلة للعميل كما هي في Dynamics 365 — تمت مراجعة الأسعار والوحدات والإجماليات بعد احتساب سطور البيع، وهي المصدر النهائي. ' +
  'فاتورة الحجز الرسمية تُصدر من النظام عند الترحيل وتُرسل للعميل.';

export type SaleUnitLabel = 'طقم' | 'قطعة' | 'كرتونة';

export type OrderCopyStage = 'preliminary' | 'final_approved' | 'official_invoice';

export interface OrderCopyLine {
  itemNumber: string;
  productName: string;
  unit: SaleUnitLabel | string;
  /** الكمية كما ستُرسل (بالوحدة) — للنسخة المبدئية من التطبيق، للنهائية من Dynamics. */
  quantity: number;
  /** عرض إضافي: عدد الكراتين/القطع للنسخة المبدئية (لا تُستخدم في المطابقة). */
  cartonCount?: number;
  pieceCount?: number;
  totalUnits?: number;
  quantityDescription?: string;
  unitPrice: number;
  lineTotal: number;
  /** السعر المبدئي المحفوظ (للمقارنة بعد Dynamics). */
  preliminaryUnitPrice?: number;
  preliminaryLineTotal?: number;
  currencyCode?: string;
  inventoryLotId?: string;
  salesOrderLineStatus?: string;
  color?: string;
  size?: string;
  /** الباركود — يُملأ فقط إن طلب القالب طباعته؛ الافتراضي لا يُطبع. */
  barcode?: string;
}

export interface OrderCopy {
  stage: OrderCopyStage;
  title: string;
  subtitle?: string;
  badge: string;
  disclaimer: string;
  /** `reference` = أسعار التطبيق المتزامنة؛ `dynamics` = مصدر نهائي من Dynamics. */
  priceSource: 'reference' | 'dynamics';
  priceSourceLabel: string;
  customerName: string;
  customerCode?: string;
  /** رقم الطلب الداخلي. */
  orderNumber: string;
  /** رقم أمر البيع في Dynamics (يُعرض بعد الرفع). */
  salesOrderNumber?: string;
  date: string;
  lines: OrderCopyLine[];
  total: number;
  currencyCode: string;
  /** إجمالي Dynamics المقروء (المرحلة الثانية). */
  dynamicsTotal?: number;
  /** فرق الإجمالي (Dynamics − مبدئي). */
  totalDifference?: number;
  /** هل يوجد اختلاف (وحدة/سعر/كمية/إجمالي)؟ */
  hasPriceChanges?: boolean;
  /** ليست فاتورة. */
  isInvoice: false;
  /** هل ما زالت بانتظار اعتماد الإدارة؟ */
  awaitingAdminApproval: boolean;
  /** مثال توضيحي من المستخدم — مش مستند صادر من النظام. */
  isIllustrativeExample?: boolean;
  /** طباعة الباركود؟ (الافتراضي false). */
  showBarcode?: boolean;
}

function num(v: unknown): number | undefined {
  if (v === null || v === undefined || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

function unitLabelOf(raw: unknown): SaleUnitLabel | string {
  const s = String(raw ?? '').trim();
  if (s === 'طقم' || s === 'قطعة' || s === 'كرتونة') return s;
  return s || 'كرتونة';
}

export interface MinimalItem {
  productCode?: string;
  productName?: string;
  color?: string;
  size?: string;
  saleUnit?: string;
  cartonCount?: number;
  pieceCount?: number;
  totalUnits?: number;
  totalPieces?: number;
  quantityDescription?: string;
  unitPrice?: number;
  appliedPrice?: number;
  pricePerCarton?: number;
  pricePerPiece?: number;
  totalBeforeTax?: number;
  discountAmount?: number;
  taxAmount?: number;
  netTotal?: number;
  totalPrice?: number;
  barcode?: string;
  product?: { code?: string; barcode?: string; saleUnit?: string; name?: string };
}

export function lineTotalOf(item: MinimalItem): number {
  const direct = num(item.netTotal) ?? num(item.totalPrice);
  if (direct !== undefined) return direct;
  const base = num(item.totalBeforeTax) ?? 0;
  const disc = num(item.discountAmount) ?? 0;
  const tax = num(item.taxAmount) ?? 0;
  return base - disc + tax;
}

export function unitPriceOf(item: MinimalItem): number {
  return (
    num(item.unitPrice) ??
    num(item.appliedPrice) ??
    num(item.pricePerCarton) ??
    num(item.pricePerPiece) ??
    0
  );
}

function unitOf(item: MinimalItem): SaleUnitLabel | string {
  const explicit = unitLabelOf(item.saleUnit ?? item.product?.saleUnit);
  if (item.saleUnit || item.product?.saleUnit) return explicit;
  const c = num(item.cartonCount) ?? 0;
  const p = num(item.pieceCount) ?? 0;
  if (c > 0 && p === 0) return 'كرتونة';
  if (p > 0 && c === 0) return 'قطعة';
  return explicit;
}

function quantityOf(item: MinimalItem, unit: string): number {
  const total = num(item.totalUnits) ?? num(item.totalPieces);
  if (unit === 'قطعة') return total ?? num(item.pieceCount) ?? 0;
  if (unit === 'كرتونة') return num(item.cartonCount) ?? total ?? 0;
  return total ?? (num(item.cartonCount) ?? 0) + (num(item.pieceCount) ?? 0);
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/* ══════════════════════════════════════════════════════════════════════
 * المرحلة 1 — نسخة مبدئية
 * ══════════════════════════════════════════════════════════════════════ */

export interface BuildPreliminaryInput {
  customerName: string;
  customerCode?: string;
  orderNumber: string;
  date?: string;
  items: MinimalItem[];
  total?: number;
  currencyCode?: string;
  awaitingAdminApproval?: boolean;
  isIllustrativeExample?: boolean;
  showBarcode?: boolean;
}

export function buildPreliminaryOrderCopy(input: BuildPreliminaryInput): OrderCopy {
  const showBarcode = input.showBarcode === true;
  const lines: OrderCopyLine[] = (input.items || []).map((item) => {
    const unit = unitOf(item);
    const unitPrice = round2(unitPriceOf(item));
    const lineTotal = round2(lineTotalOf(item));
    return {
      itemNumber: String(item.productCode ?? item.product?.code ?? '').trim(),
      productName: String(item.productName ?? item.product?.name ?? '').trim(),
      color: String(item.color ?? '').trim() || undefined,
      size: String(item.size ?? '').trim() || undefined,
      unit,
      quantity: quantityOf(item, unit),
      cartonCount: num(item.cartonCount),
      pieceCount: num(item.pieceCount),
      totalUnits: num(item.totalUnits) ?? num(item.totalPieces),
      quantityDescription: item.quantityDescription,
      unitPrice,
      lineTotal,
      preliminaryUnitPrice: unitPrice,
      preliminaryLineTotal: lineTotal,
      currencyCode: input.currencyCode || 'EGP',
      barcode: showBarcode ? (item.barcode ?? item.product?.barcode) : undefined,
    };
  });
  const total = round2(input.total ?? lines.reduce((s, l) => s + l.lineTotal, 0));
  return {
    stage: 'preliminary',
    title: PRELIMINARY_COPY_TITLE,
    subtitle: PRELIMINARY_COPY_SUBTITLE,
    badge: PRELIMINARY_COPY_BADGE,
    disclaimer: PRELIMINARY_DISCLAIMER,
    priceSource: 'reference',
    priceSourceLabel: 'أسعار متزامنة من النظام (مبدئية)',
    customerName: input.customerName,
    customerCode: input.customerCode,
    orderNumber: input.orderNumber,
    date: input.date ?? new Date().toISOString().slice(0, 10),
    lines,
    total,
    currencyCode: input.currencyCode || 'EGP',
    isInvoice: false,
    awaitingAdminApproval: input.awaitingAdminApproval !== false,
    isIllustrativeExample: input.isIllustrativeExample === true,
    showBarcode,
  };
}

/* ══════════════════════════════════════════════════════════════════════
 * المرحلة 2 — مراجعة الأسعار بعد الرفع (Dynamics مصدر نهائي)
 * ══════════════════════════════════════════════════════════════════════ */

export interface DynamicsLineReadBack {
  itemNumber?: string;
  quantity?: number;
  salesUnit?: string;
  salesPrice?: number;
  lineAmount?: number;
  lineDescription?: string;
  currencyCode?: string;
  inventoryLotId?: string;
  salesOrderLineStatus?: string;
  color?: string;
  size?: string;
}

export interface BuildFinalInput {
  preliminary?: OrderCopy | null;
  customerName: string;
  customerCode?: string;
  orderNumber: string;
  salesOrderNumber?: string;
  date?: string;
  lines: DynamicsLineReadBack[];
  totalAmount?: number;
  currencyCode?: string;
  showBarcode?: boolean;
  /** باركود لكل صنف لو القالب طالب طباعته. */
  barcodeByItem?: Record<string, string>;
}

/** مفتاح مطابقة السطر: رقم الصنف + الوحدة (نفس الصنف ممكن يتبعت سطرين: كرتونة وقطعة). */
const copyLineKey = (l: { itemNumber: string; unit: string }) =>
  `${l.itemNumber}|${String(l.unit || '').trim()}`;

export function buildFinalOrderCopy(input: BuildFinalInput): OrderCopy {
  const showBarcode = input.showBarcode === true;
  const preByItem = new Map<string, OrderCopyLine>();
  (input.preliminary?.lines ?? []).forEach((l) => { if (l.itemNumber) preByItem.set(copyLineKey(l), l); });

  const lines: OrderCopyLine[] = (input.lines || []).map((l) => {
    const itemNumber = String(l.itemNumber ?? '').trim();
    const pre =
      preByItem.get(`${itemNumber}|${String(l.salesUnit ?? '').trim()}`) ||
      Array.from(preByItem.values()).find((x) => x.itemNumber === itemNumber);
    const unit = unitLabelOf(l.salesUnit ?? pre?.unit);
    const unitPrice = round2(num(l.salesPrice) ?? pre?.unitPrice ?? 0);
    const quantity = num(l.quantity) ?? pre?.quantity ?? 0;
    const lineTotal = round2(num(l.lineAmount) ?? round2(unitPrice * quantity));
    return {
      itemNumber,
      productName: String(l.lineDescription ?? pre?.productName ?? '').trim(),
      unit,
      quantity,
      quantityDescription: pre?.quantityDescription,
      unitPrice,
      lineTotal,
      preliminaryUnitPrice: pre?.preliminaryUnitPrice,
      preliminaryLineTotal: pre?.preliminaryLineTotal,
      currencyCode: l.currencyCode || input.currencyCode || pre?.currencyCode || 'EGP',
      inventoryLotId: l.inventoryLotId,
      salesOrderLineStatus: l.salesOrderLineStatus?.trim() || undefined,
      color: l.color?.trim() || pre?.color || undefined,
      size: l.size?.trim() || pre?.size || undefined,
      barcode: showBarcode ? input.barcodeByItem?.[itemNumber] : undefined,
    };
  });

  const sumLines = round2(lines.reduce((s, l) => s + l.lineTotal, 0));
  const dynamicsTotal = round2(num(input.totalAmount) ?? sumLines);
  const preliminaryTotal = input.preliminary?.total;
  const totalDifference = preliminaryTotal !== undefined ? round2(dynamicsTotal - preliminaryTotal) : undefined;

  return {
    stage: 'final_approved',
    title: FINAL_COPY_TITLE,
    subtitle: 'الفاتورة المعتمدة والمسجلة للعميل — من Dynamics 365',
    badge: FINAL_COPY_BADGE,
    disclaimer: FINAL_PRICE_NOTE,
    priceSource: 'dynamics',
    priceSourceLabel: 'المصدر النهائي: Dynamics 365',
    customerName: input.customerName,
    customerCode: input.customerCode,
    orderNumber: input.orderNumber,
    salesOrderNumber: input.salesOrderNumber,
    date: input.date ?? new Date().toISOString().slice(0, 10),
    lines,
    total: dynamicsTotal,
    dynamicsTotal,
    currencyCode: input.currencyCode || 'EGP',
    totalDifference,
    hasPriceChanges: totalDifference !== undefined ? Math.abs(totalDifference) > 0.001 : undefined,
    isInvoice: false,
    awaitingAdminApproval: false,
    showBarcode,
  };
}

/* ══════════════════════════════════════════════════════════════════════
 * المقارنة بين المبدئي والنهائي المعتمد
 * ══════════════════════════════════════════════════════════════════════ */

export interface LineDiff {
  itemNumber: string;
  kind: 'price_changed' | 'unit_changed' | 'quantity_changed' | 'line_total_changed' | 'added' | 'removed';
  message: string;
  preliminary?: { unit?: string; quantity?: number; unitPrice?: number; lineTotal?: number };
  final?: { unit?: string; quantity?: number; unitPrice?: number; lineTotal?: number };
}

export interface PriceComparison {
  hasChanges: boolean;
  totalDifference: number;
  diffs: LineDiff[];
  reasonHints: string[];
}

export function comparePreliminaryVsFinal(preliminary: OrderCopy | null | undefined, finalCopy: OrderCopy): PriceComparison {
  const diffs: LineDiff[] = [];
  if (!preliminary) {
    return { hasChanges: false, totalDifference: 0, diffs: [], reasonHints: [] };
  }
  const pre = new Map(preliminary.lines.map((l) => [copyLineKey(l), l]));
  const fin = new Map(finalCopy.lines.map((l) => [copyLineKey(l), l]));
  // احتياط برقم الصنف وحده: لو الصنف موجود مرة واحدة في كل جهة بوحدات مختلفة
  // دي «وحدة اتغيّرت» مش سطر محذوف + سطر مضاف.
  const preByItemNo = new Map<string, OrderCopyLine>();
  const preItemCounts = new Map<string, number>();
  preliminary.lines.forEach((l) => {
    preItemCounts.set(l.itemNumber, (preItemCounts.get(l.itemNumber) || 0) + 1);
    if (!preByItemNo.has(l.itemNumber)) preByItemNo.set(l.itemNumber, l);
  });
  const finItemCounts = new Map<string, number>();
  finalCopy.lines.forEach((l) => {
    finItemCounts.set(l.itemNumber, (finItemCounts.get(l.itemNumber) || 0) + 1);
  });
  const consumedPre = new Set<string>();

  for (const [item, f] of fin) {
    let p = pre.get(item);
    if (!p && preItemCounts.get(f.itemNumber) === 1 && finItemCounts.get(f.itemNumber) === 1) {
      const cand = preByItemNo.get(f.itemNumber);
      if (cand && !consumedPre.has(copyLineKey(cand))) p = cand;
    }
    if (!p) {
      diffs.push({ itemNumber: item, kind: 'added', message: `صنف أضيف في Dynamics: ${f.productName || item}`, final: snap(f) });
      continue;
    }
    consumedPre.add(copyLineKey(p));
    if (normUnit(p.unit) !== normUnit(f.unit)) {
      diffs.push({ itemNumber: item, kind: 'unit_changed', message: `الوحدة تغيرت: ${p.unit} ← ${f.unit}`, preliminary: snap(p), final: snap(f) });
    }
    if (!approxEq(p.quantity, f.quantity)) {
      diffs.push({ itemNumber: item, kind: 'quantity_changed', message: `الكمية تغيرت: ${p.quantity} ← ${f.quantity}`, preliminary: snap(p), final: snap(f) });
    }
    if (!approxEq(p.unitPrice, f.unitPrice)) {
      diffs.push({ itemNumber: item, kind: 'price_changed', message: `السعر تغير: ${p.unitPrice} ← ${f.unitPrice}`, preliminary: snap(p), final: snap(f) });
    }
    if (!approxEq(p.lineTotal, f.lineTotal)) {
      diffs.push({ itemNumber: item, kind: 'line_total_changed', message: `إجمالي السطر تغير: ${p.lineTotal} ← ${f.lineTotal}`, preliminary: snap(p), final: snap(f) });
    }
  }
  for (const [item, p] of pre) {
    if (!fin.has(item) && !consumedPre.has(item)) {
      diffs.push({ itemNumber: item, kind: 'removed', message: `صنف لم يظهر في Dynamics: ${p.productName || item}`, preliminary: snap(p) });
    }
  }

  const totalDifference = round2((finalCopy.dynamicsTotal ?? finalCopy.total) - preliminary.total);
  const hasChanges = diffs.length > 0 || Math.abs(totalDifference) > 0.001;

  const kinds = new Set(diffs.map((d) => d.kind));
  const reasonHints: string[] = [];
  if (kinds.has('unit_changed')) reasonHints.push('فرق وحدة البيع (قطعة/كرتونة/طقم) أو تحويل الوحدة / Allow unit conversion.');
  if (kinds.has('price_changed')) reasonHints.push('سعر خاص بالعميل أو مجموعة أسعار / اتفاقية أسعار / خصم في Dynamics.');
  if (kinds.has('quantity_changed')) reasonHints.push('تعديل كمية في Dynamics.');
  if (kinds.has('added') || kinds.has('removed')) reasonHints.push('سطر أُضيف/أُزيل في Dynamics.');
  if (Math.abs(totalDifference) > 0.001 && diffs.length === 0) reasonHints.push('فرق إجمالي (ضريبة/خصم/مصاريف أو تاريخ الشحن).');

  return { hasChanges, totalDifference, diffs, reasonHints };
}

function snap(l: OrderCopyLine) {
  return { unit: l.unit, quantity: l.quantity, unitPrice: l.unitPrice, lineTotal: l.lineTotal };
}
function approxEq(a: number, b: number): boolean { return Math.abs((a || 0) - (b || 0)) <= 0.001; }
function normUnit(u: string): string { return String(u || '').trim(); }

/** ترجمة حالة سطر البيع في Dynamics (SalesOrderLineStatus) للعرض. */
export function salesOrderLineStatusLabel(status?: string | null): string {
  const s = String(status || '').trim().toLowerCase();
  if (!s) return '—';
  if (s.includes('invoic')) return 'تمت الفوترة النهائية';
  if (s.includes('deliver')) return 'تم الشحن للعميل';
  if (s.includes('backorder')) return 'محجوز — لم يُشحن بعد';
  if (s.includes('open')) return 'مفتوح';
  return String(status).trim();
}

/** هل يمكن إصدار فاتورة رسمية؟ (مرحلة 3 — بعد التسليم + ترحيل Dynamics.) */
export function officialInvoiceNotice(invoiceNo?: string | null, pdfUrl?: string | null): { hasOfficialInvoice: boolean; title: string } {
  const has = Boolean((invoiceNo || '').trim());
  return { hasOfficialInvoice: has, title: has ? OFFICIAL_INVOICE_TITLE : PRELIMINARY_COPY_TITLE };
}
