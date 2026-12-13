import { parseNumericValue } from './numericParsing';

/**
 * قاعدة التسعير الواحدة للتطبيق كله: سعر القطعة × شدة الكرتونة = سعر الكرتونة.
 *
 * الشيت بيوصل بأشكال مختلفة، والأساس دايمًا **سعر القطعة**:
 *   - "770 ج.م / قطعة"       → سعر قطعة ⇒ سعر الكرتونة = 770 × الشدة
 *   - "3,080 ج.م"            → مفيش وحدة مكتوبة ⇒ برضه **سعر قطعة** (الأساس)
 *   - "3,080 ج.م / كرتونة"  → الوحدة المكتوبة بتغلب ⇒ القطعة = 3,080 ÷ الشدة
 *   - "4 ق/ك" / "٤" / "4 قطع بالكرتونة" → الشدة = 4
 *   - "((blank))"            → خلية فاضية، مش قيمة
 *
 * كل حاجة بتقرأ أسعار الأصناف (الاستيراد، sanitizeProducts، الكتالوج) لازم
 * تعدّي من هنا، وإلا كل مكان هيحسب بقاعدة مختلفة والكتالوج هيقول رقم والفاتورة رقم تاني.
 */

/**
 * وحدة البيع اللي السعر بيتحسب بيها.
 *   - `piece`  → قطعة
 *   - `carton` → كرتونة
 *   - `set`    → طقم (وحدة بيع جديدة: نفس المعادلة سعر القطعة × الشدة)
 */
export type SaleUnit = 'piece' | 'carton' | 'set';

/** القيم الثلاثة المسموحة لوحدة البيع بالعربي (هي اللي بتتخزن في القاعدة وتبعت لـDynamics). */
export type SaleUnitLabel = 'طقم' | 'قطعة' | 'كرتونة';

/**
 * هل سعر الوحدة بيتضرب في الشدة؟
 *   • كرتونة → آه: سعر الكرتونة = الشدة × سعر القطعة.
 *   • طقم   → آه: الطقم زي الكرتونة، سعره = الشدة (عدد قطع الطقم) × سعر القطعة.
 *   • قطعة  → لأ: السعر هو سعر القطعة نفسها.
 */
export const isBundledSaleUnit = (unit: SaleUnit | null | undefined): boolean =>
  unit === 'carton' || unit === 'set';

/**
 * معامل الكمية (عدد القطع في الوحدة الواحدة):
 *   • طقم   → الشدة (عدد القطع داخل الطقم) — الطقم زي الكرتونة.
 *   • قطعة  → الشدة (الكرتونة المغلّفة = الشدة قطع).
 *   • كرتونة → الشدة (عدد القطع داخل الكرتونة).
 */
export function sellingFactor(
  _saleUnit: SaleUnit | SaleUnitLabel | null | undefined,
  factor: unknown,
): number {
  return parseCartonFactor(factor);
}

/**
 * بيحوّل أي صيغة جاية من الشيت/الإدخال لقيمة موحّدة، ويرجع `null` لو مش وحدة معروفة.
 * بيقبل الكتابات الشائعة: "كرتونة"/"كرتون"/"carton"، "قطعة"/"قطعه"/"piece"، "طقم"/"set".
 */
export function normalizeSaleUnit(raw: unknown): SaleUnit | null {
  if (raw === null || raw === undefined) return null;
  const text = stripPlaceholderText(String(raw)).toLowerCase();
  if (!text) return null;
  if (/طقم|set/.test(text)) return 'set';
  if (/كرتون|carton|box|كارتونه|كارتونة/.test(text)) return 'carton';
  if (/قطعة|قطعه|قطع|piece|pieces|pcs|pc/.test(text)) return 'piece';
  return null;
}

/**
 * بيقرأ الوحدة من الخلية ويرجّع القيمة الافتراضية `carton` (كرتونة)
 * لو الخلية فاضية أو فيها قيمة مش معروفة — زي ما المستخدم طلب.
 */
export function resolveSaleUnitOrDefault(raw: unknown): SaleUnitLabel {
  return saleUnitLabel(normalizeSaleUnit(raw) ?? 'carton');
}

const NON_NEGATIVE = (value: number) => (Number.isFinite(value) && value > 0 ? value : 0);

