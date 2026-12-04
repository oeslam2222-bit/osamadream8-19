import { describe, expect, it } from 'vitest';
import { findProductByIdentity, makeStableProductId, productDedupeKey } from '../services/productIdentity';
import { describeCartQty, sanitizeProducts } from '../context/appContextHelpers';
import type { Product } from '../types';

/**
 * حماية إصلاح التكرار:
 * الجدول كان بيكبر بعد كل رفع (12,633 صف لشيت 6,650) لأن الـid كان مبني على
 * صيغة الكود الموحد اللي بتتغير بين الرفعات (`#1000063` ← `1000063`) فكل رفع
 * كان بيعمل جولة جديدة من الصفوف والقديمة ما بتتمسحش.
 */
const p = (over: Partial<Product>): Product =>
  ({
    id: '',
    name: 'صنف',
    code: '1000063',
    price: 0,
    stock: 0,
    category: 'عام',
    imageUrl: '',
    ...over,
  }) as Product;

describe('productDedupeKey — مفتاح هوية الصنف', () => {
  it('بيدمج نفس الصنف مهما اختلفت صيغة الكود الموحد', () => {
    const oldGen = p({ id: 'prod-old', unifiedCode: '#1000063' });
    const newGen = p({ id: 'prod-new', unifiedCode: '1000063' });
    expect(productDedupeKey(oldGen)).toBe(productDedupeKey(newGen));
  });

  it('بيفرّق المتغيرات بنفس الكود (لون/مقاس) والقطاع', () => {
    const base = p({ color: 'أحمر', size: 'M' });
    expect(productDedupeKey(base)).not.toBe(productDedupeKey(p({ color: 'أزرق', size: 'M' })));
    expect(productDedupeKey(base)).not.toBe(productDedupeKey(p({ color: 'أحمر', size: 'L' })));
    expect(productDedupeKey(base)).not.toBe(
      productDedupeKey(p({ color: 'أحمر', size: 'M', sector: 'electrical' as any }))
    );
  });

  it('الأرقام العربية والرموز مش بتغيّر المفتاح', () => {
    expect(productDedupeKey(p({ code: '١٠٠٠٠٦٣' }))).toBe(productDedupeKey(p({ code: '1000063' })));
    expect(productDedupeKey(p({ code: '#1000063 ' }))).toBe(productDedupeKey(p({ code: '1000063' })));
  });
});

describe('makeStableProductId — id ثابت', () => {
  it('نفس الصنف يرجع نفس الـid مهما اختلفت صيغة الكود الموحد', () => {
    const a = makeStableProductId(p({ unifiedCode: '#1000063' }));
    const b = makeStableProductId(p({ unifiedCode: '1000063' }));
    expect(a).toBe(b);
  });

  it('المتغيرات المختلفة تاخد id مختلف', () => {
    const red = makeStableProductId(p({ color: 'أحمر' }));
    const blue = makeStableProductId(p({ color: 'أزرق' }));
    expect(red).not.toBe(blue);
  });

  it('مفيش تأثير لرقم صف الشيت — id ما بيتبدلش مع أي إزاحة', () => {
    const first = makeStableProductId(p({ name: 'كرسي' }), 3);
    const shifted = makeStableProductId(p({ name: 'كرسي' }), 97);
    expect(first).toBe(shifted);
  });
});

describe('sanitizeProducts — دمج الأجيال المكررة', () => {
  it('صفين لنفس الصنف من جولتين رفع يبقوا صف واحد (الأحدث بيغلب)', () => {
    const out = sanitizeProducts([
      p({ id: 'prod-1000063', unifiedCode: '#1000063', price: 100, name: 'بولة ايس كريم' }),
      p({ id: 'prod-1000063-2', unifiedCode: '1000063', price: 120, name: 'بولة ايس كريم' }),
    ]);
    expect(out).toHaveLength(1);
    expect(out[0].price).toBe(120);
  });

  it('المتغيرات المختلفة بتفضل أصناف مستقلة (مفيش دمج ضار)', () => {
    const out = sanitizeProducts([
      p({ id: 'a', color: 'أحمر', size: 'M' }),
      p({ id: 'b', color: 'أزرق', size: 'M' }),
      p({ id: 'c', color: 'أحمر', size: 'L' }),
    ]);
    expect(out).toHaveLength(3);
  });

  it('مفيش تكرار ids بعد الدمج', () => {
    const out = sanitizeProducts([
      p({ id: 'x1', name: 'منتج واحد' }),
      p({ id: 'x2', name: 'منتج واحد' }),
      p({ id: 'y', name: 'منتج آخر', code: '2000001' }),
    ]);
    const ids = out.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(out).toHaveLength(2);
  });

  it('الصنف بلا id ياخد id ثابت من محتواه (مش من رقم الصف)', () => {
    const out = sanitizeProducts([p({ id: '', code: '3000001', name: 'صنف بلا id' })]);
    expect(out[0].id).toBeTruthy();
    const again = sanitizeProducts([p({ id: '', code: '3000001', name: 'صنف بلا id' })]);
    expect(again[0].id).toBe(out[0].id);
  });
});

