/**
 * حجز الكميات (Soft reservation).
 *
 * الفكرة: الرصيد اللي الإدارة بترفعه كل يوم من السيستم هو الأساس. أي طلبية
 * اتعملت **بعد آخر رفع رصيد** (من أي مندوب) بتتحسب محجوزة وبتتخصم من المتاح
 * فوراً، عشان محدش يحجز نفس الكمية مرتين. لما الرصيد الجديد يترفع (اليوم
 * التالي) الحجوزات بتتصفر تلقائياً، لأن الرصيد الجديد طالع من السيستم وفيه
 * الطلبيات المعتمدة متخصمة، والمش معتمدة بترجع للمتاح.
 *
 * الرصيد متسجل بالكراتين، فالقطع بتتحسب كسر كرتونة: 6 قطع بشدة 4 = 1.5 ك.
 * الحجز بيمنع الطلب: الكمية المطلوبة ما تتعداش المتاح (فرع + أكتوبر) بعد
 * خصم الحجوزات المعلقة — والزيادة عن متاح الفرع ضمن متاح أكتوبر بتتسجل
 * نواقص توريد على سطر الطلبية (stockPolicy.shouldEnforceReservations).
 */
import type { Invoice, OrderStatus, Product } from '../types';

/** حالات ما بتحجزش كمية: مسودة أو ملغاة/مرفوضة أو مرتجع كامل. */
const NON_RESERVING_STATUSES: ReadonlySet<OrderStatus> = new Set<OrderStatus>([
  'مسودة',
  'مرفوضة / ملغاة',
  'ملغاة',
  'مرتجع',
]);

export const MAIN_WAREHOUSE_KEY = '__main_warehouse__';

export interface ProductReservation {
  /** كراتين (ممكن كسر) محجوزة لكل فرع — المفتاح اسم الفرع زي ما هو في الطلبية. */
  byBranch: Map<string, number>;
  /** كراتين محجوزة من مخزن أكتوبر الرئيسي. */
  main: number;
}

export interface StockReservations {
  /** بداية فترة الحجز (آخر رفع رصيد، أو أول اليوم لو مفيش رفع مسجّل). */
  since: string;
  byProductId: Map<string, ProductReservation>;
  byProductCode: Map<string, ProductReservation>;
}

export const EMPTY_RESERVATIONS: StockReservations = {
  since: new Date(0).toISOString(),
  byProductId: new Map(),
  byProductCode: new Map(),
};

/** بداية فترة الحجز: وقت آخر رفع رصيد، أو أول اليوم الحالي لو مفيش. */
export function reservationWindowStart(stockUploadedAt: string | null | undefined, now: Date = new Date()): string {
  const t = stockUploadedAt ? Date.parse(stockUploadedAt) : NaN;
  if (Number.isFinite(t)) return new Date(t).toISOString();
  const startOfDay = new Date(now);
  startOfDay.setHours(0, 0, 0, 0);
  return startOfDay.toISOString();
}

function invoiceTime(inv: Invoice): number {
  const t = Date.parse(inv.createdAt || '');
  if (Number.isFinite(t)) return t;
  const d = Date.parse(inv.date || '');
  return Number.isFinite(d) ? d : NaN;
}

/** كمية السطر بالكراتين (القطع كسر كرتونة). */
export function lineCartons(item: { cartonCount?: number; pieceCount?: number; cartonQuantity?: number }): number {
  const factor = Number(item.cartonQuantity) > 0 ? Number(item.cartonQuantity) : 1;
  const cartons = Math.max(0, Number(item.cartonCount) || 0);
  const pieces = Math.max(0, Number(item.pieceCount) || 0);
  return cartons + pieces / factor;
}

function addTo(map: Map<string, ProductReservation>, key: string, branch: string, qty: number, fromMain: boolean) {
  if (!key) return;
  let r = map.get(key);
  if (!r) {
    r = { byBranch: new Map(), main: 0 };
    map.set(key, r);
  }
  if (fromMain) r.main += qty;
  else r.byBranch.set(branch, (r.byBranch.get(branch) || 0) + qty);
}

/**
 * يحسب الحجوزات من الطلبيات.
 * @param invoices كل الطلبيات المعروفة (السيرفر + المحلية). المكرر بنفس الـid بيتحسب مرة واحدة.
 * @param excludeInvoiceId طلبية بتتعدل دلوقتي — كميتها ما تتحسبش عليها.
 */
