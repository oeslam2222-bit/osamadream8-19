import { sellingFactor, type SaleUnit, type SaleUnitLabel } from './productPricing';

/**
 * حساب وحدات المخزون لسطر طلب/فاتورة.
 *
 * الشيت بيوصل المخزون **بالكرتونة** (4 = 4 كراتين)، والبيع ممكن يكون بالقطعة.
 * لو خصمنا الكراتين الصحيحة بس، بيع قطعتين من كرتونة شدة 12 ما بيتخصمش خالص.
 * فالمعادلة هنا: كراتين كاملة + (قطع ÷ شدة الكرتونة) — يعني الخصم بيتحسب
 * على القطعة كمان، والرصيد ينزل بكسر الكرتونة الصح (3.833 كرتونة).
 */

export interface StockLineLike {
  cartonCount?: number | null;
  carton_count?: number | null;
  pieceCount?: number | null;
  piece_count?: number | null;
  cartonQuantity?: number | null;
  carton_quantity?: number | null;
  saleUnit?: string | null;
  product?: {
    cartonQuantity?: number | null;
    factor?: number | null;
    saleUnit?: string | null;
  } | null;
}

/** تقريب لثلاث خانات عشرية حتى لا تتراكم أخطاء الأرقام العشرية في الرصيد. */
export const roundStockUnits = (value: number): number => {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 1000) / 1000;
};

/** شدة الكرتونة لسطر: من السطر أولًا ثم من الصنف ثم 1. */
export function lineCartonFactor(line: StockLineLike): number {
  const raw =
    line.cartonQuantity ??
    line.carton_quantity ??
    line.product?.cartonQuantity ??
    line.product?.factor ??
    1;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : 1;
}

/**
 * وحدات المخزون للسطر بالكرتونة (تقبل الكسر):
 *   كراتين + قطع ÷ شدة. الطقم شدة القطع فيه 1، فالقطع بتتحسب كما هي.
 */
export function stockUnitsOfLine(line: StockLineLike): number {
  const cartons = Number(line.cartonCount ?? line.carton_count ?? 0) || 0;
  const pieces = Number(line.pieceCount ?? line.piece_count ?? 0) || 0;
  if (pieces <= 0) return roundStockUnits(cartons);
  const unit = (line.saleUnit ?? line.product?.saleUnit) as SaleUnit | SaleUnitLabel | null | undefined;
  const factor = sellingFactor(unit, lineCartonFactor(line));
  const per = factor > 0 ? factor : 1;
  return roundStockUnits(cartons + pieces / per);
}

/** نص مختصر للرصيد: 4 · 3.5 · 3.833 (بدون أصفار زايدة). */
export function formatStockUnits(value: number): string {
  const safe = roundStockUnits(value);
  return String(Number(safe.toFixed(3)));
}

/** وصف مقروء: «3 كرتونة + 10 قطعة» عندما يكون الرصيد كسرًا. */
export function describeStockUnits(value: number, factor: number): string {
  const safe = Math.max(0, roundStockUnits(value));
  const per = Number.isFinite(factor) && factor > 1 ? factor : 0;
  if (!per) return `${formatStockUnits(safe)} كرتونة`;
  let whole = Math.floor(safe + 1e-9);
  let pieces = Math.round((safe - whole) * per);
  // حمل الكسر إلى كرتونة كاملة عندما تكتمل القطع (مثلاً 3.999 كرتونة).
  if (pieces >= per) {
    pieces -= per;
    whole += 1;
  }
  if (pieces <= 0) return `${whole} كرتونة`;
  // احتفظ بالقيمة (بدون كسر) عندما تكتمل.
  return whole > 0 ? `${whole} كرتونة + ${pieces} قطعة` : `${pieces} قطعة`;
}
