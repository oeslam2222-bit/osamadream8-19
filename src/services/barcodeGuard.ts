/**
 * حارس الباركود قبل إرسال الطلبية إلى Dynamics 365.
 *
 * القواعد (من دورة البيع المعتمدة):
 *  1. `ItemNumber` هو رقم الصنف الأساسي، والـ `Barcode` لازم يكون **مسجّلاً
 *     لنفس الصنف** في مصدر البيانات المعتمد.
 *  2. ممنوع إرسال `ItemNumber` و `Barcode` غير متطابقين — نرفض السطر **قبل**
 *     أي اتصال بـDynamics.
 *  3. الباركود **نص (String)** ولا يتحوّل لـNumber إطلاقًا → الأصفار في البداية
 *     محفوظة.
 *  4. القيمة النصية `"0"` **ليست فارغة**: تُقبل فقط لو مسجّلة فعلًا لهذا الصنف؛
 *     ولو بتشير لصنف آخر → خطأ عدم التطابق.
 *  5. **ممنوع** استخدام باركود وهمي بديل عن باركود مفقود → سطر بلا باركود
 *     معتمد = خطأ، والمنتج ما يظهرش للمندوب كمنتج جاهز للطلب.
 *  6. `" "` و `''` و placeholder = مفقود.
 */

import type { Product } from '../types';
import { sanitizeErrorDetail } from './orderErrorTaxonomy';

export type BarcodeErrorCode = 'BARCODE_MISSING' | 'BARCODE_MISMATCH' | 'BARCODE_NOT_REGISTERED' | 'ITEM_NUMBER_MISSING';

export interface BarcodeLineError {
  /** ترتيب السطر داخل الطلبية (يبدأ من 1 للعرض). */
  lineNo: number;
  itemNumber: string;
  /** الباركود كما هو — نص، بلا تحويل رقمي. */
  barcode: string;
  productName?: string;
  code: BarcodeErrorCode;
  /** رسالة عربية للمندوب. */
  message: string;
  /** تفاصيل تقنية للسجل الإداري. */
  detail: string;
}

export interface BarcodeLineInput {
  itemNumber?: string | null;
  barcode?: string | null;
  productName?: string | null;
  /** مرجع المنتج الأصلي لو متاح (أدق من البحث في الكتالوج). */
  product?: Product | null;
}

export interface BarcodeValidationResult {
  ok: boolean;
  errors: BarcodeLineError[];
}

const MISSING_CODES: BarcodeErrorCode[] = ['BARCODE_MISSING', 'ITEM_NUMBER_MISSING'];

/**
 * تطبيع الباركود كنص **بدون أي تحويل رقمي**.
 * `"0"` → `"0"` (ليست فارغة). `''`/`'   '`/placeholder → `''` (مفقود).
 * الأصفار البادية محفوظة حرفياً.
 */
export function normalizeBarcodeValue(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  // String() فقط — لا Number() ولا parseInt(): أي تحويل رقمي يقتل الأصفار البادية.
  let text = String(raw).trim();
  if (!text) return '';
  // ملاحظة: من غير `\b` — الحدود الكلمية ما بتشتغلش مع الحروف العربية.
  if (/^[\(\[\{\s]*(?:blank|null|none|nil|undefined|n\/?a|فاضي|بدون|لا يوجد|غير محدد)[\)\]\}\s]*$/i.test(text)) {
    return '';
  }
  if (/^[-–—_./|,•·]+$/.test(text)) return '';
  return text;
}

/** القيمة النصية "0" مقبولة كقيمة حقيقية (مش فارغة). */
export function isRealBarcodeValue(text: string): boolean {
  return text.length > 0;
}

/* ══════════════════════════════════════════════════════════════════════
   بوابة الطلب من الكتالوج (قبل السلة) — «المنتج بلا باركود معتمد
   لا يظهر للمندوب كمنتج جاهز للطلب» (القاعدة 5 أعلى).
   ══════════════════════════════════════════════════════════════════════ */

export interface ProductOrderabilityCheck {
  orderable: boolean;
  /** سبب الرفض بالعربي — يُعرض كما هو للمندوب. فارغ لو مسموح. */
  reason: string;
}

/**
 * هل الصنف قابل للطلب من المندوب؟
 *
 * القواعد:
 *  1) لازم يكون له **باركود حقيقي مسجّل** — الباركود هو هوية الصنف في
 *     Dynamics، والطلب من غيره هيتوقف أصلاً عند بوابة الإرسال قبل أي اتصال.
 *     القيمة `"0"` و placeholder = لا باركود (مش هنسمح بصنف «باركود 0»
 *     يدخل السلة ويهوّي الإرسال).
 *  2) لازم يكون **معتمدًا**: `barcodeApproved === true`.
 *     استثناء: منتجات قديمة قبل وجود عمود الاعتماد (`barcodeApproved`
 *     غير معرّف أصلاً) → تُعامل كمعتمدة **إذا كان لها باركود**، حتى لا
 *     ينقطع البيع قبل تنفيذ `supabase/add_products_barcode_approval.sql`.
 *     ملاحظة: "0" باركود حقيقي لبعض الأصناف (مطابق لها في D365) — ما يُرفضش
 *     هنا؛ القرار النهائي على السيرفر بـ`allow_zero_barcode` في product_barcodes.
 *  3) `barcodeApproved === false` صريح → ممنوع مهما كان (الإدارة ألغت الاعتماد).
 */
