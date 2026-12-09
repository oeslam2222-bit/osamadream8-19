/**
 * حساب الوحدة/الكمية/السعر حسب **وحدة البيع مع المنتج** — وحدة نقية.
 * ══════════════════════════════════════════════════════════════════════════
 * نموذج المحاسبة المعتمد:
 *
 *  • **طقم (set):** الوحدة `طقم`.
 *      - لو الوحدة الأساسية هي الطقم (طقم فقط أو طقم + قطعة): العدد = عدد الأطقم،
 *        والسعر = سعر الطقم (الشدة × سعر القطعة).
 *      - لو الصنف وحدتين (كرتونة + طقم) وتم اختيار الوحدة الصغرى "طقم":
 *        العدد = عدد الأطقم، والسعر = سعر الطقم المباشر (بدون ضرب في الشدة).
 *  • **قطعة (piece):** الوحدة `قطعة`. العدد = كم القطعة. السعر = **سعر القطعة**.
 *  • **كرتونة (carton):** الوحدة `كرتونة`. **شدة الكرتونة `factor`**.
 *    العدد = كم الكرتونة. السعر = سعر الكرتونة (= الشدة × سعر الوحدة الصغرى).
 */

export type SaleUnit = 'طقم' | 'قطعة' | 'كرتونة';

export interface UnitPricingInput {
  saleUnit?: string | null;
  smallUnit?: string | null;
  product?: { saleUnit?: string | null; smallUnit?: string | null } | null;
  // الكميات
  cartonCount?: number;
  pieceCount?: number;
  totalUnits?: number;
  totalPieces?: number;
  cartonQuantity?: number; // شدة الكرتونة (factor)
  factor?: number;
  // الأسعار
  appliedPrice?: number;
  unitPrice?: number;
  pricePerPiece?: number;
  pricePerCarton?: number;
  piecePrice?: number;
  cartonPrice?: number;
}

function num(v: unknown): number | undefined {
  if (v === null || v === undefined || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}
function round2(n: number): number { return Math.round((n + Number.EPSILON) * 100) / 100; }

/** وحدة البيع مع المنتج (افتراضي آمن). */
export function saleUnitOf(item: UnitPricingInput): SaleUnit {
  const s = String(item.saleUnit ?? item.product?.saleUnit ?? '').trim();
  if (s === 'طقم' || s === 'قطعة' || s === 'كرتونة') return s;
  return 'كرتونة';
}

/** شدة الكرتونة (ق/ك) — `factor`. */
export function packSizeOf(item: UnitPricingInput): number {
  return num(item.cartonQuantity) ?? num(item.factor) ?? 1;
}

/** هل للصنف وحدة **كرتونة فعلية** في Dynamics؟ (لا تحويل — نستخدم سعر الكرتونة الفعلي لو موجود). */
export function hasRealCartonUnit(item: UnitPricingInput): boolean {
  return saleUnitOf(item) === 'كرتونة';
}

/** العدد بالوحدة المحددة (بلا ضرب/قسمة خفية). */
export function orderedSalesQuantity(item: UnitPricingInput): number {
  const unit = saleUnitOf(item);
  const cartonCount = num(item.cartonCount) ?? 0;
  const pieceCount = num(item.pieceCount) ?? 0;

  if (unit === 'كرتونة') {
    // الوحدة كرتونة: العدد = كم الكرتونة (القطع/الأطقم الزائدة تُبلَّغ منفصلة، ما تُدمجش هنا).
    return cartonCount;
  }

  // طقم: العدد = عدد الأطقم — بدون ضرب في الشدة.
  //  • شدة 1 (أو وحدة صغرى "طقم" في كرتونة+طقم): العدد الموجود هو عدد الأطقم.
  //  • شدة > 1 (طقم كوحدة أساسية): زي الكرتونة — القطع الزائدة بتتبعت منفصلة في piece_count.
  if (unit === 'طقم') {
    const small = String(item.smallUnit ?? item.product?.smallUnit ?? '').trim();
    if (small === 'طقم') {
      return cartonCount > 0 ? cartonCount : pieceCount;
    }
    const explicit = packSizeOf(item) > 1 ? cartonCount : cartonCount + pieceCount;
    if (explicit > 0) return explicit;
    return num(item.totalUnits) ?? num(item.totalPieces) ?? 0;
  }

  // قطعة: العدد = إجمالي القطع (المغلّفة + المفردة).
  const total = num(item.totalUnits) ?? num(item.totalPieces);
  if (total !== undefined) return total;
  if (pieceCount > 0) return pieceCount;
  if (cartonCount > 0 && pieceCount === 0) return cartonCount;
  return pieceCount || cartonCount || 0;
}

/** السعر لكل وحدة بيع (مرجعي/مبدئي — النهائي من Dynamics). */
export function salesPriceForUnit(item: UnitPricingInput): number {
  const unit = saleUnitOf(item);
  const pack = packSizeOf(item);
  if (unit === 'كرتونة') {
    const perPiece = num(item.pricePerPiece) ?? num(item.piecePrice) ?? num(item.unitPrice) ?? 0;
    const cartonPrice = num(item.pricePerCarton) ?? num(item.cartonPrice);
    if (cartonPrice !== undefined && cartonPrice > 0) return round2(cartonPrice);
    const actualCartonUnit = hasRealCartonUnit(item) && cartonPrice !== undefined;
    if (actualCartonUnit) return round2(cartonPrice ?? perPiece);
    return round2(perPiece * pack);
  }
  if (unit === 'طقم') {
    const small = String(item.smallUnit ?? item.product?.smallUnit ?? '').trim();
    if (small === 'طقم') {
      // في كرتونة + طقم: الطقم هو الوحدة الصغيرة وسعره المباشر هو pricePerPiece / appliedPrice.
      const directSetPrice =
        num(item.pricePerPiece) ?? num(item.piecePrice) ?? num(item.appliedPrice) ?? num(item.unitPrice);
      if (directSetPrice !== undefined && directSetPrice > 0) return round2(directSetPrice);
      const cartonP = num(item.pricePerCarton) ?? num(item.cartonPrice) ?? 0;
      return round2(pack > 0 ? cartonP / pack : cartonP);
    }
    const perPiece = num(item.pricePerPiece) ?? num(item.piecePrice) ?? num(item.unitPrice) ?? 0;
    const packPrice = num(item.appliedPrice) ?? num(item.pricePerCarton) ?? num(item.cartonPrice);
    if (packPrice !== undefined && packPrice > 0) {
      // تصحيح تلقائي لو السطر محفوظ بالخطأ بسعر القطعة الفردية رغم إن الشدة > 1
      if (pack > 1 && perPiece > 0 && Math.abs(packPrice - perPiece) < 0.01) {
        return round2(perPiece * pack);
      }
      return round2(packPrice);
    }
    return round2(perPiece * pack);
  }
  // قطعة: سعر الوحدة = سعر القطعة.
  return round2(
    num(item.pricePerPiece) ?? num(item.piecePrice) ?? num(item.unitPrice) ??
    num(item.appliedPrice) ?? num(item.pricePerCarton) ?? 0
  );
}

/** الإجمالي = العدد × السعر (مرجعي؛ النهائي `LineAmount` من Dynamics). */
export function lineTotalForUnit(item: UnitPricingInput): number {
  return round2(orderedSalesQuantity(item) * salesPriceForUnit(item));
}
