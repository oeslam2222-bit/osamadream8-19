/**
 * اختيار الوحدة/اللون/المقاس قبل الإضافة للسلة — دوال نقية بدون شبكة.
 * ══════════════════════════════════════════════════════════════════════════
 * المصدر: `product_barcodes` (صف = باركود + وحدة + لون + مقاس) عبر الدالة
 * `get_active_barcode_variants()` التي **لا ترجع الباركود** — الباركود سري
 * ويبقى على السيرفر فقط.
 *
 * القواعد:
 *  • وحدة واحدة متاحة → تظهر وحدها وتُختار تلقائيًا.
 *  • وحدتان متاحتان → تظهران معًا ويختار المستخدم واحدة.
 *  • أكثر من لون/مقاس → لازم اختيار صريح (ممنوع اختيار أول صف بصمت).
 */

export type VariantSaleUnit = 'طقم' | 'قطعة' | 'كرتونة';

export const VARIANT_UNIT_ORDER: VariantSaleUnit[] = ['طقم', 'كرتونة', 'قطعة'];

export interface BarcodeVariantOption {
  productCode: string;
  unit: VariantSaleUnit;
  color?: string;
  size?: string;
}

export interface VariantSelection {
  saleUnit?: VariantSaleUnit;
  color?: string;
  size?: string;
}