export function isProductOrderable(
  product: {
    name?: string | null;
    barcode?: string | null;
    /** علم يرجعه السيرفر بدل الباركود نفسه (الباركود لا يصل للمتصفح). */
    hasBarcode?: boolean;
    barcodeApproved?: boolean;
  } | null | undefined,
): ProductOrderabilityCheck {
  const barcode = normalizeBarcodeValue(product?.barcode);
  // المتصفح مابيشوفش الباركود الحقيقي؛ العلم `hasBarcode` هو المصدر هناك.
  // "0" قيمة حقيقية لبعض الأصناف — رفضها هنا كان بيمنع صنفاً مسموحاً من السلة.
  const hasBarcode = barcode ? true : product?.hasBarcode === true;
  if (!hasBarcode) {
    return { orderable: false, reason: 'لا يمكن الإضافة: الصنف بلا باركود مسجّل/معتمد.' };
  }
  if (product?.barcodeApproved === false) {
    return { orderable: false, reason: 'لا يمكن الإضافة: باركود الصنف غير معتمد من الإدارة.' };
  }
  return { orderable: true, reason: '' };
}

/** مطابقة الباركود للصنف: هل هذا الباركود مسجّل فعلاً لهذا ItemNumber؟ */
export function isBarcodeRegisteredForItem(
  itemNumber: string,
  barcode: string,
  catalog?: Product[] | null,
): boolean {
  const wantItem = String(itemNumber || '').trim();
  const wantBarcode = normalizeBarcodeValue(barcode);
  if (!wantItem || !wantBarcode || !Array.isArray(catalog)) return false;
  return catalog.some((p) => {
    if (!p) return false;
    const productBarcode = normalizeBarcodeValue(p.barcode);
    if (productBarcode !== wantBarcode) return false;
    const codes = [p.code, p.unifiedCode].map((c) => String(c || '').trim()).filter(Boolean);
    return codes.includes(wantItem);
  });
}

export interface BarcodeValidationOptions {
  /**
   * السماح بسطور بلا باركود (للطلبات القديمة اللي اتعملت قبل وجود عمود
   * الباركود). الاختلاف عن عدم التطابق: **عدم التطابق يُرفض دائماً**،
   * والفجوة دي بتتسجّل كتحذير. الافتراضي `false` = صارم.
   */
  allowMissing?: boolean;
}

/**
 * التحقق من كل سطور الطلبية قبل الإرسال.
 * لو أي سطر فشل → `ok: false` والإرسال **يتوقف كلياً** قبل Dynamics
 * (سياسة: الطلبية كلها تُrejected عند عدم طابق، ولا يُرسل جزء منها).
 */
