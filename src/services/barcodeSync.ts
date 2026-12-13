/**
 * تجهيز باركودات الوحدات من شيت المزامنة قبل إرسالها للسيرفر.
 *
 * القاعدة:
 *   • الباركود (باركود1/باركود2) يُقرأ من الشيت في المتصفح وقت الرفع فقط،
 *     يُرسل مرة واحدة إلى `product_barcodes` على السيرفر، ثم **يُشال** من
 *     الأصناف قبل أي حفظ محلي (IndexedDB) أو سحابي أو عرض في الواجهة.
 *   • لا يُطبع ولا يُسجَّل ولا يُعاد من أي دالة هنا.
 *   • `product_barcodes` عنده UNIQUE(barcode) → كل باركود يُرسل مرة واحدة فقط.
 */

import type { Product } from '../types';

/** صف جاهز للـRPC `sync_product_barcodes` على السيرفر. */
export interface BarcodeSyncRow {
  product_code: string;
  barcode: string;
  unit: string;
  product_name: string;
}

const BARCODE_UNITS = new Set(['طقم', 'قطعة', 'كرتونة']);

/**
 * يجمع (كود الصنف ↔ باركود ↔ وحدة) من الأصناف المستوردة.
 * يقرأ `unitBarcodes` الجديدة، أو الباركود المفرد القديم كاحتياط.
 * مفتاح التسجيل = الكود الموحّد (كل لون/متغير باركوده الخاص) وإلا كود الصنف —
 * نفس مفتاح بحث بوابة الإرسال (`barcodeKey`)، وإلا البوابة ما تلاقيش الصف.
 */
export function collectUnitBarcodes(products: readonly Product[]): BarcodeSyncRow[] {
  const rows: BarcodeSyncRow[] = [];
  const seenBarcodes = new Set<string>();

  for (const product of Array.isArray(products) ? products : []) {
    if (!product) continue;
    const productCode = String(product.unifiedCode || product.code || '').trim().replace(/^#/, '');
    const productName = String(product.name ?? '').trim();
    const entries =
      Array.isArray(product.unitBarcodes) && product.unitBarcodes.length > 0
        ? product.unitBarcodes
        : product.barcode
          ? [{ barcode: product.barcode, unit: product.saleUnit || 'كرتونة' }]
          : [];

    for (const entry of entries) {
      const barcode = String(entry?.barcode ?? '').trim();
      const unit = String(entry?.unit ?? '').trim();
      if (!barcode || !unit || !BARCODE_UNITS.has(unit)) continue;
      // UNIQUE(barcode): الباركود الواحد يخص صف واحد — أول ظهور يفوز.
      if (seenBarcodes.has(barcode)) continue;
      seenBarcodes.add(barcode);
      rows.push({ product_code: productCode, barcode, unit, product_name: productName });
    }
  }

  return rows;
}

/**
 * نسخة من الأصناف **بدون** أي باركود — دي اللي تتخزن محليًا أو تترفع لجدول
 * `products` أو تتفلتر للعرض. الكائن الأصلي لا يتغير.
 */
export function stripUnitBarcodes(products: readonly Product[]): Product[] {
  return (Array.isArray(products) ? products : []).map((product) => {
    if (!product) return product;
    if (product.unitBarcodes === undefined && product.barcode === undefined) return product;
    const copy: Product = { ...product };
    delete copy.unitBarcodes;
    delete copy.barcode;
    return copy;
  });
}

/**
 * صفوف الباركود اللي تخص الأصناف اللي فعلاً هتتحفظ (بعد فلترة القطاع).
 *
 * مفتاح صف الباركود هو **الكود الموحّد** للصنف لو ليه مقاس/لون
 * (`1004726_6907_White`) وإلا كود الصنف — فالمقارنة لازم تكون بالاتنين.
 * قبل كده كانت بكود الصنف بس، فكل صنف ليه مقاس أو لون باركوداته كانت
 * بتتشال قبل المزامنة وما بتتسجلش، والإرسال لـDynamics بيترفض
 * («الصنف غير مسجّل للطلب — لا يوجد باركود معتمد»).
 */
export function barcodeRowsForImportedProducts(
  rows: readonly BarcodeSyncRow[],
  importedProducts: readonly Product[],
): BarcodeSyncRow[] {
  const keys = new Set<string>();
  for (const p of Array.isArray(importedProducts) ? importedProducts : []) {
    if (!p) continue;
    for (const raw of [p.code, p.unifiedCode]) {
      const key = String(raw ?? '').trim().replace(/^#/, '');
      if (key) keys.add(key);
    }
  }
  return rows.filter((row) => keys.has(String(row.product_code ?? '').trim()));
}
