/**
 * مطابقة أصناف طلبية التطبيق بأصناف أمر البيع في Dynamics — للمطور فقط.
 *
 * رقم الصنف وحده مش فريد (نفس الصنف له مقاسات/ألوان بباركودات مختلفة)،
 * فالمطابقة بالترتيب: باركود ← كود+مقاس ← كود فقط (غير مؤكدة).
 * الوحدة بتتقارن كمان: اختلافها = فرق وحدة حتى لو الكمية متطابقة.
 * منطق نقي بلا أي آثار جانبية — بيُستخدم في صفحة /d365-audit.
 */

export interface AuditLocalLine {
  code: string;
  barcode?: string;
  name: string;
  color?: string;
  size?: string;
  unit: string;
  qty: number;
  price: number;
  total?: number;
}

export interface AuditDynLine {
  itemNumber: string;
  barcode?: string;
  description?: string;
  quantity?: number;
  unit?: string;
  unitPrice?: number;
  lineAmount?: number;
  status?: string;
  size?: string;
  variantId?: string;
  /** معرّف السطر الفريد في Dynamics (InventoryLotId) — مفتاح التعديل والحذف. */
  lineId?: string;
}

export type AuditResultKind =
  | 'matched'
  | 'unconfirmed'
  | 'barcode_diff'
  | 'code_diff'
  | 'unit_diff'
  | 'qty_diff'
  | 'price_diff'
  | 'missing_in_dynamics'
  | 'extra_in_dynamics';

export interface AuditRow {
  local: AuditLocalLine | null;
  dyn: AuditDynLine | null;
  kind: AuditResultKind;
  label: string;
  reason: string;
  /** مطابقة الكود صراحةً (null = مش معروف من جهة). */
  codeMatch: boolean | null;
  /** مطابقة الباركود صراحةً (null = باركود ناقص من جهة). */
  barcodeMatch: boolean | null;
  /** توصية إجراء للمطور عند اختلاف (حذف/تعديل السطر أو تصحيح الكتالوج). */
  action: string;
}

