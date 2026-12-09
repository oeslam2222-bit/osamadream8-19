import { parseNumericValue } from './numericParsing';

/**
 * قاعدة التسعير الواحدة للتطبيق كله:
 *   • الوحدة الواحدة (كرتونة أو طقم): السعر المكتوب في الشيت = سعر القطعة ⇒ سعر الوحدة = القطعة × الشدة.
 *   • نظام الوحدتين (الوحده 1 + الوحده 2، مثل كرتونة + طقم أو طقم + قطعة):
 *     السعر المكتوب = سعر الوحدة الأصغر (الوحده 2)، والوحدة الأكبر (الوحده 1) = السعر × الشدة.
 *   • عند اختيار الوحدة الأصغر "طقم" على صنف (كرتونة + طقم)، سعره = سعر الطقم (بدون ضرب في الشدة) ومعامله 1.
 */

export type SaleUnit = 'piece' | 'carton' | 'set';
export type SaleUnitLabel = 'طقم' | 'قطعة' | 'كرتونة';

/** هل سعر الوحدة الأساسية بيتضرب في الشدة؟ الكرتونة والطقم آه، والقطعة لأ. */
export const isBundledSaleUnit = (unit: SaleUnit | null | undefined): boolean =>
  unit === 'carton' || unit === 'set';

/**
 * معامل الكمية (عدد وحدات القياس الصغرى داخل الحزمة):
 *   • في صنف كرتونة + طقم لما نختار البيع بـ"طقم": 1 (الطقم هو الوحدة الصغرى نفسه).
 *   • غير كده: الشدة (Factor).
 */
export function sellingFactor(
  saleUnit: SaleUnit | SaleUnitLabel | null | undefined,
  factor: unknown,
  smallUnit?: SaleUnit | SaleUnitLabel | null,
): number {
  if (normalizeSaleUnit(smallUnit) === 'set' && normalizeSaleUnit(saleUnit) === 'set') {
    return 1;
  }
  return parseCartonFactor(factor);
}

export function normalizeSaleUnit(raw: unknown): SaleUnit | null {
  if (raw === null || raw === undefined) return null;
  const text = stripPlaceholderText(String(raw)).toLowerCase();
  if (!text) return null;
  if (/طقم|set/.test(text)) return 'set';
  if (/كرتون|carton|box|كارتونه|كارتونة/.test(text)) return 'carton';
  if (/قطعة|قطعه|قطع|piece|pieces|pcs|pc/.test(text)) return 'piece';
  return null;
}

export function resolveSaleUnitOrDefault(raw: unknown): SaleUnitLabel {
  return saleUnitLabel(normalizeSaleUnit(raw) ?? 'carton');
}

const NON_NEGATIVE = (value: number) => (Number.isFinite(value) && value > 0 ? value : 0);

export const roundMoney = (value: number): number => {
  const safe = Number.isFinite(value) ? value : 0;
  return Math.round(safe * 100) / 100;
};

