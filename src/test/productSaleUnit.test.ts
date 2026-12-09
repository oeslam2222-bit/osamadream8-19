import { describe, expect, it } from 'vitest';
import {
  isBundledSaleUnit,
  normalizeSaleUnit,
  resolveDisplayPrice,
  resolveProductPricing,
  packPriceFor,
  resolveSaleUnitOrDefault,
  resolveSellingUnit,
  resolveSmallUnit,
  saleUnitLabel,
  sellingFactor,
} from '../services/productPricing';

describe('وحدة البيع (طقم / قطعة / كرتونة)', () => {
  describe('normalizeSaleUnit', () => {
    it('يتعرّف على القيم الثلاثة بأي صيغة شائعة', () => {
      expect(normalizeSaleUnit('طقم')).toBe('set');
      expect(normalizeSaleUnit('طقمه')).toBe('set');
      expect(normalizeSaleUnit('SET')).toBe('set');
      expect(normalizeSaleUnit('قطعة')).toBe('piece');
      expect(normalizeSaleUnit('قطعه')).toBe('piece');
      expect(normalizeSaleUnit('pcs')).toBe('piece');
      expect(normalizeSaleUnit('كرتونة')).toBe('carton');
      expect(normalizeSaleUnit('كرتون')).toBe('carton');
      expect(normalizeSaleUnit('Carton')).toBe('carton');
    });

    it('يرجع null للفاضي والقيم الغريبة و placeholder', () => {
      expect(normalizeSaleUnit(null)).toBeNull();
      expect(normalizeSaleUnit(undefined)).toBeNull();
      expect(normalizeSaleUnit('')).toBeNull();
      expect(normalizeSaleUnit('   ')).toBeNull();
      expect(normalizeSaleUnit('((blank))')).toBeNull();
      expect(normalizeSaleUnit('صندوق')).toBeNull();
    });
  });

  describe('resolveSaleUnitOrDefault — الافتراضي كرتونة', () => {
    it('لو الخلية فاضية يبقى كرتونة تلقائيًا (طلب المستخدم)', () => {
      expect(resolveSaleUnitOrDefault(null)).toBe('كرتونة');
      expect(resolveSaleUnitOrDefault(undefined)).toBe('كرتونة');
      expect(resolveSaleUnitOrDefault('')).toBe('كرتونة');
      expect(resolveSaleUnitOrDefault('((blank))')).toBe('كرتونة');
      expect(resolveSaleUnitOrDefault('قيمة غريبة')).toBe('كرتونة');
    });

    it('يحترم القيمة الصحيحة لو موجودة', () => {
      expect(resolveSaleUnitOrDefault('طقم')).toBe('طقم');
      expect(resolveSaleUnitOrDefault('قطعة')).toBe('قطعة');
      expect(resolveSaleUnitOrDefault('كرتونة')).toBe('كرتونة');
    });
  });

  describe('saleUnitLabel', () => {
    it('يحوّل النوع للاسم العربي', () => {
      expect(saleUnitLabel('set')).toBe('طقم');
      expect(saleUnitLabel('piece')).toBe('قطعة');
      expect(saleUnitLabel('carton')).toBe('كرتونة');
    });
  });

  describe('isBundledSaleUnit', () => {
    it('الكرتونة والطقم بيتضربوا في الشدة، والقطعة لأ', () => {
      expect(isBundledSaleUnit('piece')).toBe(false);
      expect(isBundledSaleUnit('carton')).toBe(true);
      expect(isBundledSaleUnit('set')).toBe(true);
      expect(isBundledSaleUnit(null)).toBe(false);
    });
  });

  describe('resolveSellingUnit — سعر ومعامل الوحدة اللي بتتباع', () => {
    it('طقم: زي الكرتونة — سعر الطقم = سعر القطعة × الشدة', () => {
      const r = resolveSellingUnit({ saleUnit: 'طقم', piecePrice: 90, factor: 6 });
      expect(r.unitPrice).toBe(540);
      expect(r.quantityFactor).toBe(6);
      expect(r.unitLabel).toBe('طقم');
    });

    it('صنف 1000419: طقم بقطعة 170 وشدة 8 = 1360', () => {
      const r = resolveSellingUnit({ saleUnit: 'طقم', piecePrice: 170, factor: 8 });
      expect(r.unitPrice).toBe(1360);
      expect(r.quantityFactor).toBe(8);
    });

    it('صنف كرتونة + طقم (1005946): اختيار "طقم" كوحدة صغرى يعطي سعر الطقم 975 بدون ضرب في الشدة ومعامل 1', () => {
      const r = resolveSellingUnit({ saleUnit: 'طقم', smallUnit: 'طقم', piecePrice: 975, factor: 6 });
      expect(r.unitPrice).toBe(975);
      expect(r.quantityFactor).toBe(1);
      expect(r.unitLabel).toBe('طقم');
    });

    it('قطعة: سعر القطعة، والكمية بالقطع (الكرتونة المغلّفة = الشدة قطع)', () => {
      const r = resolveSellingUnit({ saleUnit: 'قطعة', piecePrice: 100, factor: 6 });
      expect(r.unitPrice).toBe(100);
      expect(r.quantityFactor).toBe(6);
    });

    it('كرتونة: سعر الكرتونة = الشدة × سعر القطعة/الطقم', () => {
      const r = resolveSellingUnit({ saleUnit: 'كرتونة', piecePrice: 100, factor: 6 });
      expect(r.unitPrice).toBe(600);
      expect(r.quantityFactor).toBe(6);
    });

    it('sellingFactor: الشدة لكل الوحدات إلا طقم كوحدة صغرى = 1', () => {
      expect(sellingFactor('طقم', 6)).toBe(6);
      expect(sellingFactor('طقم', 6, 'طقم')).toBe(1);
      expect(sellingFactor('قطعة', 6)).toBe(6);
      expect(sellingFactor('كرتونة', 6)).toBe(6);
      expect(resolveSmallUnit('طقم', 'كرتونة')).toBe('طقم');
      expect(resolveSmallUnit('قطعة', 'طقم')).toBe('قطعة');
    });
  });

  describe('packPriceFor — سعر الحزمة اللي بتتضرب في عدد الحزم', () => {
    it('قطعة (شدة 6): الحزمة = 6 × 100 = 600 — مش 100', () => {
      const s = resolveSellingUnit({ saleUnit: 'قطعة', piecePrice: 100, factor: 6 });
      expect(packPriceFor(s)).toBe(600);
      const packs = 1;
      const loose = 0;
      expect(packs * packPriceFor(s) + loose * s.unitPrice).toBe(600);
      expect(packs * s.quantityFactor + loose).toBe(6);
    });

    it('قطعة بشدة 1: الحزمة = سعر القطعة نفسه', () => {
      const s = resolveSellingUnit({ saleUnit: 'قطعة', piecePrice: 100, factor: 1 });
      expect(packPriceFor(s)).toBe(100);
    });

    it('طقم: الحزمة = سعر الطقم = الشدة × سعر القطعة', () => {
      const s = resolveSellingUnit({ saleUnit: 'طقم', piecePrice: 90, factor: 6 });
      expect(packPriceFor(s)).toBe(540);
      expect(1 * packPriceFor(s) + 2 * (s.unitPrice / s.quantityFactor)).toBe(720);
    });

    it('طقم بشدة 1: السعر زي ما هو (مفيش تغيير)', () => {
      const s = resolveSellingUnit({ saleUnit: 'طقم', piecePrice: 1300, factor: 1 });
      expect(packPriceFor(s)).toBe(1300);
    });

    it('كرتونة: الحزمة = سعر الكرتونة = الشدة × سعر القطعة', () => {
      const s = resolveSellingUnit({ saleUnit: 'كرتونة', piecePrice: 100, factor: 6 });
      expect(packPriceFor(s)).toBe(600);
      expect(2 * packPriceFor(s)).toBe(1200);
    });
  });

  describe('المعادلة: سعر القطعة × الشدة = سعر الوحدة', () => {
    it('كرتونة: سعر القطعة 100 × شدة 12 = 1200', () => {
      const r = resolveDisplayPrice({ piecePrice: 100, factor: 12, saleUnit: 'كرتونة' });
      expect(r.piecePrice).toBe(100);
      expect(r.cartonPrice).toBe(1200);
      expect(r.displayPrice).toBe(1200);
      expect(r.unitLabel).toBe('كرتونة');
    });

    it('طقم: سعر القطعة 90 × شدة 6 = 540', () => {
      const r = resolveDisplayPrice({ piecePrice: 90, factor: 6, saleUnit: 'طقم' });
      expect(r.piecePrice).toBe(90);
      expect(r.displayPrice).toBe(540);
      expect(r.cartonPrice).toBe(540);
      expect(r.unitLabel).toBe('طقم');
      expect(r.unit).toBe('set');
    });

    it('قطعة: السعر يفضل سعر القطعة من غير ضرب في الشدة', () => {
      const r = resolveDisplayPrice({ piecePrice: 100, factor: 12, saleUnit: 'قطعة' });
      expect(r.displayPrice).toBe(100);
      expect(r.unitLabel).toBe('قطعة');
      expect(r.unit).toBe('piece');
    });

    it('من غير تحديد وحدة → السلوك القديم نفسه (شدة 1 قطعة، غير كده كرتونة)', () => {
      expect(resolveDisplayPrice({ piecePrice: 100, factor: 1 }).unitLabel).toBe('قطعة');
      expect(resolveDisplayPrice({ piecePrice: 100, factor: 12 }).unitLabel).toBe('كرتونة');
    });

    it('وحدة "طقم" بتغلب الاشتقاء من الشدة (مش هتظهر كرتونة)', () => {
      const pricing = resolveProductPricing({ piecePrice: 100, factor: 6 });
      expect(pricing.unit).toBe('carton');
      expect(resolveDisplayPrice({ piecePrice: 100, factor: 6, saleUnit: 'طقم' }).unit).toBe('set');
    });

    it('قيمة وحدة ناقصة أو غريبة ما تكسرش التسعير', () => {
      const r = resolveDisplayPrice({ piecePrice: 100, factor: 12, saleUnit: undefined });
      expect(r.displayPrice).toBe(1200);
      expect(r.unitLabel).toBe('كرتونة');
    });
  });
});