/** تقريب مبلغ لقرشين — نفس دقة formatCurrency. */
export const roundMoney = (value: number): number => {
  const safe = Number.isFinite(value) ? value : 0;
  return Math.round(safe * 100) / 100;
};

/**
 * كلمات بتوصل من الشيت/قاعدة البيانات وهي **مش بيانات**: `(blank)`، `((blank))`،
 * `(null)`، `n/a`، `undefined`. المستخدم طلب صريح إنها متظهرش خالص، فبنشيلها
 * من النص نفسه بدل ما نخبيها وقت العرض — كده مبتتخزنش أصلًا في الكتالوج.
 */
const PARENTHESISED_PLACEHOLDER = /\(+\s*(?:blank|null|none|nil|undefined|n\/?a)\s*\)+/gi;
const BARE_PLACEHOLDER = /(?:^|[\s\-_/|,•·])(?:blank|null|none|nil|undefined|n\/?a)(?=$|[\s\-_/|,•·])/gi;
/** كلمة "نون" (ن) في ألوان/أحجام الأصناف — تُحذف من العرض ولا تُعتبر جزءًا من القيمة الفعلية */
const NOON_PLACEHOLDER = /(?:^|[\s\-_/|,•·])نون(?=$|[\s\-_/|,•·])/gi;
const EDGE_JUNK = /^[\s\-_/|,•·]+|[\s\-_/|,•·]+$/g;

/**
 * يشيل كلمة blank (وأخواتها) من أي نص جاي من الشيت أو من الداتا القديمة.
 * بيرجع `''` لو الخلية كانت مجرد placeholder، عشان الكود اللي بيستخدمها
 * يعتبرها "مفيش قيمة" بدل ما يطبعها.
 */
export function stripPlaceholderText(raw: string | number | null | undefined): string {
  if (raw === null || raw === undefined) return '';
  let text = String(raw).trim();
  if (!text) return '';

  // لو كانت الخلية أو النص بالكامل عبارة عن blank أو ((blank)) أو (null) أو مشتقاتها بأي عدد أقواس
  if (/^[\(\[\{\s]*\b(?:blank|null|none|nil|undefined|n\/?a|فاضي|بدون|لا يوجد|غير محدد)\b[\)\]\}\s]*$/i.test(text)) {
    return '';
  }

  // إزالة أي كلمات placeholder داخل النص
  text = text.replace(/[\(\[\{]+\s*(?:blank|null|none|nil|undefined|n\/?a)\s*[\)\]\}]+/gi, ' ');
  text = text.replace(/(?:^|[\s\-_/|,•·])(?:blank|null|none|nil|undefined|n\/?a)(?=$|[\s\-_/|,•·])/gi, ' ');
  text = text.replace(/(?:^|[\s\-_/|,•·])نون(?=$|[\s\-_/|,•·])/gi, ' ');
  text = text.replace(/\u00A0/g, ' ');
  text = text.replace(/\s{2,}/g, ' ');
  text = text.replace(/(?:[-|,•·]\s*){2,}/g, (run) => `${run.trim().charAt(0)} `);
  text = text.replace(/\s{2,}/g, ' ');
  text = text.replace(/^[\s\-_/|,•·\(\)]+|[\s\-_/|,•·\(\)]+$/g, '');

  if (/^[\(\[\{\s]*\b(?:blank|null|none)\b[\)\]\}\s]*$/i.test(text)) {
    return '';
  }

  return text.trim();
}

const CARTON_UNIT_RE = /كرتون|كراتين|carton|box/i;
const PIECE_UNIT_RE = /(?:^|[\s/|(])(?:قطعة|قطعه|قطع|piece|pieces|pcs|pc)(?=$|[\s/|)])/i;

/**
 * بيقرأ الوحدة من نص الخلية نفسها: "ج.م / كرتونة" → carton، "ج.م / قطعة" → piece.
 * لو الخلية مفيهاش وحدة مكتوبة بيرجع `null`، وساعتها معنى العمود هو اللي يحكم.
 */
export function detectSaleUnit(raw: unknown): SaleUnit | null {
  if (raw === null || raw === undefined) return null;
  const text = stripPlaceholderText(String(raw));
  if (!text) return null;
  if (CARTON_UNIT_RE.test(text)) return 'carton';
  if (PIECE_UNIT_RE.test(text)) return 'piece';
  return null;
}