/**
 * حماية Bug A: بعد رفع شيت جديد id الصنف ممكن يتغيّر (صيغة اللون/المقاس تتغيّر)
 * والسلة/الفاتورة بتمسكوا الـid القديم → createOrder كان بيرمي
 * «أحد الأصناف لم يعد موجوداً في النظام» والصنف موجود أصلًا.
 */
describe('findProductByIdentity — مطابقة الصنف بالهوية مش بالـid', () => {
  it('بيرجع الصنف بالـid لو الـid موجود في الكتالوج', () => {
    const target = p({ id: 'prod-old', code: '1000063' });
    const list = [p({ id: 'prod-old', code: '1000063' })];
    expect(findProductByIdentity(list, target)?.id).toBe('prod-old');
  });

  it('بعد تغيّر صيغة اللون (id جديد) بيلقى الصنف القديم بالكود', () => {
    const stale = p({ id: 'prod-1000063__احمر_M', code: '1000063', color: 'أحمر' });
    const current = p({ id: 'prod-1000063__أحمر_M', code: '1000063', color: 'أحمر' });
    expect(findProductByIdentity([current], stale)?.id).toBe('prod-1000063__أحمر_M');
  });

  it('الكود بيتطابق مهما اختلفت الصيغة (عربية/#/مسافات/‎.0)', () => {
    const stale = p({ id: 'x', code: '١٠٠٠٠٦٣' });
    const current = p({ id: 'y', code: '#1000063 ' });
    expect(findProductByIdentity([current], stale)?.id).toBe('y');
  });

  it('بيلقى الصنف بالكود الموحد لما الكود الأساسي فاضي', () => {
    const stale = p({ id: 'x', code: '', unifiedCode: '#1000063' });
    const current = p({ id: 'y', code: '1000063', unifiedCode: '1000063' });
    expect(findProductByIdentity([current], stale)?.id).toBe('y');
  });

  it('بيلقى الصنف بالاسم + اللون + المقاس لما الكود فاضي في البيانات القديمة', () => {
    const stale = p({ id: 'x', code: '', name: 'كرسي مكتب', color: 'أسود', size: 'قياسي' });
    const current = p({ id: 'y', code: 'NEW-1', name: 'كرسي مكتب', color: 'أسود', size: 'قياسي' });
    expect(findProductByIdentity([current], stale)?.id).toBe('y');
  });

  it('بيرجع undefined لو الصنف فعلاً اتشال من الكتالوج', () => {
    const stale = p({ id: 'gone', code: '9999999' });
    const list = [p({ id: 'other', code: '1000063' })];
    expect(findProductByIdentity(list, stale)).toBeUndefined();
    expect(findProductByIdentity(list, null)).toBeUndefined();
  });

  it('صنيفين بنفس الاسم بأكواد مختلفة ما بيتدمجوش (مفيش دمج ضار)', () => {
    const stale = p({ id: 'x', code: '111', name: 'كرسي مكتب' });
    const twin = p({ id: 'y', code: '222', name: 'كرسي مكتب' });
    expect(findProductByIdentity([twin], stale)).toBeUndefined();
  });
});

describe('describeCartQty — وصف الكمية باسم وحدة البيع', () => {
  it('بيكتب اسم الوحدة بدل النص الثابت كرتونة', () => {
    expect(describeCartQty(2, 3, 'طقم')).toBe('2 طقم و 3 قطعة');
    expect(describeCartQty(2, 0, 'كرتونة')).toBe('2 كرتونة');
    expect(describeCartQty(0, 5, 'طقم')).toBe('5 قطعة');
  });

  it('الوحدة الفاضية أو الغير معروفة بترجع كرتونة (الافتراضي)', () => {
    expect(describeCartQty(1, 0, null)).toBe('1 كرتونة');
    expect(describeCartQty(1, 0, undefined)).toBe('1 كرتونة');
    expect(describeCartQty(1, 0, '')).toBe('1 كرتونة');
  });

  it('الأعداد السالبة بتعتبر صفر', () => {
    expect(describeCartQty(-2, -3, 'طقم')).toBe('0 قطعة');
  });

  it('الوحدة "قطعة": الحزمة كرتونة مش قطعة (ما تولّدش "1 قطعة و 8 قطعة")', () => {
    // صنف unit=قطعة، شدة=12 → كرتونة واحدة + 8 قطع مفردة.
    expect(describeCartQty(1, 8, 'قطعة')).toBe('1 كرتونة و 8 قطعة');
    expect(describeCartQty(2, 0, 'قطعة')).toBe('2 كرتونة');
    // من غير حزم: مجرد قطع مفردة.
    expect(describeCartQty(0, 5, 'قطعة')).toBe('5 قطعة');
  });
});