const normText = (s?: string | null): string =>
  String(s || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');

const normCode = (s?: string | null): string =>
  String(s || '')
    .trim()
    .replace(/^#/, '')
    .toLowerCase();

const normBarcode = (s?: string | null): string =>
  String(s || '')
    .replace(/[\s-]/g, '')
    .trim();

const unitKey = (s?: string | null): string => {
  const raw = String(s || '');
  if (/طقم|set/i.test(raw)) return 'set';
  if (/قطعة|قطع|حبة|piece/i.test(raw)) return 'piece';
  if (/كرتونة|كرتون|carton/i.test(raw)) return 'carton';
  return normText(raw);
};

export function matchAuditLines(locals: AuditLocalLine[], dyns: AuditDynLine[]): AuditRow[] {
  const usedDyn = new Set<number>();
  const rows: AuditRow[] = [];

  const findDyn = (pred: (d: AuditDynLine) => boolean): number => {
    for (let i = 0; i < dyns.length; i++) {
      if (!usedDyn.has(i) && pred(dyns[i])) return i;
    }
    return -1;
  };

  for (const local of locals) {
    const lCode = normCode(local.code);
    const lBarcode = normBarcode(local.barcode);
    const lSize = normText(local.size);
    const lUnit = unitKey(local.unit);

    let idx = -1;
    let tier: 'barcode' | 'code+size' | 'code' | '' = '';
    if (lBarcode) {
      idx = findDyn((d) => normBarcode(d.barcode) === lBarcode);
      if (idx >= 0) tier = 'barcode';
    }
    if (idx < 0 && lSize) {
      idx = findDyn((d) => normCode(d.itemNumber) === lCode && normText(d.size || d.variantId) === lSize);
      if (idx >= 0) tier = 'code+size';
    }
    if (idx < 0) {
      idx = findDyn((d) => normCode(d.itemNumber) === lCode);
      if (idx >= 0) tier = 'code';
    }

    if (idx < 0) {
      const reason = !local.barcode
        ? 'بدون باركود في التطبيق — لم يُعثر عليه في Dynamics'
        : !local.code
          ? 'بدون كود صنف في التطبيق'
          : 'لم يظهر في بنود Dynamics المرجعة';
      const action = !local.barcode
        ? 'ضيف باركود للصنف في الكتالوج ثم أعد الفحص'
        : !local.code
          ? 'ضيف كود الصنف في التطبيق'
          : 'لو الأمر لسه ما اتعملش: احذف السطر أو عدّله ثم أعد الإرسال — لو اتعمل: راجع فلو الإنشاء';
      rows.push({
        local,
        dyn: null,
        kind: 'missing_in_dynamics',
        label: '❌ غير موجود في Dynamics',
        reason,
        codeMatch: null,
        barcodeMatch: null,
        action,
      });
      continue;
    }

    usedDyn.add(idx);
    const dyn = dyns[idx];
    const dBarcode = normBarcode(dyn.barcode);
    const dCode = normCode(dyn.itemNumber);
    const codeMatch: boolean | null = lCode && dCode ? lCode === dCode : null;
    const barcodeMatch: boolean | null = lBarcode && dBarcode ? lBarcode === dBarcode : null;
    const barcodeDiff = barcodeMatch === false;
    const codeDiff = codeMatch === false;
    const unitDiff = Boolean(local.unit && unitKey(dyn.unit) && lUnit !== unitKey(dyn.unit));
    const qtyDiff =
      dyn.quantity !== undefined && Number.isFinite(dyn.quantity) && Math.abs(dyn.quantity - local.qty) > 0.001;
    const priceDiff =
      dyn.unitPrice !== undefined && Number.isFinite(dyn.unitPrice) && Math.abs(dyn.unitPrice - local.price) > 0.01;

    let kind: AuditResultKind;
    let label: string;
    let action = '—';
    const diffs: string[] = [];
    if (barcodeDiff) diffs.push('الباركود مختلف');
    if (codeDiff) diffs.push('الكود مختلف');
    if (unitDiff) diffs.push('الوحدة مختلفة');
    if (qtyDiff) diffs.push('الكمية مختلفة');
    if (priceDiff) diffs.push('السعر مختلف');

    if (barcodeDiff) {
      kind = 'barcode_diff';
      label = '⚠️ الكود مطابق والباركود مختلف';
      action = 'راجع المقاس/المتغير: غالبًا صنف بمقاس تاني — صحّح السطر في التطبيق أو احذفه قبل أي إرسال تاني';
    } else if (codeDiff) {
      kind = 'code_diff';
      label = '⚠️ الباركود مطابق والكود مختلف';
      action = 'كود الصنف في التطبيق غلط — صحّحه ليطابق كود Dynamics';
    } else if (unitDiff) {
      kind = 'unit_diff';
      label = '⚠️ فرق وحدة';
      action = 'راجع وحدة البيع (قطعة/طقم/كرتونة) في السطر';
    } else if (qtyDiff) {
      kind = 'qty_diff';
      label = '⚠️ فرق كمية';
      action = 'راجع كمية السطر في التطبيق مقابل أمر البيع';
    } else if (priceDiff) {
      kind = 'price_diff';
      label = '⚠️ فرق سعر';
      action = 'راجع السعر/مجموعة الأسعار لهذا الصنف والعميل';
    } else if (tier === 'code') {
      kind = 'unconfirmed';
      label = 'مطابقة غير مؤكدة';
      action = 'أكّد بالباركود من فلو الفحص أو بالمقاس قبل الاعتماد النهائي';
    } else {
      kind = 'matched';
      label = '✅ مطابق';
    }

    rows.push({
      local,
      dyn,
      kind,
      label,
      reason: diffs.length ? diffs.join(' + ') : tier === 'code' ? 'بالكود فقط — لا باركود/مقاس للحسم' : 'اتسجل مطابق',
      codeMatch,
      barcodeMatch,
      action,
    });
  }

  dyns.forEach((dyn, i) => {
    if (!usedDyn.has(i)) {
      rows.push({
        local: null,
        dyn,
        kind: 'extra_in_dynamics',
        label: '➕ في Dynamics فقط',
        reason: 'موجود في Dynamics ومش في طلب التطبيق',
        codeMatch: null,
        barcodeMatch: null,
        action: 'راجع فلو الإنشاء: سطر اتسجل في Dynamics من غير ما يكون في طلب التطبيق',
      });
    }
  });

  return rows;
}

/* ══════════════ فحص الكتالوج: تكرار الأكواد والباركودات والغياب ══════════════ */

export interface CatalogProductLike {
  code: string;
  barcode?: string;
  name?: string;
  size?: string;
  color?: string;
  unifiedCode?: string;
}

export interface DuplicateGroup<T> {
  key: string;
  rows: T[];
}

export function findDuplicateCodes<T extends CatalogProductLike>(products: T[]): DuplicateGroup<T>[] {
  const groups = new Map<string, T[]>();
  for (const p of products) {
    const key = normCode(p.code);
    if (!key) continue;
    const arr = groups.get(key) || [];
    arr.push(p);
    groups.set(key, arr);
  }
  return Array.from(groups.entries())
    .filter(([, rows]) => rows.length > 1)
    .map(([key, rows]) => ({ key, rows }))
    .sort((a, b) => b.rows.length - a.rows.length);
}

export function findDuplicateBarcodes<T extends CatalogProductLike>(products: T[]): DuplicateGroup<T>[] {
  const groups = new Map<string, T[]>();
  for (const p of products) {
    const key = normBarcode(p.barcode);
    if (!key) continue;
    const arr = groups.get(key) || [];
    arr.push(p);
    groups.set(key, arr);
  }
  return Array.from(groups.entries())
    .filter(([, rows]) => rows.length > 1)
    .map(([key, rows]) => ({ key, rows }))
    .sort((a, b) => b.rows.length - a.rows.length);
}

export function findMissingBarcodes<T extends CatalogProductLike>(products: T[]): T[] {
  return products.filter((p) => !normBarcode(p.barcode));
}
