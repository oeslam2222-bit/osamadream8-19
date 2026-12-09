import { describe, expect, it } from 'vitest';
import { parseRawRowsToProducts } from '../services/excelService';
import { packPriceFor, resolveSellingUnit, resolveSmallUnit } from '../services/productPricing';
import { describeCartQty } from '../context/appContextHelpers';
import { orderedSalesQuantity, salesPriceForUnit } from '../services/orderUnitPricing';

/**
 * قاعدة الوحدتين (شيت "الوحده 1" / "الوحده 2"):
 * السعر المكتوب = سعر أصغر وحدة، والوحدة الأكبر = السعر × الشدة.
 *   كرتونة + طقم  → الطقم 975، الكرتونة 975 × 6 = 5850   (1005946)
 *   طقم + قطعة    → القطعة = السعر، الطقم = السعر × الشدة
 *   وحدة واحدة    → السعر سعر القطعة، والوحدة = السعر × الشدة
 */
const header = ['Item number', 'كود موحد', 'باركود1', 'باركود2', 'الوحده 1', 'الوحده 2', 'Product name', 'Size', 'Color', 'Item group', 'Family Name', 'Factor', 'Sales Price', 'لينك الصوره', 'البحيرة', 'الفيوم', 'القاهرة', 'المنيا', 'ديمشلت', 'مخزون اكتوبر', 'منوف', 'منيا القمح', 'القطاع'];
const row = (u1: string, u2: string) => ['1005946', '1005946', '1002012345673', '100220251234', u1, u2, 'مج كافية KZ-1002 استاند لاستر 6 ق Kazan Flower', '(blank)', '(blank)', 'FHKAZAN', 'مج كافية', 6, 975, '', 0, 1, 1, 1, 0, 0, 0, 0, 'منزلي'];
const parseOne = (u1: string, u2: string) => parseRawRowsToProducts([header, row(u1, u2)] as any).products[0];

describe('شيت الوحدتين', () => {
  it('كرتونة + طقم: الطقم 975 والكرتونة 5850 (زي Dynamics)', () => {
    const p = parseOne('كرتونة', 'طقم');
    expect(p.saleUnit).toBe('كرتونة');
    expect(p.smallUnit).toBe('طقم');
    const s = resolveSellingUnit({ saleUnit: p.saleUnit, piecePrice: p.piecePrice, cartonPrice: p.cartonPrice, factor: p.cartonQuantity });
    expect(packPriceFor(s)).toBe(5850);
    expect(p.piecePrice).toBe(975);
    expect(describeCartQty(2, 3, p.saleUnit, p.smallUnit)).toBe('2 كرتونة و 3 طقم');
    expect(p.barcode).toBe('1002012345673');
  });

  it('طقم + قطعة: القطعة 975 والطقم 5850', () => {
    const p = parseOne('طقم', 'قطعة');
    expect(p.saleUnit).toBe('طقم');
    expect(p.smallUnit).toBe('قطعة');
    const s = resolveSellingUnit({ saleUnit: p.saleUnit, piecePrice: p.piecePrice, factor: p.cartonQuantity });
    expect(packPriceFor(s)).toBe(5850);
    expect(describeCartQty(1, 2, p.saleUnit, p.smallUnit)).toBe('1 طقم و 2 قطعة');
  });

  it('وحدة واحدة (طقم بس): الطقم = السعر × الشدة', () => {
    const p = parseOne('طقم', '(blank)');
    expect(p.saleUnit).toBe('طقم');
    expect(p.smallUnit).toBeUndefined();
    expect(packPriceFor(resolveSellingUnit({ saleUnit: p.saleUnit, piecePrice: p.piecePrice, factor: p.cartonQuantity }))).toBe(5850);
  });

  it('الوحدة التانية نفس الأولى = وحدة واحدة', () => {
    expect(parseOne('كرتونة', 'كرتونة').smallUnit).toBeUndefined();
    expect(resolveSmallUnit('كرتونة', 'كرتونة')).toBeUndefined();
    expect(resolveSmallUnit('كرتون', 'كرتونة')).toBeUndefined();
  });

  it('الشيت القديم (عمود "الوحدة" واحد) شغال زي ما هو', () => {
    const old = parseRawRowsToProducts([
      ['كود المنتج', 'اسم المنتج', 'Factor', 'سعر القطعه', 'الوحدة'],
      ['1', 'صنف', 6, 100, 'طقم'],
    ] as any).products[0];
    expect(old.saleUnit).toBe('طقم');
    expect(old.smallUnit).toBeUndefined();
  });

  it('Dynamics: سطر كرتونة + طقم → الكراتين بسعر الكرتونة، والأطقم المفردة في piece_count', () => {
    const line = { saleUnit: 'كرتونة', smallUnit: 'طقم', cartonCount: 2, pieceCount: 3, cartonQuantity: 6, pricePerPiece: 975, pricePerCarton: 5850, appliedPrice: 5850 };
    expect(orderedSalesQuantity(line)).toBe(2);
    expect(salesPriceForUnit(line)).toBe(5850);
  });
});

describe('صنف 1000419 (مج كافية 1025 مينا 4 ق): طقم، القطعة 170، الشدة 8', () => {
  it('الكارت والفاتورة: الطقم = 170 × 8 = 1360، والقطعة 170', async () => {
    const { resolveDisplayPrice } = await import('../services/productPricing');
    const card = resolveDisplayPrice({ piecePrice: 170, cartonPrice: 1360, factor: 8, saleUnit: 'طقم' });
    expect(card.displayPrice).toBe(1360);
    expect(card.unitLabel).toBe('طقم');
    const selling = resolveSellingUnit({ saleUnit: 'طقم', piecePrice: 170, cartonPrice: 1360, factor: 8 });
    // 1 طقم + 0 قطعة (زي الصورة) = 1360 — و 1 طقم + 2 قطعة = 1360 + 340
    expect(1 * packPriceFor(selling)).toBe(1360);
    expect(1 * packPriceFor(selling) + 2 * 170).toBe(1700);
  });

  it('حتى لو الداتا القديمة متخزن فيها سعر الكرتونة = سعر القطعة', () => {
    const selling = resolveSellingUnit({ saleUnit: 'طقم', piecePrice: 170, cartonPrice: 170, factor: 8 });
    expect(packPriceFor(selling)).toBe(1360);
  });
});
