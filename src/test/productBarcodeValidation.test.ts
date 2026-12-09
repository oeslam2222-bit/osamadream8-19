import { describe, expect, it } from 'vitest';
import {
  auditBarcodeRegistry,
  matchesProductDescription,
  normalizeBarcode,
  normalizeUnit,
  validateOrderBarcodes,
  type RegisteredBarcode,
} from '../../supabase/functions/_shared/barcodeValidation';

/**
 * المرحلة 1 — تحقق الباركود على السيرفر.
 * كل الحالات المطلوبة في خطة التسليم: فاضي، "0"، غير موجود، صنفان،
 * كرتونة + قطعة، باركود مكرر لصنفين، تكرار السطر، وتسريب الباركود في الرسائل.
 */

const REGISTRY: RegisteredBarcode[] = [
  { productCode: '1000067', barcode: '6774432370270', unit: 'طقم', productName: 'طقم توزيع استيل' },
  { productCode: '1000254', barcode: '6774435517658', unit: 'كرتونة', productName: 'صنية فرن جرانيت' },
  { productCode: '1000254', barcode: '0012345678901', unit: 'قطعة', productName: 'صنية فرن جرانيت' },
  { productCode: '1000099', barcode: '', unit: 'طقم', productName: 'صنف بلا باركود' },
  { productCode: '1000079', barcode: '0', unit: 'طقم', productName: 'صنف باركود صفر مسموح', allowZeroBarcode: true },
  { productCode: '1000078', barcode: '123', unit: 'طقم', productName: 'صنف باركود قصير' },
  { productCode: '1000081', barcode: '9998887776665', unit: 'طقم', productName: 'صنف أ' },
  { productCode: '1000082', barcode: '9998887776665', unit: 'طقم', productName: 'صنف ب' },
];

const line = (itemNumber: string, unit: string, quantity = 1, productName?: string) => ({
  itemNumber,
  unit,
  quantity,
  productName,
});

