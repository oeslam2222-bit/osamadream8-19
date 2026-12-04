/**
 * حمولة Dynamics 365 F&O — بناء وتحقّق (المرحلة 2).
 *
 * ─────────────────────────────────────────────────────────────────────────
 * 1) الحمولة **ثابتة ولا تُزاد**: customer_code, invoice_number,
 *    requested_shipping_date, items[{item_number, barcode, ordered_sales_quantity}].
 *    لا أسعار ولا وحدات ولا unified_code — Dynamics هو مصدر السعر النهائي.
 * 2) الباركود **سري**: يتحرك من السيرفر للـflow فقط، وممنوع يظهر في أي رسالة
 *    أو تقرير أو استجابة للمتصفح.
 * 3) رد الـflow المتوقع:
 *      { status, sales_order,
 *        lines[{description, quantity, unit, unit_price, line_amount}],
 *        order_total, errors[] }
 * 4) بعد الرد:
 *    • نقارن وصف **كل سطر** باسم الصنف المتوقع (matchesProductDescription).
 *    • أي سطر بباركود "0" وصفه مختلف = failed (D365 يختار المنتج بالباركود).
 *    • نحسب فرق سعر D365 عن السعر التقديري للمندوب.
 *
 * الملف نقي (بدون Deno/شبكة) عشان يتاختبر بـ vitest ويتستورد من Edge Function.
 */

import { matchesProductDescription } from './barcodeValidation';

/* ══════════════════════════════════════════════════════════════════════
   1) الحمولة
   ══════════════════════════════════════════════════════════════════════ */

export interface D365PushItem {
  item_number: string;
  barcode: string;
  ordered_sales_quantity: number;
}

export interface D365PushPayload {
  customer_code: string;
  invoice_number: string;
  requested_shipping_date: string;
  items: D365PushItem[];
}

/** المفاتيح المسموحة فقط في الحمولة — أي مفتاح تاني = خرق للمواصفة. */
export const D365_PAYLOAD_KEYS = [
  'customer_code',
  'invoice_number',
  'requested_shipping_date',
  'items',
] as const;

export const D365_ITEM_KEYS = ['item_number', 'barcode', 'ordered_sales_quantity'] as const;

export interface PayloadLineInput {
  itemNumber: string;
  barcode: string;
  quantity: number;
}

export type BuildPayloadResult =
  | { ok: true; payload: D365PushPayload }
  | { ok: false; problems: string[] };

/**
 * الكمية بالوحدة المختارة — نفس منطق `orderedSalesQuantity` في التطبيق:
 * كرتونة → عدد الكرتونات؛ طقم/قطعة → العدد كما هو (بدون ضرب في الشدة).
 */
export function orderedQuantityFor(item: any): number {
  const rawUnit = String(item?.saleUnit ?? item?.product?.saleUnit ?? '').trim();
  const unit = rawUnit || 'كرتونة';
  const toNum = (v: unknown): number | undefined => {
    if (v === null || v === undefined || v === '') return undefined;
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  };
  const cartonCount = toNum(item?.cartonCount) ?? 0;
  const pieceCount = toNum(item?.pieceCount) ?? 0;
  const total = toNum(item?.totalUnits) ?? toNum(item?.totalPieces);

  if (unit === 'كرتونة') return cartonCount;
  if (total !== undefined) return total;
  if (pieceCount > 0) return pieceCount;
  if (cartonCount > 0 && pieceCount === 0) return cartonCount;
  return pieceCount || cartonCount || 0;
}

/** تاريخ الشحن المطلوب: تاريخ الطلبية (بتوقيت محلي) بصيغة YYYY-MM-DD. */
export function resolveShippingDate(raw: unknown, now: Date = new Date()): string {
  const text = String(raw ?? '').trim();
  const match = text.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (match) return `${match[1]}-${match[2]}-${match[3]}`;
  // تواريخ dd/mm/yyyy أو dd-mm-yyyy
  const dmy = text.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (dmy) {
    const day = dmy[1].padStart(2, '0');
    const month = dmy[2].padStart(2, '0');
    return `${dmy[3]}-${month}-${day}`;
  }
  return now.toISOString().slice(0, 10);
}