export function computeReservations(
  invoices: Invoice[],
  since: string,
  excludeInvoiceId?: string | null,
): StockReservations {
  const sinceMs = Date.parse(since);
  const byProductId = new Map<string, ProductReservation>();
  const byProductCode = new Map<string, ProductReservation>();
  const seen = new Set<string>();

  for (const inv of invoices) {
    if (!inv || !inv.id || seen.has(inv.id)) continue;
    seen.add(inv.id);
    if (excludeInvoiceId && inv.id === excludeInvoiceId) continue;
    if (NON_RESERVING_STATUSES.has(inv.status)) continue;
    const t = invoiceTime(inv);
    if (!Number.isFinite(t) || t < sinceMs) continue;
    const branch = (inv.branchName || '').trim();
    for (const item of inv.items || []) {
      const qty = lineCartons(item);
      if (qty <= 0) continue;
      const fromMain = item.fulfillFromMainWarehouse === true || item.fulfilledFrom === 'main_warehouse';
      addTo(byProductId, String(item.productId || ''), branch, qty, fromMain);
      addTo(byProductCode, String(item.productCode || '').trim(), branch, qty, fromMain);
    }
  }
  return { since, byProductId, byProductCode };
}

/** حجز الصنف: بالـid الأول، ولو مش موجود بالكود. */
export function reservationFor(res: StockReservations, product: Pick<Product, 'id' | 'code'>): ProductReservation | undefined {
  return res.byProductId.get(product.id) || (product.code ? res.byProductCode.get(String(product.code).trim()) : undefined);
}

/**
 * الكمية المحجوزة من فرع معيّن.
 * @param branchMatches دالة مطابقة أسماء الفروع (isBranchMatch) — عشان "فرع المنيا" = "المنيا".
 */
export function reservedInBranch(
  r: ProductReservation | undefined,
  branch: string,
  branchMatches: (a: string, b: string) => boolean,
): number {
  if (!r) return 0;
  let total = 0;
  r.byBranch.forEach((qty, b) => {
    if (branchMatches(b, branch)) total += qty;
  });
  return total;
}

export interface AdjustedStockAvailability {
  /** متاح الفرع بعد خصم حجوزات الطلبيات المعلقة لفرع الطلبية. */
  branchAvailable: number;
  /** متاح مخزن أكتوبر بعد خصم ما اتحجز منه للتوريد. */
  mainAvailable: number;
  /** الإجمالي المسموح طلبه للصنف ده دلوقتي. */
  totalAvailable: number;
  /** المحجوز من فرع الطلبية ضمن فترة الحجز. */
  branchReserved: number;
  /** المحجوز من مخزن أكتوبر ضمن فترة الحجز. */
  mainReserved: number;
}

/**
 * المتاح الحقيقي للطلب: الرصيد الفعلي ناقص حجوزات الطلبيات المعلقة لكل
 * المناديب (منذ آخر رفع رصيد). ده اللي بيمنع مندوبين يحجزوا نفس الكمية،
 * وبيتحسب بنفس الطريقة في السلة وعند إنشاء الطلبية وفي النواقص.
 */
export function adjustedAvailability(
  res: StockReservations,
  product: Pick<Product, 'id' | 'code'>,
  branchStock: number,
  mainStock: number,
  branchName: string,
  branchMatches: (a: string, b: string) => boolean,
): AdjustedStockAvailability {
  const r = reservationFor(res, product);
  const branchReserved = reservedInBranch(r, branchName, branchMatches);
  const mainReserved = r?.main ?? 0;
  const branchAvailable = Math.max(0, (Number(branchStock) || 0) - branchReserved);
  const mainAvailable = Math.max(0, (Number(mainStock) || 0) - mainReserved);
  return {
    branchAvailable,
    mainAvailable,
    totalAvailable: branchAvailable + mainAvailable,
    branchReserved,
    mainReserved,
  };
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * تنسيق كمية بالكراتين لعرضها: 57.5 ك بشدة 4 → "57 ك + 2 ق".
 */
export function formatCartonsPieces(cartons: number, factor: number, smallAbbr = 'ق'): string {
  const sign = cartons < 0 ? '-' : '';
  const abs = Math.abs(cartons);
  const f = factor > 0 ? factor : 1;
  let whole = Math.floor(abs + 1e-9);
  let pieces = Math.round((abs - whole) * f);
  if (pieces >= f) {
    whole += 1;
    pieces = 0;
  }
  if (pieces === 0 || f === 1) return `${sign}${f === 1 ? round2(abs) : whole} ك`;
  return whole === 0 ? `${sign}${pieces} ${smallAbbr}` : `${sign}${whole} ك + ${pieces} ${smallAbbr}`;
}