describe('validateOrderBarcodes — رفض قبل الإرسال', () => {
  it('✅ فاتورة سليمة: سطر طقم + سطر قطعة لنفس الصنف = باركودان مختلفان', () => {
    const res = validateOrderBarcodes(
      [line('1000067', 'طقم'), line('1000254', 'كرتونة'), line('1000254', 'قطعة', 3)],
      REGISTRY,
    );
    expect(res.ok).toBe(true);
    expect(res.lineBarcodes).toEqual([
      { itemNumber: '1000067', barcode: '6774432370270', unit: 'طقم', quantity: 1, productName: 'طقم توزيع استيل' },
      { itemNumber: '1000254', barcode: '6774435517658', unit: 'كرتونة', quantity: 1, productName: 'صنية فرن جرانيت' },
      { itemNumber: '1000254', barcode: '0012345678901', unit: 'قطعة', quantity: 3, productName: 'صنية فرن جرانيت' },
    ]);
  });

  it('⛔ باركود فاضي', () => {
    const res = validateOrderBarcodes([line('1000099', 'طقم')], REGISTRY);
    expect(res.ok).toBe(false);
    expect(res.errors[0].code).toBe('BARCODE_MISSING');
    expect(res.errors[0].message).toContain('صنف بلا باركود');
  });

  it('✅ باركود "0" مقبول للصنف المسجّل بـ allow_zero_barcode', () => {
    const res = validateOrderBarcodes([line('1000079', 'طقم')], REGISTRY);
    expect(res.ok).toBe(true);
    expect(res.lineBarcodes[0].barcode).toBe('0');
    expect(res.lineBarcodes[0].productName).toBe('صنف باركود صفر مسموح');
  });

  it('⛔ باركود "0" مرفوض لأي صنف غير معلَّم (ينزّل منتجاً آخر في D365)', () => {
    const registry: RegisteredBarcode[] = [
      { productCode: '1000077', barcode: '0', unit: 'طقم', productName: 'صنف باركود صفر' },
    ];
    const res = validateOrderBarcodes([line('1000077', 'طقم')], registry);
    expect(res.ok).toBe(false);
    expect(res.errors[0].code).toBe('BARCODE_PLACEHOLDER');
  });

  it('⛔ باركود أقل من 4 خانات', () => {
    const res = validateOrderBarcodes([line('1000078', 'طقم')], REGISTRY);
    expect(res.ok).toBe(false);
    expect(res.errors[0].code).toBe('BARCODE_TOO_SHORT');
  });

  it('⛔ صنف غير مسجّل في الجدول', () => {
    const res = validateOrderBarcodes([line('5555555', 'طقم', 1, 'صنف غير موجود')], REGISTRY);
    expect(res.ok).toBe(false);
    expect(res.errors[0].code).toBe('BARCODE_NOT_REGISTERED');
    expect(res.errors[0].message).toContain('صنف غير موجود');
  });

  it('⛔ أكثر من باركود نشط لنفس الصنف والوحدة = رفض واضح بدون اختيار عشوائي', () => {
    const registry: RegisteredBarcode[] = [
      ...REGISTRY,
      { productCode: '1000067', barcode: '6774432370271', unit: 'طقم', productName: 'طقم توزيع استيل' },
    ];
    const res = validateOrderBarcodes([line('1000067', 'طقم')], registry);
    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => e.code === 'BARCODE_DUPLICATE_UNIT')).toBe(true);
    // الرسالة للمندوب من غير أي باركود
    expect(res.errors.every((e) => !e.message.includes('677443237027'))).toBe(true);
  });

  it('⛔ باركود مكرر لصنفين مختلفين', () => {
    const res = validateOrderBarcodes([line('1000081', 'طقم')], REGISTRY);
    expect(res.ok).toBe(false);
    expect(res.errors[0].code).toBe('BARCODE_DUPLICATE_PRODUCT');
  });

  it('⛔ وحدة غير مسجّلة للصنف (طقم مطلوب وصنف مسجّل كرتونة فقط)', () => {
    const registry: RegisteredBarcode[] = [
      { productCode: '1000300', barcode: '6927342740989', unit: 'كرتونة', productName: 'صنف كرتونة' },
    ];
    const res = validateOrderBarcodes([line('1000300', 'طقم')], registry);
    expect(res.ok).toBe(false);
    expect(res.errors[0].code).toBe('UNIT_NOT_REGISTERED');
    expect(res.errors[0].message).toContain('كرتونة');
  });

  it('⛔ نفس الصنف بنفس الوحدة مرتين → لازم سطر واحد', () => {
    const res = validateOrderBarcodes([line('1000067', 'طقم'), line('1000067', 'طقم', 2)], REGISTRY);
    expect(res.ok).toBe(false);
    expect(res.errors[0].code).toBe('LINE_SPLIT_REQUIRED');
  });

  it('⛔ كمية غير صحيحة', () => {
    for (const bad of [0, -1, 1.5, Number.NaN]) {
      const res = validateOrderBarcodes([line('1000067', 'طقم', bad as number)], REGISTRY);
      expect(res.ok).toBe(false);
      expect(res.errors.some((e) => e.code === 'QUANTITY_INVALID')).toBe(true);
    }
  });

  it('⛔ صنفان في فاتورة: واحد سليم وواحد مرفوض → الإرسال كله يتوقف', () => {
    const res = validateOrderBarcodes([line('1000067', 'طقم'), line('1000099', 'طقم')], REGISTRY);
    expect(res.ok).toBe(false);
    expect(res.errors).toHaveLength(1);
    expect(res.errors[0].itemNumber).toBe('1000099');
  });

  it('🔒 الرسائل ما تحتويش أي باركود', () => {
    const res = validateOrderBarcodes(
      [line('1000099', 'طقم'), line('1000078', 'طقم'), line('1000081', 'طقم')],
      REGISTRY,
    );
    expect(res.ok).toBe(false);
    const text = res.errors.map((e) => e.message).join(' | ');
    for (const leaked of ['6774432370270', '9998887776665', '123']) {
      expect(text).not.toContain(leaked);
    }
  });

  it('الباركود النصي بأصفار بادئة يفضل نص كما هو', () => {
    const res = validateOrderBarcodes([line('1000254', 'قطعة')], REGISTRY);
    expect(res.ok).toBe(true);
    expect(res.lineBarcodes[0].barcode).toBe('0012345678901');
    expect(typeof res.lineBarcodes[0].barcode).toBe('string');
  });
});

