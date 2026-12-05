import { describe, it, expect, vi } from 'vitest';
import {
  runSingleFlight,
  partitionBatchOutcomes,
  buildOrderCreatedToastMessage,
  buildVisitSavedMessage,
} from './offlineSyncHelpers';

describe('offlineSyncHelpers', () => {
  describe('runSingleFlight', () => {
    it('deduplicates concurrent invocations sharing the same slot', async () => {
      const slot: { current: Promise<number> | null } = { current: null };
      let calls = 0;

      const task = async () => {
        calls += 1;
        await new Promise((r) => setTimeout(r, 15));
        return 42;
      };

      const [a, b, c] = await Promise.all([
        runSingleFlight(slot, task),
        runSingleFlight(slot, task),
        runSingleFlight(slot, task),
      ]);

      expect(calls).toBe(1);
      expect(a).toBe(42);
      expect(b).toBe(42);
      expect(c).toBe(42);
      expect(slot.current).toBeNull();
    });

    it('clears the slot after rejection so subsequent retries execute', async () => {
      const slot: { current: Promise<string> | null } = { current: null };
      const spy = vi
        .fn<() => Promise<string>>()
        .mockRejectedValueOnce(new Error('network glitch'))
        .mockResolvedValueOnce('ok');

      await expect(runSingleFlight(slot, spy)).rejects.toThrow('network glitch');
      expect(slot.current).toBeNull();

      await expect(runSingleFlight(slot, spy)).resolves.toBe('ok');
      expect(spy).toHaveBeenCalledTimes(2);
    });
  });

  describe('partitionBatchOutcomes', () => {
    it('separates succeeded ids from failed ids and groups reasons', () => {
      const ids = ['m1', 'm2', 'm3', 'm4'];
      const results = [
        { success: true },
        { success: false, error: 'RLS violation' },
        { success: true },
        { success: false, error: 'Timeout' },
      ];

      const { done, failedByReason } = partitionBatchOutcomes(ids, results, 'fallback');

      expect(done).toEqual(['m1', 'm3']);
      expect(failedByReason.get('RLS violation')).toEqual(['m2']);
      expect(failedByReason.get('Timeout')).toEqual(['m4']);
    });

    it('groups multiple failures sharing the same reason and uses fallback when message is missing', () => {
      const ids = ['a', 'b', 'c'];
      const results = [
        { success: false },
        { success: false, error: '   ' },
        { success: false, error: 'Network error' },
      ];

      const { done, failedByReason } = partitionBatchOutcomes(ids, results, 'خطأ غير متوقع');

      expect(done).toEqual([]);
      expect(failedByReason.get('خطأ غير متوقع')).toEqual(['a', 'b']);
      expect(failedByReason.get('Network error')).toEqual(['c']);
    });
  });

  describe('buildOrderCreatedToastMessage', () => {
    it('reports online registration when navigator/app is online', () => {
      const msg = buildOrderCreatedToastMessage('SO-1001', true);
      expect(msg).toContain('SO-1001');
      expect(msg).toContain('بنجاح');
      expect(msg).not.toContain('محلياً');
    });

    it('reports offline local queue message when offline', () => {
      const msg = buildOrderCreatedToastMessage('LOCAL-55', false);
      expect(msg).toContain('LOCAL-55');
      expect(msg).toContain('محلياً بدون إنترنت');
      expect(msg).toContain('سيُرفع تلقائياً');
    });
  });

  describe('buildVisitSavedMessage', () => {
    it('reports immediate server sync when online', () => {
      const msg = buildVisitSavedMessage(true);
      expect(msg).not.toContain('بدون إنترنت');
      expect(msg).toContain('تم حفظ الزيارة بنجاح');
    });

    it('reports local storage and auto-sync notice when offline', () => {
      const msg = buildVisitSavedMessage(false);
      expect(msg).toContain('محلياً بدون إنترنت');
      expect(msg).toContain('عودة الشبكة');
    });
  });
});