export function buildD365PushPayload(input: {
  customerCode: string;
  invoiceNumber: string;
  requestedShippingDate: string;
  lines: readonly PayloadLineInput[];
}): BuildPayloadResult {
  const problems: string[] = [];
  const customerCode = String(input.customerCode ?? '').trim();
  const invoiceNumber = String(input.invoiceNumber ?? '').trim();
  const shippingDate = String(input.requestedShippingDate ?? '').trim();
  const lines = Array.isArray(input.lines) ? input.lines : [];

  if (!customerCode) problems.push('كود العميل (customer_code) مفقود — لا يمكن إنشاء أمر بيع.');
  if (!invoiceNumber) problems.push('رقم الطلبية (invoice_number) مفقود.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(shippingDate)) {
    problems.push('تاريخ الشحن المطلوب (requested_shipping_date) غير صالح.');
  }
  if (lines.length === 0) problems.push('لا توجد سطور في الطلبية.');

  const items: D365PushItem[] = lines.map((line, index) => {
    const itemNumber = String(line?.itemNumber ?? '').trim();
    const barcode = String(line?.barcode ?? '');
    const quantity = Number(line?.quantity);
    const label = itemNumber || `السطر ${index + 1}`;

    if (!itemNumber) problems.push(`السطر ${index + 1}: كود الصنف مفقود.`);
    if (!barcode.trim()) problems.push(`«${label}»: باركود الصنف مفقود.`);
    if (!Number.isFinite(quantity) || quantity <= 0 || Math.abs(quantity % 1) > 1e-9) {
      problems.push(`«${label}»: الكمية لازم تكون عدداً صحيحاً أكبر من صفر.`);
    }

    return { item_number: itemNumber, barcode, ordered_sales_quantity: Number(quantity) };
  });

  if (problems.length) return { ok: false, problems };

  return {
    ok: true,
    payload: {
      customer_code: customerCode,
      invoice_number: invoiceNumber,
      requested_shipping_date: shippingDate,
      items,
    },
  };
}

/* ══════════════════════════════════════════════════════════════════════
   2) قراءة رد الـflow
   ══════════════════════════════════════════════════════════════════════ */

export type D365FlowStatus = 'success' | 'failed' | 'partial' | 'unknown';

export interface D365FlowLine {
  itemNumber: string;
  quantity?: number;
  unit: string;
  unitPrice?: number;
  lineAmount?: number;
  description: string;
}

export interface D365FlowResponse {
  status: D365FlowStatus;
  salesOrder: string;
  orderTotal?: number;
  lines: D365FlowLine[];
  errors: string[];
}

function pick(obj: any, keys: readonly string[]): any {
  if (!obj || typeof obj !== 'object') return undefined;
  for (const key of keys) {
    const value = obj[key];
    if (value !== undefined && value !== null && String(value).trim() !== '') return value;
  }
  const lowered = new Map<string, string>();
  for (const key of Object.keys(obj)) lowered.set(key.toLowerCase(), key);
  for (const key of keys) {
    const actual = lowered.get(key.toLowerCase());
    if (actual === undefined) continue;
    const value = obj[actual];
    if (value !== undefined && value !== null && String(value).trim() !== '') return value;
  }
  return undefined;
}