/**
 * كود الصنف واحد لكل الألوان/المقاسات، والباركود هو اللي يختلف.
 * الاختيار لازم يكون على (صنف + وحدة + لون + مقاس) بالضبط.
 */
describe('validateOrderBarcodes — باركود حسب اللون والمقاس', () => {
  const VARIANT_REGISTRY: RegisteredBarcode[] = [
    { productCode: '1000500', barcode: '6901111111111', unit: 'كرتونة', color: 'أحمر', size: '5 لتر', productName: 'حلة' },
    { productCode: '1000500', barcode: '6902222222222', unit: 'كرتونة', color: 'أسود', size: '5 لتر', productName: 'حلة' },
    { productCode: '1000500', barcode: '6903333333333', unit: 'قطعة', color: 'أحمر', size: '5 لتر', productName: 'حلة' },
  ];

  it('✅ نفس الصنف بلونين مختلفين = باركودين مختلفين وسطرين مسموحين', () => {
    const res = validateOrderBarcodes(
      [
        { ...line('1000500', 'كرتونة'), color: 'أحمر', size: '5 لتر' },
        { ...line('1000500', 'كرتونة'), color: 'أسود', size: '5 لتر' },
      ],
      VARIANT_REGISTRY,
    );
    expect(res.ok).toBe(true);
    expect(res.lineBarcodes.map((l) => l.barcode)).toEqual(['6901111111111', '6902222222222']);
  });

  it('✅ نفس اللون بوحدة مختلفة = باركود مختلف', () => {
    const res = validateOrderBarcodes(
      [
        { ...line('1000500', 'كرتونة'), color: 'أحمر', size: '5 لتر' },
        { ...line('1000500', 'قطعة', 4), color: 'أحمر', size: '5 لتر' },
      ],
      VARIANT_REGISTRY,
    );
    expect(res.ok).toBe(true);
    expect(res.lineBarcodes.map((l) => l.barcode)).toEqual(['6901111111111', '6903333333333']);
  });

  it('⛔ لون غير محدد = رفض واضح (ممنوع اختيار صف عشوائي)', () => {
    const res = validateOrderBarcodes([line('1000500', 'كرتونة')], VARIANT_REGISTRY);
    expect(res.ok).toBe(false);
    expect(res.errors[0].code).toBe('BARCODE_VARIANT_REQUIRED');
    expect(res.errors[0].message).toContain('أحمر');
    expect(res.errors.every((e) => !e.message.includes('6901111111111'))).toBe(true);
  });

  it('⛔ لون/مقاس غير مسجّل للصنف = رفض', () => {
    const res = validateOrderBarcodes(
      [{ ...line('1000500', 'كرتونة'), color: 'أزرق', size: '5 لتر' }],
      VARIANT_REGISTRY,
    );
    expect(res.ok).toBe(false);
    expect(res.errors[0].code).toBe('BARCODE_VARIANT_REQUIRED');
  });

  it('✅ المقارنة ما تفرقش في المسافات وحالة الأحرف', () => {
    const res = validateOrderBarcodes(
      [{ ...line('1000500', 'كرتونة'), color: '  أحمر ', size: '5  لتر' }],
      VARIANT_REGISTRY,
    );
    expect(res.ok).toBe(true);
    expect(res.lineBarcodes[0].barcode).toBe('6901111111111');
  });

  it('رفض صفّين بنفس اللون والمقاس والوحدة (تكرار حقيقي)', () => {
    const res = validateOrderBarcodes(
      [
        { ...line('1000500', 'كرتونة'), color: 'أحمر', size: '5 لتر' },
        { ...line('1000500', 'كرتونة'), color: 'أحمر', size: '5 لتر' },
      ],
      VARIANT_REGISTRY,
    );
    expect(res.ok).toBe(false);
    expect(res.errors[0].code).toBe('LINE_SPLIT_REQUIRED');
  });
});