/**
 * شدة الكرتونة (Factor / ق/ك). أي حاجة مش رقم صالح أو أقل من 1 بتترجع `fallback`
 * (افتراضيًا 1) — وشدة 1 معناها إن الصنف بيتباع بالقطعة، مش إن الكرتونة فاضية.
 */
export function parseCartonFactor(raw: unknown, fallback = 1): number {
  const value = parseNumericValue(raw);
  if (!Number.isFinite(value) || value <= 0) return fallback;
  return Math.max(1, roundMoney(value));
}


export interface ProductPricingInput {
  /** السعر اللي في عمود "سعر القطعة" (أو أي عمود سعره الافتراضي للقطعة). */
  piecePrice?: unknown;
  /** السعر اللي في عمود "سعر الكرتونة" (أو أي عمود سعره الافتراضي للكرتونة). */
  cartonPrice?: unknown;
  /** شدة الكرتونة. */
  factor?: unknown;
  /** الوحدة المكتوبة جوّه خلية سعر القطعة، لو موجودة. */
  pieceUnitHint?: SaleUnit | null;
  /** الوحدة المكتوبة جوّه خلية سعر الكرتونة، لو موجودة. */
  cartonUnitHint?: SaleUnit | null;
  /**
   * وحدة البيع المعتمدة للصنف (طقم / قطعة / كرتونة) من الكتالوج.
   * لو اتحددت بتغلب اسم الوحدة المُشتق من الشدة — عشان "طقم" ما تبقاش "كرتونة".
   */
  saleUnit?: SaleUnit | SaleUnitLabel | null;
}

export interface ResolvedProductPricing {
  factor: number;
  piecePrice: number;
  cartonPrice: number;
  /** الوحدة اللي السعر المعروض بيتحسب بيها. */
  unit: SaleUnit;
  /** شدة 1 ⇒ الصنف بيتباع بالقطعة، مفيش "كرتونة" تتكلم عنها. */
  isSinglePiece: boolean;
}

/**
 * بيحوّل أي شكل أسعار جاي من الشيت لزوج متسق (سعر قطعة، سعر كرتونة).
 *
 * ترتيب الحسم:
 *   1. الوحدة المكتوبة في الخلية بتغلب معنى العمود (لو الشيت بيقول "/ كرتونة" يبقى رقم كرتونة).
 *   2. شدة = 1 ⇒ سعر القطعة = سعر الكرتونة = الرقم اللي موجود، والوحدة "قطعة".
 *   3. عندنا سعر قطعة ⇒ سعر الكرتونة = سعر القطعة × الشدة.
 *   4. عندنا سعر كرتونة بس ⇒ سعر القطعة = سعر الكرتونة ÷ الشدة.
 */
export function resolveProductPricing(input: ProductPricingInput): ResolvedProductPricing {
  const factor = parseCartonFactor(input.factor);
  let piecePrice = NON_NEGATIVE(parseNumericValue(input.piecePrice));
  let cartonPrice = NON_NEGATIVE(parseNumericValue(input.cartonPrice));
  const pieceUnitHint = input.pieceUnitHint ?? null;
  const cartonUnitHint = input.cartonUnitHint ?? null;

  // 1. الوحدة المكتوبة في الخلية أدق من عنوان العمود.
  if (pieceUnitHint === 'carton') {
    if (cartonPrice <= 0) cartonPrice = piecePrice;
    piecePrice = 0;
  } else if (cartonUnitHint === 'piece') {
    if (piecePrice <= 0) piecePrice = cartonPrice;
    cartonPrice = 0;
  }

  // 2. وحدة "طقم": الطقم زي الكرتونة — سعر الطقم = سعر القطعة × الشدة
  //    (الشدة = عدد قطع الطقم). `cartonPrice` هنا = سعر الطقم.
  if (normalizeSaleUnit(input.saleUnit) === 'set') {
    if (piecePrice > 0) {
      return { factor, piecePrice: roundMoney(piecePrice), cartonPrice: roundMoney(piecePrice * factor), unit: 'set', isSinglePiece: factor <= 1 };
    }
    return { factor, piecePrice: roundMoney(cartonPrice / factor), cartonPrice: roundMoney(cartonPrice), unit: 'set', isSinglePiece: factor <= 1 };
  }

  // 3. صنف بالقطعة (Factor = 1): مفيش كرتونة، السعر هو سعر القطعة.
  if (factor <= 1) {
    const price = piecePrice > 0 ? piecePrice : cartonPrice;
    return {
      factor: 1,
      piecePrice: roundMoney(price),
      cartonPrice: roundMoney(price),
      unit: 'piece',
      isSinglePiece: true,
    };
  }

  // 4. سعر القطعة هو المصدر: الكرتونة = القطعة × الشدة.
  if (piecePrice > 0) {
    return {
      factor,
      piecePrice: roundMoney(piecePrice),
      cartonPrice: roundMoney(piecePrice * factor),
      unit: 'carton',
      isSinglePiece: false,
    };
  }

  // 5. سعر الكرتونة بس: القطعة = الكرتونة ÷ الشدة.
  if (cartonPrice > 0) {
    return {
      factor,
      piecePrice: roundMoney(cartonPrice / factor),
      cartonPrice: roundMoney(cartonPrice),
      unit: 'carton',
      isSinglePiece: false,
    };
  }

  return { factor, piecePrice: 0, cartonPrice: 0, unit: 'carton', isSinglePiece: false };
}

