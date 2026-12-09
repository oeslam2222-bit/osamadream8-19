import { supabase } from './supabaseService';
import { VARIANT_UNIT_ORDER, type BarcodeVariantOption, type VariantSaleUnit } from './variantSelection';

/**
 * كاش وحدات/ألوان/مقاسات الباركود المسجّلة (بدون الباركود نفسه).
 *
 * المصدر `get_active_barcode_variants()` — `SECURITY DEFINER` بترجع
 * product_code + unit + color + size فقط. الباركود سري ولا يوصل للمتصفح.
 * الكاش على مستوى التطبيق (نداء واحد لكل جلسة) وبيسمع له كل الكروت.
 */

let cache: BarcodeVariantOption[] | null = null;
let inflight: Promise<BarcodeVariantOption[]> | null = null;
const listeners = new Set<() => void>();

function cleanText(value: unknown): string | undefined {
  const text = String(value ?? '').trim();
  return text ? text : undefined;
}

function toOption(row: any): BarcodeVariantOption | null {
  const productCode = cleanText(row?.product_code);
  const unit = cleanText(row?.unit) as VariantSaleUnit | undefined;
  if (!productCode || !unit || !VARIANT_UNIT_ORDER.includes(unit)) return null;
  return { productCode, unit, color: cleanText(row?.color), size: cleanText(row?.size) };
}

/** آخر نسخة محمّلة، أو `null` لو لسه ما اتحمّلتش. */
export function getCachedBarcodeVariants(): BarcodeVariantOption[] | null {
  return cache;
}

/** الاشتراك في تحديث الكاش (يرجع دالة إلغاء الاشتراك). */
export function subscribeBarcodeVariants(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function notify(): void {
  listeners.forEach((listener) => {
    try {
      listener();
    } catch {
      // مستمع واحد فاشل ما يوقفش الباقي
    }
  });
}

async function fetchVariants(): Promise<BarcodeVariantOption[]> {
  const { data, error } = await supabase.rpc('get_active_barcode_variants');
  if (error) {
    // الدالة/الأعمدة لسه ما اتنفذوش على السيرفر — الشاشة بتشتغل بالوضع القديم.
    console.warn('get_active_barcode_variants:', error.message);
    return [];
  }
  const rows = Array.isArray(data) ? data : [];
  const options: BarcodeVariantOption[] = [];
  rows.forEach((row) => {
    const option = toOption(row);
    if (option) options.push(option);
  });
  return options;
}

/** تحميل مرة واحدة (أو إعادة تحميل بـ`force`). */
export function loadBarcodeVariants(force = false): Promise<BarcodeVariantOption[]> {
  if (!force && cache) return Promise.resolve(cache);
  if (!force && inflight) return inflight;
  inflight = fetchVariants()
    .then((list) => {
      cache = list;
      inflight = null;
      notify();
      return list;
    })
    .catch((err) => {
      inflight = null;
      console.warn('barcode variants load failed:', err instanceof Error ? err.message : String(err));
      return cache ?? [];
    });
  return inflight;
}
