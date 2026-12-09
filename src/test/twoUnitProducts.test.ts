import { describe, expect, it } from 'vitest';
import { parseRawRowsToProducts } from '../services/excelService';
import { packPriceFor, resolveDisplayPrice, resolveSellingUnit, resolveSmallUnit } from '../services/productPricing';
import { describeCartQty } from '../context/appContextHelpers';
import { orderedSalesQuantity, salesPriceForUnit } from '../services/orderUnitPricing';
import { productSaleUnits } from '../services/variantSelection';
import { orderedQuantityFor } from '../../supabase/functions/_shared/d365Payload';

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
    const s = resolveSellingUnit({ saleUnit: p.saleUnit, smallUnit: p.smallUnit, piecePrice: p.piecePrice, cartonPrice: p.cartonPrice, factor: p.cartonQuantity });
    expect(packPriceFor(s)).toBe(5850);
    expect(p.piecePrice).toBe(975);
    expect(describeCartQty(2, 3, p.saleUnit, p.smallUnit)).toBe('2 كرتونة و 3 طقم');
    expect(p.barcode).toBe('1002012345673');
    // سلكتور الوحدات يعرض كرتونة + طقم، واختيار الطقم يعرض 975 بمعامل 1
    expect(productSaleUnits(p)).toEqual(['كرتونة', 'طقم']);
    const smallSetCard = resolveDisplayPrice({ saleUnit: 'طقم', smallUnit: p.smallUnit, piecePrice: p.piecePrice, cartonPrice: p.cartonPrice, factor: p.cartonQuantity });
    expect(smallSetCard.displayPrice).toBe(975);
  });

  it('طقم + قطعة: القطعة 975 والطقم 5850', () => {
    const p = parseOne('طقم', 'قطعة');
    expect(p.saleUnit).toBe('طقم');
    expect(p.smallUnit).toBe('قطعة');
    const s = resolveSellingUnit({ saleUnit: p.saleUnit, smallUnit: p.smallUnit, piecePrice: p.piecePrice, factor: p.cartonQuantity });
    expect(packPriceFor(s)).toBe(5850);
    expect(describeCartQty(1, 2, p.saleUnit, p.smallUnit)).toBe('1 طقم و 2 قطعة');
    expect(productSaleUnits(p)).toEqual(['طقم', 'قطعة']);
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

  it('Dynamics: سطر كرتونة + طقم → الكراتين بسعر الكرتونة، والأطقم في piece_count أو كـ طقم منفرد', () => {
    const line = { saleUnit: 'كرتونة', smallUnit: 'طقم', cartonCount: 2, pieceCount: 3, cartonQuantity: 6, pricePerPiece: 975, pricePerCarton: 5850, appliedPrice: 5850 };
    expect(orderedSalesQuantity(line)).toBe(2);
    expect(salesPriceForUnit(line)).toBe(5850);
    expect(orderedQuantityFor(line)).toBe(2);

    const setLine = { saleUnit: 'طقم', smallUnit: 'طقم', cartonCount: 3, pieceCount: 0, cartonQuantity: 6, totalUnits: 3, pricePerPiece: 975, appliedPrice: 975 };
    expect(orderedSalesQuantity(setLine)).toBe(3);
    expect(salesPriceForUnit(setLine)).toBe(975);
    expect(orderedQuantityFor(setLine)).toBe(3);
  });
});

describe('صنف 1000419 (مج كافية 1025 مينا 4 ق): طقم، القطعة 170، الشدة 8', () => {
  it('الكارت والفاتورة: الطقم = 170 × 8 = 1360، والقطعة 170', () => {
    const card = resolveDisplayPrice({ piecePrice: 170, cartonPrice: 1360, factor: 8, saleUnit: 'طقم' });
    expect(card.displayPrice).toBe(1360);
    expect(card.unitLabel).toBe('طقم');
    const selling = resolveSellingUnit({ saleUnit: 'طقم', piecePrice: 170, cartonPrice: 1360, factor: 8 });
    expect(1 * packPriceFor(selling)).toBe(1360);
    expect(1 * packPriceFor(selling) + 2 * 170).toBe(1700);
    expect(orderedQuantityFor({ saleUnit: 'طقم', cartonCount: 2, cartonQuantity: 8, totalUnits: 16 })).toBe(2);
  });

  it('حتى لو الداتا القديمة متخزن فيها سعر الكرتونة = سعر القطعة', () => {
    const selling = resolveSellingUnit({ saleUnit: 'طقم', piecePrice: 170, cartonPrice: 170, factor: 8 });
    expect(packPriceFor(selling)).toBe(1360);
  });
});
