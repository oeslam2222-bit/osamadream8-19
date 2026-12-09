/**
 * تحقق الباركود على السيرفر — المصدر الوحيد المسموح له بمعرفة الباركود.
 *
 * ─────────────────────────────────────────────────────────────────────────
 * قواعد ثابتة (من دورة البيع المعتمدة):
 *   1. D365 يحدد المنتج من الباركود فقط ويتجاهل item_number → باركود غلط
 *      ينزّل منتجاً آخر. ممنوع الإرسال بباركود غير مسجّل.
 *   2. الباركود نص دائماً: الأصفار البادئة محفوظة. "0" مرفوض **إلا** لصنف
 *      مسجّل صراحةً بـ`allowZeroBarcode` (باركوده "0" فعلاً ومطابق في D365).
 *   3. فاضي / "0" غير مسموح / أقل من 4 خانات / غير مسجّل / مكرر = رفض قبل الإرسال.
 *   4. الصنف اللي عليه كرتونة وقطع = سطران منفصلان بباركودين مختلفين.
 *   5. كود الصنف واحد لكل الألوان/المقاسات — **الباركود هو اللي يختلف** حسب
 *      اللون والمقاس والوحدة. فالمطابقة على (كود الصنف + الوحدة + اللون + المقاس)
 *      بالضبط. لو السجل فيه لون/مقاس والسطر مش محددهم → رفض (ممنوع اختيار صف
 *      عشوائي، لأن باركود غلط ينزّل صنفاً تاني في D365).
 *   6. **الرسائل للمندوب باسم الصنف فقط** — بدون أي باركود، والتفاصيل التقنية
 *      (بما فيها الباركود) لا تُسجَّل في أي رسالة تُعرض أو تُخزَّن نصاً.
 *
 * الملف نقي (بدون Deno APIs وبدون شبكة) عشان يتاختبر بـ vitest ويتستورد من
 * Edge Function مباشرة.
 */

export type BarcodeUnit = 'طقم' | 'قطعة' | 'كرتونة';

export const BARCODE_UNITS: readonly BarcodeUnit[] = ['طقم', 'قطعة', 'كرتونة'];

/** صف مسجّل في product_barcodes. */
export interface RegisteredBarcode {
  productCode: string;
  barcode: string;
  unit: BarcodeUnit;
  /** اللون (لو الباركود يخص لوناً بعينه). */
  color?: string | null;
  /** المقاس/الحجم (لو الباركود يخص مقاساً بعينه). */
  size?: string | null;
  productName?: string | null;
  isActive?: boolean;
  /**
   * الصف ده باركوده "0" فعلاً ومطابق لصنفه في D365.
   * بدونه: "0" = قيمة مؤقتة غير صالحة.
   */
  allowZeroBarcode?: boolean;
}

/** سطر طلبية كما يرسله العميل: بلا باركود وبلا سعر. */
export interface OrderLineForBarcode {
  itemNumber: string;
  quantity: number;
  unit: string;
  /** اللون اللي اختاره المندوب/العميل — لازم يطابق لون صف الباركود. */
  color?: string | null;
  /** المقاس/الحجم اللي اختاره المندوب/العميل. */
  size?: string | null;
  productName?: string | null;
  /** ترتيب السطر للعرض (يبدأ من 1). */
  lineNo?: number;
}

export type OrderBarcodeErrorCode =
  | 'ITEM_NUMBER_MISSING'
  | 'PRODUCT_NAME_MISSING'
  | 'QUANTITY_INVALID'
  | 'BARCODE_MISSING'
  | 'BARCODE_PLACEHOLDER'
  | 'BARCODE_TOO_SHORT'
  | 'BARCODE_NOT_REGISTERED'
  | 'BARCODE_DUPLICATE_PRODUCT'
  | 'BARCODE_DUPLICATE_UNIT'
  | 'BARCODE_VARIANT_REQUIRED'
  | 'UNIT_INVALID'
  | 'UNIT_NOT_REGISTERED'
  | 'LINE_SPLIT_REQUIRED';