/**
 * الوحدة الصغيرة (اللي بيتعد بيها pieceCount): "طقم" أو "قطعة".
 * بتتقري من عمود "الوحده 2". أي قيمة تانية (أو نفس الوحدة الكبيرة) = مفيش وحدة صغيرة → قطعة.
 */
export function resolveSmallUnit(raw: unknown, bigUnit?: unknown): 'طقم' | 'قطعة' | undefined {
  const small = normalizeSaleUnit(raw);
  if (small !== 'set' && small !== 'piece') return undefined;
  if (normalizeSaleUnit(bigUnit) === small) return undefined;
  return small === 'set' ? 'طقم' : 'قطعة';
}

/** اسم الوحدة الصغيرة للعرض (الافتراضي قطعة). */
export const smallUnitLabel = (smallUnit?: string | null): 'طقم' | 'قطعة' =>
  smallUnit === 'طقم' ? 'طقم' : 'قطعة';

/** اسم الوحدة اللي بيتكتب جنب السعر في الواجهات. */
export const saleUnitLabel = (unit: SaleUnit): SaleUnitLabel =>
  unit === 'piece' ? 'قطعة' : unit === 'set' ? 'طقم' : 'كرتونة';

/**
 * وحدة بيع سطر فاتورة للعرض (قطعة/كرتونة/طقم): من وحدة البيع المسجلة على السطر،
 * وإلا من تركيبة الكمية (كراتين بس/قطع بس) والوحدة الصغيرة.
 */
export const invoiceItemUnitLabel = (item: {
  saleUnit?: string | null;
  smallUnit?: string | null;
  cartonCount?: number | null;
  pieceCount?: number | null;
  product?: { saleUnit?: string | null } | null;
}): string => {
  const raw = String(item?.saleUnit || item?.product?.saleUnit || '').trim();
  if (/طقم|set/i.test(raw)) return 'طقم';
  if (/قطعة|قطع|حبة|piece/i.test(raw)) return 'قطعة';
  if (/كرتونة|كرتون|carton/i.test(raw)) return 'كرتونة';
  if (raw) return raw;
  const cartons = Number(item?.cartonCount) || 0;
  const pieces = Number(item?.pieceCount) || 0;
  if (cartons > 0 && pieces === 0) return 'كرتونة';
  if (pieces > 0 && cartons === 0) return smallUnitLabel(item?.smallUnit);
  return '—';
};

/** سعر الوحدة اللي بتتباع بيها + معامل الكمية — مصدر واحد للسلة والفاتورة والـPDF. */
export interface SellingUnitResolution {
  unit: SaleUnit;
  unitLabel: SaleUnitLabel;
  /** معامل الكمية: الشدة (عدد القطع في الطقم/الكرتونة). */
  quantityFactor: number;
  /** سعر الوحدة اللي بتتباع: سعر الطقم/القطعة، أو سعر الكرتونة (= الشدة × السعر). */
  unitPrice: number;
}