function toNumber(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

/** رد الـflow: { status, sales_order, lines[], order_total, errors[] }. */
export function parseD365FlowResponse(body: unknown): D365FlowResponse {
  const root: any =
    (body as any)?.receipt ?? (body as any)?.result ?? (body as any)?.data ?? body ?? {};

  const rawStatus = String(pick(root, ['status', 'result', 'outcome']) ?? '').trim().toLowerCase();
  const status: D365FlowStatus =
    ['success', 'succeeded', 'ok', 'created', 'completed', 'done'].includes(rawStatus)
      ? 'success'
      : ['failed', 'failure', 'error', 'rejected', 'partial', 'partially_succeeded'].includes(rawStatus)
        ? rawStatus === 'partial' || rawStatus === 'partially_succeeded'
          ? 'partial'
          : 'failed'
        : 'unknown';

  const rawLines = pick(root, ['lines', 'sales_order_lines', 'salesOrderLines', 'items']);
  const lines: D365FlowLine[] = Array.isArray(rawLines)
    ? rawLines.map((line: any) => ({
        itemNumber: String(pick(line, ['item_number', 'itemNumber', 'ItemNumber']) ?? '').trim(),
        quantity: toNumber(pick(line, ['ordered_sales_quantity', 'orderedSalesQuantity', 'quantity'])),
        unit: String(pick(line, ['unit', 'sales_unit', 'salesUnit', 'unit_symbol']) ?? '').trim(),
        unitPrice: toNumber(pick(line, ['unit_price', 'unitPrice', 'sales_price', 'salesPrice'])),
        lineAmount: toNumber(pick(line, ['line_amount', 'lineAmount', 'amount', 'line_total'])),
        description: String(
          pick(line, ['description', 'line_description', 'lineDescription', 'product_name', 'name']) ?? '',
        ).trim(),
      }))
    : [];

  const rawErrors = pick(root, ['errors', 'error', 'messages']);
  const errors: string[] = Array.isArray(rawErrors)
    ? rawErrors
        .map((err: any) =>
          typeof err === 'string' ? err : String(err?.message ?? err?.error ?? JSON.stringify(err)),
        )
        .filter((message: string) => message && message !== '{}')
    : rawErrors
      ? [String(rawErrors)]
      : [];

  return {
    status,
    salesOrder: String(pick(root, ['sales_order', 'salesOrder', 'sales_order_number', 'order_number']) ?? '').trim(),
    orderTotal: toNumber(pick(root, ['order_total', 'orderTotal', 'total_amount', 'total'])),
    lines,
    errors,
  };
}

/* ══════════════════════════════════════════════════════════════════════
   3) التحقق من الرد (مصدر الحقيقة = Dynamics)
   ══════════════════════════════════════════════════════════════════════ */

export interface SentLineForVerification {
  itemNumber: string;
  barcode: string;
  quantity: number;
  productName: string;
}

export interface D365Verification {
  ok: boolean;
  problems: string[];
  /** أصناف باركودها "0" رجع منتج مختلف لها — الفاتورة failed. */
  zeroMismatch: string[];
  /** سطور وصفها مختلف عن اسم الصنف المتوقع (غير باركود "0") — تُعرض كتحذير. */
  descriptionMismatches: string[];
}

export function verifyD365FlowResponse(
  sent: readonly SentLineForVerification[],
  response: D365FlowResponse,
): D365Verification {
  const problems: string[] = [];
  const zeroMismatch: string[] = [];
  const descriptionMismatches: string[] = [];

  if (response.status !== 'success') {
    problems.push(
      `الـflow لم يرجع نجاحاً (status=${response.status})${
        response.errors.length ? `: ${response.errors.join(' | ')}` : ''
      }`,
    );
  }
  if (!response.salesOrder) problems.push('لم يرجع sales_order — إنشاء أمر البيع غير مؤكد.');
  if (response.orderTotal === undefined) problems.push('لم يرجع order_total — إجمالي أمر البيع غير مؤكد.');
  if (response.lines.length !== sent.length) {
    problems.push(
      `عدد السطور المرتجعة (${response.lines.length}) لا يساوي المرسل (${sent.length}).`,
    );
  }

  sent.forEach((line, index) => {
    const label = line.productName || line.itemNumber || `السطر ${index + 1}`;
    const returned = response.lines[index];

    if (returned?.quantity !== undefined && Number(returned.quantity) !== Number(line.quantity)) {
      problems.push(
        `«${label}»: الكمية المرتجعة (${returned.quantity}) لا تساوي المطلوبة (${line.quantity}).`,
      );
    }

    // مقارنة وصف كل سطر باسم الصنف المتوقع.
    const descriptionMatches = matchesProductDescription(line.productName, returned?.description);
    if (!descriptionMatches) {
      descriptionMismatches.push(label);
    }

    // باركود "0" حقيقي لبعض الأصناف: D365 يختار المنتج بالباركود، فأي اختلاف
    // في الوصف = منتج مختلف → الفاتورة failed. لباقي السطور الاختلاف تحذير.
    if (line.barcode === '0') {
      const matchedSomewhere = response.lines.some((candidate) =>
        matchesProductDescription(line.productName, candidate.description),
      );
      if (!returned?.description) {
        problems.push(`«${label}»: الـflow لم يرجع وصف السطر — لا يمكن تأكيد مطابقة الصنف.`);
      }
      if (!matchedSomewhere) {
        zeroMismatch.push(label);
        problems.push(`«${label}»: المنتج المرتجع من Dynamics غير مطابق للصنف — الفاتورة لم تُعتمد.`);
      }
    }
  });

  return { ok: problems.length === 0, problems, zeroMismatch, descriptionMismatches };
}

/* ══════════════════════════════════════════════════════════════════════
   4) فرق السعر عن التقديري
   ══════════════════════════════════════════════════════════════════════ */

export interface PriceComparisonLine {
  item_number: string;
  description: string;
  estimated_total: number;
  actual_total: number;
  difference: number;
}

export interface PriceComparison {
  lines: PriceComparisonLine[];
  estimated_total: number;
  actual_total: number;
  /** + يعنى Dynamics أغلى من التقديري، - يعنى أرخص. */
  difference: number;
}

const round2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;

export function comparePrices(
  estimated: readonly { itemNumber: string; estimatedTotal: number }[],
  response: D365FlowResponse,
): PriceComparison {
  const lines: PriceComparisonLine[] = response.lines.map((line, index) => {
    const estimatedTotal = Number(estimated[index]?.estimatedTotal ?? 0);
    const actualTotal = Number(line.lineAmount ?? 0);
    return {
      item_number: line.itemNumber || estimated[index]?.itemNumber || '',
      description: line.description,
      estimated_total: round2(estimatedTotal),
      actual_total: round2(actualTotal),
      difference: round2(actualTotal - estimatedTotal),
    };
  });

  const estimatedTotal = round2(estimated.reduce((sum, line) => sum + Number(line.estimatedTotal || 0), 0));
  const actualTotal = round2(Number(response.orderTotal ?? lines.reduce((sum, line) => sum + line.actual_total, 0)));

  return {
    lines,
    estimated_total: estimatedTotal,
    actual_total: actualTotal,
    difference: round2(actualTotal - estimatedTotal),
  };
}

/** نتيجة آمنة للمتصفح — بلا باركود ولا حمولة ولا رابط فلو. */
export function toSafeFlowResult(response: D365FlowResponse) {
  return {
    status: response.status,
    sales_order: response.salesOrder,
    order_total: response.orderTotal ?? null,
    lines: response.lines.map((line) => ({
      item_number: line.itemNumber,
      description: line.description,
      ordered_sales_quantity: line.quantity ?? null,
      unit: line.unit,
      unit_price: line.unitPrice ?? null,
      line_amount: line.lineAmount ?? null,
    })),
    errors: response.errors,
  };
}
