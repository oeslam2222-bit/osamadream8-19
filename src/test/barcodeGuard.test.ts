import { describe, expect, it } from 'vitest';
import {
  isBarcodeRegisteredForItem,
  isProductOrderable,
  normalizeBarcodeValue,
  summarizeBarcodeErrors,
  validateOrderLinesBarcode,
} from '../services/barcodeGuard';
import { makeDynamicsFailure, repMessageFor, sanitizeErrorDetail, DYNAMICS_ERROR_CODES } from '../services/orderErrorTaxonomy';
import type { Product } from '../types';

const makeProduct = (over: Partial<Product>): Product =>
  ({
    id: 'p1',
    code: '1000067',
    name: 'صنف',
    sector: 'home',
    salesPriority: 'متوسط',
    category: '',
    status: 'متوفر',
    cartonQuantity: 6,
    size: '',
    color: '',
    branchStockActual: 0,
    branchStockReserved: 0,
    mainWarehouseActual: 0,
    mainWarehouseReserved: 0,
    piecePrice: 1300,
    salesPrice: 1300,
    cartonPrice: 7800,
    saleUnit: 'طقم',
    ...over,
  }) as Product;

const CATALOG: Product[] = [
  makeProduct({ id: 'a', code: '1000067', barcode: '6774432370270', name: 'صنف ناجح' }),
  makeProduct({ id: 'b', code: '1000000', barcode: '0', name: 'صنف باركود صفر' }),
  makeProduct({ id: 'c', code: '1000254', barcode: '0012345678901', name: 'صنف بأصفار بادية' }),
];

describe('تطبيع الباركود — نص بلا تحويل رقمي', () => {
  it('الأصفار البادية محفوظة حرفياً', () => {
    expect(normalizeBarcodeValue('0012345678901')).toBe('0012345678901');
    expect(normalizeBarcodeValue('000000000000')).toBe('000000000000');
  });

  it('القيمة "0" ليست فارغة', () => {
    expect(normalizeBarcodeValue('0')).toBe('0');
    expect(normalizeBarcodeValue(0)).toBe('0');
    expect(isBarcodeRegisteredForItem('1000000', '0', CATALOG)).toBe(true);
  });

  it('القيم الفارغة و placeholder تبقى فارغة', () => {
    expect(normalizeBarcodeValue('')).toBe('');
    expect(normalizeBarcodeValue('   ')).toBe('');
    expect(normalizeBarcodeValue(null)).toBe('');
    expect(normalizeBarcodeValue(undefined)).toBe('');
    expect(normalizeBarcodeValue('-')).toBe('');
    expect(normalizeBarcodeValue('((blank))')).toBe('');
    expect(normalizeBarcodeValue('لا يوجد')).toBe('');
  });

  it('رقم يتحوّل لنص بدون تغيير', () => {
    expect(normalizeBarcodeValue(6774432370270)).toBe('6774432370270');
  });
});

