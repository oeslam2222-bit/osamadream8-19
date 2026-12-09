import { describe, it, expect } from 'vitest';
import { saleUnitOf, packSizeOf, orderedSalesQuantity, salesPriceForUnit, lineTotalForUnit } from '../services/orderUnitPricing';

/* ══════════════════════════════════════════════════════════════════════
 * المحاسبة حسب الوحدة مع المنتج — طقم / قطعة / كرتونة / الوحدتين
 * ══════════════════════════════════════════════════════════════════════ */

describe('saleUnitOf', () => {
  it('الوحدة مع المنتج؛ افتراضي آمن', () => {
    expect(saleUnitOf({ saleUnit: 'طقم' })).toBe('طقم');
    expect(saleUnitOf({ saleUnit: 'قطعة' })).toBe('قطعة');
    expect(saleUnitOf({ saleUnit: 'كرتونة' })).toBe('كرتونة');
    expect(saleUnitOf({})).toBe('كرتونة');
    expect(saleUnitOf({ saleUnit: null, product: { saleUnit: 'طقم' } })).toBe('طقم');
  });
});

describe('طقم — سعر الطقم، العدد، الإجمالي', () => {
  it('طقم شدة 1: عدد × سعر الطقم. المرجع 1000067/طقم/1/1300/1300', () => {
    const item = { saleUnit: 'طقم', pieceCount: 1, appliedPrice: 1300, pricePerPiece: 1300, cartonQuantity: 1 };
    expect(orderedSalesQuantity(item)).toBe(1);
    expect(salesPriceForUnit(item)).toBe(1300);
    expect(lineTotalForUnit(item)).toBe(1300);
  });

  it('طقم شدة 1 × 2', () => {
    const item = { saleUnit: 'طقم', pieceCount: 2, appliedPrice: 1300, cartonQuantity: 1 };
    expect(orderedSalesQuantity(item)).toBe(2);
    expect(lineTotalForUnit(item)).toBe(2600);
  });

  it('طقم بشدة 6: العدد = عدد الأطقم مش مضروب في الشدة، وسعر الطقم = الشدة × القطعة', () => {
    const item = { saleUnit: 'طقم', cartonCount: 2, pieceCount: 0, cartonQuantity: 6, totalUnits: 12, pricePerPiece: 90, appliedPrice: 540 };
    expect(orderedSalesQuantity(item)).toBe(2);
    expect(salesPriceForUnit(item)).toBe(540);
    expect(lineTotalForUnit(item)).toBe(1080);
  });

  it('طقم بشدة 6 متسجّل بالخطأ بسعر القطعة (قديم) بيتصحّح تلقائي للشدة × القطعة', () => {
    const item = { saleUnit: 'طقم', cartonCount: 2, pieceCount: 0, cartonQuantity: 6, pricePerPiece: 90, appliedPrice: 90 };
    expect(salesPriceForUnit(item)).toBe(540);
    expect(lineTotalForUnit(item)).toBe(1080);
  });

  it('صنف كرتونة + طقم (1005946) لما يتباع بالوحدة الصغرى "طقم": سعره 975 بدون ضرب في الشدة', () => {
    const item = { saleUnit: 'طقم', smallUnit: 'طقم', cartonCount: 3, pieceCount: 0, cartonQuantity: 6, pricePerPiece: 975, appliedPrice: 975 };
    expect(orderedSalesQuantity(item)).toBe(3);
    expect(salesPriceForUnit(item)).toBe(975);
    expect(lineTotalForUnit(item)).toBe(2925);
  });
});

describe('قطعة — سعر القطعة، العدد، الإجمالي', () => {
  it('قطعة: عدد × سعر القطعة', () => {
    const item = { saleUnit: 'قطعة', pieceCount: 5, pricePerPiece: 100, appliedPrice: 100, cartonQuantity: 6 };
    expect(orderedSalesQuantity(item)).toBe(5);
    expect(salesPriceForUnit(item)).toBe(100);
    expect(lineTotalForUnit(item)).toBe(500);
  });

  it('العدد بدون ضرب في الشدة', () => {
    const item = { saleUnit: 'قطعة', pieceCount: 3, cartonQuantity: 6, pricePerPiece: 50 };
    expect(orderedSalesQuantity(item)).toBe(3);
  });
});

describe('كرتونة — شدة × سعر القطعة أو سعر الكرتونة الفعلي', () => {
  it('كرتونة شدة 6 × سعر القطعة → سعر الكرتونة', () => {
    const item = { saleUnit: 'كرتونة', cartonCount: 2, cartonQuantity: 6, pricePerPiece: 100 };
    expect(packSizeOf(item)).toBe(6);
    expect(orderedSalesQuantity(item)).toBe(2);
    expect(salesPriceForUnit(item)).toBe(600);
    expect(lineTotalForUnit(item)).toBe(1200);
  });

  it('كرتونة + سعر كرتونة فعلي → يُستخدم سعر الكرتونة الفعلي', () => {
    const item = { saleUnit: 'كرتونة', cartonCount: 2, cartonQuantity: 6, pricePerPiece: 100, pricePerCarton: 550 };
    expect(salesPriceForUnit(item)).toBe(550);
    expect(lineTotalForUnit(item)).toBe(1100);
  });

  it('الشدة مثال 6', () => {
    expect(packSizeOf({ saleUnit: 'كرتونة', cartonQuantity: 6 })).toBe(6);
    expect(packSizeOf({ saleUnit: 'كرتونة', factor: 6 })).toBe(6);
  });
});

describe('مفيش تحويل خفي', () => {
  it('لا ضرب في الشدة في العدد لطقم/قطعة', () => {
    expect(orderedSalesQuantity({ saleUnit: 'قطعة', pieceCount: 1, cartonQuantity: 6 })).toBe(1);
    expect(orderedSalesQuantity({ saleUnit: 'طقم', pieceCount: 1, cartonQuantity: 4 })).toBe(0);
    expect(orderedSalesQuantity({ saleUnit: 'طقم', cartonCount: 1, pieceCount: 1, cartonQuantity: 4 })).toBe(1);
  });

  it('طقم من غير سعر حزمة متسجّل: بيتحسب من سعر القطعة × الشدة', () => {
    expect(salesPriceForUnit({ saleUnit: 'طقم', cartonCount: 1, cartonQuantity: 6, pricePerPiece: 90 })).toBe(540);
  });
});