export function validateOrderLinesBarcode(
  lines: BarcodeLineInput[],
  catalog?: Product[] | null,
  opts: BarcodeValidationOptions = {},
): BarcodeValidationResult {
  const errors: BarcodeLineError[] = [];
  const seen = new Map<string, string>(); // barcode -> itemNumber الأولى
  const allowMissing = opts.allowMissing === true;

  (Array.isArray(lines) ? lines : []).forEach((line, idx) => {
    const lineNo = idx + 1;
    const itemNumber = String(line?.itemNumber ?? '').trim();
    const rawBarcode = line?.barcode;
    const barcode = normalizeBarcodeValue(rawBarcode);
    const productName = line?.productName ? String(line.productName) : undefined;

    if (!itemNumber) {
      errors.push({
        lineNo,
        itemNumber: '',
        barcode,
        productName,
        code: 'ITEM_NUMBER_MISSING',
        message: `السطر ${lineNo}: رقم الصنف (ItemNumber) مفقود — تم إيقاف الإرسال.`,
        detail: sanitizeErrorDetail(`line=${lineNo} item_number missing productName=${productName ?? ''}`),
      });
      return;
    }

    // 1) مفقود؟ — شاملة للقيمة "0" المكررة؟ لا: "0" ليست فارغة.
    if (!isRealBarcodeValue(barcode)) {
      if (allowMissing) return; // طلب قديم بلا بيانات باركود — نسمح ونكمل
      errors.push({
        lineNo,
        itemNumber,
        barcode: '',
        productName,
        code: 'BARCODE_MISSING',
        message: `السطر ${lineNo} (${productName || itemNumber}): الصنف بدون باركود معتمد — لا يمكن طلبه حتى تسجيل باركود داخلي معتمد.`,
        detail: sanitizeErrorDetail(`line=${lineNo} item=${itemNumber} barcode missing/placeholder raw=${JSON.stringify(rawBarcode ?? null)}`),
      });
      return;
    }

    // 2) مرجع المنتج الأصلي موجود → لازم الباركود بتاعه هو نفسه.
    const productRef = line?.product ?? null;
    if (productRef) {
      const refBarcode = normalizeBarcodeValue(productRef.barcode);
      const refCodes = [productRef.code, productRef.unifiedCode].map((c) => String(c || '').trim()).filter(Boolean);
      if (refBarcode && refBarcode !== barcode) {
        errors.push({
          lineNo,
          itemNumber,
          barcode,
          productName,
          code: 'BARCODE_MISMATCH',
          message: `السطر ${lineNo}: الباركود "${barcode}" لا يطابق الصنف "${itemNumber}". تم رفض السطر قبل الإرسال إلى Dynamics.`,
          detail: sanitizeErrorDetail(
            `line=${lineNo} item=${itemNumber} sent_barcode=${barcode} product_ref_barcode=${refBarcode} product_ref_codes=${refCodes.join('|')}`,
          ),
        });
        return;
      }
      if (refCodes.length && !refCodes.includes(itemNumber)) {
        errors.push({
          lineNo,
          itemNumber,
          barcode,
          productName,
          code: 'BARCODE_MISMATCH',
          message: `السطر ${lineNo}: الكود "${itemNumber}" لا ينتمي للمنتج المرجعي. تم رفض السطر.`,
          detail: sanitizeErrorDetail(`line=${lineNo} item=${itemNumber} ref_codes=${refCodes.join('|')}`),
        });
        return;
      }
    }

    // 3) الكتالوج المعتمد متاح → لازم الباركود يكون مسجّلاً لهذا الصنف بالضبط.
    if (Array.isArray(catalog) && catalog.length > 0) {
      const owner = catalog.find((p) => p && normalizeBarcodeValue(p.barcode) === barcode);
      if (!owner) {
        errors.push({
          lineNo,
          itemNumber,
          barcode,
          productName,
          code: 'BARCODE_NOT_REGISTERED',
          message: `السطر ${lineNo}: الباركود "${barcode}" غير مسجل في بيانات الباركود المعتمدة لهذا الصنف — تم رفض السطر.`,
          detail: sanitizeErrorDetail(`line=${lineNo} item=${itemNumber} barcode=${barcode} not found in approved catalog`),
        });
        return;
      }
      const ownerCodes = [owner.code, owner.unifiedCode].map((c) => String(c || '').trim()).filter(Boolean);
      if (!ownerCodes.includes(itemNumber)) {
        errors.push({
          lineNo,
          itemNumber,
          barcode,
          productName,
          code: 'BARCODE_MISMATCH',
          message: `السطر ${lineNo}: الباركود "${barcode}" يخص صنفاً آخر (${ownerCodes[0] || owner.name}) ولا يطابق "${itemNumber}". تم رفض السطر قبل الإرسال إلى Dynamics.`,
          detail: sanitizeErrorDetail(
            `line=${lineNo} item=${itemNumber} barcode=${barcode} belongs_to=${ownerCodes.join('|')} owner_name=${owner.name}`,
          ),
        });
        return;
      }
    }

    // 4) نفس الباركود لصنفين مختلفين داخل نفس الطلبية = تعارض داخلي.
    const prev = seen.get(barcode);
    if (prev !== undefined && prev !== itemNumber) {
      errors.push({
        lineNo,
        itemNumber,
        barcode,
        productName,
        code: 'BARCODE_MISMATCH',
        message: `السطر ${lineNo}: الباركود "${barcode}" مستخدم لصنفين مختلفين داخل نفس الطلبية (${prev} و ${itemNumber}) — تم رفض السطر.`,
        detail: sanitizeErrorDetail(`line=${lineNo} barcode=${barcode} items=${prev}|${itemNumber}`),
      });
      return;
    }
    seen.set(barcode, itemNumber);
  });

  return { ok: errors.length === 0, errors };
}

/** هل الخطأ دي من فئة عدم التطابق (اللي بتوقف الإرسال نهائيًا)؟ */
export function isMismatchClass(code: BarcodeErrorCode): boolean {
  return !MISSING_CODES.includes(code);
}

/** رسالة عربية موحّدة للعرض كخطأ "Barcode Mismatch" في سجل الإدارة. */
export function summarizeBarcodeErrors(errors: BarcodeLineError[]): string {
  if (!errors.length) return '';
  return errors.map((e) => `[${e.code}] ${e.message} | ${e.detail}`).join('\n');
}