export interface OrderBarcodeError {
  code: OrderBarcodeErrorCode;
  lineNo: number;
  itemNumber: string;
  /** اسم الصنف كما يظهر للمندوب. */
  productName: string;
  /** رسالة عربية جاهزة للعرض — **بدون باركود**. */
  message: string;
}

export interface OrderBarcodeValidationResult {
  ok: boolean;
  /** itemNumber → الباركود المعتمد (سري: للسيرفر فقط). */
  barcodeByItem: Record<string, string>;
  /** الباركود المقابل لكل سطر بالترتيب (اسم الصنف للمطابقة بعد رد الـflow). */
  lineBarcodes: Array<{
    itemNumber: string;
    barcode: string;
    unit: BarcodeUnit;
    quantity: number;
    productName: string;
    color?: string;
    size?: string;
  }>;
  errors: OrderBarcodeError[];
}

const MIN_BARCODE_LENGTH = 4;

/**
 * تطبيع الباركود كنص فقط — ممنوع أي تحويل رقمي (Number/parseInt يقتل الأصفار
 * البادئة). "" / " " / placeholder = فاضي.
 */
export function normalizeBarcode(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  const text = String(raw).trim();
  if (!text) return '';
  if (/^(?:blank|null|none|nil|undefined|n\/?a|فاضي|بدون|لا يوجد|غير محدد)$/i.test(text)) return '';
  if (/^[-–—_./|,•·]+$/.test(text)) return '';
  return text;
}

/** تطبيع وحدة البيع: يقبل رموز/مرادفات الشيت ويرجّع الوحدة المعتمدة أو ''. */
export function normalizeUnit(raw: unknown): BarcodeUnit | '' {
  const text = String(raw ?? '').trim().toLowerCase();
  if (!text) return '';
  if (text === 'طقم' || text === 'اطقم' || text === 'أطقم' || text === 'set' || text === 'sets') return 'طقم';
  if (text === 'قطعة' || text === 'قطعه' || text === 'قطع' || text === 'pcs' || text === 'pc' || text === 'piece') return 'قطعة';
  if (text === 'كرتونة' || text === 'كرتونه' || text === 'كراتين' || text === 'كرتون' || text === 'carton' || text === 'ctn') return 'كرتونة';
  return '';
}

/** رقم صنف مطبَّع كنص (بلا decimals ولا مسافات). */
export function normalizeItemNumber(raw: unknown): string {
  return String(raw ?? '').trim();
}

