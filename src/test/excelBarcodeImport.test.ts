import { describe, expect, it } from 'vitest';
import { parseRawRowsToProducts } from '../services/excelService';

/**
 * استيراد عمود الباركود.
 *
 * الخلفية (علشان نحافظ على السلوك): قبل الإصلاح كان فيه شرط عام
 * `norm.includes('كود')` قبل فرع الباركود، وكلمة "باركود" نفسها تحتوي على
 * "كود" → العمود كان بيتسرق كـ"كود منتج" و `colMap.barcode` كان بيفضل -1،
 * يعني الباركود ما كانش بيتسجل في المنتج أبداً.
 *
 * القواعد المطلوبة من دورة البيع:
 *  - الباركود نص (String) ولا يتحول لـ Number إطلاقًا.
 *  - الأصفار في البداية محفوظة.
 *  - القيمة النصية "0" ليست فارغة.
 *  - مفيش باركود وهمي بديل عن باركود مفقود → يبقى undefined.
 */
describe('قراءة الشيت — عمود الباركود', () => {
  const header = [
    'كود المنتج',
    'كود موحد',
    'اسم المنتج',
    'الحجم',
    'اللون',
    'اسم الصنف',
    'الصنف بالعائله',
    'Factor',
    'سعر القطعه',
    'الوحدة',
    'باركود',
    'القطاع',
  ];

  const parse = (extraRows: any[][]) => parseRawRowsToProducts([header, ...extraRows]);

  it('الباركود بينقرا ويتسجّل في المنتج (العمود ما يتسرقش كود منتج)', () => {
    const { products } = parse([
      ['1000067', '#1000067', 'صنف ناجح', '', '', 'صنف', 'صنف', 6, 1300, 'طقم', '6774432370270', ''],
    ]);
    expect(products).toHaveLength(1);
    expect(products[0].barcode).toBe('6774432370270');
    // الكود لازم يفضل كود الصنف وليس الباركود
    expect(products[0].code).toBe('1000067');
  });

  it('الحالة الناجحة سابقاً: ItemNumber=1000067 / Barcode=6774432370270', () => {
    const { products } = parse([
      ['1000067', '#1000067', 'صنف', '', '', 'صنف', 'صنف', 6, 1300, 'طقم', '6774432370270', ''],
    ]);
    const p = products[0];
    expect(p.code).toBe('1000067');
    expect(p.barcode).toBe('6774432370270');
    expect(p.saleUnit).toBe('طقم');
    expect(p.piecePrice).toBe(1300);
  });

  it('الباركود نص دائمًا — ما يتحوّلش لرقم', () => {
    const { products } = parse([
      ['1', '#1', 'صنف أ', '', '', 'أ', 'أ', 12, 100, 'طقم', 6774432370270, ''],
    ]);
    expect(typeof products[0].barcode).toBe('string');
    expect(products[0].barcode).toBe('6774432370270');
  });

  it('الأصفار في بداية الباركود محفوظة (لا Number formatting)', () => {
    const { products } = parse([
      ['1', '#1', 'صنف أ', '', '', 'أ', 'أ', 12, 100, 'طقم', '0001234567890', ''],
      ['2', '#2', 'صنف ب', '', '', 'ب', 'ب', 12, 100, 'طقم', '06774432370270', ''],
    ]);
    expect(products[0].barcode).toBe('0001234567890');
    expect(products[1].barcode).toBe('06774432370270');
  });

  it('القيمة النصية "0" ليست فارغة ولا تُستبدل بباركود وهمي', () => {
    const { products } = parse([
      ['1', '#1', 'صنف أ', '', '', 'أ', 'أ', 12, 100, 'طقم', '0', ''],
    ]);
    expect(products[0].barcode).toBe('0');
  });

  it('خلية باركود فاضية → undefined (مفيش قيمة بديلة مخترعة)', () => {
    const { products } = parse([
      ['1', '#1', 'صنف أ', '', '', 'أ', 'أ', 12, 100, 'طقم', '', ''],
      ['2', '#2', 'صنف ب', '', '', 'ب', 'ب', 12, 100, 'طقم', '((blank))', ''],
      ['3', '#3', 'صنف ج', '', '', 'ج', 'ج', 12, 100, 'طقم', '-', ''],
    ]);
    expect(products[0].barcode).toBeUndefined();
    expect(products[1].barcode).toBeUndefined();
    expect(products[2].barcode).toBeUndefined();
  });

  it('عمود الباركود قبل عمود الكود ما يسرقش الكود', () => {
    const { products } = parseRawRowsToProducts([
      ['باركود', 'كود المنتج', 'اسم المنتج', 'الوحدة'],
      ['6774432370270', '1000067', 'صنف ناجح', 'طقم'],
    ]);
    expect(products[0].code).toBe('1000067');
    expect(products[0].barcode).toBe('6774432370270');
  });

  it('صيغ إنجليزية شائعة للباركود بتتعرف (Barcode / bar code)', () => {
    const { products } = parseRawRowsToProducts([
      ['Item Code', 'Product Name', 'Barcode', 'Unit'],
      ['1000067', 'صنف أ', '6774432370270', 'طقم'],
      ['1000068', 'صنف ب', '000999', 'قطعة'],
    ]);
    expect(products[0].barcode).toBe('6774432370270');
    expect(products[1].barcode).toBe('000999');
  });

  it('عمود "باركود الصنف" ما يتسجّلش كود منتج', () => {
    const { products } = parseRawRowsToProducts([
      ['كود المنتج', 'اسم المنتج', 'باركود الصنف'],
      ['1000067', 'صنف أ', '6774432370270'],
    ]);
    expect(products[0].code).toBe('1000067');
    expect(products[0].barcode).toBe('6774432370270');
  });
});
