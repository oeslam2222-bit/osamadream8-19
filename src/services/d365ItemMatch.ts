/**
 * مطابقة أصناف Dynamics الواردة (من سطور أوامر البيع) مع قاعدة البيانات:
 * الباركود + الكود (ItemNumber) + المسمى + الوحدة — سطر بسطر لكل قطعة.
 *
 *  - verified: الباركود مسجل أصلًا بنفس الكود والوحدة والمسمى → معتمد.
 *  - new:      مش مسجل خالص → يُحفظ كجديد ويُعتمد من صفحة المطابقة.
 *  - conflict: الباركود مسجل بحاجة مختلفة (كود/وحدة/مسمى)، أو نفس
 *              الكود+الوحدة مسجل بباركود آخر → يحتاج مراجعة واعتماد الصح.
 *
 * منطق نقي — نفس المنطق مدمج داخل Edge Function‏ d365-sync (ملف مستقل).
 */

export type ItemMatchStatus = 'verified' | 'new' | 'conflict';

export interface ItemCandidate {
  barcode?: string | null;
  itemNumber: string;
  name?: string | null;
  unitRaw?: string | null;
}

export interface KnownBarcodeItem {
  barcode: string;
  itemNumber: string;
  name?: string | null;
  unit?: string | null;
}

/** تحويل وحدة Dynamics (رموز إنجليزية أو عربية) لوحدة البيع المعتمدة في التطبيق. */
export function normalizeUnit(raw?: string | null): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  const low = s.toLowerCase();
  if (/كرتون|carton|ctn|box|case/.test(low)) return 'كرتونة';
  if (/طقم|set|kit|bundle/.test(low)) return 'طقم';
  if (/قطع|حبة|واحدة|pcs|piece|\bpc\b|unit|\bea\b|each/.test(low)) return 'قطعة';
  return s;
}

/** تطبيع المسمى للمقارنة: مسافات موحدة + حذف التطويل (ـ). */
export function normalizeItemName(s?: string | null): string {
  return String(s || '')
    .trim()
    .replace(/ـ/g, '')
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

export interface ItemClassification {
  status: ItemMatchStatus;
  /** الوحدة بعد التطبيع ('' لو الوارد بلا وحدة). */
  unit: string;
  /** أسباب الاختلاف بالعربي — فاضية في حالتي verified/new. */
  diffs: string[];
}

/**
 * تصنيف صنف وارد مقابل المسجل في قاعدة البيانات.
 * @param byBarcode    الصف المسجل بنفس الباركود (أو null).
 * @param byCodeUnit   الصف المسجل بنفس الكود+الوحدة (باركود آخر) أو null.
 */
export function classifyItemAgainstDb(
  cand: ItemCandidate,
  byBarcode: KnownBarcodeItem | null,
  byCodeUnit: KnownBarcodeItem | null,
): ItemClassification {
  const unit = normalizeUnit(cand.unitRaw);
  const candCode = String(cand.itemNumber || '').trim();
  const candName = normalizeItemName(cand.name);

  if (byBarcode) {
    const diffs: string[] = [];
    const knownCode = String(byBarcode.itemNumber || '').trim();
    if (knownCode && knownCode !== candCode) {
      diffs.push(`الكود المسجل: ${knownCode} — الوارد: ${candCode}`);
    }
    const knownUnit = normalizeUnit(byBarcode.unit);
    if (unit && knownUnit && unit !== knownUnit) {
      diffs.push(`الوحدة المسجلة: ${byBarcode.unit} — الواردة: ${cand.unitRaw}`);
    }
    const knownName = normalizeItemName(byBarcode.name);
    if (candName && knownName && candName !== knownName) {
      diffs.push(`المسمى المسجل: ${byBarcode.name} — الوارد: ${cand.name}`);
    }
    return { status: diffs.length ? 'conflict' : 'verified', unit, diffs };
  }

  const candBarcode = String(cand.barcode || '').trim();
  if (byCodeUnit && candBarcode) {
    return {
      status: 'conflict',
      unit,
      diffs: [`نفس الكود والوحدة مسجل بباركود آخر: ${byCodeUnit.barcode} — الوارد: ${candBarcode}`],
    };
  }

  return { status: 'new', unit, diffs: [] };
}