/** تطبيع اللون/المقاس للمقارنة فقط (مسافات وحالة الأحرف ما تفرقش). */
export function normalizeVariant(raw: unknown): string {
  return String(raw ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
}

/** مفتاح هوية الباركود: صنف + وحدة + لون + مقاس. */
function variantKey(productCode: string, unit: string, color: string, size: string): string {
  return `${productCode}|${unit}|${color}|${size}`;
}

/** وصف مختصر للمتاح (لون/مقاس) في رسالة الخطأ — بدون أي باركود. */
function availableVariants(rows: readonly RegisteredBarcode[]): string {
  const labels = Array.from(
    new Set(
      rows
        .map((r) => [String(r.color ?? '').trim(), String(r.size ?? '').trim()].filter(Boolean).join(' / '))
        .filter(Boolean),
    ),
  );
  return labels.join(' · ');
}

function displayName(line: OrderLineForBarcode, registered?: RegisteredBarcode[]): string {
  const fromRegistry = registered?.find((r) => r.productName)?.productName;
  return String(line.productName || fromRegistry || '').trim();
}

/**
 * فحص سجل الباركود نفسه (وقت الاستيراد): صفوف ناقصة/مكررة.
 * التقرير بيطلع بأكواد وأسماء الأصناف فقط — بدون طباعة الباركود.
 */
export interface RegistryAuditRow {
  productCode: string;
  productName: string;
  unit: string;
  issue: 'BARCODE_MISSING' | 'BARCODE_PLACEHOLDER' | 'BARCODE_TOO_SHORT' | 'UNIT_INVALID' | 'DUPLICATE_BARCODE' | 'DUPLICATE_PRODUCT_UNIT';
}

export function auditBarcodeRegistry(rows: readonly RegisteredBarcode[]): RegistryAuditRow[] {
  const issues: RegistryAuditRow[] = [];
  const byBarcode = new Map<string, Set<string>>();
  const byProductUnit = new Map<string, number>();
  const byVariant = new Map<string, number>();

  for (const row of rows) {
    const productCode = normalizeItemNumber(row.productCode);
    const productName = String(row.productName || '').trim();
    const unit = normalizeUnit(row.unit);
    const barcode = normalizeBarcode(row.barcode);

    if (!barcode) {
      issues.push({ productCode, productName, unit: String(row.unit ?? ''), issue: 'BARCODE_MISSING' });
      continue;
    }
    // "0" مقبول فقط للصف المعلَّم صراحةً؛ غير كده يفضل قيمة مؤقتة مرفوضة.
    if (barcode === '0') {
      if (row.allowZeroBarcode !== true) {
        issues.push({ productCode, productName, unit: String(row.unit ?? ''), issue: 'BARCODE_PLACEHOLDER' });
        continue;
      }
    } else if (barcode.length < MIN_BARCODE_LENGTH) {
      issues.push({ productCode, productName, unit: String(row.unit ?? ''), issue: 'BARCODE_TOO_SHORT' });
      continue;
    }
    if (!unit) {
      issues.push({ productCode, productName, unit: String(row.unit ?? ''), issue: 'UNIT_INVALID' });
      continue;
    }

    const owners = byBarcode.get(barcode) ?? new Set<string>();
    owners.add(productCode);
    byBarcode.set(barcode, owners);

    const puKey = `${productCode}|${unit}`;
    const seen = (byProductUnit.get(puKey) ?? 0) + 1;
    byProductUnit.set(puKey, seen);

    // نفس الصنف والوحدة مسموح يتكرروا **بشرط** اختلاف اللون/المقاس.
    const vKey = variantKey(productCode, unit, normalizeVariant(row.color), normalizeVariant(row.size));
    const seenVariant = (byVariant.get(vKey) ?? 0) + 1;
    byVariant.set(vKey, seenVariant);

    // التكرار الحقيقي: نفس الصنف والوحدة **ونفس اللون والمقاس** (أو الاثنين فاضيين).
    if (seenVariant > 1 || (seen > 1 && !normalizeVariant(row.color) && !normalizeVariant(row.size))) {
      issues.push({ productCode, productName, unit, issue: 'DUPLICATE_PRODUCT_UNIT' });
    }
  }

  for (const [, owners] of byBarcode) {
    if (owners.size <= 1) continue;
    for (const productCode of owners) {
      const row = rows.find((r) => normalizeItemNumber(r.productCode) === productCode);
      issues.push({
        productCode,
        productName: String(row?.productName || '').trim(),
        unit: String(row?.unit ?? ''),
        issue: 'DUPLICATE_BARCODE',
      });
    }
  }

  return issues;
}

/**
 * تحقق سطور الطلبية قبل بناء الـpayload.
 * لو أي سطر فشل → ok=false والإرسال يتوقف كلياً (مفيش إرسال جزئي).
 */
export function validateOrderBarcodes(
  lines: readonly OrderLineForBarcode[],
  registry: readonly RegisteredBarcode[],
): OrderBarcodeValidationResult {
  const errors: OrderBarcodeError[] = [];
  const barcodeByItem: Record<string, string> = {};
  const lineBarcodes: OrderBarcodeValidationResult['lineBarcodes'] = [];

  // خريطة: كود الصنف → صفوفه المسجّلة (النشطة فقط)
  const active = registry.filter((r) => r.isActive !== false);
  const byProduct = new Map<string, RegisteredBarcode[]>();
  for (const row of active) {
    const key = normalizeItemNumber(row.productCode);
    const list = byProduct.get(key) ?? [];
    list.push(row);
    byProduct.set(key, list);
  }

  // باركود واحد لأكتر من صنف = خطأ بيانات، مش خطأ مندوب
  const ownersByBarcode = new Map<string, Set<string>>();
  for (const row of active) {
    const barcode = normalizeBarcode(row.barcode);
    if (!barcode) continue;
    const set = ownersByBarcode.get(barcode) ?? new Set<string>();
    set.add(normalizeItemNumber(row.productCode));
    ownersByBarcode.set(barcode, set);
  }

  const seenProductUnit = new Map<string, number>();

  (Array.isArray(lines) ? lines : []).forEach((line, idx) => {
    const lineNo = line?.lineNo && line.lineNo > 0 ? line.lineNo : idx + 1;
    const itemNumber = normalizeItemNumber(line?.itemNumber);
    const registered = itemNumber ? byProduct.get(itemNumber) : undefined;
    const productName = displayName(line, registered);
    const label = productName || 'صنف غير معروف';

    const push = (code: OrderBarcodeErrorCode, message: string) =>
      errors.push({ code, lineNo, itemNumber, productName, message });

    if (!itemNumber) {
      push('ITEM_NUMBER_MISSING', `السطر ${lineNo}: كود الصنف مفقود — تم إيقاف الإرسال.`);
      return;
    }
    if (!productName) {
      push('PRODUCT_NAME_MISSING', `السطر ${lineNo}: اسم الصنف مفقود — راجع بيانات الصنف قبل الإرسال.`);
    }

    const quantity = Number(line?.quantity);
    if (!Number.isFinite(quantity) || quantity <= 0 || Math.abs(quantity % 1) > 1e-9) {
      push('QUANTITY_INVALID', `«${label}»: الكمية لازم تكون عدداً صحيحاً أكبر من صفر.`);
    }

    const unit = normalizeUnit(line?.unit);
    if (!unit) {
      push('UNIT_INVALID', `«${label}»: وحدة البيع غير معروفة — لازم تكون طقم أو قطعة أو كرتونة.`);
      return;
    }

    const lineColor = normalizeVariant(line?.color);
    const lineSize = normalizeVariant(line?.size);

    if (!registered || registered.length === 0) {
      push(
        'BARCODE_NOT_REGISTERED',
        `«${label}»: الصنف غير مسجّل للطلب (لا يوجد باركود معتمد) — كلّم الإدارة لتسجيله قبل البيع.`,
      );
      return;
    }

    const forUnit = registered.filter((r) => normalizeUnit(r.unit) === unit);
    if (forUnit.length === 0) {
      const available = Array.from(new Set(registered.map((r) => normalizeUnit(r.unit)).filter(Boolean)));
      push(
        'UNIT_NOT_REGISTERED',
        `«${label}»: الوحدة «${unit}» غير مسجّلة للصنف${
          available.length ? ` (المتاح: ${available.join(' / ')})` : ''
        }.`,
      );
      return;
    }

    // السجل ممكن يكون فيه لون/مقاس (باركود لكل لون/مقاس). ساعتها السطر لازم
    // يحدد نفس اللون والمقاس — مش ناخد أول صف. صف عام بدون لون/مقاس بيتفحص
    // بس لو مفيش أي صف بلون/مقاس لنفس الوحدة.
    const hasVariantRows = forUnit.some((r) => normalizeVariant(r.color) || normalizeVariant(r.size));
    const matches = hasVariantRows
      ? forUnit.filter(
          (r) => normalizeVariant(r.color) === lineColor && normalizeVariant(r.size) === lineSize,
        )
      : forUnit;

    if (matches.length === 0) {
      const available = availableVariants(forUnit);
      push(
        'BARCODE_VARIANT_REQUIRED',
        `«${label}»: حدّد اللون/المقاس الصحيح قبل البيع${
          available ? ` (المتاح: ${available})` : ''
        }.`,
      );
      return;
    }

    // أكتر من باركود نشط لنفس (الصنف + الوحدة + اللون + المقاس) = خطأ بيانات.
    // ممنوع نختار أول واحد عشوائيًا؛ الرفض الواضح أحسن من إرسال صنف غلط لـDynamics.
    if (matches.length > 1) {
      push(
        'BARCODE_DUPLICATE_UNIT',
        `«${label}»: أكتر من باركود مسجّل لنفس الصنف والوحدة «${unit}» — كلّم الإدارة لتصحيح البيانات قبل البيع.`,
      );
      return;
    }

    const row = matches[0];
    const barcode = normalizeBarcode(row.barcode);

    if (!barcode) {
      push('BARCODE_MISSING', `«${label}»: الصنف بدون باركود معتمد — لا يمكن طلبه حتى تسجيل باركود داخلي.`);
      return;
    }
    // "0" باركود حقيقي لبعض الأصناف (مطابق لها في D365) — مسموح **فقط** لو
    // الصف نفسه معلَّم `allow_zero_barcode`. لأي صنف آخر يفضل مرفوضاً.
    const isZeroBarcode = barcode === '0';
    if (isZeroBarcode && row.allowZeroBarcode !== true) {
      push('BARCODE_PLACEHOLDER', `«${label}»: باركود الصنف غير صالح (قيمة مؤقتة) — لا يمكن إرساله إلى Dynamics.`);
      return;
    }
    if (!isZeroBarcode && barcode.length < MIN_BARCODE_LENGTH) {
      push('BARCODE_TOO_SHORT', `«${label}»: باركود الصنف غير مكتمل — راجع بيانات الصنف مع الإدارة.`);
      return;
    }
    const owners = ownersByBarcode.get(barcode);
    if (owners && owners.size > 1) {
      push(
        'BARCODE_DUPLICATE_PRODUCT',
        `«${label}»: باركود الصنف مسجّل لأكثر من صنف — كلّم الإدارة لتصحيح البيانات قبل البيع.`,
      );
      return;
    }

    // نفس الصنف بنفس الوحدة ونفس اللون/المقاس مرتين = لازم سطر واحد بكمية مجمّعة.
    // (لون مختلف = باركود مختلف = سطر مستقل مسموح.)
    const puKey = variantKey(itemNumber, unit, lineColor, lineSize);
    const seen = (seenProductUnit.get(puKey) ?? 0) + 1;
    seenProductUnit.set(puKey, seen);
    if (seen > 1) {
      push('LINE_SPLIT_REQUIRED', `«${label}»: الصنف مكرر بنفس الوحدة في الطلبية — اجمع الكمية في سطر واحد.`);
      return;
    }

    barcodeByItem[itemNumber] = barcode;
    lineBarcodes.push({
      itemNumber,
      barcode,
      unit,
      quantity: Number(quantity),
      productName,
      color: String(row.color ?? '').trim() || undefined,
      size: String(row.size ?? '').trim() || undefined,
    });
  });

  return { ok: errors.length === 0, barcodeByItem, lineBarcodes, errors };
}

/**
 * مقارنة وصف السطر المرتجع من الـflow باسم المنتج المتوقع.
 * عدم التطابق = «منتج غير مطابق» → الفاتورة failed.
 */
export function matchesProductDescription(
  expectedName: string | null | undefined,
  returnedDescription: string | null | undefined,
): boolean {
  const normalize = (v: unknown) =>
    String(v ?? '')
      .replace(/[\u064B-\u0652\u0640]/g, '') // تشكيل وتطويل
      .replace(/[إأآا]/g, 'ا')
      .replace(/ى/g, 'ي')
      .replace(/ة/g, 'ه')
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim()
      .toLowerCase();
  const want = normalize(expectedName);
  const got = normalize(returnedDescription);
  if (!want || !got) return false;
  if (want === got) return true;
  // وصف D365 أطول عادةً (بيضيف اللون/المقاس) — نطابق تقدّمياً.
  return got.includes(want) || want.includes(got);
}

/** رسائل الأخطاء كسطر واحد للسجل الإداري — بدون أي باركود. */
export function summarizeOrderBarcodeErrors(errors: readonly OrderBarcodeError[]): string {
  return errors.map((e) => `[${e.code}] ${e.message}`).join('\n');
}