describe('auditBarcodeRegistry — تقرير الاستيراد', () => {
  it('يرصد الناقص والقصير والمكرر (بدون باركود في الصفوف)', () => {
    const issues = auditBarcodeRegistry(REGISTRY);
    const codes = issues.map((i) => i.issue);
    expect(codes).toContain('BARCODE_MISSING');
    expect(codes).toContain('BARCODE_TOO_SHORT');
    expect(codes).toContain('DUPLICATE_BARCODE');
    // "0" المسموح لا يُرصد كقيمة مؤقتة
    expect(codes).not.toContain('BARCODE_PLACEHOLDER');
    expect(Object.keys(issues[0])).not.toContain('barcode');
  });

  it('صفوف بنفس الصنف والوحدة بألوان مختلفة ليست تكراراً', () => {
    const issues = auditBarcodeRegistry([
      { productCode: '1000600', barcode: '6904444444444', unit: 'كرتونة', color: 'أحمر' },
      { productCode: '1000600', barcode: '6905555555555', unit: 'كرتونة', color: 'أسود' },
    ]);
    expect(issues.map((i) => i.issue)).not.toContain('DUPLICATE_PRODUCT_UNIT');

    const dup = auditBarcodeRegistry([
      { productCode: '1000600', barcode: '6904444444444', unit: 'كرتونة', color: 'أحمر' },
      { productCode: '1000600', barcode: '6905555555555', unit: 'كرتونة', color: 'أحمر' },
    ]);
    expect(dup.map((i) => i.issue)).toContain('DUPLICATE_PRODUCT_UNIT');
  });

  it('"0" مقبول للصف المعلَّم ومرفوض لغيره', () => {
    const allowed = auditBarcodeRegistry([
      { productCode: '1000079', barcode: '0', unit: 'طقم', allowZeroBarcode: true },
    ]);
    expect(allowed.map((i) => i.issue)).not.toContain('BARCODE_PLACEHOLDER');

    const blocked = auditBarcodeRegistry([{ productCode: '1000077', barcode: '0', unit: 'طقم' }]);
    expect(blocked[0].issue).toBe('BARCODE_PLACEHOLDER');
  });
});

describe('تطبيع القيم', () => {
  it('normalizeBarcode: نص فقط، "0" تفضل "0"، placeholder = فاضي', () => {
    expect(normalizeBarcode('0012345678901')).toBe('0012345678901');
    expect(normalizeBarcode(1234567890123 as unknown)).toBe('1234567890123');
    expect(normalizeBarcode('0')).toBe('0');
    expect(normalizeBarcode('  ')).toBe('');
    expect(normalizeBarcode('بدون')).toBe('');
    expect(normalizeBarcode(null)).toBe('');
  });

  it('normalizeUnit: يقبل مرادفات الشيت', () => {
    expect(normalizeUnit('طقم')).toBe('طقم');
    expect(normalizeUnit('أطقم')).toBe('طقم');
    expect(normalizeUnit('كرتونه')).toBe('كرتونة');
    expect(normalizeUnit('pcs')).toBe('قطعة');
    expect(normalizeUnit('شبكة')).toBe('');
  });
});

describe('مطابقة وصف السطر المرتجع من الـflow', () => {
  it('يطابق الوصف الأطول القادم من D365', () => {
    expect(matchesProductDescription('مقلاية 3 ق جرانيت', 'مقلاية 3 ق جرانيت 4 مم Kazan / Black')).toBe(true);
  });
  it('يرفض منتجاً مختلفاً (حالة «منتج غير مطابق»)', () => {
    expect(matchesProductDescription('كود شاي', 'حلة ضغط 5 لتر')).toBe(false);
  });
});