describe('الإخطارات قبل الإرسال إلى Dynamics', () => {
  it('الحالة الناجحة: ItemNumber=1000067 + Barcode=6774432370270', () => {
    const r = validateOrderLinesBarcode(
      [{ itemNumber: '1000067', barcode: '6774432370270', productName: 'صنف ناجح' }],
      CATALOG,
    );
    expect(r.ok).toBe(true);
    expect(r.errors).toHaveLength(0);
  });

  it('⛔ باركود لا يطابق ItemNumber → يُوقف قبل أي اتصال', () => {
    const r = validateOrderLinesBarcode([{ itemNumber: '1000254', barcode: '6774432370270' }], CATALOG);
    expect(r.ok).toBe(false);
    expect(r.errors[0].code).toBe('BARCODE_MISMATCH');
    expect(r.errors[0].message).toContain('تم رفض السطر');
    expect(r.errors[0].detail).toContain('belongs_to=1000067');
  });

  it('⛔ باركود غير مسجل أصلاً في مصدر البيانات المعتمد', () => {
    const r = validateOrderLinesBarcode([{ itemNumber: '1000067', barcode: '9999999999999' }], CATALOG);
    expect(r.ok).toBe(false);
    expect(r.errors[0].code).toBe('BARCODE_NOT_REGISTERED');
  });

  it('⛔ "0" بتشير لصنف آخر → عدم التطابق (مش فراغ)', () => {
    const r = validateOrderLinesBarcode([{ itemNumber: '1000067', barcode: '0' }], CATALOG);
    expect(r.ok).toBe(false);
    expect(r.errors[0].code).toBe('BARCODE_MISMATCH');
    expect(r.errors[0].barcode).toBe('0');
  });

  it('✅ "0" مسجّلة لهذا الصنف → مقبولة', () => {
    const r = validateOrderLinesBarcode([{ itemNumber: '1000000', barcode: '0' }], CATALOG);
    expect(r.ok).toBe(true);
  });

  it('⛔ صنف بدون باركود → مرفوض (ولا يُخترع بديل وهمي)', () => {
    const r = validateOrderLinesBarcode([{ itemNumber: '1000067', barcode: '' }, { itemNumber: '1000068', barcode: null }], CATALOG);
    expect(r.ok).toBe(false);
    expect(r.errors.map((e) => e.code)).toEqual(['BARCODE_MISSING', 'BARCODE_MISSING']);
    expect(r.errors[0].barcode).toBe(''); // لا قيمة بديلة
  });

  it('أصفار بادية محفوظة وتُطابق الكتالوج', () => {
    const r = validateOrderLinesBarcode([{ itemNumber: '1000254', barcode: '0012345678901' }], CATALOG);
    expect(r.ok).toBe(true);
  });

  it('⛔ نفس الباركود لصنفين داخل الطلبية → تعارض داخلي', () => {
    const r = validateOrderLinesBarcode(
      [
        { itemNumber: '1000067', barcode: '6774432370270' },
        { itemNumber: '1000254', barcode: '6774432370270' },
      ],
      CATALOG,
    );
    expect(r.ok).toBe(false);
    expect(r.errors[0].lineNo).toBe(2);
    expect(r.errors[0].code).toBe('BARCODE_MISMATCH');
  });

  it('مرجع المنتج أدق: باركود يخالف المنتج المرجعي → رفض', () => {
    const r = validateOrderLinesBarcode(
      [{ itemNumber: '1000067', barcode: '0012345678901', product: makeProduct({ code: '1000067', barcode: '6774432370270' }) }],
      CATALOG,
    );
    expect(r.ok).toBe(false);
    expect(r.errors[0].code).toBe('BARCODE_MISMATCH');
  });

  it('⚠️ سطر واحد فاشل يوقف الطلبية كلها (لا يُرسل جزء)', () => {
    const r = validateOrderLinesBarcode(
      [
        { itemNumber: '1000067', barcode: '6774432370270' },
        { itemNumber: '1000254', barcode: 'WRONG' },
        { itemNumber: '1000000', barcode: '0' },
      ],
      CATALOG,
    );
    expect(r.ok).toBe(false);
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0].lineNo).toBe(2);
  });

  it('الباركود كرقم (مش نص) ما يكسرش المطابقة', () => {
    const r = validateOrderLinesBarcode([{ itemNumber: '1000067', barcode: 6774432370270 as unknown as string }], CATALOG);
    expect(r.ok).toBe(true);
  });

  it('بدون كتالوج: يكتفي بالمطابقة الداخلية مع مرجع المنتج', () => {
    const ok = validateOrderLinesBarcode([{ itemNumber: '1000067', barcode: '6774432370270' }], null);
    expect(ok.ok).toBe(true);
    const bad = validateOrderLinesBarcode([{ itemNumber: '1000067', barcode: '' }], null);
    expect(bad.ok).toBe(false);
  });

  it('ItemNumber مفقود → خطأ موثّق', () => {
    const r = validateOrderLinesBarcode([{ itemNumber: '', barcode: '6774432370270' }], CATALOG);
    expect(r.ok).toBe(false);
    expect(r.errors[0].code).toBe('ITEM_NUMBER_MISSING');
  });

  it('summarizeBarcodeErrors ينتج نصاً للسجل الإداري', () => {
    const r = validateOrderLinesBarcode([{ itemNumber: '1000254', barcode: '6774432370270' }], CATALOG);
    const s = summarizeBarcodeErrors(r.errors);
    expect(s).toContain('BARCODE_MISMATCH');
    expect(s.length).toBeGreaterThan(20);
    expect(summarizeBarcodeErrors([])).toBe('');
  });
});

