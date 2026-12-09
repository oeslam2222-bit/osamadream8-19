import { describe, expect, it } from 'vitest';
import {
  availableUnits,
  cartLineKey,
  defaultVariantSelection,
  isSelectionComplete,
  reconcileVariantSelection,
  variantColors,
  variantSizes,
  variantsForCode,
  type BarcodeVariantOption,
} from '../services/variantSelection';

const v = (unit: 'طقم' | 'قطعة' | 'كرتونة', color?: string, size?: string, code = '1005741'): BarcodeVariantOption => ({
  productCode: code,
  unit,
  color,
  size,
});

describe('variantsForCode', () => {
  it('matches the code with and without hash/space', () => {
    const list = [v('كرتونة', undefined, undefined, '# 1005741'), v('قطعة', undefined, undefined, '999')];
    expect(variantsForCode(list, '1005741')).toHaveLength(1);
    expect(variantsForCode(list, '  #1005741 ')).toHaveLength(1);
  });

  it('returns nothing for an unknown code', () => {
    expect(variantsForCode([v('كرتونة')], 'XYZ')).toEqual([]);
  });
});

describe('availableUnits', () => {
  it('shows both units when both are registered', () => {
    const list = [v('كرتونة'), v('قطعة')];
    expect(availableUnits(list)).toEqual(['كرتونة', 'قطعة']);
  });

  it('shows only the registered unit', () => {
    expect(availableUnits([v('طقم')])).toEqual(['طقم']);
  });

  it('filters units by the selected color', () => {
    const list = [v('كرتونة', 'أحمر'), v('قطعة', 'أزرق')];
    expect(availableUnits(list, 'أحمر')).toEqual(['كرتونة']);
    expect(availableUnits(list, 'أزرق')).toEqual(['قطعة']);
  });

  it('treats a row without color/size as matching any selection', () => {
    const list = [v('كرتونة'), v('قطعة', 'أحمر')];
    expect(availableUnits(list, 'أحمر')).toEqual(['كرتونة', 'قطعة']);
  });
});

describe('variantColors / variantSizes', () => {
  it('lists unique colors', () => {
    expect(variantColors([v('كرتونة', 'أحمر'), v('قطعة', 'أحمر'), v('قطعة', 'أزرق')])).toEqual(['أحمر', 'أزرق']);
  });

  it('lists sizes for the selected color only', () => {
    const list = [v('كرتونة', 'أحمر', 'كبير'), v('كرتونة', 'أحمر', 'صغير'), v('كرتونة', 'أزرق', 'وسط')];
    expect(variantSizes(list, 'أحمر')).toEqual(['كبير', 'صغير']);
  });
});

describe('defaultVariantSelection / reconcileVariantSelection', () => {
  it('auto-selects the only unit, color and size', () => {
    const sel = defaultVariantSelection([v('طقم', 'أحمر', 'وسط')]);
    expect(sel).toEqual({ saleUnit: 'طقم', color: 'أحمر', size: 'وسط' });
  });

  it('does not pick a color when more than one exists', () => {
    const sel = defaultVariantSelection([v('كرتونة', 'أحمر'), v('كرتونة', 'أزرق')]);
    expect(sel.saleUnit).toBe('كرتونة');
    expect(sel.color).toBeUndefined();
  });

  it('prefers the product unit when it is registered', () => {
    const sel = defaultVariantSelection([v('كرتونة'), v('طقم')], 'طقم');
    expect(sel.saleUnit).toBe('طقم');
  });

  it('keeps a valid selection and replaces an invalid one', () => {
    const list = [v('كرتونة', 'أحمر'), v('قطعة', 'أزرق')];
    expect(reconcileVariantSelection(list, { saleUnit: 'قطعة', color: 'أزرق' })).toEqual({
      saleUnit: 'قطعة',
      color: 'أزرق',
      size: undefined,
    });
    expect(reconcileVariantSelection(list, { saleUnit: 'طقم', color: 'أخضر' }).color).toBeUndefined();
  });
});

describe('isSelectionComplete', () => {
  const list = [v('كرتونة', 'أحمر'), v('قطعة', 'أزرق')];

  it('blocks when a color is required but not chosen', () => {
    expect(isSelectionComplete(list, { saleUnit: 'كرتونة' })).toBe(false);
  });

  it('allows a complete choice', () => {
    expect(isSelectionComplete(list, { saleUnit: 'قطعة', color: 'أزرق' })).toBe(true);
  });

  it('returns true when the product has no registered variants', () => {
    expect(isSelectionComplete([], {})).toBe(true);
  });
});

describe('cartLineKey', () => {
  const base = { id: 'prod-1005741', saleUnit: 'كرتونة' as const, color: 'أحمر' as string | null };

  it('keeps the base id when the selection equals the product defaults', () => {
    expect(cartLineKey(base, { saleUnit: 'كرتونة', color: 'أحمر' })).toBe('prod-1005741');
  });

  it('gives each color its own line', () => {
    expect(cartLineKey(base, { saleUnit: 'كرتونة', color: 'أزرق' })).not.toBe('prod-1005741');
  });

  it('gives each unit its own line', () => {
    const a = cartLineKey(base, { saleUnit: 'كرتونة', color: 'أحمر' });
    const b = cartLineKey(base, { saleUnit: 'قطعة', color: 'أحمر' });
    expect(a).not.toBe(b);
  });

  it('gives each size its own line', () => {
    const a = cartLineKey(base, { saleUnit: 'قطعة', color: 'أحمر', size: 'كبير' });
    const b = cartLineKey(base, { saleUnit: 'قطعة', color: 'أحمر', size: 'صغير' });
    expect(a).not.toBe(b);
  });
});
