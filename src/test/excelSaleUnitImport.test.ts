import { describe, expect, it } from 'vitest';
import { parseRawRowsToProducts } from '../services/excelService';

/**
 * قراءة الشيت الجديد: عمود "الوحدة" (طقم / قطعة / كرتونة) + عمود لينك الصورة.
 * الغرض: نتأكد إن الوحدة بتتسجّل في الصنف والصورة بتتخطى لرابط صالح قبل المزامنة.
 */
describe('قراءة الشيت — عمود الوحدة والصورة', () => {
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
    'لينك الصوره',
    'القطاع',
  ];

  const parse = (extraRows: any[][]) =>
    parseRawRowsToProducts([header, ...extraRows]);

  it('يقرأ "طقم" من عمود الوحدة', () => {
    const { products } = parse([
      ['1006772', '#1006772', 'شاى 9047 ق فيبس الوان مذهب', '25', 'مذهب', 'شاى', 'شاى', 6, 3000, 'طقم', 'https://example.com/a.jpg', ''],
    ]);
    expect(products).toHaveLength(1);
    expect(products[0].saleUnit).toBe('طقم');
  });

  it('يقرأ "قطعة" و"كرتونة" كمان', () => {
    const { products } = parse([
      ['1', '#1', 'صنف أ', '', '', 'أ', 'أ', 12, 100, 'قطعة', '', ''],
      ['2', '#2', 'صنف ب', '', '', 'ب', 'ب', 12, 100, 'كرتونة', '', ''],
    ]);
    expect(products.map((p) => p.saleUnit)).toEqual(['قطعة', 'كرتونة']);
  });

  it('الوحدة فاضية أو قيمة غريبة → كرتونة تلقائيًا (السلوك المطلوب)', () => {
    const { products } = parse([
      ['1', '#1', 'صنف أ', '', '', 'أ', 'أ', 12, 100, '', '', ''],
      ['2', '#2', 'صنف ب', '', '', 'ب', 'ب', 12, 100, 'قيمة غريبة', '', ''],
      ['3', '#3', 'صنف ج', '', '', 'ج', 'ج', 12, 100, '((blank))', '', ''],
    ]);
    expect(products.map((p) => p.saleUnit)).toEqual(['كرتونة', 'كرتونة', 'كرتونة']);
  });

  it('صيغ شائعة للوحدة بتتطابق (طقمه / كرتون / pcs)', () => {
    const { products } = parse([
      ['1', '#1', 'صنف أ', '', '', 'أ', 'أ', 12, 100, 'طقمه', '', ''],
      ['2', '#2', 'صنف ب', '', '', 'ب', 'ب', 12, 100, 'كرتون', '', ''],
      ['3', '#3', 'صنف ج', '', '', 'ج', 'ج', 12, 100, 'pcs', '', ''],
    ]);
    expect(products.map((p) => p.saleUnit)).toEqual(['طقم', 'كرتونة', 'قطعة']);
  });

  it('عمود الوحدة ما يتسجّلش غلط كاسم منتج (الترتيب المهم)', () => {
    const { products } = parse([
      ['1006772', '#1006772', 'شاى فيبس', '', '', 'شاى', 'شاى', 6, 3000, 'طقم', '', ''],
    ]);
    expect(products[0].name).toBe('شاى فيبس');
    expect(products[0].code).toBe('1006772');
    expect(products[0].saleUnit).toBe('طقم');
  });

  it('المعادلة محفوظة: سعر القطعة × الشدة = سعر الوحدة', () => {
    const { products } = parse([
      ['1', '#1', 'صنف أ', '', '', 'أ', 'أ', 12, 100, 'طقم', '', ''],
    ]);
    const p = products[0];
    expect(p.piecePrice).toBe(100);
    expect(p.cartonPrice).toBe(1200);
  });

  it('لينك الصورة بيتقرا كرابط http صالح', () => {
    const { products } = parse([
      ['1', '#1', 'صنف أ', '', '', 'أ', 'أ', 12, 100, 'طقم', 'https://example.com/pic.jpg', ''],
    ]);
    expect(products[0].imageUrl).toBe('https://example.com/pic.jpg');
  });

  it('صيغة IMAGE من جوجل شيت بتتحول لرابط الصورة', () => {
    const { products } = parse([
      ['1', '#1', 'صنف أ', '', '', 'أ', 'أ', 12, 100, 'طقم', '=IMAGE("https://example.com/from-image.jpg")', ''],
    ]);
    expect(products[0].imageUrl).toBe('https://example.com/from-image.jpg');
  });

  it('رابط جوجل درايف بيتحول لصورة مصغرة شغالة', () => {
    const { products } = parse([
      [
        '1', '#1', 'صنف أ', '', '', 'أ', 'أ', 12, 100, 'طقم',
        'https://drive.google.com/file/d/abc123XYZ/view?usp=sharing',
        '',
      ],
    ]);
    expect(products[0].imageUrl).toBe('https://drive.google.com/thumbnail?id=abc123XYZ&sz=w800');
  });

  it('قيمة صورة مش صالحة (0 / -) ما بتتسجّلش', () => {
    const { products } = parse([
      ['1', '#1', 'صنف أ', '', '', 'أ', 'أ', 12, 100, 'طقم', '0', ''],
      ['2', '#2', 'صنف ب', '', '', 'ب', 'ب', 12, 100, 'طقم', '-', ''],
    ]);
    expect(products[0].imageUrl).toBeUndefined();
    expect(products[1].imageUrl).toBeUndefined();
  });
});
