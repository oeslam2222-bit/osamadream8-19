import { supabase } from './supabaseService';

/**
 * الأساس المعتمد بالباركود: الموظف يحط/يمسح الباركود فتظهرله بيانات الصنف
 * الصحيحة (كود + مسمى + وحدة + مقاس + صورة) من جدول الباركود المعتمد
 * على السيرفر — نفس المصدر اللي بيتبعت منه أمر البيع لـ Dynamics،
 * فمافيش اختلاف بين التطبيق والنظام.
 */
export interface BarcodeLookupResult {
  productCode: string;
  productName: string;
  unit: string;
  size: string | null;
  imageUrl: string | null;
}

export async function lookupItemByBarcode(
  barcode: string,
): Promise<BarcodeLookupResult | null> {
  const bc = String(barcode || '').trim();
  if (!bc) return null;
  const { data, error } = await supabase.rpc('lookup_item_by_barcode', { p_barcode: bc });
  if (error || !Array.isArray(data) || data.length === 0) return null;
  const r: any = data[0];
  return {
    productCode: String(r.product_code || ''),
    productName: String(r.product_name || ''),
    unit: String(r.unit || ''),
    size: r.size ? String(r.size) : null,
    imageUrl: r.image_url ? String(r.image_url) : null,
  };
}

/** صف باركود معتمد (أو معطّل) يرجعه RPC التشخيصي للمطور. */
export interface DebugBarcodeRow {
  productCode: string;
  barcode: string;
  unit: string;
  isActive: boolean;
  productName: string | null;
}

/**
 * تشخيص المطور فقط: باركودات معتمدة لأكواد أصناف محددة من `product_barcodes`
 * — عشان نشوف الباركود والوحدة وقت رفض الإرسال («لا يوجد باركود معتمد»).
 * الدالة على السيرفر بترفض أي دور غير `developer` (استثناء صريح).
 * بترجع `null` لو الدالة مش منفّذة بعد (`add_d365_dev_barcodes.sql`).
 */
export async function lookupBarcodesForCodes(
  codes: readonly string[],
): Promise<DebugBarcodeRow[] | null> {
  const clean = Array.from(
    new Set(codes.map((c) => String(c || '').trim().replace(/^#/, '')).filter(Boolean)),
  ).slice(0, 200);
  if (clean.length === 0) return [];
  const { data, error } = await supabase.rpc('d365_debug_barcodes', { p_codes: clean });
  if (error || !Array.isArray(data)) return null;
  return data.map((r: any) => ({
    productCode: String(r.product_code || ''),
    barcode: String(r.barcode || ''),
    unit: String(r.unit || ''),
    isActive: r.is_active !== false,
    productName: r.product_name ? String(r.product_name) : null,
  }));
}
