/**
 * حساب الوحدة/الكمية/السعر حسب **وحدة البيع مع المنتج** — وحدة نقية.
 * ══════════════════════════════════════════════════════════════════════════
 * نموذج المحاسبة المعتمد:
 *
 *  • **طقم (set):** الوحدة `طقم`. العدد = كم الطقم. السعر = **سعر الطقم**
 *    (= سعر القطعة الوحيدة للطقم). الإجمالي = عدد × سعر الطقم.
 *  • **قطعة (piece):** الوحدة `قطعة`. العدد = كم القطعة. السعر = **سعر
 *    القطعة**. الإجمالي = عدد × سعر القطعة.
 *  • **كرتونة (carton):** الوحدة `كرتونة`. **شدة الكرتونة `factor`**
 *    (مثلاً 6). العدد = كم الكرتونة. السعر = **`cartonPrice` = شدة × سعر
 *    القطعة/الطقم** ... **إلا لو الصنف/الباركود ده عنده وحدة كرتونة فعلية**
 *    → نستخدم **سعر الكرتونة الفعلي**. الإجمالي = عدد الكرتونات × سعر الكرتونة.
 *
 * **مفيش تحويل وحدات عشوائي** ومفيش ضرب/قسمة خفية. الوحدة تيجي من المنتج،
 * والباركود مطابق `ItemNumber`. **المصدر النهائي يبقى Dynamics** — السعر
 * المحسوب هنا **مرجعي/مبدئي**، و`SalesPrice`/`SalesUnitSymbol`/`OrderedSalesQuantity`
 * /`LineAmount` المُعادة من Dynamics هي النهائية (`Allow unit conversion` +
 * سعر العميل + اتفاقيات + تاريخ الشحن).
 */

export type SaleUnit = 'طقم' | 'قطعة' | 'كرتونة';

export interface UnitPricingInput {
  saleUnit?: string | null;
  product?: { saleUnit?: string | null } | null;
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
    // الوحدة كرتونة: العدد = كم الكرتونة (القطع الزائدة تُبلَّغ منفصلة، ما تُدمجش هنا).
    return cartonCount;
  }

  // طقم: العدد = عدد الأطقم — بدون ضرب في الشدة.
  //  • شدة 1: القطعة هي الطقم، فالقطع المفردة بتتعد أطقم (سلوك الفواتير القديمة).
  //  • شدة > 1: زي الكرتونة — القطع الزيادة بتتبعت منفصلة في piece_count.
  // `totalUnits` في سطور الفواتير القديمة قد يكون مضروباً في الشدة، فمش بنعتمد عليه هنا.
  if (unit === 'طقم') {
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
    // سعر الكرتونة الفعلي لو موجود؛ وإلا شدة × سعر القطعة/الطقم.
    const cartonPrice = num(item.pricePerCarton) ?? num(item.cartonPrice);
    if (cartonPrice !== undefined && cartonPrice > 0) return round2(cartonPrice);
    // ⚠️ `appliedPrice` في التطبيق = سعر الكرتونة؛ لو ما فيهش سعر كرتونة مستقل نستخدمه، وإلا نشتق من القطعة.
    const perPiece = num(item.pricePerPiece) ?? num(item.piecePrice) ?? num(item.unitPrice) ?? 0;
    const actualCartonUnit = hasRealCartonUnit(item) && (num(item.pricePerCarton) ?? num(item.cartonPrice)) !== undefined;
    if (actualCartonUnit) return round2(cartonPrice ?? perPiece);
    return round2(perPiece * pack);
  }
  if (unit === 'طقم') {
    // سعر الطقم = سعر الحزمة المخزّن في السطر (appliedPrice/pricePerCarton) —
    // في الفواتير الجديدة = الشدة × سعر القطعة، وفي القديمة = اللي اتسجّل وقتها.
    const packPrice = num(item.appliedPrice) ?? num(item.pricePerCarton) ?? num(item.cartonPrice);
    if (packPrice !== undefined && packPrice > 0) return round2(packPrice);
    const perPiece = num(item.pricePerPiece) ?? num(item.piecePrice) ?? num(item.unitPrice) ?? 0;
    return round2(perPiece * pack);
  }
  // قطعة: سعر الوحدة = سعر القطعة.
  // ⚠️ لا نبدأ بـ `appliedPrice` — في التطبيق `appliedPrice` = **سعر الكرتونة**!
  return round2(
    num(item.pricePerPiece) ?? num(item.piecePrice) ?? num(item.unitPrice) ??
    num(item.appliedPrice) ?? num(item.pricePerCarton) ?? 0
  );
}

/** الإجمالي = العدد × السعر (مرجعي؛ النهائي `LineAmount` من Dynamics). */
export function lineTotalForUnit(item: UnitPricingInput): number {
  return round2(orderedSalesQuantity(item) * salesPriceForUnit(item));
}