describe('تصنيف أخطاء Dynamics', () => {
  it('الأصناع التسعة موجودة', () => {
    expect(DYNAMICS_ERROR_CODES).toHaveLength(9);
    expect(DYNAMICS_ERROR_CODES).toContain('HEADER_CREATION_FAILED');
    expect(DYNAMICS_ERROR_CODES).toContain('LINE_CREATION_FAILED');
    expect(DYNAMICS_ERROR_CODES).toContain('BARCODE_MISMATCH');
    expect(DYNAMICS_ERROR_CODES).toContain('INSUFFICIENT_STOCK');
    expect(DYNAMICS_ERROR_CODES).toContain('RESERVATION_FAILED');
    expect(DYNAMICS_ERROR_CODES).toContain('INVOICE_GENERATION_FAILED');
    expect(DYNAMICS_ERROR_CODES).toContain('PDF_RETRIEVAL_FAILED');
    expect(DYNAMICS_ERROR_CODES).toContain('POWER_AUTOMATE_TIMEOUT');
    expect(DYNAMICS_ERROR_CODES).toContain('DUPLICATE_REQUEST');
  });

  it('رسالة المندوب عربية واضحة لكل خطأ', () => {
    DYNAMICS_ERROR_CODES.forEach((c) => {
      const m = repMessageFor(c);
      expect(m.length).toBeGreaterThan(10);
      expect(m).not.toContain('http');
      expect(m).not.toContain('sig=');
    });
  });

  it('نقص المخزون يعرض الكمية المتاحة', () => {
    const m = repMessageFor('INSUFFICIENT_STOCK', 3);
    expect(m).toContain('الكمية المتاحة حالياً: 3');
    expect(m).toContain('محجوز');
  });

  it('تقطيع الأسرار من التفاصيل الفنية', () => {
    const detail = sanitizeErrorDetail('failed at https://default18403f5514a341be950585562989bf.28.environment.api.powerplatform.com/powerautomate/automations/direct/cu/08/workflows/abc?sp=%2Ftriggers%2Fmanual%2Frun&sig=SECRETVALUE');
    expect(detail).not.toContain('SECRETVALUE');
    expect(detail).toContain('[REDACTED_URL]');
  });

  it('يقطع الـ JWT والـ sig', () => {
    const a = sanitizeErrorDetail('token eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U');
    expect(a).toContain('[REDACTED_JWT]');
    const b = sanitizeErrorDetail('run&sig=2XJF6p-lWtrDmitTiH78koolWIUnwazGBJKs');
    expect(b).not.toContain('2XJF6p');
  });

  it('makeDynamicsFailure يبني فشلاً كاملاً', () => {
    const f = makeDynamicsFailure('BARCODE_MISMATCH', 'item 1000254 vs barcode 6774432370270');
    expect(f.code).toBe('BARCODE_MISMATCH');
    expect(f.message).toContain('الباركود');
    expect(f.retryable).toBe(false);
    expect(f.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    const t = makeDynamicsFailure('POWER_AUTOMATE_TIMEOUT', 'abort after 30s');
    expect(t.retryable).toBe(true);
  });

  it('INSUFFICIENT_STOCK بكمية يمررها لرسالة المندوب', () => {
    const f = makeDynamicsFailure('INSUFFICIENT_STOCK', 'on hand 3', { availableQty: 3 });
    expect(f.message).toContain('3');
  });
});

/* ══════════════════════════════════════════════════════════════════════
   بوابة الطلب من الكتالوج — «المنتج بلا باركود معتمد لا يُطلب»
   ══════════════════════════════════════════════════════════════════════ */
describe('isProductOrderable — صنف بلا باركود معتمد لا يُطلب', () => {
  it('باركود معتمد → قابل للطلب', () => {
    const r = isProductOrderable(makeProduct({ barcode: '6774432370270', barcodeApproved: true }));
    expect(r.orderable).toBe(true);
    expect(r.reason).toBe('');
  });

  it('بدون باركود أصلاً → ممنوع برسالة عربية', () => {
    const r = isProductOrderable(makeProduct({ barcode: undefined, barcodeApproved: true }));
    expect(r.orderable).toBe(false);
    expect(r.reason).toContain('بلا باركود');
  });

  it('باركود "0" الحقيقي → مسموح على العميل (allow_zero_barcode يحسمه السيرفر)', () => {
    expect(isProductOrderable(makeProduct({ barcode: '0', barcodeApproved: true })).orderable).toBe(true);
    expect(isProductOrderable(makeProduct({ hasBarcode: true })).orderable).toBe(true);
    // لا علم ولا باركود → ممنوع
    expect(isProductOrderable(makeProduct({ hasBarcode: false })).orderable).toBe(false);
  });

  it('placeholder نصي (بدون/فاضي) → ممنوع', () => {
    expect(isProductOrderable(makeProduct({ barcode: 'بدون' })).orderable).toBe(false);
    expect(isProductOrderable(makeProduct({ barcode: '   ' })).orderable).toBe(false);
  });

  it('مرفوض صراحةً (barcodeApproved=false) → ممنوع حتى لو الباركود موجود', () => {
    const r = isProductOrderable(makeProduct({ barcode: '6774432370270', barcodeApproved: false }));
    expect(r.orderable).toBe(false);
    expect(r.reason).toContain('غير معتمد');
  });

  it('منتج قديم قبل عمود الاعتماد (undefined) مع باركود → مسموح (لا ينقطع البيع)', () => {
    expect(isProductOrderable(makeProduct({ barcode: '6774432370270', barcodeApproved: undefined })).orderable).toBe(true);
    // بدون العمود أصلاً (الكائن ما فيهوش الحقل)
    const legacy = makeProduct({ barcode: '6774432370270' });
    delete (legacy as any).barcodeApproved;
    expect(isProductOrderable(legacy).orderable).toBe(true);
  });

  it('منتج قديم بدون باركود → ممنوع (القاعدة تسري على الكل)', () => {
    expect(isProductOrderable(makeProduct({ barcode: undefined })).orderable).toBe(false);
  });

  it('مُدخل فاضي/null → ممنوع بدون انفجار', () => {
    expect(isProductOrderable(null).orderable).toBe(false);
    expect(isProductOrderable(undefined).orderable).toBe(false);
    expect(isProductOrderable({}).orderable).toBe(false);
  });
});