/** تطبيع نص اللون/المقاس: تقليم + مسافة واحدة + حالة أحرف موحدة للمقارنة. */
export function normalizeVariantText(value: unknown): string {
  return String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

/** تطبيع كود الصنف للمقارنة (بدون `#` ولا مسافات). */
export function normalizeVariantCode(value: unknown): string {
  return normalizeVariantText(value).replace(/^#\s*/, '');
}

/** كل صفوف باركود الصنف (بدون الباركود نفسه). */
export function variantsForCode(
  variants: BarcodeVariantOption[] | null | undefined,
  code: unknown,
): BarcodeVariantOption[] {
  const key = normalizeVariantCode(code);
  if (!key || !Array.isArray(variants)) return [];
  return variants.filter((v) => v && normalizeVariantCode(v.productCode) === key);
}

/** الوحدات المسجّلة للصنف بغض النظر عن اللون/المقاس. */
export function variantUnits(variants: BarcodeVariantOption[] | null | undefined): VariantSaleUnit[] {
  const found = new Set<VariantSaleUnit>();
  (Array.isArray(variants) ? variants : []).forEach((v) => {
    if (v?.unit) found.add(v.unit);
  });
  return VARIANT_UNIT_ORDER.filter((u) => found.has(u));
}

/**
 * الوحدات المتاحة للون/المقاس المختار.
 * صف بدون لون أو مقاس يطابق أي اختيار (باركود عام للوحدة).
 */
export function availableUnits(
  variants: BarcodeVariantOption[] | null | undefined,
  color?: unknown,
  size?: unknown,
): VariantSaleUnit[] {
  const wantColor = normalizeVariantText(color);
  const wantSize = normalizeVariantText(size);
  const list = (Array.isArray(variants) ? variants : []).filter((v) => {
    if (!v) return false;
    if (wantColor && normalizeVariantText(v.color) && normalizeVariantText(v.color) !== wantColor) return false;
    if (wantSize && normalizeVariantText(v.size) && normalizeVariantText(v.size) !== wantSize) return false;
    return true;
  });
  return variantUnits(list);
}

/** الألوان المتاحة (بعد فلتر المقاس لو محدد). */
export function variantColors(
  variants: BarcodeVariantOption[] | null | undefined,
  size?: unknown,
): string[] {
  const wantSize = normalizeVariantText(size);
  const out: string[] = [];
  const seen = new Set<string>();
  (Array.isArray(variants) ? variants : []).forEach((v) => {
    const color = String(v?.color ?? '').trim();
    if (!color) return;
    if (wantSize && normalizeVariantText(v.size) && normalizeVariantText(v.size) !== wantSize) return;
    const key = normalizeVariantText(color);
    if (seen.has(key)) return;
    seen.add(key);
    out.push(color);
  });
  return out;
}

/** المقاسات المتاحة (بعد فلتر اللون لو محدد). */
export function variantSizes(
  variants: BarcodeVariantOption[] | null | undefined,
  color?: unknown,
): string[] {
  const wantColor = normalizeVariantText(color);
  const out: string[] = [];
  const seen = new Set<string>();
  (Array.isArray(variants) ? variants : []).forEach((v) => {
    const size = String(v?.size ?? '').trim();
    if (!size) return;
    if (wantColor && normalizeVariantText(v.color) && normalizeVariantText(v.color) !== wantColor) return;
    const key = normalizeVariantText(size);
    if (seen.has(key)) return;
    seen.add(key);
    out.push(size);
  });
  return out;
}

/**
 * وحدات البيع الممكنة للصنف من بياناته نفسه (لما مفيش صفوف باركود محمّلة).
 *   طقم   → «طقم» بس (الشدة مش بتضرب الكمية).
 *   قطعة  → «قطعة» بس.
 *   غير كده: شدة أكبر من 1 → «كرتونة» و«قطعة»، وشدة 1 → «قطعة».
 * الهدف إن المندوب يشوف ويختار الوحدة اللي هتروح لـDynamics، مش افتراضي صامت.
 */
export function productSaleUnits(input: {
  saleUnit?: string | null;
  smallUnit?: string | null;
  cartonQuantity?: number | null;
  factor?: number | null;
}): VariantSaleUnit[] {
  const declared = String(input?.saleUnit ?? '').trim();
  const small = String(input?.smallUnit ?? '').trim();
  if (declared === 'طقم') {
    return small === 'قطعة' ? ['طقم', 'قطعة'] : ['طقم'];
  }
  if (declared === 'قطعة') return ['قطعة'];
  const factor = Number(input?.cartonQuantity ?? input?.factor ?? 1);
  if (declared === 'كرتونة' && small === 'طقم') return ['كرتونة', 'طقم'];
  if (declared === 'كرتونة' || (Number.isFinite(factor) && factor > 1)) return ['كرتونة', 'قطعة'];
  return ['قطعة'];
}

/** اختيار مبدئي: أول وحدة، وأي لون/مقاس لوحيد فقط (غير الوحيد يحتاج اختيار صريح). */
export function defaultVariantSelection(
  variants: BarcodeVariantOption[] | null | undefined,
  preferredUnit?: VariantSaleUnit | null,
): VariantSelection {
  const units = variantUnits(variants);
  const saleUnit = preferredUnit && units.includes(preferredUnit) ? preferredUnit : units[0];
  const colors = variantColors(variants);
  const color = colors.length === 1 ? colors[0] : undefined;
  const sizes = variantSizes(variants, color);
  const size = sizes.length === 1 ? sizes[0] : undefined;
  return { saleUnit, color, size };
}

/**
 * تصحيح اختيار قديم بعد ما اللون/المقاس/الوحدة اتغيروا أو وصلت بيانات جديدة.
 * القيم اللي بقت مش متاحة بتتشال، والافتراضي الوحيد بيتحط تلقائي.
 */
export function reconcileVariantSelection(
  variants: BarcodeVariantOption[] | null | undefined,
  selection?: VariantSelection | null,
): VariantSelection {
  const colors = variantColors(variants);
  const rawColor = String(selection?.color ?? '').trim();
  const color = colors.find((c) => normalizeVariantText(c) === normalizeVariantText(rawColor));

  const sizes = variantSizes(variants, color);
  const rawSize = String(selection?.size ?? '').trim();
  const size = sizes.find((s) => normalizeVariantText(s) === normalizeVariantText(rawSize));

  const units = availableUnits(variants, color, size);
  const rawUnit = selection?.saleUnit;
  const saleUnit = rawUnit && units.includes(rawUnit) ? rawUnit : units[0];

  return {
    saleUnit,
    color: color || (colors.length === 1 ? colors[0] : undefined),
    size: size || (sizes.length === 1 ? sizes[0] : undefined),
  };
}

/** هل الاختيار مكتمل؟ (ممنوع الإضافة قبل اختيار لون/مقاس متعدد). */
export function isSelectionComplete(
  variants: BarcodeVariantOption[] | null | undefined,
  selection?: VariantSelection | null,
): boolean {
  const list = Array.isArray(variants) ? variants : [];
  if (list.length === 0) return true;

  const colors = variantColors(list);
  const color = String(selection?.color ?? '').trim();
  if (colors.length > 1 && !colors.some((c) => normalizeVariantText(c) === normalizeVariantText(color))) {
    return false;
  }

  const sizes = variantSizes(list, color);
  const size = String(selection?.size ?? '').trim();
  if (sizes.length > 1 && !sizes.some((s) => normalizeVariantText(s) === normalizeVariantText(size))) {
    return false;
  }

  const units = availableUnits(list, color, size);
  if (units.length === 0) return false;
  return Boolean(selection?.saleUnit && units.includes(selection.saleUnit));
}

/**
 * مفتاح سطر السلة: نفس الصنف بنفس الوحدة/اللون/المقاس = سطر واحد،
 * واختلاف أي واحد منهم = سطر مستقل (كل باركود له سطره).
 */
export function cartLineKey(
  base: { id?: string | null; saleUnit?: string | null; color?: string | null; size?: string | null },
  selection?: VariantSelection | null,
): string {
  const id = String(base?.id ?? '');
  if (!selection) return id;
  const baseUnit = String(base?.saleUnit ?? '').trim() || 'كرتونة';
  const baseColor = normalizeVariantText(base?.color);
  const baseSize = normalizeVariantText(base?.size);
  const unit = String(selection.saleUnit ?? '').trim() || baseUnit;
  const color = normalizeVariantText(selection.color) || baseColor;
  const size = normalizeVariantText(selection.size) || baseSize;
  if (unit === baseUnit && color === baseColor && size === baseSize) return id;
  return `${id}::${unit}|${color}|${size}`;
}
