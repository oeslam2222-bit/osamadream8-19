import { useEffect, useState } from 'react';
import {
  getCachedBarcodeVariants,
  loadBarcodeVariants,
  subscribeBarcodeVariants,
} from '../services/barcodeVariants';
import type { BarcodeVariantOption } from '../services/variantSelection';

/**
 * وحدات/ألوان/مقاسات الباركود المتاحة (بدون الباركود).
 * الكاش مشترك على مستوى التطبيق — نداء واحد لكل جلسة.
 */
export function useBarcodeVariants(): BarcodeVariantOption[] {
  const [list, setList] = useState<BarcodeVariantOption[]>(() => getCachedBarcodeVariants() ?? []);

  useEffect(() => {
    let alive = true;
    const sync = () => {
      const cached = getCachedBarcodeVariants();
      if (alive && cached) setList(cached);
    };
    const unsubscribe = subscribeBarcodeVariants(sync);
    void loadBarcodeVariants().then(sync).catch(() => {});
    return () => {
      alive = false;
      unsubscribe();
    };
  }, []);

  return list;
}