/**
 * يحسم سعر ومعامل الوحدة اللي بتتباع بيها:
 *   طقم   → سعر الطقم = الشدة × سعر القطعة (زي الكرتونة).
 *   قطعة  → سعر القطعة، الكمية = عدد القطع (الكرتونة المغلّفة = الشدة قطع).
 *   كرتونة → سعر الكرتونة = الشدة × سعر القطعة/الطقم (أو السعر الفعلي لو مفيش سعر قطعة).
 */
export function resolveSellingUnit(input: ProductPricingInput): SellingUnitResolution {
  const piecePrice = NON_NEGATIVE(parseNumericValue(input.piecePrice));
  const cartonPrice = NON_NEGATIVE(parseNumericValue(input.cartonPrice));
  const factor = parseCartonFactor(input.factor);
  // نفس اشتقاق resolveProductPricing: وحدة غير مذكورة + شدة 1 = قطعة، وإلا كرتونة.
  const unit = normalizeSaleUnit(input.saleUnit) ?? (factor <= 1 ? 'piece' : 'carton');

  if (unit === 'set') {
    // الطقم زي الكرتونة: سعر الطقم = سعر القطعة × الشدة.
    const price = piecePrice > 0 ? piecePrice * factor : cartonPrice;
    return { unit, unitLabel: 'طقم', quantityFactor: factor, unitPrice: roundMoney(price) };
  }
  if (unit === 'piece') {
    const price =
      piecePrice > 0 ? piecePrice : cartonPrice > 0 && factor > 0 ? cartonPrice / factor : 0;
    return { unit, unitLabel: 'قطعة', quantityFactor: factor, unitPrice: roundMoney(price) };
  }
  const price = piecePrice > 0 ? piecePrice * factor : cartonPrice;
  return { unit, unitLabel: 'كرتونة', quantityFactor: factor, unitPrice: roundMoney(price) };
}

/**
 * سعر **الحزمة** اللي بيتضرب في عدد الحزم (`cartonCount`) في السلة والفاتورة.
 *
 * ليه؟ لأن السلة بتخزّن الكمية كـ حزم + قطع مفردة:
 *   • طقم   → الحزمة = طقم واحد، السعر = سعر الطقم.
 *   • كرتونة → الحزمة = كرتونة، السعر = سعر الكرتونة (= الشدة × سعر القطعة).
 *   • قطعة  → الحزمة = كرتونة مغلّفة فيها الشدة قطعة، فسعر الحزمة = الشدة × سعر القطعة.
 *
 * من غير كده كانت الحزمة الكاملة من صنف "قطعة" بتتحسب بسعر قطعة واحدة
 * (6 قطع × 100 = 100 جنيه بدل 600) — لأن `unitPrice` للقطعة سعر قطعة،
 * بينما المعادلة بتضربه في عدد الحزم.
 */
export function packPriceFor(selling: SellingUnitResolution): number {
  if (selling.unit === 'piece') {
    return roundMoney(selling.unitPrice * selling.quantityFactor);
  }
  return roundMoney(selling.unitPrice);
}

/**
 * بيختار السعر اللي المفروض يتعرض للعميل:
 *   - صنف كرتونة ⇒ سعر الكرتونة
 *   - صنف قطعة (Factor = 1) ⇒ سعر القطعة (نفس الرقم، بس المسمى بيختلف)
 */
export function resolveDisplayPrice(input: ProductPricingInput): ResolvedProductPricing & {
  displayPrice: number;
  unitLabel: string;
} {
  const pricing = resolveProductPricing(input);
  // السعر المعروض بيحكمه سعر الوحدة اللي بتتباع: طقم/قطعة = سعر الوحدة نفسها،
  // وكرتونة = الشدة × سعر القطعة/الطقم.
  const selling = resolveSellingUnit(input);
  return {
    ...pricing,
    unit: selling.unit,
    displayPrice: selling.unitPrice,
    unitLabel: selling.unitLabel,
  };
}

/** زرار إضافة سريعة: الوحدة اللي هيضيفها + نوع الإضافة اللي يفهمه `addToCart`. */
export interface QuickAddUnitOption {
  /** اسم الوحدة الحقيقي للصنف (طقم/قطعة/كرتونة) — هو اللي يتكتب على الزرار. */
  unit: 'طقم' | 'قطعة' | 'كرتونة';
  /** `carton` = الوحدة الكبيرة (الوحده 1)، `piece` = الوحدة الصغيرة (الوحده 2). */
  orderType: 'carton' | 'piece';
}

