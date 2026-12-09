import { describe, it, expect } from 'vitest';
import type { Invoice } from '../types';
import {
  computeReservations,
  formatCartonsPieces,
  lineCartons,
  reservationFor,
  reservationWindowStart,
  reservedInBranch,
} from '../services/stockReservation';

const same = (a: string, b: string) => a.replace(/^فرع\s+/, '') === b.replace(/^فرع\s+/, '');

const inv = (over: Partial<Invoice>, items: any[]): Invoice =>
  ({ id: Math.random().toString(36), status: 'قيد مراجعة المشرف', branchName: 'فرع المنيا', createdAt: '2026-12-09T10:00:00Z', items, ...over }) as Invoice;

const item = (over: any = {}) => ({ productId: 'p1', productCode: '1006517', cartonCount: 1, pieceCount: 0, cartonQuantity: 4, ...over });

describe('stock reservation', () => {
  const since = '2026-12-09T06:00:00Z';

  it('pieces count as a fraction of a carton', () => {
    expect(lineCartons({ cartonCount: 1, pieceCount: 2, cartonQuantity: 4 })).toBe(1.5);
    expect(lineCartons({ cartonCount: 0, pieceCount: 6, cartonQuantity: 4 })).toBe(1.5);
  });

  it('reserves orders from every rep after the last stock upload', () => {
    const r = computeReservations(
      [
        inv({ id: 'a', repId: 'rep1' } as any, [item()]),
        inv({ id: 'b', repId: 'rep2' } as any, [item({ cartonCount: 0, pieceCount: 2 })]),
        inv({ id: 'old', createdAt: '2026-12-08T15:00:00Z' }, [item({ cartonCount: 10 })]),
      ],
      since,
    );
    expect(reservedInBranch(reservationFor(r, { id: 'p1', code: '1006517' }), 'المنيا', same)).toBe(1.5);
  });

  it('ignores cancelled, rejected, draft and fully returned orders', () => {
    const r = computeReservations(
      ['ملغاة', 'مرفوضة / ملغاة', 'مسودة', 'مرتجع'].map((status) => inv({ status: status as any }, [item()])),
      since,
    );
    expect(reservationFor(r, { id: 'p1', code: '1006517' })).toBeUndefined();
  });

  it('keeps approved orders reserved until the next stock upload', () => {
    const r = computeReservations([inv({ status: 'معتمدة' }, [item({ cartonCount: 3 })])], since);
    expect(reservedInBranch(reservationFor(r, { id: 'p1', code: '' }), 'المنيا', same)).toBe(3);
  });

  it('counts the same invoice once even if it is both local and on the server', () => {
    const a = inv({ id: 'dup' }, [item({ cartonCount: 2 })]);
    const r = computeReservations([a, { ...a }], since);
    expect(reservedInBranch(reservationFor(r, { id: 'p1', code: '' }), 'المنيا', same)).toBe(2);
  });

  it('excludes the invoice being edited', () => {
    const r = computeReservations([inv({ id: 'edit' }, [item({ cartonCount: 5 })])], since, 'edit');
    expect(reservationFor(r, { id: 'p1', code: '' })).toBeUndefined();
  });

  it('reserves main-warehouse lines from October, not the branch', () => {
    const r = computeReservations([inv({}, [item({ cartonCount: 4, fulfillFromMainWarehouse: true })])], since);
    const p = reservationFor(r, { id: 'p1', code: '' })!;
    expect(p.main).toBe(4);
    expect(reservedInBranch(p, 'المنيا', same)).toBe(0);
  });

  it('falls back to matching by product code', () => {
    const r = computeReservations([inv({}, [item({ productId: 'old-id' })])], since);
    expect(reservedInBranch(reservationFor(r, { id: 'new-id', code: '1006517' }), 'المنيا', same)).toBe(1);
  });

  it('uses the stock upload time, or start of today when none is recorded', () => {
    expect(reservationWindowStart('2026-12-09T07:30:00Z')).toBe('2026-12-09T07:30:00.000Z');
    const now = new Date(2026, 11, 9, 15, 0, 0);
    expect(new Date(reservationWindowStart(null, now)).getHours()).toBe(0);
  });

  it('formats cartons with leftover pieces', () => {
    expect(formatCartonsPieces(57.5, 4)).toBe('57 ك + 2 ق');
    expect(formatCartonsPieces(48, 6)).toBe('48 ك');
    expect(formatCartonsPieces(0.5, 4)).toBe('2 ق');
    expect(formatCartonsPieces(-1.25, 4)).toBe('-1 ك + 1 ق');
  });
});
