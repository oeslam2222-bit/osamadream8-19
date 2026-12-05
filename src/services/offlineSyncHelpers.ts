/**
 * Pure helpers for offline outbox synchronization.
 *
 * Kept framework-free so both AppContext and automated unit tests can verify
 * concurrency deduplication, partial batch recovery, and user-facing messages.
 */

export interface BatchItemResult {
  success: boolean;
  error?: string;
}

/**
 * Deduplicate concurrent calls to an async task by returning the active
 * in-flight promise until it settles.
 */
export function runSingleFlight<T>(
  slot: { current: Promise<T> | null },
  task: () => Promise<T>
): Promise<T> {
  if (slot.current) return slot.current;
  const pending = task().finally(() => {
    if (slot.current === pending) {
      slot.current = null;
    }
  });
  slot.current = pending;
  return pending;
}

/**
 * Partition per-item mutation outcomes so partial batch successes are removed
 * from the outbox instead of being retried alongside failing siblings.
 */
export function partitionBatchOutcomes(
  ids: string[],
  results: BatchItemResult[],
  fallbackError = 'تعذر الإرسال إلى قاعدة البيانات'
): {
  done: string[];
  failedByReason: Map<string, string[]>;
} {
  const done: string[] = [];
  const failedByReason = new Map<string, string[]>();

  ids.forEach((id, index) => {
    const res = results[index];
    if (res?.success) {
      done.push(id);
      return;
    }
    const reason = (res?.error && res.error.trim()) || fallbackError;
    const bucket = failedByReason.get(reason);
    if (bucket) {
      bucket.push(id);
    } else {
      failedByReason.set(reason, [id]);
    }
  });

  return { done, failedByReason };
}

export function buildOrderCreatedToastMessage(invoiceNumber: string, isOnline: boolean): string {
  if (isOnline) {
    return `تم حفظ وإرسال أمر البيع #${invoiceNumber} بنجاح!`;
  }
  return `تم حفظ أمر البيع #${invoiceNumber} محلياً بدون إنترنت! سيُرفع تلقائياً عند عودة الشبكة.`;
}

export function buildVisitSavedMessage(isOnline: boolean): string {
  if (isOnline) {
    return 'تم حفظ الزيارة بنجاح وتأكيد تثبيتها في قاعدة البيانات ✅';
  }
  return 'تم حفظ الزيارة محلياً بدون إنترنت، وستُرفع تلقائياً عند عودة الشبكة ✅';
}