/**
 * أزرار الإضافة السريعة لصنف — من وحداته هو، مش «+كرتونة / +قطعة» ثابتين.
 *
 *  - الوحدة الكبيرة (`saleUnit`، الوحده 1) دايمًا زرار.
 *  - الوحدة الصغيرة (`smallUnit`، الوحده 2) زرار **بس لو الصنف ليه وحدة صغيرة
 *    معلنة فعلًا**. `smallUnit` بيتملى من الشيت بس لما "الوحده 2" معبّية —
 *    يعني للوحدة دي باركود2 متسجل لـDynamics. صنف من غير وحدة صغيرة لو اتبعتله
 *    "قطعة" بيترفض عند الإرسال ("الوحدة غير مسجّلة للصنف").
 *  - صنف بيتباع بالقطعة (saleUnit = قطعة) = زرار واحد.
 */
export function quickAddUnitOptions(product: {
  saleUnit?: string | null;
  smallUnit?: string | null;
}): QuickAddUnitOption[] {
  const big = saleUnitLabel(normalizeSaleUnit(product.saleUnit) ?? 'carton');
  const options: QuickAddUnitOption[] = [{ unit: big, orderType: 'carton' }];
  const small = resolveSmallUnit(product.smallUnit, product.saleUnit);
  if (small && big !== 'قطعة') options.push({ unit: small, orderType: 'piece' });
  return options;
}

/** كمية وحدة واحدة في السلة — زي ما هتتبعت لـDynamics (كل وحدة بباركودها). */
export interface CartUnitQuantity {
  unit: 'كرتونة' | 'طقم' | 'قطعة';
  quantity: number;
}

const UNIT_ORDER: Record<CartUnitQuantity['unit'], number> = { 'كرتونة': 0, 'طقم': 1, 'قطعة': 2 };

/**
 * الكميات لكل وحدة بالاسم الحقيقي (كرتونة / طقم / قطعة) بدل «كراتين / قطع» —
 * نفس تقسيم السطور اللي بتتبعت لـDynamics (`expandDispatchLines`):
 *  - العدد الكبير (cartonCount) = الوحدة الكبيرة للصنف (saleUnit)
 *  - العدد الصغير (pieceCount) = الوحدة الصغيرة (smallUnit، الافتراضي قطعة)
 *  - صنف بيتباع بالقطعة: كله قطع (الكرتونة المغلّفة × الشدة + القطع).
 */
export function cartQuantitiesByUnit(
  items: ReadonlyArray<{
    cartonCount?: number | null;
    pieceCount?: number | null;
    cartonQuantity?: number | null;
    product?: { saleUnit?: string | null; smallUnit?: string | null; cartonQuantity?: number | null } | null;
  }>,
): CartUnitQuantity[] {
  const totals = new Map<CartUnitQuantity['unit'], number>();
  const add = (unit: CartUnitQuantity['unit'], qty: number) => {
    if (qty > 0) totals.set(unit, (totals.get(unit) || 0) + qty);
  };
  for (const item of items) {
    const big = saleUnitLabel(normalizeSaleUnit(item.product?.saleUnit) ?? 'carton');
    const small = smallUnitLabel(item.product?.smallUnit);
    const cartons = Math.max(0, Number(item.cartonCount) || 0);
    const pieces = Math.max(0, Number(item.pieceCount) || 0);
    if (big === 'قطعة') {
      const factor = parseCartonFactor(item.cartonQuantity ?? item.product?.cartonQuantity);
      add('قطعة', cartons * factor + pieces);
    } else {
      add(big, cartons);
      add(small, pieces);
    }
  }
  return Array.from(totals, ([unit, quantity]) => ({ unit, quantity })).sort(
    (a, b) => UNIT_ORDER[a.unit] - UNIT_ORDER[b.unit],
  );
}

/** نص مختصر: «2 كرتونة • 3 طقم» — فاضي لو السلة فاضية. */
export function formatCartUnits(list: readonly CartUnitQuantity[], separator = ' • '): string {
  return list.map((x) => `${x.quantity} ${x.unit}`).join(separator);
}
