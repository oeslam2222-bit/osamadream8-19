import { describe, expect, it } from 'vitest';
import {
  describeStockUnits,
  formatStockUnits,
  lineCartonFactor,
  roundStockUnits,
  stockUnitsOfLine,
} from '../services/stockUnits';

describe('roundStockUnits', () => {
  it('rounds to three decimals', () => {
    expect(roundStockUnits(3.833333)).toBe(3.833);
  });

  it('returns 0 for non-finite values', () => {
    expect(roundStockUnits(NaN)).toBe(0);
    expect(roundStockUnits(Infinity)).toBe(0);
  });
});

describe('lineCartonFactor', () => {
  it('prefers the line carton quantity', () => {
    expect(lineCartonFactor({ cartonQuantity: 12, product: { factor: 6 } })).toBe(12);
  });

  it('falls back to the product factor', () => {
    expect(lineCartonFactor({ product: { factor: 6 } })).toBe(6);
  });

  it('defaults to 1', () => {
    expect(lineCartonFactor({})).toBe(1);
  });
});

describe('stockUnitsOfLine', () => {
  it('returns cartons when no pieces are sold', () => {
    expect(stockUnitsOfLine({ cartonCount: 4 })).toBe(4);
  });

  it('adds the piece fraction for a carton sale unit', () => {
    expect(
      stockUnitsOfLine({
        cartonCount: 3,
        pieceCount: 10,
        saleUnit: 'كرتونة',
        product: { cartonQuantity: 12 },
      }),
    ).toBe(3.833);
  });

  it('converts pieces using the carton factor', () => {
    expect(
      stockUnitsOfLine({
        cartonCount: 0,
        pieceCount: 5,
        saleUnit: 'قطعة',
        product: { cartonQuantity: 12 },
      }),
    ).toBe(0.417);
  });

  it('counts whole sets and converts loose pieces using factor', () => {
    expect(
      stockUnitsOfLine({
        cartonCount: 2,
        pieceCount: 0,
        saleUnit: 'طقم',
        product: { cartonQuantity: 6 },
      }),
    ).toBe(2);
    expect(
      stockUnitsOfLine({
        cartonCount: 1,
        pieceCount: 3,
        saleUnit: 'طقم',
        product: { cartonQuantity: 6 },
      }),
    ).toBe(1.5);
  });

  it('supports snake_case fields', () => {
    expect(
      stockUnitsOfLine({
        carton_count: 1,
        piece_count: 6,
        carton_quantity: 12,
      }),
    ).toBe(1.5);
  });
});

describe('formatStockUnits', () => {
  it('removes trailing zeros', () => {
    expect(formatStockUnits(4)).toBe('4');
    expect(formatStockUnits(3.833)).toBe('3.833');
    expect(formatStockUnits(0.1)).toBe('0.1');
  });
});

describe('describeStockUnits', () => {
  it('shows cartons plus pieces for a fractional balance', () => {
    expect(describeStockUnits(3.833, 12)).toBe('3 كرتونة + 10 قطعة');
  });

  it('shows only pieces when there are no full cartons', () => {
    expect(describeStockUnits(0.416666, 12)).toBe('5 قطعة');
  });

  it('shows only cartons when the balance is whole', () => {
    expect(describeStockUnits(4, 12)).toBe('4 كرتونة');
  });

  it('carries a full carton when pieces complete it', () => {
    expect(describeStockUnits(3.999999, 12)).toBe('4 كرتونة');
  });

  it('keeps the carton form when the factor is 1', () => {
    expect(describeStockUnits(3.833, 1)).toBe('3.833 كرتونة');
  });
});