export function stripPlaceholderText(raw: string | number | null | undefined): string {
  if (raw === null || raw === undefined) return '';
  let text = String(raw).trim();
  if (!text) return '';

  if (/^[\(\[\{\s]*\b(?:blank|null|none|nil|undefined|n\/?a|فاضي|بدون|لا يوجد|غير محدد)\b[\)\]\}\s]*$/i.test(text)) {
    return '';
  }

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

export function detectSaleUnit(raw: unknown): SaleUnit | null {
  if (raw === null || raw === undefined) return null;
  const text = stripPlaceholderText(String(raw));
  if (!text) return null;
  if (CARTON_UNIT_RE.test(text)) return 'carton';
  if (PIECE_UNIT_RE.test(text)) return 'piece';
  return null;
}

export function parseCartonFactor(raw: unknown, fallback = 1): number {
  const value = parseNumericValue(raw);
  if (!Number.isFinite(value) || value <= 0) return fallback;
  return Math.max(1, roundMoney(value));
}

export interface ProductPricingInput {
  piecePrice?: unknown;
  cartonPrice?: unknown;
  factor?: unknown;
  pieceUnitHint?: SaleUnit | null;
  cartonUnitHint?: SaleUnit | null;
  saleUnit?: SaleUnit | SaleUnitLabel | null;
  /** الوحدة الصغيرة (الوحده 2) في شيت الوحدتين: طقم / قطعة. */
  smallUnit?: SaleUnit | SaleUnitLabel | null;
}

export interface ResolvedProductPricing {
  factor: number;
  piecePrice: number;
  cartonPrice: number;
  unit: SaleUnit;
  isSinglePiece: boolean;
}

export function resolveProductPricing(input: ProductPricingInput): ResolvedProductPricing {
  const factor = parseCartonFactor(input.factor);
  let piecePrice = NON_NEGATIVE(parseNumericValue(input.piecePrice));
  let cartonPrice = NON_NEGATIVE(parseNumericValue(input.cartonPrice));
  const pieceUnitHint = input.pieceUnitHint ?? null;
  const cartonUnitHint = input.cartonUnitHint ?? null;

  if (pieceUnitHint === 'carton') {
    if (cartonPrice <= 0) cartonPrice = piecePrice;
    piecePrice = 0;
  } else if (cartonUnitHint === 'piece') {
    if (piecePrice <= 0) piecePrice = cartonPrice;
    cartonPrice = 0;
  }

  const small = normalizeSaleUnit(input.smallUnit);

  if (normalizeSaleUnit(input.saleUnit) === 'set') {
    // في صنف "كرتونة + طقم" (smallUnit = طقم) لما المندوب يختار الوحدة الصغرى "طقم":
    // السعر هو سعر الطقم نفسه بدون ضرب في الشدة.
    if (small === 'set') {
      const unitPrice = piecePrice > 0 ? piecePrice : (cartonPrice > 0 ? cartonPrice / factor : 0);
      return {
        factor,
        piecePrice: roundMoney(unitPrice),
        cartonPrice: roundMoney(cartonPrice > 0 && cartonPrice >= unitPrice * factor * 0.99 ? cartonPrice : unitPrice * factor),
        unit: 'set',
        isSinglePiece: true,
      };
    }
    // الطقم هو الوحدة الكبيرة (طقم فقط، أو طقم + قطعة): سعر الطقم = سعر القطعة × الشدة.
    if (piecePrice > 0) {
      return {
        factor,
        piecePrice: roundMoney(piecePrice),
        cartonPrice: roundMoney(piecePrice * factor),
        unit: 'set',
        isSinglePiece: factor <= 1,
      };
    }
    return {
      factor,
      piecePrice: roundMoney(cartonPrice / factor),
      cartonPrice: roundMoney(cartonPrice),
      unit: 'set',
      isSinglePiece: factor <= 1,
    };
  }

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

  if (piecePrice > 0) {
    return {
      factor,
      piecePrice: roundMoney(piecePrice),
      cartonPrice: roundMoney(piecePrice * factor),
      unit: 'carton',
      isSinglePiece: false,
    };
  }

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
 * بتتقري من عمود "الوحده 2". أي قيمة تانية (أو نفس الوحدة الكبيرة) = undefined.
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

export const saleUnitLabel = (unit: SaleUnit): SaleUnitLabel =>
  unit === 'piece' ? 'قطعة' : unit === 'set' ? 'طقم' : 'كرتونة';

export interface SellingUnitResolution {
  unit: SaleUnit;
  unitLabel: SaleUnitLabel;
  quantityFactor: number;
  unitPrice: number;
}

export function resolveSellingUnit(input: ProductPricingInput): SellingUnitResolution {
  const piecePrice = NON_NEGATIVE(parseNumericValue(input.piecePrice));
  const cartonPrice = NON_NEGATIVE(parseNumericValue(input.cartonPrice));
  const factor = parseCartonFactor(input.factor);
  const unit = normalizeSaleUnit(input.saleUnit) ?? (factor <= 1 ? 'piece' : 'carton');
  const small = normalizeSaleUnit(input.smallUnit);

  if (unit === 'set') {
    // صنف كرتونة + طقم والمندوب اختار الوحدة الصغيرة "طقم": سعر الطقم مباشر بدون ضرب في الشدة.
    if (small === 'set') {
      const price =
        piecePrice > 0 ? piecePrice : cartonPrice > 0 && factor > 0 ? cartonPrice / factor : 0;
      return { unit, unitLabel: 'طقم', quantityFactor: 1, unitPrice: roundMoney(price) };
    }
    // الطقم هو الوحدة الكبيرة: سعر الطقم = سعر القطعة × الشدة.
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

export function packPriceFor(selling: SellingUnitResolution): number {
  if (selling.unit === 'piece') {
    return roundMoney(selling.unitPrice * selling.quantityFactor);
  }
  return roundMoney(selling.unitPrice);
}

export function resolveDisplayPrice(input: ProductPricingInput): ResolvedProductPricing & {
  displayPrice: number;
  unitLabel: string;
} {
  const pricing = resolveProductPricing(input);
  const selling = resolveSellingUnit(input);
  return {
    ...pricing,
    unit: selling.unit,
    displayPrice: selling.unitPrice,
    unitLabel: selling.unitLabel,
  };
}
