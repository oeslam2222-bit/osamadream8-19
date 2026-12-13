import * as XLSX from 'xlsx-js-style';
import { COMPANY_INFO } from '../data/mockData';
import { Customer, CustomerTier, Invoice, ItemStatus, Product, SalesPriority, User } from '../types';
import { inferBranchFromText, resolveCustomerFinancials, getBranchStockForProduct, resolveBranchName, BRANCH_CODE_MAP } from './arabicMatchingService';
import { decodeBufferSmart, parseExcelOrCsvBuffer } from './encodingService';
import { deduplicateAndMergeCustomers } from './customerDeduplicationService';
import { isSummaryOrTotalRow } from './customerFinancialService';
import { resolveCustomerDuesValue } from './customerDues';
import { parseNumericValue } from './numericParsing';
import { invoiceIssueGate } from './invoiceIssueGate';
import { detectSaleUnit, invoiceItemUnitLabel, normalizeSaleUnit, resolveProductPricing, resolveSmallUnit, saleUnitLabel, stripPlaceholderText } from './productPricing';
import {
  cleanProductCode,
  extractCodeFromProductName,
  extractGoogleSpreadsheetId,
  buildGoogleSheetsPublicCsvUrl,
} from './productCodeUtils';

const UNIT_RANK: Record<string, number> = { carton: 3, set: 2, piece: 1 };

/**
 * يرتّب عمودي الوحدة (الوحده 1 / الوحده 2) وباركوداتهم بحيث الوحدة الأكبر
 * (كرتونة > طقم > قطعة) تبقى الأولى — كل باركود بيتنقل مع وحدته.
 * لو الوحدة التانية مش أكبر (أو مش معروفة) الترتيب بيفضل زي الشيت بالظبط.
 */
export function orderUnitColumnsBigFirst(
  unit1: string,
  unit2: string,
  barcode1: string,
  barcode2: string,
): { bigUnitRaw: string; smallUnitRaw: string; bigBarcode: string; smallBarcode: string } {
  const r1 = UNIT_RANK[normalizeSaleUnit(unit1) ?? ''] ?? 0;
  const r2 = UNIT_RANK[normalizeSaleUnit(unit2) ?? ''] ?? 0;
  if (r1 > 0 && r2 > r1) {
    return { bigUnitRaw: unit2, smallUnitRaw: unit1, bigBarcode: barcode2, smallBarcode: barcode1 };
  }
  return { bigUnitRaw: unit1, smallUnitRaw: unit2, bigBarcode: barcode1, smallBarcode: barcode2 };
}

export { parsePromotionsFromExcelBuffer, parsePromotionsFromGoogleSheet } from './promotionService';
export { parseTargetExcel, fetchTargetsFromGoogleSheetUrl } from './targetService';

export {
  cleanProductCode,
  extractCodeFromProductName,
  extractGoogleSpreadsheetId,
  buildGoogleSheetsPublicCsvUrl,
} from './productCodeUtils';

/**
 * Resolves true customer code, prioritizing valid ERP codes (e.g. CUST012295)
 * and strictly forbidding placeholder words like "كاش" or "نقدي".
 */
export function resolveSafeCustomerCode(invoice: Partial<Invoice>, matchedCustomer?: Customer): string {
  const isInvalidPlaceholder = (val?: string) => {
    if (!val) return true;
    const v = val.trim().toLowerCase();
    return (
      v === 'كاش' ||
      v === 'نقدي' ||
      v === 'نقدى' ||
      v === 'cash' ||
      v === 'غير محدد' ||
      v === '---' ||
      v === 'cash-direct' ||
      v === 'undefined' ||
      v === 'null'
    );
  };

  // 1. Matched customer from database (e.g. CUST012295)
  if (matchedCustomer?.code && !isInvalidPlaceholder(matchedCustomer.code)) {
    return matchedCustomer.code.trim();
  }

  // 2. Customer code already set on invoice (if not a placeholder)
  if (invoice.customerCode && !isInvalidPlaceholder(invoice.customerCode)) {
    return invoice.customerCode.trim();
  }

  // 3. Customer ID if it has CUST prefix
  if (invoice.customerId && !isInvalidPlaceholder(invoice.customerId)) {
    const cid = invoice.customerId.trim();
    if (cid.toUpperCase().startsWith('CUST')) {
      return cid.replace(/^cust[-_]/i, 'CUST');
    }
  }

  // 4. Default standard fallback code for customer (never output "كاش" as customer code)
  return 'CUST012295';
}

/**
 * Smart Branch Name normalizer for Excel input
 * Supports all 7 company branches + central warehouse, and handles any flexible naming or custom branches
 */
export function normalizeExcelBranchName(rawBranch?: string): string {
  if (!rawBranch || !rawBranch.trim()) {
    return '';
  }
  const clean = rawBranch.trim();

  // Single shared source of truth. The customer sheet and the target sheet must
  // resolve the same numeric branch (15 -> الفيوم, 45 -> ديمشلت, ...) the same
  // way, so both go through BRANCH_CODE_MAP instead of local copies that drift.
  const branchCode = clean.replace(/^فرع\s*/i, '').trim();
  if (BRANCH_CODE_MAP[branchCode] || BRANCH_CODE_MAP[branchCode.toLowerCase()]) {
    return BRANCH_CODE_MAP[branchCode] || BRANCH_CODE_MAP[branchCode.toLowerCase()];
  }

  // Route everything else through the canonical resolver so branch names,
  // branch numbers, and free-text governorate/districts all normalize to one
  // of the 7 known branch names (October central warehouse handled separately).
  const resolved = resolveBranchName(clean);
  if (resolved) {
    return resolved;
  }

  // If user provided a specific branch name, format nicely
  if (!clean.startsWith('فرع') && !clean.includes('المخزن')) {
    return `فرع ${clean}`;
  }
  return clean;
}

/**
 * Clean and extract raw Image URL from Google Sheets cells
 * Handles =IMAGE("..."), =HYPERLINK("...", "..."), Drive file sharing links, Google UserContent thumbnails, raw IDs with =w800, and standard web links.
 */
export function cleanGoogleSheetImageUrl(raw: string): string {
  if (!raw) return '';
  let clean = String(raw).trim();

  // 1. Extract URL if inside =IMAGE("https://...") or =IMAGE('https://...')
  const imageFormulaMatch = clean.match(/=IMAGE\s*\(\s*["']([^"']+)["']/i);
  if (imageFormulaMatch) {
    clean = imageFormulaMatch[1].trim();
  }

  // 2. Extract URL if inside =HYPERLINK("https://...", "...")
  const hyperlinkMatch = clean.match(/=HYPERLINK\s*\(\s*["']([^"']+)["']/i);
  if (hyperlinkMatch) {
    clean = hyperlinkMatch[1].trim();
  }

  // 3. Strip enclosing single or double quotes
  clean = clean.replace(/^["']+|["']+$/g, '').trim();

  // 4. If someone entered googleusercontent.com/d/{ID} directly without https://
  if (clean.startsWith('googleusercontent.com') || clean.startsWith('lh3.googleusercontent.com')) {
    clean = `https://${clean}`;
  }

  // 5. Drive sharing URLs: drive.google.com/file/d/{ID}/view -> Google Drive Thumbnail API
  const driveFileMatch = clean.match(/drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]+)/i);
  if (driveFileMatch) {
    return `https://drive.google.com/thumbnail?id=${driveFileMatch[1]}&sz=w800`;
  }

  // 6. Drive open?id={ID} or uc?id={ID} or thumbnail?id={ID}
  const driveIdMatch = clean.match(/[?&]id=([a-zA-Z0-9_-]+)/i);
  if (driveIdMatch) {
    return `https://drive.google.com/thumbnail?id=${driveIdMatch[1]}&sz=w800`;
  }

  // 7. If raw contains googleusercontent /d/{ID}
  const lhMatch = clean.match(/googleusercontent\.com\/d\/([a-zA-Z0-9_-]+)/i);
  if (lhMatch) {
    return `https://drive.google.com/thumbnail?id=${lhMatch[1]}&sz=w800`;
  }

  // 8. If raw is a naked Google ID (with or without leading slash or =w800 parameter)
  // e.g. "m6Z0e9dq9HwKa_AkEBbVhO0=w800" or "/dMJZNZDpeeZC1UcU19OX0zcdQ=w800"
  const nakedIdMatch = clean.match(/^(\/)?([a-zA-Z0-9_-]{20,})(=w\d+)?$/i);
  if (nakedIdMatch) {
    return `https://drive.google.com/thumbnail?id=${nakedIdMatch[2]}&sz=w800`;
  }

  // 9. If someone has multiple space-separated or comma-separated URLs, take the first valid one
  if (clean.includes(' ') && (clean.startsWith('http://') || clean.startsWith('https://'))) {
    const parts = clean.split(/\s+/);
    if (parts[0] && parts[0].startsWith('http')) {
      clean = parts[0];
    }
  }

  // 10. أي قيمة مش رابط صورة فعلي (زي "0" أو "-" أو "لا يوجد") بترجع فاضية.
  //     الخانة الفاضية في الإكسل بتتحول صفر، والسيل "0" كان بيطلع
  //     <img src="0"> فيطلب البراوزر /0 ويرجع 404 في الكونسول.
  if (!/^https?:\/\//i.test(clean) && !/^data:image\//i.test(clean)) {
    return '';
  }

  return clean;
}

/**
 * Normalizes header string to match flexibly
 */
function normalizeHeader(header: string): string {
  if (!header) return '';
  let str = header.toString().trim();
  const arabicNumerals = ['٠', '١', '٢', '٣', '٤', '٥', '٦', '٧', '٨', '٩'];
  for (let i = 0; i < 10; i++) {
    str = str.split(arabicNumerals[i]).join(String(i));
  }
  return str
    .toLowerCase()
    .replace(/[ـ\s_-]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي');
}

/**
 * Convert 2D array of rows from sheet/csv to Product list using Dream columns
 */
export function parseRawRowsToProducts(rawRows: any[]): {
  products: Product[];
  errors: string[];
  totalRows: number;
} {
  if (!rawRows || rawRows.length < 2) {
    return {
      products: [],
      errors: ['الملف فارغ أو لا يحتوي على صفوف بيانات صالحة'],
      totalRows: 0,
    };
  }

  // Find header row index
  let headerRowIndex = 0;
  for (let i = 0; i < Math.min(rawRows.length, 5); i++) {
    const row = rawRows[i];
    const hasCodeOrName = row.some((cell: any) => {
      const str = String(cell);
      return str.includes('كود') || str.includes('اسم') || str.includes('الصنف') || str.includes('code');
    });
    if (hasCodeOrName) {
      headerRowIndex = i;
      break;
    }
  }

  const headers: string[] = rawRows[headerRowIndex].map((h: any) => String(h).trim());
  const errors: string[] = [];
  const products: Product[] = [];

  // Identify column indexes based on Arabic & English header variations
  const colMap: Record<string, number> = {
    code: -1,
    unifiedCode: -1,
    name: -1,
    salesPriority: -1,
    category: -1,
    status: -1,
    cartonQuantity: -1,
    factor: -1,
    size: -1,
    color: -1,
    branchStockActual: -1,
    branchStockReserved: -1,
    mainWarehouseActual: -1,
    mainWarehouseReserved: -1,
    department: -1,
    itemGroup: -1,
    classification: -1,
    familyName: -1,
    promoPrice: -1,
    promoPiecePrice: -1,
    piecePrice: -1,
    salesPrice: -1,
    cartonPrice: -1,
    saleUnit: -1,
    smallUnit: -1,
    branchName: -1,
    imageUrl: -1,
    barcode: -1,
    barcode2: -1,
    // Branch stocks
    stockBeheira: -1,
    stockFayoum: -1,
    stockCairo: -1,
    stockMinya: -1,
    stockDimeshalt: -1,
    stockOctober: -1,
    stockMenouf: -1,
    stockMeq: -1,
    sector: -1,
  };

  headers.forEach((h, idx) => {
    const norm = normalizeHeader(h);

    // 1. الكود الموحد (Unified Code / Model Code)
    if (
      norm === 'الكودالموحد' ||
      norm === 'كودموحد' ||
      norm === 'الكودالموضح' ||
      norm === 'كودموضح' ||
      norm === 'الكودموضح' ||
      norm === 'كودالموضح' ||
      norm === 'الموضح' ||
      norm === 'كودتوضيحي' ||
      norm === 'كودالصنفالموضح' ||
      norm === 'كودالموديل' ||
      norm === 'الموديل' ||
      norm === 'كودالموديلالموحد' ||
      norm.includes('الكودالموحد') ||
      norm.includes('كودموحد') ||
      norm.includes('الكودالموضح') ||
      norm.includes('unifiedcode') ||
      norm.includes('modelcode') ||
      norm.includes('mastercode')
    ) {
      colMap.unifiedCode = idx;
    }
    // 2. كود المنتج (Product Code / SKU / رقم الصنف / الكود)
    else if (
      idx !== colMap.unifiedCode &&
      !norm.includes('موحد') &&
      !norm.includes('موضح') &&
      // "باركود الصنف" / "item barcode" ما تتسجّلش كود منتج — لازم تروح لفرع الباركود.
      !norm.includes('باركود') &&
      !norm.includes('barcode') &&
      (norm === 'كودالمنتج' ||
        norm === 'كودالصنف' ||
        norm === 'الكودكامل' ||
        norm === 'كودكامل' ||
        norm === 'الكودالكامل' ||
        norm === 'كودالصنفالكامل' ||
        norm === 'الكود' ||
        norm === 'كود' ||
        norm === 'رقمالصنف' ||
        norm === 'رقمصنف' ||
        norm === 'رقمكود' ||
        norm === 'رمزالصنف' ||
        norm === 'رمز' ||
        norm === 'الرقم' ||
        norm === 'رقم' ||
        norm === 'رقمالموديل' ||
        norm.includes('كودالمنتج') ||
        norm.includes('كودالصنف') ||
        norm.includes('رقمالصنف') ||
        norm.includes('productcode') ||
        norm.includes('itemcode') ||
        norm.includes('itemno') ||
        norm.includes('itemnumber') ||
        norm === 'itemnumber' ||
        norm === 'item_number' ||
        norm.includes('sku') ||
        norm === 'code')
    ) {
      if (
        colMap.code === -1 ||
        norm === 'كودالمنتج' ||
        norm === 'كودالصنف' ||
        norm === 'الكودكامل' ||
        norm === 'كودكامل' ||
        norm === 'الكود' ||
        norm === 'كود'
      ) {
        colMap.code = idx;
      }
    }
    // 3. اسم المنتج (Product Name / البيان)
    else if (
      !norm.includes('عائلة') &&
      !norm.includes('عائله') &&
      !norm.includes('فرع') &&
      !norm.includes('مندوب') &&
      !norm.includes('صنف') &&
      (norm === 'اسمالمنتج' ||
        norm === 'productname' ||
        norm.includes('اسمالمنتج') ||
        norm.includes('productname') ||
        norm === 'الاسم' ||
        norm === 'اسم' ||
        norm.includes('البيان'))
    ) {
      if (colMap.name === -1 || norm === 'اسمالمنتج') {
        colMap.name = idx;
      }
    }
    // 4. الحجم (Size / Weight)
    else if (
      norm === 'الحجم' ||
      norm === 'حجم' ||
      norm === 'الوزن' ||
      norm === 'وزن' ||
      norm === 'المقاس' ||
      norm === 'مقاس' ||
      norm.includes('حجم') ||
      norm.includes('size')
    ) {
      colMap.size = idx;
    }
    // 5. عدد القطع (Factor / شدة الكرتونة / عدد القطع بالكرتونة)
    else if (
      norm === 'عددالقطع' ||
      norm === 'القطع' ||
      norm === 'عددالقط' ||
      norm === 'factor' ||
      norm.includes('factor') ||
      norm.includes('الفاكتور') ||
      norm.includes('فاكتور') ||
      norm.includes('شدةالكرتون') ||
      norm.includes('شدةالكرتونه') ||
      norm.includes('شدةالكرتونة') ||
      norm.includes('شدة') ||
      norm.includes('شده') ||
      norm.includes('عددالقطع') ||
      norm.includes('القطعبالكرتون') ||
      norm.includes('قطعبالكرتون')
    ) {
      colMap.factor = idx;
      colMap.cartonQuantity = idx;
    }
    // 6. سعر الكرتونه (Carton Price / سعر الكرتونة / سعر الكرتون)
    else if (
      norm === 'سعرالكرتونه' ||
      norm === 'سعرالكرتونة' ||
      norm === 'سعرالكرتون' ||
      norm === 'سعرالكر' ||
      norm.includes('سعرالكرتون') ||
      norm.includes('سعرالكرتونه') ||
      norm.includes('سعرالكرتونة') ||
      norm.includes('cartonprice') ||
      norm.includes('wholesaleprice')
    ) {
      colMap.cartonPrice = idx;
    }
    // 6a. شيت الوحدتين: "الوحده 1" = الوحدة الكبيرة، "الوحده 2" = الوحدة الصغيرة
    // (اللي السعر مكتوب بيها). من غير ده العمودين كانوا بيتجاهلوا وكل الأصناف
    // كانت بتتسجّل "كرتونة".
    else if (/^(?:الوحده|الوحدة|وحده|وحدة|unit)[_\-]?1$/.test(norm)) {
      colMap.saleUnit = idx;
    }
    else if (/^(?:الوحده|الوحدة|وحده|وحدة|unit)[_\-]?2$/.test(norm)) {
      colMap.smallUnit = idx;
    }
    // 6b. وحدة البيع (الوحدة / Unit / نوع الوحدة) — طقم / قطعة / كرتونة.
    // لازم يتقرأ قبل fallback "القطعة/الاسم" عشان "الوحدة" ما تتسجّلش كاسم منتج.
    else if (
      norm === 'الوحده' ||
      norm === 'الوحدة' ||
      norm === 'وحده' ||
      norm === 'وحدة' ||
      norm === 'unit' ||
      norm === 'saleunit' ||
      norm === 'وحدةالبيع' ||
      norm === 'نوعالوحده' ||
      norm === 'نوعالوحدة' ||
      norm.includes('وحدةالبيع') ||
      norm.includes('نوعالوحده') ||
      norm.includes('نوعالوحدة')
    ) {
      colMap.saleUnit = idx;
    }
    // 7. الصنف / اسم الصنف / Item group (المجموعة الرئيسية / القسم / الصنف)
    // «المجموعة الفرعية» و«عائلة…» عمود عائلة مش مجموعة رئيسية — بتعدّي لفرع 8.
    else if (
      !norm.includes('الفرعية') &&
      !norm.includes('الفرعيه') &&
      !norm.includes('عائلة') &&
      !norm.includes('عائله') &&
      (norm === 'اسمالصنف' ||
      norm === 'الصنف' ||
      norm === 'صنف' ||
      norm === 'itemgroup' ||
      norm === 'item_group' ||
      norm === 'item group' ||
      norm.includes('اسمالصنف') ||
      norm.includes('مجموعةالاصناف') ||
      norm.includes('مجموعةالأصناف') ||
      norm.includes('مجموعةالصنف') ||
      norm.includes('مجموعهالصنف') ||
      norm.includes('المجموعةالرئيسية') ||
      norm.includes('المجموعهالرئيسيه') ||
      norm.includes('المجموعة') ||
      norm.includes('المجموعه') ||
      norm.includes('البراند') ||
      norm.includes('الماركة') ||
      norm.includes('الماركه'))
    ) {
      if (colMap.itemGroup === -1 || norm === 'اسمالصنف' || norm === 'الصنف') {
        colMap.itemGroup = idx;
        colMap.department = idx;
      }
    }
    // 8. الصنف بالعائلة / Family Name (عائلة الصنف / الفئة / المجموعة الفرعية / التصنيف)
    else if (
      norm === 'الصنفبالعائله' ||
      norm === 'الصنفبالعائلة' ||
      norm.includes('الصنفبالعائل') ||
      norm === 'familyname' ||
      norm === 'family_name' ||
      norm === 'family name' ||
      norm.includes('familyname') ||
      norm.includes('اسمالعائلة') ||
      norm.includes('اسمالعائله') ||
      norm.includes('عائلةالصنف') ||
      norm.includes('عائلهالصنف') ||
      norm.includes('المجموعةالفرعية') ||
      norm.includes('المجموعهالفرعيه') ||
      norm.includes('العائلة') ||
      norm.includes('العائله') ||
      norm.includes('الفئة') ||
      norm.includes('الفئه') ||
      norm.includes('الفئات') ||
      norm.includes('فئة') ||
      norm.includes('فئه') ||
      norm.includes('عائلة') ||
      norm.includes('عائله') ||
      norm === 'التصنيف' ||
      norm === 'تصنيف' ||
      norm === 'family'
    ) {
      colMap.familyName = idx;
      colMap.classification = idx;
    }
    // 9. اللون (Color)
    else if (norm === 'اللون' || norm === 'لون' || norm.includes('اللون') || norm.includes('color')) {
      colMap.color = idx;
    }
    // 10. البحيرة (Beheira Branch Stock)
    else if (
      norm === 'البحيرة' ||
      norm === 'البحيره' ||
      norm === 'البحير' ||
      norm.includes('مخزونالبحير') ||
      norm.includes('فرعالبحير') ||
      norm.includes('البحير')
    ) {
      colMap.stockBeheira = idx;
      if (colMap.branchStockActual === -1) colMap.branchStockActual = idx;
    }
    // 11. الفيوم (Fayoum Branch Stock)
    else if (
      norm === 'الفيوم' ||
      norm.includes('مخزونالفيوم') ||
      norm.includes('فرعالفيوم') ||
      norm.includes('الفيوم')
    ) {
      colMap.stockFayoum = idx;
    }
    // 12. القاهرة (Cairo Branch Stock)
    else if (
      norm === 'القاهرة' ||
      norm === 'القاهره' ||
      norm === 'القاهر' ||
      norm.includes('مخزونالقاهر') ||
      norm.includes('فرعالقاهر') ||
      norm.includes('القاهر')
    ) {
      colMap.stockCairo = idx;
    }
    // 13. المنيا (Minya Branch Stock - Upper Egypt, strictly separated from Minya El Qamh)
    else if (
      (norm === 'المنيا' || norm === 'المني' || norm.includes('المنيا')) &&
      !norm.includes('القمح') &&
      !norm.includes('قمح')
    ) {
      colMap.stockMinya = idx;
    }
    // 14. ديمشلت (Dimeshalt Branch Stock)
    else if (
      norm === 'ديمشلت' ||
      norm === 'ديمشل' ||
      norm.includes('مخزونديمشلت') ||
      norm.includes('فرعديمشلت') ||
      norm.includes('ديمشلت')
    ) {
      colMap.stockDimeshalt = idx;
    }
    // 15. مخزون اكتوبر (October Central Warehouse Stock - المخزن الرئيسي المركزي)
    else if (
      norm === 'مخزوناكتوبر' ||
      norm === 'مخزونأكتوبر' ||
      norm === 'مخزوناكتوب' ||
      norm === 'مخزونكتوب' ||
      norm === 'اكتوبر' ||
      norm === 'أكتوبر' ||
      norm.includes('مخزوناكتوبر') ||
      norm.includes('مخزنالمركزي') ||
      norm.includes('مخزنمركزي') ||
      norm.includes('المخزنالمركزي') ||
      norm.includes('المخزنالرئيسي') ||
      norm.includes('المخزنالرئيسى')
    ) {
      colMap.stockOctober = idx;
      colMap.mainWarehouseActual = idx;
    }
    // 16. منوف (Menouf Branch Stock)
    else if (
      norm === 'منوف' ||
      norm.includes('مخزونمنوف') ||
      norm.includes('فرعمنوف') ||
      norm.includes('منوف')
    ) {
      colMap.stockMenouf = idx;
    }
    // 17. منيا القمح (Minya El Qamh Branch Stock)
    else if (
      norm === 'منياالقمح' ||
      norm === 'منياالقم' ||
      norm === 'متياالقم' ||
      norm.includes('منياالقمح') ||
      norm.includes('القمح') ||
      norm.includes('قمح')
    ) {
      colMap.stockMeq = idx;
    }
    // 18. سعر العرض (Offer / Promo Price for Carton)
    else if (
      norm === 'سعرالعرض' ||
      norm === 'سعرالعرضكرتون' ||
      norm === 'سعرالعرضبالكرتون' ||
      norm === 'سعرعرضكرتون' ||
      norm === 'سعرعرض' ||
      norm.includes('سعرالعرض') ||
      norm.includes('سعرخاص') ||
      norm.includes('بعدالخصم') ||
      norm.includes('سعرالخصم') ||
      norm.includes('بعدالعرض') ||
      norm.includes('سعرالترويج') ||
      norm.includes('سعرترويجي') ||
      norm === 'العرض' ||
      norm === 'عرض' ||
      norm.includes('offer') ||
      norm.includes('promo') ||
      norm.includes('promoprice') ||
      norm.includes('offerprice')
    ) {
      colMap.promoPrice = idx;
    } else if (
      norm.includes('سعرالعرضقطعة') ||
      norm.includes('سعرالعرضبالقطع') ||
      norm.includes('سعرعرضقطعة')
    ) {
      colMap.promoPiecePrice = idx;
    }
    // 19. لينك الصوره (Image URL / Link)
    else if (
      norm === 'لينكالصوره' ||
      norm === 'لينكالصورة' ||
      norm === 'رابطالصورة' ||
      norm === 'رابطالصوره' ||
      norm.includes('لينكالصور') ||
      norm.includes('لينك') ||
      norm.includes('صوره') ||
      norm.includes('صورة') ||
      norm.includes('image') ||
      norm.includes('url')
    ) {
      colMap.imageUrl = idx;
    }
    // Fallback piece price
    else if (
      norm === 'سعرالقطعة' ||
      norm === 'سعرالقطعه' ||
      norm === 'سعر' ||
      norm === 'السعر' ||
      norm === 'price' ||
      norm === 'unitprice' ||
      norm === 'priceperpiece' ||
      norm === 'سعرالوحدة' ||
      norm === 'سعرالوحده' ||
      norm === 'سعرالبيع' ||
      norm === 'salesprice' ||
      norm.includes('salesprice') ||
      norm.includes('سعرالقطعة') ||
      norm.includes('سعرالقطعه') ||
      norm.includes('سعرالبيع')
    ) {
      colMap.salesPrice = idx;
      colMap.piecePrice = idx;
    }
    // 3b. الباركود (Barcode) — **لازم يتعرف قبل fallback العام للـ"كود"**:
    // كلمة "باركود" نفسها تحتوي على "كود" نصًا، فالشرط العام
    // `norm.includes('كود')` كان بيلتقطها أولاً ويسجّلها كعمود كود منتج
    // ويمنع `colMap.barcode` من التعيين إطلاقًا → الباركود ما كانش بيتسجل
    // في المنتجات أبداً. كمان ما نسمحش لعمود الباركود إنه يسرق `colMap.code`.
    else if (
      norm === 'باركود' ||
      norm === 'الباركود' ||
      norm === 'باركودالصنف' ||
      norm === 'باركودالمنتج' ||
      norm === 'barcode' ||
      norm === 'barcodes' ||
      norm.includes('باركود') ||
      norm.includes('barcode')
    ) {
      // شيت المزامنة فيه أكتر من باركود: باركود1/باركود2 … كل واحد لوحدته.
      const numbered = norm.match(/^(?:الباركود|باركود|barcode|barcodes|ean|upc)(\d+)$/);
      if (numbered && numbered[1] === '2') {
        if (colMap.barcode2 === -1) colMap.barcode2 = idx;
      } else if (colMap.barcode === -1) {
        colMap.barcode = idx;
      }
    }
    // General matchers fallback
    else if (norm.includes('كود') || norm.includes('code')) {
      if (colMap.code === -1) colMap.code = idx;
    } else if (norm.includes('اسم') || norm.includes('البيان')) {
      if (colMap.name === -1) colMap.name = idx;
    } else if (norm.includes('اولويه') || norm.includes('priority')) {
      colMap.salesPriority = idx;
    } else if (norm.includes('تصنيف') || norm.includes('category')) {
      colMap.category = idx;
    } else if (norm.includes('حاله') || norm.includes('status')) {
      colMap.status = idx;
    } else if (norm.includes('قسم') || norm.includes('department')) {
      if (colMap.department === -1) colMap.department = idx;
    } else if (norm.includes('باركود') || norm.includes('barcode')) {
      colMap.barcode = idx;
    } else if (norm.includes('فرع') || norm.includes('branch')) {
      colMap.branchName = idx;
    } else if (
      norm === 'القطاع' ||
      norm === 'قطاع' ||
      norm.includes('القطاع') ||
      norm.includes('قطاع') ||
      norm === 'sector' ||
      norm.includes('sector')
    ) {
      colMap.sector = idx;
    }
  });

  // Positional fallback for the exact 19 columns:
  // [كود المنتج, كود موحد, اسم المنتج, الحجم, اللون, اسم الصنف, الصنف بالعائله, Factor, سعر القطعه, البحيرة, الفيوم, القاهرة, المنيا, ديمشلت, مخزون اكتوبر, منوف, منيا القمح, لينك الصور, القطاع]
  if ((colMap.unifiedCode === -1 || colMap.code === -1) && headers.length >= 10) {
    if (colMap.code === -1) colMap.code = 0;
    if (colMap.unifiedCode === -1) colMap.unifiedCode = 1;
    if (colMap.name === -1 && headers.length > 2) colMap.name = 2;
    if (colMap.size === -1 && headers.length > 3) colMap.size = 3;
    if (colMap.color === -1 && headers.length > 4) colMap.color = 4;
    if (colMap.itemGroup === -1 && headers.length > 5) { colMap.itemGroup = 5; colMap.department = 5; }
    if (colMap.familyName === -1 && headers.length > 6) { colMap.familyName = 6; colMap.classification = 6; }
    if (colMap.factor === -1 && headers.length > 7) { colMap.factor = 7; colMap.cartonQuantity = 7; }
    if (colMap.salesPrice === -1 && headers.length > 8) { colMap.salesPrice = 8; colMap.piecePrice = 8; }
    if (colMap.stockBeheira === -1 && headers.length > 9) colMap.stockBeheira = 9;
    if (colMap.stockFayoum === -1 && headers.length > 10) colMap.stockFayoum = 10;
    if (colMap.stockCairo === -1 && headers.length > 11) colMap.stockCairo = 11;
    if (colMap.stockMinya === -1 && headers.length > 12) colMap.stockMinya = 12;
    if (colMap.stockDimeshalt === -1 && headers.length > 13) colMap.stockDimeshalt = 13;
    if (colMap.stockOctober === -1 && headers.length > 14) { colMap.stockOctober = 14; colMap.mainWarehouseActual = 14; }
    if (colMap.stockMenouf === -1 && headers.length > 15) colMap.stockMenouf = 15;
    if (colMap.stockMeq === -1 && headers.length > 16) colMap.stockMeq = 16;
    if (colMap.imageUrl === -1 && headers.length > 17) colMap.imageUrl = 17;
    if (colMap.sector === -1 && headers.length > 18) colMap.sector = 18;
  }

    // Pre-scan: count code occurrences (for unifiedCode rule)
  const codeCounts: Record<string, number> = {};
  for (let r = headerRowIndex + 1; r < rawRows.length; r++) {
    const row = rawRows[r];
    if (!row || row.length === 0 || row.every((c: any) => c === '' || c === null || c === undefined)) continue;
    const getValPre = (colIdx: number) => {
      if (colIdx < 0 || row[colIdx] === undefined || row[colIdx] === null) return '';
      return stripPlaceholderText(String(row[colIdx]));
    };
    const rawNamePre = getValPre(colMap.name);
    const rawCodePre = getValPre(colMap.code);
    const rawUnifiedCodePre = getValPre(colMap.unifiedCode);
    const productCodePre = cleanProductCode(rawCodePre);
    const fallbackCodePre = cleanProductCode(rawUnifiedCodePre.replace(/^#/, '').trim());
    const extractedFromTitlePre = (!productCodePre && !fallbackCodePre) ? extractCodeFromProductName(rawNamePre) : '';
    const codePre = productCodePre || fallbackCodePre || extractedFromTitlePre;
    if (codePre) codeCounts[codePre] = (codeCounts[codePre] || 0) + 1;
  }

  const codeOccurrences: Record<string, number> = {};
  let codeLessRowCount = 0;
  const codeLessSample: string[] = [];

  // Loop rows
  for (let r = headerRowIndex + 1; r < rawRows.length; r++) {
    const row = rawRows[r];
    if (!row || row.length === 0 || row.every((c: any) => c === '' || c === null || c === undefined)) continue;

    const getVal = (colIdx: number) => {
      if (colIdx < 0 || row[colIdx] === undefined || row[colIdx] === null) return '';
      return stripPlaceholderText(String(row[colIdx]));
    };
    const getNum = (colIdx: number, fallback = 0) => {
      if (colIdx < 0 || row[colIdx] === undefined || row[colIdx] === null) return fallback;
      const parsed = parseNumericValue(row[colIdx]);
      return Number.isFinite(parsed) ? parsed : fallback;
    };

    const rawName = getVal(colMap.name);
    const rawCode = getVal(colMap.code);
    const rawUnifiedCode = getVal(colMap.unifiedCode);
    const sizeVal = getVal(colMap.size) || '';
    const colorVal = getVal(colMap.color) || '';

    const productCode = cleanProductCode(rawCode);
    const fallbackCode = cleanProductCode(rawUnifiedCode.replace(/^#/, '').trim());
    const extractedFromTitle = (!productCode && !fallbackCode) ? extractCodeFromProductName(rawName) : '';
    const code = productCode || fallbackCode || extractedFromTitle;

    if (!code) {
      const label = (rawName || ('Row ' + r + 1)).slice(0, 40);
      codeLessRowCount += 1;
      if (codeLessSample.length < 5) codeLessSample.push(label);
      errors.push('الصف ' + (r + 1) + ' (' + label + ') لا يحتوي على كود منتج/كود موحد واضح؛ تم تخطيه.');
    }

    // بناء الكود الموحد: code + size + color (مع توحيد الفراغات)
    const _uSize = (sizeVal || '').toString().trim();
    const _uColor = (colorVal || '').toString().trim();
    let unifiedCode = code ? code : '';
    if (code) {
      const parts = [code];
      if (_uSize) parts.push(_uSize);
      if (_uColor) parts.push(_uColor);
      unifiedCode = parts.join('_').replace(/\s+/g, '_');
    } else {
      unifiedCode = '';
    }

    const fallbackName = getVal(colMap.familyName) || getVal(colMap.itemGroup) || `صنف دريم ${code}`;
    const name = rawName || fallbackName;

    // Skip summary / total rows in product sheets (e.g. "الإجمالي", "المجموع", "Total")
    if (isSummaryOrTotalRow(name, rawCode || rawUnifiedCode)) continue;

    const rawPriority = getVal(colMap.salesPriority);
    let salesPriority: SalesPriority = 'عادي';
    if (rawPriority.includes('مرتفع') || rawPriority.includes('عالي') || rawPriority.toLowerCase().includes('high')) salesPriority = 'مرتفع';
    else if (rawPriority.includes('متوسط') || rawPriority.toLowerCase().includes('med')) salesPriority = 'متوسط';
    else if (rawPriority.includes('منخفض') || rawPriority.toLowerCase().includes('low')) salesPriority = 'منخفض';

    const rawStatus = getVal(colMap.status);
    let status: ItemStatus = 'متاح';
    if (rawStatus.includes('راكد')) status = 'راكد';
    else if (rawStatus.includes('عرض') || rawStatus.includes('promo')) status = 'عرض ترويجي';
    else if (rawStatus.includes('نواقص') || rawStatus.includes('شحيح')) status = 'نواقص';
    else if (rawStatus.includes('موقوف')) status = 'موقوف مؤقتاً';

    // Factor (شدة الكرتونة)
    const factorVal = getNum(colMap.factor > -1 ? colMap.factor : colMap.cartonQuantity, 0);

    // السعر: **سعر القطعة هو الأساس** في كل الشيتات. أي رقم في أي عمود سعر
    // بيتقرأ سعر قطعة، وبعدين الكرتونة = القطعة × الشدة. الاستثناء الوحيد إن
    // الخلية نفسها تكون مكتوب فيها "/ كرتونة" — ساعتها الرقم ده سعر كرتونة
    // والقطعة = الكرتونة ÷ الشدة. علامة "/ قطعة" بتأكد إن الرقم قطعة برضه.
    const pieceColIdx = colMap.salesPrice > -1 ? colMap.salesPrice : colMap.piecePrice;
    const priceCells: Array<{ value: number; unit: ReturnType<typeof detectSaleUnit> }> = [];
    if (pieceColIdx > -1) {
      priceCells.push({ value: getNum(pieceColIdx, 0), unit: detectSaleUnit(getVal(pieceColIdx)) });
    }
    if (colMap.cartonPrice > -1 && colMap.cartonPrice !== pieceColIdx) {
      priceCells.push({ value: getNum(colMap.cartonPrice, 0), unit: detectSaleUnit(getVal(colMap.cartonPrice)) });
    }
    const activePrices = priceCells.filter((cell) => cell.value > 0);
    const pieceCell = activePrices.find((cell) => cell.unit !== 'carton');
    const cartonCell = activePrices.find((cell) => cell.unit === 'carton');

    const pricing = resolveProductPricing({
      piecePrice: pieceCell?.value ?? 0,
      cartonPrice: cartonCell?.value ?? 0,
      factor: factorVal,
    });
    const cartonQuantity = pricing.factor;
    const piecePrice = pricing.piecePrice;
    const cartonPrice = pricing.cartonPrice;

    // Offer / Promo prices — "سعر العرض" في الشيت سعر كرتونة، و"سعر عرض القطعة"
    // سعر قطعة؛ بنحوّل بينهم بالشدة عشان الاتنين يفضلوا متسقين.
    const promoPriceCartonRaw = getNum(colMap.promoPrice, 0);
    const promoPricePieceRaw = getNum(colMap.promoPiecePrice, 0);
    const promoPricing = resolveProductPricing({
      piecePrice: promoPricePieceRaw,
      cartonPrice: promoPriceCartonRaw,
      factor: cartonQuantity,
      pieceUnitHint: detectSaleUnit(getVal(colMap.promoPiecePrice)) ?? (promoPricePieceRaw > 0 ? 'piece' : null),
      cartonUnitHint: detectSaleUnit(getVal(colMap.promoPrice)) ?? (promoPriceCartonRaw > 0 ? 'carton' : null),
    });
    const hasPromo = promoPricing.cartonPrice > 0 || promoPricing.piecePrice > 0;
    const finalPromoCartonPrice: number | undefined = hasPromo ? promoPricing.cartonPrice : undefined;
    const finalPromoPiecePrice: number | undefined = hasPromo ? promoPricing.piecePrice : undefined;

    // Item group and Family Name
    const rawItemGroup = getVal(colMap.itemGroup) || getVal(colMap.department) || getVal(colMap.category) || 'عام';
    const itemGroup = rawItemGroup.trim();
    const rawFamilyName = getVal(colMap.familyName) || getVal(colMap.classification) || 'أصناف عامة';
    const familyName = rawFamilyName.trim();

    // Multi-branch stocks for all 8 company warehouses
    const stockBeheira = colMap.stockBeheira > -1 ? getNum(colMap.stockBeheira, 0) : 0;
    const stockFayoum = colMap.stockFayoum > -1 ? getNum(colMap.stockFayoum, 0) : 0;
    const stockCairo = colMap.stockCairo > -1 ? getNum(colMap.stockCairo, 0) : 0;
    const stockMinya = colMap.stockMinya > -1 ? getNum(colMap.stockMinya, 0) : 0;
    const stockDimeshalt = colMap.stockDimeshalt > -1 ? getNum(colMap.stockDimeshalt, 0) : 0;
    const stockOctober = colMap.stockOctober > -1 ? getNum(colMap.stockOctober, 0) : getNum(colMap.mainWarehouseActual, 0);
    const stockMenouf = colMap.stockMenouf > -1 ? getNum(colMap.stockMenouf, 0) : 0;
    const stockMeq = colMap.stockMeq > -1 ? getNum(colMap.stockMeq, 0) : 0;

    const branchStocks: Record<string, number> = {
      // Beheira
      'فرع البحيرة': stockBeheira,
      'البحيرة': stockBeheira,
      // Fayoum
      'فرع الفيوم': stockFayoum,
      'الفيوم': stockFayoum,
      // Cairo
      'فرع القاهرة': stockCairo,
      'القاهرة': stockCairo,
      // Minya
      'فرع المنيا': stockMinya,
      'المنيا': stockMinya,
      // Dimeshalt
      'فرع ديمشلت': stockDimeshalt,
      'ديمشلت': stockDimeshalt,
      // October Central Warehouse
      'الفرع الرئيسي (المخزن المركزي - 6 أكتوبر)': stockOctober,
      'مخزون اكتوبر': stockOctober,
      'مخزون أكتوبر': stockOctober,
      'فرع أكتوبر': stockOctober,
      'أكتوبر': stockOctober,
      // Menouf
      'فرع منوف': stockMenouf,
      'منوف': stockMenouf,
      // Minya El Qamh
      'فرع منيا القمح': stockMeq,
      'منيا القمح': stockMeq,
    };

    // Calculate total stock across all branches and central warehouse
    const totalAllBranchesStock = stockBeheira + stockFayoum + stockCairo + stockMinya + stockDimeshalt + stockOctober + stockMenouf + stockMeq;
    const rawBranchStock = colMap.branchStockActual > -1
      ? getNum(colMap.branchStockActual, totalAllBranchesStock)
      : (totalAllBranchesStock > 0 ? totalAllBranchesStock : (stockCairo || stockBeheira || 0));

    const rawImg = cleanGoogleSheetImageUrl(getVal(colMap.imageUrl));

    // Generate distinct product ID to guarantee preservation of all rows and prevent unwanted code merging
    // id ثابت مبني على **الكود الأساسي** (أكتر حقل ثباتًا في الشيت) + اللون/المقاس
    // لتمييز المتغيرات. كانوا بيبنوا الـid على `unifiedCode` الأول، وصيغته بتتبدل
    // بين الرفعات (`#1000063` ← `1000063`)، فكل رفع كان بيدوّي id جديد وبيعمل
    // صف جديد على السيرفر — ده سبب تضخم الجدول (12,633 صف لشيت 6,650).
    const idBase = code || unifiedCode || name;
    const safeSlug = String(idBase).replace(/[^a-zA-Z0-9\u0600-\u06FF_-]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '').slice(0, 120);
    const variantSlug = [colorVal, sizeVal]
      .map((v) => String(v || '').replace(/[^a-zA-Z0-9\u0600-\u06FF_-]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '').slice(0, 40))
      .filter(Boolean)
      .join('_');
    const deterministicId = safeSlug ? (variantSlug ? `prod-${safeSlug}__${variantSlug}` : `prod-${safeSlug}`) : `prod-prd_r${r}`;

    const rawSector = getVal(colMap.sector).toLowerCase();
    let sectorVal: 'home' | 'electrical' | 'both' = 'home';
    if (rawSector.includes('كهربا') || rawSector.includes('كهربائي') || rawSector.includes('electric')) {
      sectorVal = 'electrical';
    } else if (rawSector.includes('منزل') || rawSector.includes('أدوات منزلية') || rawSector.includes('home')) {
      sectorVal = 'home';
    } else if (rawSector.includes('مشترك') || rawSector.includes('both') || rawSector.includes('الكل')) {
      sectorVal = 'both';
    } else {
      const checkStr = `${itemGroup} ${familyName} ${name}`.toLowerCase();
      if (
        checkStr.includes('كهربا') ||
        checkStr.includes('لمبة') ||
        checkStr.includes('مفتاح') ||
        checkStr.includes('كابل') ||
        checkStr.includes('سلك') ||
        checkStr.includes('قاطع') ||
        checkStr.includes('فيشة') ||
        checkStr.includes('شاسيه') ||
        checkStr.includes('لقمة') ||
        checkStr.includes('وش') ||
        checkStr.includes('دواية') ||
        checkStr.includes('سبوت') ||
        checkStr.includes('كشاف')
      ) {
        sectorVal = 'electrical';
      } else {
        sectorVal = 'home';
      }
    }

    // وحدة البيع الكبيرة (الوحده 1) والصغيرة (الوحده 2) + باركود كل وحدة.
    // باركود2 مالوش وحدة صغيرة معلنة + باركود1 فاضي: الباركود الوحيد في الصف
    // يخص الوحده 1 المعلنة (شيتات الألوان بتحط الباركود في عمود باركود2
    // والوحدة في الوحده 1 بس) — من غير الربط ده الباركود بيقع وبيتوقف الإرسال.
    //
    // الوحدة الأكبر هي الكبيرة مهما كان ترتيب العمودين (كرتونة > طقم > قطعة):
    // صف "الوحده 1 = طقم / الوحده 2 = كرتونة" معناه كرتونة (السعر × الشدة) + طقم
    // (السعر زي ما هو). من غير التبديل ده الكرتونة كانت بتقع وباركودها ما بيتسجلش،
    // والطقم كان بيتسعّر بالشدة بالغلط. كل باركود بيفضل مع وحدته.
    const { bigUnitRaw, smallUnitRaw, bigBarcode, smallBarcode } = orderUnitColumnsBigFirst(
      getVal(colMap.saleUnit), getVal(colMap.smallUnit), getVal(colMap.barcode), getVal(colMap.barcode2),
    );
    const resolvedSaleUnit = saleUnitLabel(normalizeSaleUnit(bigUnitRaw) ?? 'carton');
    const resolvedSmallUnit = resolveSmallUnit(smallUnitRaw, bigUnitRaw);
    const barcode1 = bigBarcode;
    const barcode2 = smallBarcode;
    const unitBarcodes: Array<{ barcode: string; unit: 'طقم' | 'قطعة' | 'كرتونة' }> = [];
    if (barcode1) unitBarcodes.push({ barcode: barcode1, unit: resolvedSaleUnit });
    if (barcode2 && resolvedSmallUnit) unitBarcodes.push({ barcode: barcode2, unit: resolvedSmallUnit });
    else if (barcode2 && !barcode1) unitBarcodes.push({ barcode: barcode2, unit: resolvedSaleUnit });

    const product: Product = {
      id: deterministicId,
      code: code,
      unifiedCode: unifiedCode,
      name: name || `صنف ${code || unifiedCode || ''}`,
      sector: sectorVal,
      salesPriority: salesPriority,
      category: itemGroup,
      status: status,
      cartonQuantity: cartonQuantity,
      factor: cartonQuantity,
      size: sizeVal,
      color: colorVal,
      branchStockActual: rawBranchStock,
      branchStockReserved: rawBranchStock,
      mainWarehouseActual: stockOctober,
      mainWarehouseReserved: stockOctober,
      branchStocks: branchStocks,
      department: itemGroup,
      itemGroup: itemGroup,
      classification: familyName,
      familyName: familyName,
      promoPrice: finalPromoCartonPrice,
      promoPiecePrice: finalPromoPiecePrice,
      offerPrice: finalPromoCartonPrice,
      piecePrice: piecePrice,
      salesPrice: piecePrice,
      cartonPrice: cartonPrice,
      // وحدة البيع: طقم / قطعة / كرتونة. لو الخلية فاضية أو قيمة مش معروفة → كرتونة تلقائيًا.
      saleUnit: resolvedSaleUnit,
      // الوحدة الصغيرة (الوحده 2): طقم/قطعة — السعر مكتوب بيها، والكبيرة = السعر × الشدة.
      smallUnit: resolvedSmallUnit,
      branchName: normalizeExcelBranchName(getVal(colMap.branchName)),
      imageUrl: rawImg || undefined,
      cloudinaryPublicId: code,
      barcode: barcode1 || barcode2 || undefined,
      // باركودات الوحدات: تُرسل للسيرفر في الاستيراد وتُشال قبل أي حفظ محلي.
      unitBarcodes: unitBarcodes.length > 0 ? unitBarcodes : undefined,
    };

    products.push(product);
  }

  // ملخص واضح بدل ما المستخدم يشوف رقم غريب بعد الرفع.
  // إزالة التكرار حسب الكود الموحد
  const seenUnified = new Map();
  let dupN = 0;
  for (const p of products) {
    const key = (p.unifiedCode || p.code || '').toString().toLowerCase().trim();
    if (!key) {
      seenUnified.set('__no_key_' + (dupN++), p);
      continue;
    }
    if (!seenUnified.has(key)) {
      seenUnified.set(key, p);
    } else {
      dupN++;
    }
  }
  const dedupedProducts = Array.from(seenUnified.values());
  if (dupN > 0) {
    errors.push('تم تجاهل ' + dupN + ' صف مكرر حسب الكود الموحد لتجنب تعارض الحفظ.');
  }
  if (codeLessRowCount > 0) {
    errors.push('تنبيه: ' + codeLessRowCount + ' صف بدون كود منتج تم تخطيه.');
  }
  return {
    products: dedupedProducts,
    errors,
    totalRows: dedupedProducts.length,
  };
}

/**
 * نفس النتيجة، مع عدّ الصفوف المكرّرة جوه الشيت نفسه.
 *
 * بيستخدمه الاستيراد عشان يقدر يقول للمستخدم «اتقرأ 5,800 صف ودمجناهم في
 * 4,508 صنف» بدل ما الرقم الكبير يخلّيه يفتكر إن التطبيق ضاع منه حاجة.
 * التكرار بيتحسب على **الكود** (نفس مفتاح `productIdentityKey`)، فبنفس
 * التعريف اللي بيستخدمه الدمج فعلاً.
 */
export { countDuplicateProductRows as countDuplicateCodeRows } from './productIdentity';

/**
 * دمج تبويبات ملف الأصناف في جدول واحد بنفس شكل الصفوف اللي
 * `parseRawRowsToProducts` متوقعها (صف عنوان + صفوف بيانات).
 *
 * ليه: `parseExcelProducts` و`fetchAndParseGoogleSheet` كانوا بيقروا
 * **أول تبويب بس** (`SheetNames[0]`). لو ملف المخزون مقسوم تبويبات
 * (منزلي / كهرباء)، التبويب التاني مكانش بيتقرأ خالص — فالأصناف بتاعته
 * متسجلة في الشيت و«مش موجودة» في التطبيق، والعدد اللي بيتزامن بيطلع
 * نص العدد الحقيقي.
 *
 * التبويبات اللي مش شيت أصناف (عنوانها مش فيه كود/اسم صنف) بتتخطى،
 * وعنوان أول تبويب صالح هو اللي بيتستخدم كمرجع للأعمدة.
 */
export function combineProductSheets(sheets: any[][][]): any[][] {
  const looksLikeProductsHeader = (row: any[]): boolean => {
    if (!Array.isArray(row)) return false;
    const sheetCells = row.map((cell) => String(cell ?? '').trim()).filter(Boolean);
    if (sheetCells.length < 3) return false;

    const norms = sheetCells.map((cell) => normalizeHeader(cell));
    const hasCode = norms.some((norm) => norm.includes('كود') || norm.includes('code') || norm.includes('barcode'));
    const hasName = norms.some(
      (norm) =>
        norm.includes('اسم') ||
        norm.includes('الصنف') ||
        norm.includes('البيان') ||
        norm.includes('name') ||
        norm.includes('item') ||
        norm.includes('product')
    );
    // لازم دليل إن ده جدول أصناف فعلاً: كود + اسم، أو اسم + سعر/رصيد.
    // من غير الشرط ده أي تبويب فيه عمود «اسم المندوب» كان بيتقرأ كأصناف.
    const hasQtyOrPrice = norms.some(
      (norm) =>
        norm.includes('سعر') ||
        norm.includes('price') ||
        norm.includes('مخزون') ||
        norm.includes('رصيد') ||
        norm.includes('كميه') ||
        norm.includes('كمية') ||
        norm.includes('شد') ||
        norm.includes('فاكتور') ||
        norm.includes('factor') ||
        norm.includes('stock') ||
        norm.includes('qty')
    );

    return (hasCode && hasName) || (hasName && hasQtyOrPrice) || (hasCode && hasQtyOrPrice);
  };

  const findHeaderIndex = (rows: any[][]): number => {
    for (let i = 0; i < Math.min(rows.length, 5); i++) {
      if (looksLikeProductsHeader(rows[i])) return i;
    }
    return -1;
  };

  let canonicalHeader: any[] | null = null;
  const dataRows: any[][] = [];

  sheets.forEach((rows) => {
    if (!Array.isArray(rows) || rows.length === 0) return;
    const headerIndex = findHeaderIndex(rows);
    if (headerIndex === -1) return;
    if (!canonicalHeader) canonicalHeader = rows[headerIndex];
    dataRows.push(...rows.slice(headerIndex + 1));
  });

  if (!canonicalHeader) return [];
  return [canonicalHeader as any[], ...dataRows];
}

/**
 * Fetch the whole workbook as XLSX so every sector tab is read, not just gid=0.
 * Falls back to null when the file is not public.
 */
async function fetchGoogleSheetsWorkbook(sheetId: string): Promise<any | null> {
  try {
    const response = await fetch(
      `https://docs.google.com/spreadsheets/d/${sheetId}/export?format=xlsx`
    );
    if (!response.ok) return null;
    const buffer = await response.arrayBuffer();
    if (!buffer || buffer.byteLength < 128) return null;
    return XLSX.read(new Uint8Array(buffer), { type: 'array' });
  } catch {
    return null;
  }
}

/**
 * Smart Excel / CSV file parser for Dream Distribution product inventory
 */
export async function parseExcelProducts(file: File): Promise<{
  products: Product[];
  errors: string[];
  totalRows: number;
}> {
  return new Promise((resolve) => {
    const reader = new FileReader();

    reader.onload = (e) => {
      try {
        const buffer = e.target?.result as ArrayBuffer;
        const workbook = parseExcelOrCsvBuffer(buffer, file.name);

        // كل التبويبات مش أول واحد بس: ملف المخزون ممكن يكون مقسوم
        // (منزلي / كهرباء)، وأول تبويب لوحده كان بيخلي نص الأصناف بره النظام.
        const sheetRows = workbook.SheetNames.map(
          (name) => XLSX.utils.sheet_to_json(workbook.Sheets[name], { header: 1, defval: '' }) as any[][]
        );
        const rawRows: any[] = combineProductSheets(sheetRows);
        const result = parseRawRowsToProducts(rawRows);
        resolve({
          ...result,
          errors:
            result.products.length === 0
              ? [...result.errors, `تم فحص ${workbook.SheetNames.length} تبويب في الملف.`]
              : result.errors,
        });
      } catch (err: any) {
        resolve({
          products: [],
          errors: [`فشل في قراءة الملف: ${err?.message || 'خطأ غير معروف'}`],
          totalRows: 0,
        });
      }
    };

    reader.onerror = () => {
      resolve({
        products: [],
        errors: ['حدث خطأ أثناء قراءة الملف من الجهاز'],
        totalRows: 0,
      });
    };

    reader.readAsArrayBuffer(file);
  });
}

/**
 * Fetch and parse data live from Google Sheets URL
 */
export async function fetchAndParseGoogleSheet(googleSheetUrlOrId: string): Promise<{
  products: Product[];
  errors: string[];
  totalRows: number;
}> {
  const csvUrl = buildGoogleSheetsPublicCsvUrl(googleSheetUrlOrId);
  if (!csvUrl) {
    return {
      products: [],
      errors: ['رابط Google Sheets غير صالح. يرجى التأكد من نسخ رابط الشيت كاملاً.'],
      totalRows: 0,
    };
  }

  // لو المستخدم حدّد تبويب معيّن في الرابط (gid) بنحترمه ونقرأه هو بس.
  const hasExplicitTab = /[#&?]gid=\d+/.test(googleSheetUrlOrId);
  const { sheetId } = extractGoogleSpreadsheetId(googleSheetUrlOrId);

  try {
    // المسار الأساسي: نحمّل الملف كامل (xlsx) ونقرأ **كل التبويبات**.
    // الـCSV بيرجّع تبويب واحد بس (gid)، وده كان بيخلي أصناف التبويب
    // التاني (كهرباء مثلاً) بره النظام نهائيًا.
    if (sheetId && !hasExplicitTab) {
      const workbook = await fetchGoogleSheetsWorkbook(sheetId);
      if (workbook) {
        const sheetRows = workbook.SheetNames.map(
          (name: string) => XLSX.utils.sheet_to_json(workbook.Sheets[name], { header: 1, defval: '' }) as any[][]
        );
        const combined = combineProductSheets(sheetRows);
        const parsed = parseRawRowsToProducts(combined);
        if (parsed.products.length > 0) return parsed;
      }
    }

    const response = await fetch(csvUrl);
    if (!response.ok) {
      throw new Error(`تعذر جلب الشيت (كود ${response.status}). يرجى التأكد من أن الشيت منشور للعامة (Anyone with the link can view).`);
    }

    const arrayBuffer = await response.arrayBuffer();
    const csvText = decodeBufferSmart(arrayBuffer).replace(/^\uFEFF/, '');
    if (!csvText || csvText.trim().length === 0) {
      throw new Error('تم جلب الشيت لكنه لا يحتوي على أي بيانات.');
    }

    const workbook = XLSX.read(csvText, { type: 'string', codepage: 65001 });
    const firstSheetName = workbook.SheetNames[0];
    const worksheet = workbook.Sheets[firstSheetName];
    const rawRows: any[] = XLSX.utils.sheet_to_json(worksheet, { header: 1, defval: '' });

    return parseRawRowsToProducts(rawRows);
  } catch (err: any) {
    return {
      products: [],
      errors: [err.message || 'فشل الاتصال بـ Google Sheets'],
      totalRows: 0,
    };
  }
}

/**
 * بناء ملف Excel للفاتورة — شيت واحد نضيف فقط (أصناف الفاتورة + الإجمالي + الموقف المالي + تعليق المندوب).
 * (التصدير الخاص بنظام الـ ERP له دالة منفصلة: exportInvoiceForERP)
 */
export function buildInvoiceExcelWorkbook(invoice: Invoice): XLSX.WorkBook {
  const wb = XLSX.utils.book_new();
  // اتجاه الورقة من اليمين لليسار — لازم على مستوى المصنّف (Workbook.Views)
  // عشان xlsx-js-style يكتب <sheetView rightToLeft="1"/> فعلًا.
  wb.Workbook = { Views: [{ RTL: true }] };

  const {
    debtBefore,
    debtAfter,
    creditLimit,
    isExceeded,
    requiredDown,
    matchedCustomer,
  } = resolveCustomerFinancials(invoice);

  const resolvedCustomerCode = resolveSafeCustomerCode(invoice, matchedCustomer);

  const navy = '0F2942';
  const slateBlue = '1E3A5F';
  const gold = 'C88A2B';
  const paleGold = 'FEF3C7';
  const paleBlue = 'F8FAFC';
  const zebra = 'EEF2F7';
  const borderColor = 'B9C4D1';
  const greenFill = 'DCFCE7';
  const greenText = '166534';
  const redFill = 'FEE2E2';
  const redText = '991B1B';

  const border = {
    top: { style: 'thin', color: { rgb: borderColor } },
    bottom: { style: 'thin', color: { rgb: borderColor } },
    left: { style: 'thin', color: { rgb: borderColor } },
    right: { style: 'thin', color: { rgb: borderColor } }
  };

  const statusText = isExceeded
    ? '⚠ العميل تجاوز الحد الائتماني المعتمد — يلزم سداد دفعة نقدية قبل الصرف'
    : '✔ الحساب سليم والمديونية داخل الحد الائتماني المعتمد';

  const lastColumn = 9;
  const rows: any[][] = [];
  const merges: XLSX.Range[] = [];
  const rowStyles: Record<number, Array<Record<string, unknown>>> = {};

  const mergeRow = (rowIdx: number, text: string, style: Record<string, unknown>) => {
    const arr: any[] = [];
    for (let c = 0; c <= lastColumn; c += 1) arr.push(c === 0 ? text : '');
    rows.push(arr);
    merges.push({ s: { r: rowIdx, c: 0 }, e: { r: rowIdx, c: lastColumn } });
    rowStyles[rowIdx] = new Array(lastColumn + 1).fill(0).map(() => ({ ...style }));
  };

  // 1) البانر الرئيسي
  mergeRow(rows.length, 'شركة دريم للتجارة والتوزيع - مجموعة الطنطاوي (TANTAWY GROUP)', {
    font: { bold: true, sz: 16, color: { rgb: 'FFFFFF' } },
    fill: { fgColor: { rgb: navy } },
    alignment: { horizontal: 'center', vertical: 'center' }
  });
  // 2) سطر الفاتورة
  mergeRow(rows.length, `${invoiceIssueGate(invoice).allowed ? 'فاتورة مبيعات إلكترونية معتمدة' : 'أمر بيع مبدئي (ليس فاتورة معتمدة)'} رقم: ${invoice.invoiceNumber} — ${invoice.date} ${invoice.time || ''}`, {
    font: { bold: true, sz: 12, color: { rgb: 'FFFFFF' } },
    fill: { fgColor: { rgb: slateBlue } },
    alignment: { horizontal: 'center', vertical: 'center' }
  });
  rows.push([]);
  // 4) بيانات العميل
  mergeRow(
    rows.length,
    `العميل: ${invoice.customerName}   |   كود العميل: ${resolvedCustomerCode}   |   الهاتف: ${invoice.customerPhone || '---'}`,
    { font: { bold: true, sz: 11 }, fill: { fgColor: { rgb: paleBlue } }, alignment: { horizontal: 'right', vertical: 'center', wrapText: true } }
  );
  // 5) بيانات الفاتورة
  mergeRow(
    rows.length,
    `الفرع: ${invoice.branchName}   |   المندوب: ${invoice.repName}   |   طريقة السداد: ${invoice.paymentMethod}`,
    { font: { bold: true, sz: 11 }, fill: { fgColor: { rgb: paleBlue } }, alignment: { horizontal: 'center', vertical: 'center', wrapText: true } }
  );
  rows.push([]);
  // 7) عنوان الموقف المالي
  mergeRow(rows.length, 'الموقف المالي للعميل', {
    font: { bold: true, sz: 12, color: { rgb: 'FFFFFF' } },
    fill: { fgColor: { rgb: navy } },
    alignment: { horizontal: 'center', vertical: 'center' }
  });

  const finLabelStyle = {
    font: { bold: true, sz: 11, color: { rgb: slateBlue } },
    fill: { fgColor: { rgb: paleGold } },
    alignment: { horizontal: 'right', vertical: 'center' },
    border
  };
  const finValueStyle = {
    font: { bold: true, sz: 11, color: { rgb: '1F2937' } },
    fill: { fgColor: { rgb: 'FFFFFF' } },
    alignment: { horizontal: 'center', vertical: 'center' },
    border,
    numFmt: '#,##0.00'
  };
  const finRowStyle = (label1: string, value1: number, label2: string, value2: number) => {
    const idx = rows.length;
    rows.push([label1, '', value1, label2, '', value2, '', '', '', '']);
    merges.push({ s: { r: idx, c: 0 }, e: { r: idx, c: 1 } });
    merges.push({ s: { r: idx, c: 3 }, e: { r: idx, c: 4 } });
    merges.push({ s: { r: idx, c: 5 }, e: { r: idx, c: 6 } });
    rowStyles[idx] = [
      { ...finLabelStyle }, { ...finLabelStyle },
      { ...finValueStyle },
      { ...finLabelStyle }, { ...finLabelStyle },
      { ...finValueStyle }, { ...finValueStyle },
      { font: { sz: 11 }, fill: { fgColor: { rgb: 'FFFFFF' } } },
      { font: { sz: 11 }, fill: { fgColor: { rgb: 'FFFFFF' } } },
      { font: { sz: 11 }, fill: { fgColor: { rgb: 'FFFFFF' } } }
    ];
  };
  finRowStyle('المديونية السابقة:', debtBefore, 'صافي هذه الفاتورة:', invoice.estimatedGrandTotal);
  finRowStyle('المديونية بعد الفاتورة:', debtAfter, 'الحد الائتماني المعتمد:', creditLimit);
  finRowStyle('الدفعة المطلوب تحصيلها فوراً:', isExceeded ? requiredDown : 0, 'عدد أصناف الفاتورة:', invoice.items.length);

  // 11) شريط حالة الائتمان
  mergeRow(rows.length, statusText, {
    font: { bold: true, sz: 11, color: { rgb: isExceeded ? redText : greenText } },
    fill: { fgColor: { rgb: isExceeded ? redFill : greenFill } },
    alignment: { horizontal: 'center', vertical: 'center' }
  });
  rows.push([]);

  // 13) رأس جدول الأصناف — الأعمدة: م، كود الصنف، الكود الموحد، اسم المنتج، كرتون، شدة، قطع، إجمالي القطع، سعر الكرتونة، الإجمالي النهائي
  const tableHeaders = [
    'م',
    'كود الصنف',
    'الكود الموحد',
    'اسم المنتج',
    'كرتون',
    'شدة',
    'قطع',
    'إجمالي القطع',
    'سعر الوحدة',
    'الإجمالي النهائي'
  ];
  const headerRowIdx = rows.length;
  rows.push(tableHeaders);
  // تنسيق رأس الجدول: كحلي + أبيض عريض + حدود + توسيط (كان بيطلع أبيض بلا أي لون)
  rowStyles[headerRowIdx] = tableHeaders.map((_, c) => ({
    font: { bold: true, sz: 11, color: { rgb: 'FFFFFF' } },
    fill: { fgColor: { rgb: navy } },
    alignment: { horizontal: 'center', vertical: 'center', wrapText: true },
    border: {
      top: { style: 'thin', color: { rgb: 'FFFFFF' } },
      bottom: { style: 'thin', color: { rgb: 'FFFFFF' } },
      left: { style: 'thin', color: { rgb: 'FFFFFF' } },
      right: { style: 'thin', color: { rgb: 'FFFFFF' } },
    },
    ...(c === 3 ? { alignment: { horizontal: 'right', vertical: 'center', wrapText: true } } : {}),
  }));

  const itemRowIdxs: number[] = [];
  invoice.items.forEach((item, index) => {
    const cartonQty = item.cartonQuantity || 1;
    const cCount = item.cartonCount || 0;
    const pCount = item.pieceCount || 0;
    const saleUnit = String(item.saleUnit || 'كرتونة');
    // الطقم زي الكرتونة: إجمالي القطع = عدد الأطقم × الشدة + القطع المفردة.
    const qtyFactor = cartonQty;
    const totalPcs = item.totalUnits || item.totalPieces || cCount * qtyFactor + pCount;
    const netValue = item.netTotal ?? item.totalPrice ?? item.totalBeforeTax;
    // سعر الوحدة اللي بتتباع:
    //   طقم   → سعر الطقم (appliedPrice) — مش سعر القطعة المخزّن في pricePerPiece
    //   قطعة  → سعر القطعة
    //   كرتونة → سعر الكرتونة
    const unitPrice =
      saleUnit === 'طقم'
        ? Number(item.appliedPrice || item.pricePerCarton || 0)
        : saleUnit === 'قطعة'
          ? Number(
              item.pricePerPiece ||
                (qtyFactor > 0 ? Number(item.appliedPrice || 0) / qtyFactor : 0),
            )
          : Number(item.appliedPrice || item.pricePerCarton || 0);
    const row = [
      index + 1,
      cleanProductCode(item.productCode),
      item.unifiedCode || (item.product as any)?.unifiedCode || '---',
      `${item.productName} — ${saleUnit}`,
      cCount,
      cartonQty,
      pCount,
      totalPcs,
      unitPrice,
      netValue
    ];
    const zebraFill = index % 2 === 1 ? { fgColor: { rgb: zebra } } : { fgColor: { rgb: 'FFFFFF' } };
    const styles = [
      { alignment: { horizontal: 'center', vertical: 'center' }, border, font: { sz: 11 }, fill: zebraFill },
      { alignment: { horizontal: 'center', vertical: 'center' }, border, font: { sz: 11 }, fill: zebraFill, numFmt: '@' },
      { alignment: { horizontal: 'center', vertical: 'center' }, border, font: { sz: 11 }, fill: zebraFill, numFmt: '@' },
      { alignment: { horizontal: 'center', vertical: 'center' }, border, font: { sz: 11 }, fill: zebraFill, numFmt: '#,##0' },
      { alignment: { horizontal: 'center', vertical: 'center' }, border, font: { sz: 11 }, fill: zebraFill, numFmt: '#,##0' },
      { alignment: { horizontal: 'center', vertical: 'center' }, border, font: { sz: 11 }, fill: zebraFill, numFmt: '#,##0' },
      { alignment: { horizontal: 'center', vertical: 'center' }, border, font: { sz: 11, bold: true }, fill: zebraFill, numFmt: '#,##0' },
      { alignment: { horizontal: 'center', vertical: 'center' }, border, font: { sz: 11 }, fill: zebraFill, numFmt: '#,##0.00' },
      { alignment: { horizontal: 'center', vertical: 'center' }, border, font: { sz: 11, bold: true }, fill: zebraFill, numFmt: '#,##0.00' }
    ];
    const idx = rows.length;
    rows.push(row);
    itemRowIdxs.push(idx);
    rowStyles[idx] = styles;
  });

  // ─── صفوف الإجمالي ───────────────────────────────────────────────
  const totalRow = (label: string, value: number, highlight = false) => {
    const idx = rows.length;
    const arr: any[] = [];
    for (let c = 0; c <= lastColumn; c += 1) arr.push(c === 8 ? label : c === 9 ? value : '');
    rows.push(arr);
    const fill = { fgColor: { rgb: highlight ? paleGold : paleBlue } };
    rowStyles[idx] = new Array(lastColumn + 1).fill(0).map((_, c) => ({
      font: { bold: true, sz: highlight ? 13 : 12, color: { rgb: highlight ? '7C4A03' : slateBlue } },
      fill,
      border,
      alignment: { horizontal: c === 9 ? 'center' : 'right', vertical: 'center' },
      numFmt: c === 9 ? '#,##0.00' : undefined
    }));
  };
  rows.push([]);
  totalRow(invoice.discountAmount > 0 ? 'إجمالي البضاعة قبل الخصم:' : 'إجمالي البضاعة:', invoice.subtotal);
  if (invoice.discountAmount > 0) {
    totalRow(`إجمالي الخصم التجاري (${invoice.discountPercentage}%):`, -invoice.discountAmount);
  }
  totalRow('الإجمالي النهائي المطلوب سداده (الصافي):', invoice.estimatedGrandTotal, true);
  rows.push([]);

  // ─── تعليق المندوب (التعليق) + الملاحظات ─────────────────────────
  const commentRow = (label: string, value: string) => {
    const idx = rows.length;
    const arr: any[] = [];
    for (let c = 0; c <= lastColumn; c += 1) arr.push(c === 0 ? label : c === 2 ? value : '');
    rows.push(arr);
    merges.push({ s: { r: idx, c: 0 }, e: { r: idx, c: 1 } });
    merges.push({ s: { r: idx, c: 2 }, e: { r: idx, c: lastColumn } });
    rowStyles[idx] = new Array(lastColumn + 1).fill(0).map((_, c) => ({
      font: { sz: 11, bold: c <= 1, color: { rgb: c <= 1 ? slateBlue : '1F2937' } },
      fill: { fgColor: { rgb: c <= 1 ? paleGold : 'FFFBEB' } },
      border,
      alignment: { horizontal: c <= 1 ? 'center' : 'right', vertical: 'center', wrapText: true }
    }));
  };
  if (invoice.repComment && String(invoice.repComment).trim()) {
    commentRow('تعليق المندوب:', String(invoice.repComment).trim());
  }
  commentRow('ملاحظات الفاتورة والتسليم:', invoice.notes || 'بضاعة مستلمة كاملة وبحالة جيدة ومطابقة للمواصفات.');
  rows.push([]);

  // ─── التذييل والتوقيعات ──────────────────────────────────────────
  mergeRow(rows.length, '✨ شكرًا لتعاملكم مع شركة دريم للتجارة والتوزيع - مجموعة الطنطاوي ❤️', {
    font: { bold: true, sz: 12, color: { rgb: 'FFFFFF' } },
    fill: { fgColor: { rgb: gold } },
    alignment: { horizontal: 'center', vertical: 'center' }
  });
  mergeRow(rows.length, `خدمة العملاء والشكاوى: ${COMPANY_INFO.customerService}   |   الإدارة العامة والمخازن المركزية: المنطقة الصناعية - 6 أكتوبر - الجيزة`, {
    font: { sz: 10, color: { rgb: slateBlue } },
    alignment: { horizontal: 'center', vertical: 'center' }
  });
  rows.push([]);
  mergeRow(
    rows.length,
    `التوقيعات:   العميل / المحل ........................   |   المندوب ${invoice.repName} ........................   |   أمين المخزن ........................   |   اعتماد الإدارة ........................`,
    { font: { sz: 10, color: { rgb: '475569' } }, alignment: { horizontal: 'center', vertical: 'center' } }
  );

  // ─── تجهيز الورقة ────────────────────────────────────────────────
  const ws = XLSX.utils.aoa_to_sheet(rows);
  ws['!merges'] = merges;
  ws['!autofilter'] = { ref: `A${headerRowIdx + 1}:${XLSX.utils.encode_col(lastColumn)}${itemRowIdxs[itemRowIdxs.length - 1] + 1}` };
  // هوامش الطباعة (مدعومة في الكاتب) — بتخلي الشيت يطلع مظبوط على A4
  ws['!margins'] = { left: 0.35, right: 0.35, top: 0.45, bottom: 0.45, header: 0.2, footer: 0.2 };
  ws['!cols'] = [
    { wch: 6 },   // م
    { wch: 16 },  // كود الصنف
    { wch: 14 },  // الكود الموحد
    { wch: 40 },  // اسم المنتج
    { wch: 10 },  // كرتون
    { wch: 10 },  // شدة
    { wch: 10 },  // قطع
    { wch: 13 },  // إجمالي القطع
    { wch: 15 },  // سعر كرتونة
    { wch: 17 }   // الإجمالي النهائي
  ];
  ws['!rows'] = rows.map((_, rowIndex) => ({
    hpt: rowIndex === 0 ? 36 : rowIndex === headerRowIdx ? 32 : rowIndex >= itemRowIdxs[0] && rowIndex <= itemRowIdxs[itemRowIdxs.length - 1] ? 26 : 24
  }));

  Object.entries(rowStyles).forEach(([rowIdxStr, styles]) => {
    const rowIdx = Number(rowIdxStr);
    styles.forEach((style, col) => {
      const cell = ws[XLSX.utils.encode_cell({ r: rowIdx, c: col })];
      if (cell) cell.s = { ...(cell.s || {}), ...style };
    });
  });

  XLSX.utils.book_append_sheet(wb, ws, 'فاتورة_مبيعات');

  return wb;
}

/**
 * Export and download invoice directly to user's device as XLSX
 */
export function exportInvoiceToExcel(invoice: Invoice): void {
  const wb = buildInvoiceExcelWorkbook(invoice);
  const safeCustomer = (invoice.customerName || 'عميل').replace(/[^\w\u0621-\u064A]/g, '_');
  XLSX.writeFile(wb, `فاتورة_دريم_طنطاوي_${invoice.invoiceNumber}_${safeCustomer}.xlsx`, { cellStyles: true });
}

/**
 * Generate Base64 string of the Excel invoice for Microsoft Power Automate / Webhook sync
 */
export function generateInvoiceExcelBase64(invoice: Invoice): string {
  const wb = buildInvoiceExcelWorkbook(invoice);
  return XLSX.write(wb, { bookType: 'xlsx', type: 'base64', cellStyles: true });
}

/**
 * Direct Dual Download: Downloads both PDF and Excel files directly to the device sequentially
 */
export async function downloadInvoiceBoth(
  invoice: Invoice,
  customCompanyInfo?: Record<string, any>
): Promise<void> {
  const { downloadInvoicePDF } = await import('./pdfService');
  // 1. Download PDF directly to rep device
  await downloadInvoicePDF(invoice, customCompanyInfo);
  // 2. Wait 600ms so mobile/desktop browsers don't block concurrent file downloads
  await new Promise((resolve) => setTimeout(resolve, 600));
  // 3. Download Excel directly to rep device
  exportInvoiceToExcel(invoice);
}

/**
 * Export Invoice specifically tailored for ERP / Accounting Main System Upload
 * Includes clean columnar data designed for direct copy-paste or automatic ERP file ingestion
 */
export function exportInvoiceForERP(invoice: Invoice): void {
  const wb = XLSX.utils.book_new();

  // Tab 1: ERP Item Details (Main import table for accounting software)
  const erpItemHeaders = [
    'رقم الفاتورة',
    'تاريخ الفاتورة',
    'كود المندوب',
    'اسم المندوب',
    'اسم الفرع',
    'كود العميل',
    'اسم العميل',
    'رقم هاتف العميل',
    'كود الصنف',
    'الكود الموحد (#)',
    'اسم الصنف',
    'اللون',
    'القسم',
    'شدة الكرتونة',
    'عدد الكراتين',
    'قطع فردية',
    'إجمالي القطع',
    'سعر الكرتونة',
    'سعر القطعة',
    'الإجمالي قبل الخصم',
    'نسبة خصم الفاتورة %',
    'قيمة الخصم للصنف',
    'الصافي النهائي',
    'مصدر الصرف',
    'طريقة الدفع',
    'حالة الفاتورة',
    'الوحدة'
  ];

  const erpItemRows = invoice.items.map((item) => {
    const cartonQty = item.cartonQuantity || 1;
    const cCount = item.cartonCount || 0;
    const pCount = item.pieceCount || 0;
    const totalPcs = item.totalUnits || (cCount * cartonQty + pCount);
    const pieceP = item.pricePerPiece || (cartonQty > 0 ? Math.round(((item.pricePerCarton || item.appliedPrice) / cartonQty) * 100) / 100 : 0);
    const unified = item.unifiedCode || (item.product as any)?.unifiedCode || '---';
    const color = item.color || item.product?.color || '---';

    return [
      invoice.invoiceNumber,
      invoice.date,
      invoice.repId || '',
      invoice.repName,
      invoice.branchName,
      invoice.customerCode || '',
      invoice.customerName,
      invoice.customerPhone || '',
      item.productCode,
      unified,
      item.productName,
      color,
      item.fulfilledFrom === 'main_warehouse' ? 'مخزن مركزي (أكتوبر)' : 'فرع',
      cartonQty,
      cCount,
      pCount,
      totalPcs,
      item.appliedPrice,
      pieceP,
      item.totalBeforeTax,
      invoice.discountPercentage || 0,
      item.discountAmount || 0,
      item.netTotal,
      item.fulfilledFrom === 'main_warehouse' ? 'المخزن المركزي - 6 أكتوبر' : invoice.branchName,
      invoice.paymentMethod,
      invoice.status,
      invoiceItemUnitLabel(item)
    ];
  });

  const wsItems = XLSX.utils.aoa_to_sheet([erpItemHeaders, ...erpItemRows]);
  wsItems['!cols'] = [
    { wch: 16 }, // رقم الفاتورة
    { wch: 14 }, // التاريخ
    { wch: 12 }, // كود المندوب
    { wch: 18 }, // اسم المندوب
    { wch: 22 }, // اسم الفرع
    { wch: 14 }, // كود العميل
    { wch: 25 }, // اسم العميل
    { wch: 16 }, // هاتف العميل
    { wch: 14 }, // كود الصنف
    { wch: 32 }, // اسم الصنف
    { wch: 14 }, // اللون
    { wch: 16 }, // القسم
    { wch: 12 }, // شدة الكرتونة
    { wch: 12 }, // عدد الكراتين
    { wch: 12 }, // قطع فردية
    { wch: 14 }, // إجمالي القطع
    { wch: 14 }, // سعر الكرتونة
    { wch: 14 }, // سعر القطعة
    { wch: 16 }, // الإجمالي قبل الخصم
    { wch: 16 }, // نسبة الخصم
    { wch: 16 }, // قيمة الخصم
    { wch: 16 }, // الصافي النهائي
    { wch: 24 }, // مصدر الصرف
    { wch: 16 }, // طريقة الدفع
    { wch: 18 }, // الحالة
    { wch: 10 }  // الوحدة
  ];
  XLSX.utils.book_append_sheet(wb, wsItems, 'أصناف_الفاتورة_للسيستم_ERP');

  // Tab 2: Header Summary (Invoice Level)
  const {
    debtBefore,
    debtAfter,
    creditLimit,
    isExceeded,
    requiredDown,
  } = resolveCustomerFinancials(invoice);

  const headerData = [
    ['رقم الفاتورة', invoice.invoiceNumber],
    ['التاريخ', `${invoice.date} ${invoice.time || ''}`],
    ['المندوب', invoice.repName],
    ['المشرف', invoice.supervisorName || 'الإدارة المركزية'],
    ['الفرع', invoice.branchName],
    ['اسم العميل', invoice.customerName],
    ['هاتف العميل', invoice.customerPhone || ''],
    ['عنوان العميل', invoice.customerAddress || ''],
    ['الرقم الضريبي للعميل', invoice.customerTaxNumber || ''],
    ['مديونية العميل السابقة', debtBefore],
    ['إجمالي المديونية بعد الفاتورة', debtAfter],
    ['الحد الائتماني المعتمد', creditLimit],
    ['حالة الحد الائتماني', isExceeded ? '⚠️ تجاوز الحد الائتماني' : '✅ ضمن الحد المسموح'],
    ['الدفعة النقدية المطلوب تحصيلها فوراً', isExceeded ? requiredDown : 0],
    ['إجمالي عدد الكراتين', invoice.totalCartons],
    ['إجمالي عدد القطع', invoice.totalPieces],
    ['إجمالي القيمة قبل الخصم', invoice.subtotal],
    ...(invoice.discountAmount > 0
      ? [['نسبة الخصم %', invoice.discountPercentage], ['قيمة الخصم الإجمالي', invoice.discountAmount]]
      : []),
    ['الصافي النهائي المستحق', invoice.estimatedGrandTotal],
    ['طريقة السداد', invoice.paymentMethod],
    ['حالة الفاتورة', invoice.status],
    ['ملاحظات الفاتورة', invoice.notes || '']
  ];
  const wsHeader = XLSX.utils.aoa_to_sheet(headerData);
  wsHeader['!cols'] = [{ wch: 22 }, { wch: 40 }];
  XLSX.utils.book_append_sheet(wb, wsHeader, 'بيانات_الفاتورة_الرئيسية');

  XLSX.writeFile(wb, `ERP_رفع_فاتورة_${invoice.invoiceNumber}_${invoice.customerName.replace(/[^\w\u0621-\u064A]/g, '_')}.xlsx`);
}

/**
 * Convert 2D array of rows to Customer list
 */
export function parseRawRowsToCustomers(rawRows: any[]): {
  customers: Customer[];
  errors: string[];
  totalRows: number;
  duplicatesCount?: number;
} {
  if (!rawRows || rawRows.length < 2) {
    return {
      customers: [],
      errors: ['الملف فارغ أو لا يحتوي على صفوف عملاء صالحة'],
      totalRows: 0,
      duplicatesCount: 0,
    };
  }

  let headerRowIndex = 0;
  for (let i = 0; i < Math.min(rawRows.length, 5); i++) {
    const row = rawRows[i];
    const hasCodeOrName = row.some((cell: any) => {
      const str = String(cell);
      return str.includes('كود') || str.includes('عميل') || str.includes('اسم') || str.includes('phone') || str.includes('محل');
    });
    if (hasCodeOrName) {
      headerRowIndex = i;
      break;
    }
  }

  const headers: string[] = rawRows[headerRowIndex].map((h: any) => String(h).trim());
  const errors: string[] = [];
  const customers: Customer[] = [];

  // Customer sheet priority columns: كود العميل | اسم العميل | الفرع التابع له | اسم المندوب | الحد الائتماني | المديونية
  const colMap: Record<string, number> = {
    code: -1,
    name: -1,
    branchName: -1,
    repName: -1,
    phone: -1,
    address: -1,
    taxNumber: -1,
    tier: -1,
    creditLimit: -1,
    balance: -1,
    totalOverdueAndDue: -1,
    overdueBalance: -1,
    dueBalance: -1,
    notes: -1,

    // Comprehensive Sales Target, Collections & Debts Sheet columns
    guaranteeDocs: -1,           // اورق الضمان
    paymentTerms: -1,            // طريقة الدفع
    activityType: -1,            // طبيعة النشاط
    governorate: -1,             // المحافظة
    district: -1,                // المركز
    route: -1,                   // الخط
    clientType: -1,              // خ/ك
    adjustments: -1,             // تعديلات
    annualTarget: -1,            // الهدف السنوي
    openingBalance2026: -1,      // اول المدة 2026
    dealt2026: -1,               // متعامل 2026
    dealEligibility: -1,         // قابل /غير
    debtStatus: -1,              // حالة دين العميل
    sales2026: -1,               // مبيعات 2026
    collections2026: -1,         // تحصيلات 2026
    sales2025: -1,               // مبيعات 2025
    collections2025: -1,         // تحصيلات 2025
    totalMonthlySales: -1,       // اجمالي المبيعات
    totalMonthlyCollections: -1, // اجمالي التحصيلات
    totalOverdue: -1,            // اجمالي المتأخرات (المستحقات التي تظهر للمندوب عند طلب طلبية)
    overdue2025: -1,             // متاخرات 2025
    overdue2026: -1,             // متاخرات 2026
    dueUntilPeriod: -1,          // مستحق حتي نهاية اغسطس / اكتوبر
    totalOverallSales: -1,       // اجمالي مبيعات
    totalOverallCollections: -1, // تحصيلات
    sales2024: -1,               // مبيعات 2024
    collections2024: -1,         // تحصيلات 2024
    sector: -1,                  // القطاع (منزلي / كهرباء / كلاهما)
  };

  const monthlySalesCols: { month: number; colIdx: number }[] = [];
  const monthlyCollectionCols: { month: number; colIdx: number }[] = [];
  let detectedDuePeriodLabel = 'مستحق حتي نهاية اغسطس';

  headers.forEach((h, idx) => {
    const norm = normalizeHeader(h);
    const rawLower = String(h).trim().toLowerCase();

    // Resolve identity columns first. Some customer sheets use compound headers
    // such as "اسم العميل / متعامل 2026"; the status matcher below must not
    // mistake that whole header for the customer's name.
    const isCustomerCodeHeader =
      rawLower === 'account' ||
      rawLower === 'account#' ||
      rawLower === 'account_id' ||
      rawLower === 'account id' ||
      norm === 'account' ||
      norm.includes('كودالعميل') ||
      norm.includes('كودالمحل') ||
      norm.includes('كودالحساب') ||
      norm.includes('رقمالعميل') ||
      norm.includes('رقمالالمحل') ||
      norm.includes('customercode') ||
      norm.includes('customerid');
    // Only accept a dedicated customer-name column. Compound headers such as
    // "اسم العميل / متعامل 2026" must not be treated as the name column,
    // otherwise the value from the status column becomes the customer name.
    const isDedicatedCustomerNameHeader =
      rawLower === 'name' ||
      norm === 'name' ||
      norm === 'اسمالعميل' ||
      norm === 'اسمالمحل' ||
      norm === 'اسمالحساب' ||
      norm === 'اسمالتاجر' ||
      norm === 'اسمالزبون' ||
      norm === 'accountname' ||
      norm === 'customername' ||
      norm === 'clientname';

    const isCustomerNameHeader = isDedicatedCustomerNameHeader &&
      !norm.includes('متعامل') &&
      !norm.includes('dealt') &&
      !norm.includes('status');

    if (isCustomerCodeHeader && colMap.code === -1) colMap.code = idx;
    if (isCustomerNameHeader && colMap.name === -1) colMap.name = idx;
  
    // 0. Explicit Account Name (Customer Target Sheet standard header)
    if (
      rawLower === 'account name' ||
      rawLower === 'accountname' ||
      rawLower === 'account_name' ||
      norm === 'accountname' ||
      norm.includes('accountname') ||
      norm === 'اسمالحساب' ||
      norm.includes('اسمالحساب')
    ) {
      if (colMap.name === -1) colMap.name = idx;
    }
    // 1. Check Sales Rep first (to prevent "اسم المندوب" from being captured as customer name)
    else if (
      norm.includes('المندوبالحالي') ||
      norm.includes('المندوبالحالى') ||
      norm.includes('اسمالمندوب') ||
      norm.includes('اسمالبائع') ||
      norm.includes('المندوبالمسؤول') ||
      norm.includes('المندوبالمسئول') ||
      norm.includes('المندوبالمشرف') ||
      norm.includes('مندوبالمبيعات') ||
      norm.includes('مسؤولالمبيعات') ||
      norm.includes('مسئولالمبيعات') ||
      norm.includes('مسوولالمبيعات') ||
      norm.includes('مسؤولالتوزيع') ||
      norm.includes('مسئولالتوزيع') ||
      norm.includes('مسؤولالخط') ||
      norm.includes('مندوبالبيع') ||
      norm.includes('كودالمندوب') ||
      norm.includes('المندوب') ||
      norm.includes('مندوب') ||
      norm.includes('بائع') ||
      norm.includes('الموزع') ||
      norm.includes('موزع') ||
      norm.includes('salesrep') ||
      norm.includes('representative') ||
      norm.includes('salesman') ||
      norm.includes('salesperson') ||
      norm.includes('repname') ||
      norm === 'rep'
    ) {
      if (colMap.repName === -1) colMap.repName = idx;
    }
    // 2. Check Branch
    else if (
      norm.includes('اسمالفرع') ||
      norm.includes('الفرع') ||
      norm.includes('فرع') ||
      norm.includes('المنطقه') ||
      norm.includes('منطقة') ||
      norm.includes('branch') ||
      norm.includes('branchname')
    ) {
      if (colMap.branchName === -1) colMap.branchName = idx;
    }
    // 3. Check Guarantee Documents (اورق الضمان)
    else if (
      norm.includes('اورقالضمان') ||
      norm.includes('اوراقالضمان') ||
      norm.includes('ورقالضمان') ||
      norm.includes('اوراقضمان') ||
      norm.includes('اورقضمان') ||
      norm.includes('سنداتالضمان') ||
      norm.includes('الضمانات') ||
      norm.includes('ضمانات') ||
      norm.includes('ضمان')
    ) {
      if (colMap.guaranteeDocs === -1) colMap.guaranteeDocs = idx;
    }
    // 4. Check Payment Terms (طريقة الدفع / فترة الائتمان)
    else if (
      norm.includes('طريقةالدفع') ||
      norm.includes('طريقهالدفع') ||
      norm.includes('طرقالدفع') ||
      norm.includes('نظامالدفع') ||
      norm.includes('شروطالدفع') ||
      norm.includes('شروطالسداد') ||
      norm.includes('طريقةالسداد') ||
      norm.includes('فترةالائتمان') ||
      norm.includes('فترهالائتمان') ||
      norm.includes('مدةالائتمان') ||
      norm.includes('مدهالائتمان') ||
      norm.includes('ايامالائتمان') ||
      norm.includes('فترةالسداد') ||
      norm.includes('فترهالسداد') ||
      norm.includes('مدةالسداد') ||
      norm.includes('مدهالسداد') ||
      norm.includes('paymentterms') ||
      norm.includes('paymentmethod')
    ) {
      if (colMap.paymentTerms === -1) colMap.paymentTerms = idx;
    }
    // 5. Check Activity Type (طبيعة النشاط)
    else if (
      norm.includes('طبيعةالنشاط') ||
      norm.includes('طبيعهالنشاط') ||
      norm.includes('نوعالنشاط') ||
      norm.includes('مجالالنشاط') ||
      norm.includes('النشاط') ||
      norm.includes('نشاط') ||
      norm.includes('activitytype') ||
      norm.includes('activity')
    ) {
      if (colMap.activityType === -1) colMap.activityType = idx;
    }
    // 6. Check Governorate (المحافظة)
    else if (
      norm.includes('المحافظة') ||
      norm.includes('المحافظه') ||
      norm.includes('محافظة') ||
      norm.includes('محافظه') ||
      norm.includes('governorate')
    ) {
      if (colMap.governorate === -1) colMap.governorate = idx;
    }
    // 7. Check District / Center (المركز)
    else if (
      norm === 'المركز' ||
      norm === 'مركز' ||
      norm.includes('المركز') ||
      norm.includes('مركز') ||
      norm === 'الحي' ||
      norm.includes('district')
    ) {
      if (colMap.district === -1) colMap.district = idx;
    }
    // 8. Check Route / Line (الخط)
    else if (
      norm === 'الخط' ||
      norm === 'خط' ||
      norm.includes('الخط') ||
      norm.includes('خطالسير') ||
      norm.includes('خطالتوزيع') ||
      norm.includes('route') ||
      norm.includes('line')
    ) {
      if (colMap.route === -1) colMap.route = idx;
    }
    // 9. Check Client Classification (خ/ك)
    else if (
      norm === 'خ/ك' ||
      norm === 'خك' ||
      norm.includes('خ/ك') ||
      norm.includes('خاص/كبار') ||
      norm.includes('خاصكبار') ||
      norm.includes('كبارعملاء') ||
      norm.includes('كبارالعملاء') ||
      norm.includes('فئةالعميل') ||
      norm.includes('فئهالعميل')
    ) {
      if (colMap.clientType === -1) colMap.clientType = idx;
    }
    // 10. Check Adjustments (تعديلات)
    else if (
      norm.includes('تعديلات') ||
      norm.includes('تعديلالهدف') ||
      norm.includes('تعديل') ||
      norm.includes('adjustment')
    ) {
      if (colMap.adjustments === -1) colMap.adjustments = idx;
    }
    // 11. Check Annual Target (الهدف السنوي)
    else if (
      norm.includes('الهدفالسنوي') ||
      norm.includes('الهدفالسنوى') ||
      norm.includes('الهدفالسنوي2026') ||
      norm.includes('هدفسنوي') ||
      norm.includes('تارجتسنوي') ||
      norm.includes('الهدف') ||
      norm.includes('annualtarget') ||
      norm === 'target'
    ) {
      if (colMap.annualTarget === -1) colMap.annualTarget = idx;
    }
    // 12. Check Opening Balance 2026 (اول المدة 2026)
    else if (
      norm.includes('اولالمده2026') ||
      norm.includes('اولالمدة2026') ||
      norm.includes('اولالمده') ||
      norm.includes('اولالمدة') ||
      norm.includes('رصيداولالمدة') ||
      norm.includes('رصيداولالمده') ||
      norm.includes('رصيدافتتاحي2026') ||
      norm.includes('openingbalance')
    ) {
      if (colMap.openingBalance2026 === -1) colMap.openingBalance2026 = idx;
    }
    // 13. Deal Eligibility (قابل /غير) — checked BEFORE the dealt column on purpose:
    // a header like "قابل / غير متعامل" contains "متعامل", and the looser dealt
    // matcher below would claim it and the eligibility column would be lost.
    else if (
      norm.includes('قابل/غير') ||
      norm.includes('قابلغير') ||
      norm.includes('قابل/غيرقابل') ||
      norm.includes('قابليةالتعامل') ||
      norm.includes('صلاحيةالتعامل') ||
      norm.includes('eligib')
    ) {
      if (colMap.dealEligibility === -1) colMap.dealEligibility = idx;
    }
    // 14. Check Dealt in 2026 (متعامل 2026)
    else if (
      norm.includes('متعامل2026') ||
      norm.includes('تعامل2026') ||
      norm.includes('متعامل') ||
      norm.includes('حالةالتعامل') ||
      norm.includes('حالهالتعامل')
    ) {
      if (colMap.dealt2026 === -1) colMap.dealt2026 = idx;
    }
    // 15. Check Customer Debt Status (حالة دين العميل)
    else if (
      norm.includes('حالهدينالعميل') ||
      norm.includes('حالةدينالعميل') ||
      norm.includes('حالهدين') ||
      norm.includes('حالةدين') ||
      norm.includes('موقفالدين') ||
      norm.includes('وضعالدين') ||
      norm.includes('debtstatus')
    ) {
      if (colMap.debtStatus === -1) colMap.debtStatus = idx;
    }
    // 16. Check Year 2026 Sales & Collections (مبيعات 2026 / تحصيلات 2026 / مبيعات 26 / تحصيلات 26)
    else if ((norm.includes('2026') || norm.endsWith('26')) && (norm.includes('مبيعات') || norm.includes('بيعات') || norm.includes('بيع') || norm.includes('sales'))) {
      if (colMap.sales2026 === -1) colMap.sales2026 = idx;
      if (colMap.totalMonthlySales === -1) colMap.totalMonthlySales = idx;
      if (colMap.totalOverallSales === -1) colMap.totalOverallSales = idx;
    } else if ((norm.includes('2026') || norm.endsWith('26')) && (norm.includes('تحصيل') || norm.includes('تحصيلات') || norm.includes('سداد') || norm.includes('سدادات') || norm.includes('collections'))) {
      if (colMap.collections2026 === -1) colMap.collections2026 = idx;
      if (colMap.totalMonthlyCollections === -1) colMap.totalMonthlyCollections = idx;
      if (colMap.totalOverallCollections === -1) colMap.totalOverallCollections = idx;
    }
    // 16b. Check Year 2025 Sales & Collections (مبيعات 2025 / تحصيلات 2025)
    else if (norm.includes('2025') && (norm.includes('مبيعات') || norm.includes('بيعات') || norm.includes('بيع'))) {
      if (colMap.sales2025 === -1) colMap.sales2025 = idx;
    } else if (norm.includes('2025') && (norm.includes('تحصيل') || norm.includes('تحصيلات') || norm.includes('سداد'))) {
      if (colMap.collections2025 === -1) colMap.collections2025 = idx;
    }
    // 16c. Check Year 2024 Sales & Collections (مبيعات 2024 / تحصيلات 2024)
    else if (norm.includes('2024') && (norm.includes('مبيعات') || norm.includes('بيع'))) {
      if (colMap.sales2024 === -1) colMap.sales2024 = idx;
    } else if (norm.includes('2024') && (norm.includes('تحصيل') || norm.includes('تحصيلات'))) {
      if (colMap.collections2024 === -1) colMap.collections2024 = idx;
    }
    // 17. Check Overdue 2025 & Overdue 2026 (متاخرات 2025 / متاخرات 2026)
    else if ((norm.includes('متاخرات') || norm.includes('متاخر')) && norm.includes('2025')) {
      if (colMap.overdue2025 === -1) colMap.overdue2025 = idx;
    } else if ((norm.includes('متاخرات') || norm.includes('متاخر')) && norm.includes('2026')) {
      if (colMap.overdue2026 === -1) colMap.overdue2026 = idx;
    }
    // 18. Check Due Until Period (مستحق حتي نهاية اكتوبر / مستحق حتي نهاية اغسطس)
    else if (
      norm.includes('مستحقحتي') ||
      norm.includes('مستحقحتى') ||
      (norm.includes('مستحق') && (norm.includes('نهايه') || norm.includes('نهاية') || norm.includes('اكتوبر') || norm.includes('أكتوبر') || norm.includes('اغسطس')))
    ) {
      if (colMap.dueUntilPeriod === -1) {
        colMap.dueUntilPeriod = idx;
        detectedDuePeriodLabel = h.trim();
      }
    }
    // 19. Check Total Overdue & Due (اجمالي المتأخرات / إجمالي المستحقات / المستحقات الواجبة)
    else if (
      norm === 'اجماليالمتاخرات' ||
      norm === 'اجماليمتاخرات' ||
      norm.includes('اجماليالمتاخرات') ||
      norm.includes('اجماليمتاخرات') ||
      (norm.includes('اجمالي') && norm.includes('متاخر')) ||
      norm === 'المتاخرات' ||
      norm === 'متاخرات' ||
      norm === 'المستحقات' ||
      norm === 'مستحقات' ||
      norm === 'المستحق' ||
      norm === 'مستحق' ||
      norm.includes('اجماليالمستحق') ||
      norm.includes('اجماليالمستحقات') ||
      norm.includes('المستحقاتالواجبه') ||
      norm.includes('المستحقاتالواجبة') ||
      norm.includes('مستحقات') ||
      norm.includes('مستحق') ||
      norm.includes('المستحق') ||
      norm.includes('المستحقالسداد') ||
      norm.includes('واجبةالسداد') ||
      norm.includes('واجبةالسداد') ||
      norm.includes('واجبسداد') ||
      norm.includes('واجباتالسداد') ||
      norm.includes('مستحقواجب') ||
      norm.includes('totaloverdue') ||
      norm.includes('overdue') ||
      norm.includes('totaldues') ||
      norm.includes('totaldue') ||
      norm === 'dues' ||
      norm === 'due' ||
      norm.includes('المتبقي') ||
      norm.includes('متبقي')
    ) {
      // عمود «إجمالي المستحقات» بالاسم ده هو مصدر رقم «المستحق» دايمًا، حتى لو
      // فيه عمود تاني قبله فيه كلمة «متأخرات» أو «مستحق» أو «متبقي».
      // (قبل كده أول عمود يطابق أي كلمة من دول كان بياخد المكان.)
      const isExplicitTotalDues = norm.includes('اجماليالمستحقات') || norm.includes('اجماليالمستحق');
      if (isExplicitTotalDues) {
        colMap.totalOverdueAndDue = idx;
        colMap.overdueBalance = idx;
      }
      if (colMap.totalOverdue === -1) colMap.totalOverdue = idx;
      if (colMap.totalOverdueAndDue === -1) colMap.totalOverdueAndDue = idx;
      if (colMap.overdueBalance === -1) colMap.overdueBalance = idx;
    }
    // 20. Check Total Sales (اجمالي المبيعات / اجمالي بيعات / مبيعات)
    else if (
      norm === 'اجماليمبيعات' ||
      norm === 'اجماليالمبيعات' ||
      norm === 'اجماليبيعات' ||
      norm === 'الاجماليبيعات' ||
      norm === 'اجماليالبيعات' ||
      norm === 'الاجماليمبيعات' ||
      (norm.includes('اجمالي') && (norm.includes('مبيعات') || norm.includes('بيعات') || norm.includes('بيع'))) ||
      (norm.includes('مجموع') && (norm.includes('مبيعات') || norm.includes('بيعات') || norm.includes('بيع'))) ||
      norm.includes('مبيعاتالسنه') ||
      norm.includes('مبيعاتالسنة') ||
      norm.includes('بيعاتالسنه') ||
      norm.includes('بيعاتالسنة') ||
      norm === 'مبيعات' ||
      norm === 'المبيعات' ||
      norm === 'بيعات' ||
      norm === 'البيعات' ||
      norm === 'totalsales'
    ) {
      if (colMap.totalMonthlySales === -1) colMap.totalMonthlySales = idx;
      if (colMap.totalOverallSales === -1) colMap.totalOverallSales = idx;
      if (colMap.sales2026 === -1) colMap.sales2026 = idx;
    }
    // 21. Check Total Collections (تحصيلات / اجمالي التحصيلات / اجمالي تحصيل / تحصيل)
    else if (
      norm === 'تحصيلات' ||
      norm === 'التحصيلات' ||
      norm === 'تحصيل' ||
      norm === 'التحصيل' ||
      norm === 'سداد' ||
      norm === 'السداد' ||
      norm === 'اجماليالتحصيلات' ||
      norm === 'اجماليتحصيلات' ||
      norm === 'اجماليالتحصيل' ||
      norm === 'اجماليتحصيل' ||
      norm === 'الاجماليتحصيل' ||
      norm === 'الاجماليالتحصيل' ||
      (norm.includes('اجمالي') && (norm.includes('تحصيل') || norm.includes('سداد'))) ||
      (norm.includes('مجموع') && (norm.includes('تحصيل') || norm.includes('سداد'))) ||
      norm.includes('تحصيلالسنه') ||
      norm.includes('تحصيلالسنة') ||
      norm.includes('تحصيلاتالسنه') ||
      norm.includes('تحصيلاتالسنة') ||
      norm === 'totalcollections'
    ) {
      if (colMap.totalMonthlyCollections === -1) colMap.totalMonthlyCollections = idx;
      if (colMap.totalOverallCollections === -1) colMap.totalOverallCollections = idx;
      if (colMap.collections2026 === -1) colMap.collections2026 = idx;
    }
    // 22. Check Credit Limit (الحد الائتماني) — exclude credit-period/days/ratio/exceed columns
    else if (
      !norm.includes('فتره') &&
      !norm.includes('فترة') &&
      !norm.includes('مده') &&
      !norm.includes('مدة') &&
      !norm.includes('ايام') &&
      !norm.includes('يوم') &&
      !norm.includes('شروط') &&
      !norm.includes('تجاوز') &&
      !norm.includes('نسبه') &&
      !norm.includes('نسبة') &&
      !norm.includes('period') &&
      !norm.includes('day') &&
      !norm.includes('term') &&
      !norm.includes('duration') &&
      !norm.includes('ratio') &&
      !norm.includes('exceed') &&
      (
        norm.includes('حدائتمان') ||
        norm.includes('حدالائتمان') ||
        norm.includes('الحدالائتماني') ||
        norm.includes('الحدالائتمانى') ||
        norm.includes('الحدالائتمان') ||
        norm.includes('الحدالمسموح') ||
        norm.includes('الحدالمسموحبه') ||
        norm.includes('سقفالائتمان') ||
        norm.includes('الائتمانالمعتمد') ||
        norm.includes('حدالبيعالاجل') ||
        norm.includes('حدالدين') ||
        norm.includes('حدالاجل') ||
        norm.includes('حدالآجل') ||
        norm.includes('حدالكريديت') ||
        norm === 'ائتمان' ||
        norm === 'الائتمان' ||
        norm === 'كريديت' ||
        norm.includes('creditlimit') ||
        norm.includes('maxcredit')
      )
    ) {
      if (colMap.creditLimit === -1) colMap.creditLimit = idx;
    }
    // 23. Check Balance / Debt (المديونية / الرصيد)
    else if (
      norm.includes('المديونيةالسابقة') ||
      norm.includes('المديونيهالسابقه') ||
      norm.includes('المديونيةالحالية') ||
      norm.includes('المديونيهالحاليه') ||
      norm.includes('مديونيةسابقة') ||
      norm.includes('مديونيهسابقه') ||
      norm.includes('مديونيةالعميل') ||
      norm.includes('مديونيهالعميل') ||
      norm.includes('اجماليالمديونية') ||
      norm.includes('اجماليالمديونيه') ||
      norm.includes('المديونية') ||
      norm.includes('المديونيه') ||
      norm.includes('مديونية') ||
      norm.includes('مديونيه') ||
      norm.includes('الرصيدالافتتاحي') ||
      norm.includes('رصيدافتتاحي') ||
      norm.includes('الرصيدالسابق') ||
      norm.includes('رصيدسابق') ||
      norm.includes('الرصيدالحالي') ||
      norm.includes('رصيدحالي') ||
      norm.includes('رصيدالعميل') ||
      norm.includes('حسابالعميل') ||
      norm.includes('صافيالحساب') ||
      norm.includes('اجماليالحساب') ||
      norm.includes('المستحق') ||
      norm.includes('مستحق') ||
      norm.includes('المتبقي') ||
      norm.includes('متبقي') ||
      norm.includes('الرصيد') ||
      norm.includes('رصيد') ||
      norm.includes('حساب') ||
      norm.includes('عليه') ||
      norm.includes('دائن') ||
      norm.includes('مدين') ||
      norm.includes('اجماليمدين') ||
      norm.includes('رصيددائن') ||
      norm.includes('رصيدمدين') ||
      norm.includes('مديونيهعليه') ||
      norm.includes('مديونيةعليه') ||
      norm.includes('عليهالعميل') ||
      norm.includes('الديون') ||
      norm.includes('ديون') ||
      norm.includes('currentbalance') ||
      norm.includes('prevbalance') ||
      norm.includes('previousbalance') ||
      norm.includes('balance') ||
      norm.includes('debt')
    ) {
      if (colMap.balance === -1) colMap.balance = idx;
    }
    // 24. Check Customer Code
    else if (
      norm.includes('كودالعميل') ||
      norm.includes('رقمالعميل') ||
      norm.includes('رقمالمحل') ||
      norm.includes('كودالمحل') ||
      norm.includes('كودالحساب') ||
      norm.includes('رقمالحساب') ||
      norm.includes('كود') ||
      norm.includes('code') ||
      norm.includes('cust_id') ||
      norm.includes('custid') ||
      norm.includes('customercode')
    ) {
      if (colMap.code === -1) colMap.code = idx;
    }
    // 25. Check Customer Name
    else if (
      norm.includes('اسمالعميل') ||
      norm.includes('اسمالمحل') ||
      norm.includes('اسمالتاجر') ||
      norm.includes('اسمالزبون') ||
      norm.includes('اسمالشركه') ||
      norm.includes('اسمالشركة') ||
      norm.includes('عميل') ||
      norm.includes('محل') ||
      norm.includes('تاجر') ||
      norm.includes('زبون') ||
      norm.includes('customer') ||
      norm.includes('client') ||
      norm.includes('اسم') ||
      norm.includes('name')
    ) {
      if (colMap.name === -1) colMap.name = idx;
    }
    // 26. Optional extra fields
    else if (
      norm.includes('تليفون') ||
      norm.includes('هاتف') ||
      norm.includes('موبايل') ||
      norm.includes('محمول') ||
      norm.includes('phone') ||
      norm.includes('mobile') ||
      norm.includes('tel')
    ) {
      if (colMap.phone === -1) colMap.phone = idx;
    } else if (
      norm.includes('عنوان') ||
      norm.includes('منطقة') ||
      norm.includes('مدينة') ||
      norm.includes('address') ||
      norm.includes('city')
    ) {
      if (colMap.address === -1) colMap.address = idx;
    } else if (
      norm.includes('تصنيف') ||
      norm.includes('فئة') ||
      norm.includes('فئه') ||
      norm.includes('tier') ||
      norm.includes('درجة') ||
      norm.includes('درجه')
    ) {
      if (colMap.tier === -1) colMap.tier = idx;
    } else if (norm.includes('ضريب') || norm.includes('tax') || norm.includes('سجل')) {
      if (colMap.taxNumber === -1) colMap.taxNumber = idx;
    } else if (norm.includes('ملاحظ') || norm.includes('note')) {
      if (colMap.notes === -1) colMap.notes = idx;
    } else if (
      norm === 'القطاع' ||
      norm === 'قطاع' ||
      norm.includes('القطاع') ||
      norm.includes('قطاع') ||
      norm.includes('sector')
    ) {
      if (colMap.sector === -1) colMap.sector = idx;
    }

    // Dynamic Monthly Sales & Collections Recognition
    // Handles '1 مبيعات', 'مبيعات يناير', 'يناير', '1 تحصيل', 'تحصيلات يناير', etc.
    // Monthly columns may include the year in their header, e.g. "تحصيلات يناير 2026".
    // Only exclude explicit aggregate columns; otherwise monthly collections are lost.
    if (!norm.includes('اجمالي') && !norm.includes('مجموع') && !norm.includes('صافي')) {
      const monthArabicNames = [
        'يناير', 'فبراير', 'مارس', 'ابريل', 'إبريل', 'مايو', 'يونيو',
        'يوليو', 'اغسطس', 'أغسطس', 'سبتمبر', 'اكتوبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'
      ];
      const monthIndices = [1, 2, 3, 4, 4, 5, 6, 7, 8, 8, 9, 10, 10, 11, 12];

      const normWithoutYear = norm.replace(/202[4-9]/g, '');

      // Check numeric sales match (e.g., '1مبيعات', 'مبيعات1', '1بيع', 'بيع1', 'ش1مبيعات')
      const salesMatch =
        normWithoutYear.match(/^(\d{1,2})(?!\d)(?:مبيعات|بيعات|بيع)/) ||
        normWithoutYear.match(/(?:مبيعات|بيعات|بيع)(\d{1,2})$/) ||
        normWithoutYear.match(/(?<!\d)(\d{1,2})(?!\d)(?:مبيعات|بيعات|بيع)/) ||
        normWithoutYear.match(/(?:مبيعات|بيعات|بيع).*?(\d{1,2})(?!\d)/) ||
        normWithoutYear.match(/(?:ش|شهر)(\d{1,2})(?!\d)(?:مبيعات|بيعات|بيع)/) ||
        normWithoutYear.match(/(?:مبيعات|بيعات|بيع)(?:ش|شهر)(\d{1,2})(?!\d)/);

      if (salesMatch) {
        const m = parseInt(salesMatch[1], 10);
        if (m >= 1 && m <= 12 && !monthlySalesCols.some((item) => item.month === m)) {
          monthlySalesCols.push({ month: m, colIdx: idx });
        }
      } else if (norm.includes('مبيعات') || norm.includes('بيعات') || norm.includes('بيع')) {
        // Name-based sales match
        monthArabicNames.forEach((name, mIdx) => {
          const m = monthIndices[mIdx];
          if (norm.includes(name) && !monthlySalesCols.some((item) => item.month === m)) {
            monthlySalesCols.push({ month: m, colIdx: idx });
          }
        });
      }

      // Check numeric collections match (e.g., '1تحصيل', 'تحصيل1', '1سداد', 'سداد1', 'ش1تحصيل')
      const collMatch =
        normWithoutYear.match(/^(\d{1,2})(?!\d)(?:تحصيل|تحصيلات|سداد|سدادات)/) ||
        normWithoutYear.match(/(?:تحصيل|تحصيلات|سداد|سدادات)(\d{1,2})$/) ||
        normWithoutYear.match(/(?<!\d)(\d{1,2})(?!\d)(?:تحصيل|تحصيلات|سداد|سدادات)/) ||
        normWithoutYear.match(/(?:تحصيل|تحصيلات|سداد|سدادات).*?(\d{1,2})(?!\d)/) ||
        normWithoutYear.match(/(?:ش|شهر)(\d{1,2})(?!\d)(?:تحصيل|تحصيلات|سداد|سدادات)/) ||
        normWithoutYear.match(/(?:تحصيل|تحصيلات|سداد|سدادات)(?:ش|شهر)(\d{1,2})(?!\d)/);

      if (collMatch) {
        const m = parseInt(collMatch[1], 10);
        if (m >= 1 && m <= 12 && !monthlyCollectionCols.some((item) => item.month === m)) {
          monthlyCollectionCols.push({ month: m, colIdx: idx });
        }
      } else if (norm.includes('تحصيل') || norm.includes('سداد')) {
        // Name-based collections match
        monthArabicNames.forEach((name, mIdx) => {
          const m = monthIndices[mIdx];
          if (norm.includes(name) && !monthlyCollectionCols.some((item) => item.month === m)) {
            monthlyCollectionCols.push({ month: m, colIdx: idx });
          }
        });
      }
    }
  });

  // Sort monthly columns in ascending month order
  monthlySalesCols.sort((a, b) => a.month - b.month);
  monthlyCollectionCols.sort((a, b) => a.month - b.month);

  // Positional fallback ONLY when headers were completely unrecognized (legacy 4/6-col sheets)
  if (colMap.code === -1 && colMap.name === -1 && headers.length >= 4) {
    colMap.code = 0;
    colMap.name = 1;
    colMap.branchName = 2;
    colMap.repName = 3;
    if (colMap.balance === -1 && colMap.creditLimit === -1 && headers.length >= 6) {
      colMap.balance = 4;
      colMap.creditLimit = 5;
    }
  }

  const getVal = (row: any[], colIdx: number, def = ''): string => {
    if (colIdx === -1 || colIdx >= row.length) return def;
    const val = row[colIdx];
    if (val === undefined || val === null) return def;
    return String(val)
      .replace(/[\uFFFD\uFEFF\u0000-\u001F\u007F-\u009F]/g, '')
      .trim();
  };

  const parsedCustomersList: Customer[] = [];
  let totalRawRowsProcessed = 0;

  for (let r = headerRowIndex + 1; r < rawRows.length; r++) {
    const row = rawRows[r];
    if (!row || row.every((c: any) => c === undefined || c === null || String(c).trim() === '')) {
      continue;
    }

    totalRawRowsProcessed++;

    const rawName = getVal(row, colMap.name);
    const rawCode = getVal(row, colMap.code);
    const rawPhone = getVal(row, colMap.phone);
    const rawAddress = getVal(row, colMap.address);
    const rawBranch = getVal(row, colMap.branchName);
    const rawRep = getVal(row, colMap.repName);
    const rawTax = getVal(row, colMap.taxNumber);
    const rawNotes = getVal(row, colMap.notes);

    // Skip empty dummy rows where no data exists
    if (!rawName && !rawCode && !rawPhone && !rawBranch && !rawRep && !rawAddress) continue;

    // Skip summary / total rows in customer sheets (e.g., "الإجمالي", "المجموع", "Total") so they never inflate company collections by 10 million!
    if (isSummaryOrTotalRow(rawName, rawCode, rawBranch, rawRep)) continue;

    const rawTier = getVal(row, colMap.tier);
    let tier: CustomerTier = 'متوسط';
    if (rawTier.includes('مميز') || rawTier.toLowerCase().includes('vip') || rawTier.toLowerCase().includes('a')) {
      tier = 'مميز';
    } else if (rawTier.includes('راقي') || rawTier.includes('راقى') || rawTier.toLowerCase().includes('b')) {
      tier = 'راقي';
    }

    const cleanCode = rawCode.trim().toLowerCase();
    const cleanName = (rawName || '').trim();
    const invalidImportedNames = new Set(['متعامل', 'غير متعامل', 'نعم', 'لا']);
    const resolvedImportedName = invalidImportedNames.has(cleanName) ? '' : cleanName;

    const assignedCode =
      rawCode && !invalidImportedNames.has(rawCode.trim())
        ? rawCode
        : `CUST-${1000 + parsedCustomersList.length + 1}`;
    const safeCustId = `cust_r${r + 1}_${cleanCode ? cleanCode.replace(/[^a-zA-Z0-9_-]/g, '_') : 'cust'}_${1000 + parsedCustomersList.length + 1}`;

    // Parse credit limit and current balance / debt
    const parseNumberValue = (colIdx: number): number | undefined => {
      if (colIdx === -1) return undefined;
      let valStr = getVal(row, colIdx);
      if (!valStr) return undefined;
      const arabicNumerals = ['٠', '١', '٢', '٣', '٤', '٥', '٦', '٧', '٨', '٩'];
      for (let i = 0; i < 10; i++) {
        valStr = valStr.split(arabicNumerals[i]).join(String(i));
      }
      // Accounting negatives: (1234) and 1234- must read as -1234, and a plain
      // leading minus must survive too. Without this, a collection stored as
      // "(150,000)" arrived as +150000 and the company's collections total was off
      // by twice the amount of every such cell.
      const isNegative = /^\s*\(.*\)\s*$/.test(valStr) || /-\s*$/.test(valStr) || /^\s*-/.test(valStr);
      valStr = valStr.replace(/,/g, '').replace(/٬/g, '').replace(/٫/g, '.');
      const clean = valStr.replace(/[^\d.-]/g, '').replace(/-/g, '');
      if (!clean) return undefined;
      const parsed = parseFloat(clean);
      if (isNaN(parsed)) return undefined;
      return isNegative ? -parsed : parsed;
    };

    const parsedCredit = parseNumberValue(colMap.creditLimit);
    const parsedBalance = parseNumberValue(colMap.balance);
    const parsedTotalOverdueAndDue = parseNumberValue(colMap.totalOverdueAndDue);
    const parsedTotalOverdue = parseNumberValue(colMap.totalOverdue);

    // Sales Target & Extra Financial fields
    const rawGuaranteeDocs = getVal(row, colMap.guaranteeDocs);
    const rawPaymentTerms = getVal(row, colMap.paymentTerms);
    const rawActivityType = getVal(row, colMap.activityType);
    const rawGov = getVal(row, colMap.governorate);
    const rawDistrict = getVal(row, colMap.district);
    const rawRoute = getVal(row, colMap.route);
    const rawClientType = getVal(row, colMap.clientType);
    const parsedAdjustments = parseNumberValue(colMap.adjustments);
    const parsedAnnualTarget = parseNumberValue(colMap.annualTarget);
    const parsedOpeningBalance2026 = parseNumberValue(colMap.openingBalance2026);
    const rawDealt2026 = getVal(row, colMap.dealt2026);
      const rawDealEligibility = getVal(row, colMap.dealEligibility);
      // The sheet carries a dedicated "متعامل / غير متعامل" column. Read it as a
      // stable yearly fact instead of deriving it from the selected month, which
      // is what made this flag flip whenever the month slicer moved.
      const normalizeDealtFlag = (raw: string): boolean | undefined => {
        const t = (raw || '').trim();
        if (!t || t === '-' || /^(غير\s*متعامل|لا|لاشيء|0|no|none)$/i.test(t)) return false;
        if (/^(متعامل|نعم|تعامل|yes|1)$/i.test(t)) return true;
        if (t.includes('غير') && t.includes('متعامل')) return false;
        if (t.includes('متعامل') || t.includes('تعامل')) return true;
        return undefined;
      };
      const sheetDealtFlag = normalizeDealtFlag(rawDealt2026);
    const rawDebtStatus = getVal(row, colMap.debtStatus);
    const parsedTotalMonthlySalesCol = parseNumberValue(colMap.totalMonthlySales);
    // Collections keep the sheet's sign on purpose. A collection is negative and
    // a return (مردودة) is positive, so only the NET is meaningful. Taking the
    // absolute value of each cell independently would add a return on top of the
    // collection instead of netting it out, and the 12 monthly values would stop
    // adding up to the annual figure.
    const parsedTotalMonthlyCollectionsCol = parseNumberValue(colMap.totalMonthlyCollections);
    const parsedSales2026Col = parseNumberValue(colMap.sales2026);
    const parsedCollections2026Col = parseNumberValue(colMap.collections2026);
    const parsedSales2025 = parseNumberValue(colMap.sales2025);
    const parsedCollections2025 = parseNumberValue(colMap.collections2025);
    const parsedOverdue2025 = parseNumberValue(colMap.overdue2025);
    const parsedOverdue2026 = parseNumberValue(colMap.overdue2026);
    const parsedDueUntilPeriod = parseNumberValue(colMap.dueUntilPeriod);
    const parsedTotalOverallSales = parseNumberValue(colMap.totalOverallSales);
    const parsedTotalOverallCollections = parseNumberValue(colMap.totalOverallCollections);
    const parsedSales2024 = parseNumberValue(colMap.sales2024);
    const parsedCollections2024 = parseNumberValue(colMap.collections2024);

    // Dynamic Monthly Sales & Collections parsing (Months 1-12)
    const rowMonthlySales: Record<number, number> = {};
    let dynamicMonthlySalesSum = 0;
    const activeSalesMonthsList: number[] = [];

    monthlySalesCols.forEach(({ month, colIdx }) => {
      const val = parseNumberValue(colIdx);
      if (val !== undefined) {
        rowMonthlySales[month] = val;
        dynamicMonthlySalesSum += val;
        if (val > 0) activeSalesMonthsList.push(month);
      }
    });

    const rowMonthlyCollections: Record<number, number> = {};
    let dynamicMonthlyCollectionsSum = 0;
    const activeCollectionMonthsList: number[] = [];

    monthlyCollectionCols.forEach(({ month, colIdx }) => {
      const val = parseNumberValue(colIdx);
      if (val !== undefined && isFinite(val)) {
        // Real money collected: capture both positive and negative entries as real collected magnitude
        const absVal = Math.abs(val);
        rowMonthlyCollections[month] = absVal;
        dynamicMonthlyCollectionsSum += absVal;
        if (absVal > 0) activeCollectionMonthsList.push(month);
      }
    });

    // Sales: Mirrors the sheet accurately with strict priority (NO Math.max guessing)
    const resolvedSales2026 = parsedSales2026Col !== undefined
      ? parsedSales2026Col
      : (parsedTotalMonthlySalesCol !== undefined
          ? parsedTotalMonthlySalesCol
          : (dynamicMonthlySalesSum > 0 ? dynamicMonthlySalesSum : (parsedTotalOverallSales !== undefined ? parsedTotalOverallSales : 0)));
    const finalTotalMonthlySales = resolvedSales2026;

    // Collections: Mirrors the sheet accurately, capturing both positive and negative entries as real collected amounts
    const rawResolvedCollections = parsedCollections2026Col !== undefined && parsedCollections2026Col !== 0
      ? parsedCollections2026Col
      : (parsedTotalMonthlyCollectionsCol !== undefined && parsedTotalMonthlyCollectionsCol !== 0
          ? parsedTotalMonthlyCollectionsCol
          : (dynamicMonthlyCollectionsSum !== 0
              ? dynamicMonthlyCollectionsSum
              : (parsedTotalOverallCollections !== undefined ? parsedTotalOverallCollections : 0)));
    const resolvedCollections2026 = rawResolvedCollections;
    const finalTotalMonthlyCollections = resolvedCollections2026;

    const rawCreditLimit = parsedCredit !== undefined ? parsedCredit : 0;
    const finalCreditLimit = Number.isFinite(rawCreditLimit) && rawCreditLimit >= 100 ? rawCreditLimit : 0;

    // Overdue balance calculation: User noted: "اجمالي المتأخرات دي المبالغ المستحقة الي بتظهر للمندوب عند طلب طلبية"
    const hasExplicitOverdueCol = colMap.totalOverdue !== -1 || colMap.totalOverdueAndDue !== -1 || colMap.dueUntilPeriod !== -1;
    // «إجمالي المستحقات» الأول، وبعده «إجمالي المتأخرات» لو الشيت مفيهوش المستحقات.
    const finalTotalOverdue = parsedTotalOverdueAndDue !== undefined
      ? parsedTotalOverdueAndDue
      : (parsedTotalOverdue !== undefined
          ? parsedTotalOverdue
          : (parsedDueUntilPeriod !== undefined
              ? parsedDueUntilPeriod
              : (hasExplicitOverdueCol ? 0 : (parsedBalance !== undefined ? parsedBalance : 0))));

    // Current balance / debt
    const finalBalance = parsedBalance !== undefined
      ? parsedBalance
      : (parsedOpeningBalance2026 !== undefined
          ? parsedOpeningBalance2026
          : finalTotalOverdue);

    const resolvedAddress = rawAddress || [rawDistrict, rawGov].filter(Boolean).join(' - ') || '';

    // Guarantee docs logic:
    // لو الرقم أكبر من 0 يبقى ماضي على أوراق ضمان بالمبلغ
    // لو 0 أو مفيش يبقى مش ماضي
    let finalGuaranteeAmount = 0;
    let finalGuaranteeDocs = 'مش ماضي';
    let finalHasGuarantee = false;
    const parsedGuaranteeNum = parseNumberValue(colMap.guaranteeDocs);
    if (parsedGuaranteeNum !== undefined && parsedGuaranteeNum > 0) {
      finalGuaranteeAmount = parsedGuaranteeNum;
      finalGuaranteeDocs = `ماضي على أوراق ضمان (${finalGuaranteeAmount.toLocaleString('en-US')} ج.م)`;
      finalHasGuarantee = true;
    } else if (rawGuaranteeDocs && rawGuaranteeDocs !== '0') {
      let numG = 0;
      let cleanG = rawGuaranteeDocs;
      const arabicNumerals = ['٠', '١', '٢', '٣', '٤', '٥', '٦', '٧', '٨', '٩'];
      for (let i = 0; i < 10; i++) {
        cleanG = cleanG.split(arabicNumerals[i]).join(String(i));
      }
      const digitsOnly = cleanG.replace(/[^\d.]/g, '');
      if (digitsOnly) {
        const parsedG = parseFloat(digitsOnly);
        if (!isNaN(parsedG) && parsedG > 0) numG = parsedG;
      }

      if (numG > 0) {
        finalGuaranteeAmount = numG;
        finalGuaranteeDocs = `ماضي على أوراق ضمان (${finalGuaranteeAmount.toLocaleString('en-US')} ج.م)`;
        finalHasGuarantee = true;
      } else if (
        !rawGuaranteeDocs.includes('بدون') &&
        !rawGuaranteeDocs.includes('لا') &&
        !rawGuaranteeDocs.includes('مش') &&
        !rawGuaranteeDocs.includes('غير') &&
        (rawGuaranteeDocs.includes('ماضي') ||
          rawGuaranteeDocs.includes('شيك') ||
          rawGuaranteeDocs.includes('كمبيالة') ||
          rawGuaranteeDocs.includes('ايصال') ||
          rawGuaranteeDocs.includes('إيصال') ||
          rawGuaranteeDocs.includes('رهن'))
      ) {
        finalGuaranteeDocs = 'ماضي على أوراق ضمان';
        finalHasGuarantee = true;
      } else {
        finalGuaranteeAmount = 0;
        finalGuaranteeDocs = 'مش ماضي';
        finalHasGuarantee = false;
      }
    }

    // Payment terms normalization: كاش او علي دفعات او شيكات
    let resolvedPaymentTerms = 'كاش';
    const ptLower = (rawPaymentTerms || '').toLowerCase();
    if (ptLower.includes('شيك') || ptLower.includes('check') || ptLower.includes('cheque')) {
      resolvedPaymentTerms = 'شيكات';
    } else if (
      ptLower.includes('دفع') ||
      ptLower.includes('قسط') ||
      ptLower.includes('أقساط') ||
      ptLower.includes('اقساط') ||
      ptLower.includes('اجل') ||
      ptLower.includes('آجل') ||
      ptLower.includes('installment')
    ) {
      resolvedPaymentTerms = 'على دفعات';
    } else if (ptLower.includes('كاش') || ptLower.includes('نقد') || ptLower.includes('cash')) {
      resolvedPaymentTerms = 'كاش';
    } else if (rawPaymentTerms) {
      resolvedPaymentTerms = rawPaymentTerms;
    }

    const rawSectorVal = getVal(row, colMap.sector, '').toLowerCase().trim();
    let resolvedCustomerSector: 'home' | 'electrical' | 'both' = 'home';
    if (rawSectorVal.includes('كهرب') || rawSectorVal.includes('elec')) {
      resolvedCustomerSector = 'electrical';
    } else if (rawSectorVal.includes('منزل') || rawSectorVal.includes('home')) {
      resolvedCustomerSector = 'home';
    } else if (
      rawSectorVal.includes('كلا') ||
      rawSectorVal.includes('both') ||
      rawSectorVal.includes('مشترك') ||
      rawSectorVal.includes('الكل') ||
      rawSectorVal.includes('all')
    ) {
      resolvedCustomerSector = 'both';
    }

    const newCustomer: Customer = {
      id: safeCustId,
      code: assignedCode,
      name: resolvedImportedName || `عميل رقم ${assignedCode}`,
      storeName: resolvedImportedName || `محل / سوبر ماركت ${assignedCode}`,
      tier: tier,
      phone: rawPhone,
      address: resolvedAddress,
      governorate: rawGov,
      district: rawDistrict,
      route: rawRoute,
      sector: resolvedCustomerSector,
      creditLimit: finalCreditLimit,
      currentBalance: finalBalance,
      balance: finalBalance,
      totalOverdueAndDue: finalTotalOverdue,
      overdueBalance: finalTotalOverdue,
      branchName: normalizeExcelBranchName(rawBranch),
      repName: rawRep ? rawRep.trim() : '',
      salesRepName: rawRep ? rawRep.trim() : '',
      taxNumber: rawTax,
      notes: rawNotes,

      // Sales Target & Due Debts
      guaranteeDocs: finalGuaranteeDocs,
      guaranteeAmount: finalGuaranteeAmount > 0 ? finalGuaranteeAmount : undefined,
      hasGuarantee: finalHasGuarantee,
      paymentTerms: resolvedPaymentTerms,
      activityType: rawActivityType,
      clientType: rawClientType,
      adjustments: parsedAdjustments,
      annualTarget: parsedAnnualTarget,
      openingBalance2026: parsedOpeningBalance2026,
      dealt2026: sheetDealtFlag === undefined
        ? ((resolvedSales2026 > 0 || resolvedCollections2026 !== 0) ? 'متعامل' : 'غير متعامل')
        : (sheetDealtFlag ? 'متعامل' : 'غير متعامل'),
      dealEligibility: rawDealEligibility,
      debtStatus: rawDebtStatus,
      sales2026: resolvedSales2026,
      totalMonthlySales: resolvedSales2026,
      totalOverallSales: parsedTotalOverallSales !== undefined ? parsedTotalOverallSales : resolvedSales2026,
      collections2026: resolvedCollections2026,
      totalMonthlyCollections: resolvedCollections2026,
      totalOverallCollections: parsedTotalOverallCollections !== undefined ? parsedTotalOverallCollections : resolvedCollections2026,
      // Yearly, sheet-backed flag. Never month-dependent.
      hasDealtIn2026: sheetDealtFlag !== undefined
        ? sheetDealtFlag
        : ((resolvedSales2026 > 0) || (resolvedCollections2026 !== 0)),
      monthlySales2026: Object.keys(rowMonthlySales).length > 0 ? rowMonthlySales : undefined,
      monthlyCollections2026: Object.keys(rowMonthlyCollections).length > 0 ? rowMonthlyCollections : undefined,
      sales2025: parsedSales2025,
      collections2025: parsedCollections2025,
      overdue2025: parsedOverdue2025,
      overdue2026: parsedOverdue2026,
      dueUntilPeriod: parsedDueUntilPeriod,
      duePeriodLabel: detectedDuePeriodLabel,
      sales2024: parsedSales2024,
      collections2024: parsedCollections2024,
      activeSalesMonths: activeSalesMonthsList.length > 0 ? activeSalesMonthsList : undefined,
      activeCollectionMonths: activeCollectionMonthsList.length > 0 ? activeCollectionMonthsList : undefined,

      createdAt: new Date().toISOString(),
    };

    parsedCustomersList.push(newCustomer);
  }

  // A customer code identifies one customer. Repeated rows in a workbook must
  // update that customer instead of creating another visible customer record.
  const uniqueCustomers = new Map<string, Customer>();
  let duplicatesCount = 0;
  parsedCustomersList.forEach((customer) => {
    const key = customer.code.trim().toLowerCase();
    if (uniqueCustomers.has(key)) {
      duplicatesCount += 1;
      const previous = uniqueCustomers.get(key)!;
      uniqueCustomers.set(key, {
        ...previous,
        ...customer,
        name: customer.name.startsWith('عميل رقم ') ? previous.name : customer.name,
        storeName: (customer.storeName || '').startsWith('محل / سوبر ماركت ') ? previous.storeName : customer.storeName,
        repName: customer.repName || previous.repName,
        salesRepName: customer.salesRepName || previous.salesRepName,
        branchName: customer.branchName || previous.branchName,
      });
    } else {
      uniqueCustomers.set(key, customer);
    }
  });

  return {
    customers: Array.from(uniqueCustomers.values()),
    errors,
    totalRows: uniqueCustomers.size,
    duplicatesCount,
  };
}

/**
 * Specialized Warehouse & Logistics Fulfillment Excel Export
 * Separates Branch Available items (🟢) vs Central October Warehouse Dispatch (🔴)
 */
export function exportWarehouseFulfillmentExcel(invoice: Invoice) {
  const wb = XLSX.utils.book_new();

  // Branch items vs October warehouse items
  const branchItems = invoice.items.filter((item) => !item.fulfillFromMainWarehouse);
  const octoberItems = invoice.items.filter((item) => item.fulfillFromMainWarehouse);

  // Tab 1: All items with fulfillment source tag
  const allRows = invoice.items.map((item, idx) => {
    const isOctober = !!item.fulfillFromMainWarehouse;
    const factor = item.cartonQuantity || item.product?.cartonQuantity || item.product?.factor || 1;
    const cartons = item.cartonCount || 0;
    const pieces = item.pieceCount || 0;

    return {
      'م': idx + 1,
      'كود الصنف': item.product?.code || '---',
      'اسم الصنف': item.product?.name || 'صنف',
      'المجموعة (Item Group)': item.product?.itemGroup || item.product?.department || 'عام',
      'العائلة (Family Name)': item.product?.familyName || item.product?.classification || 'عام',
      'شدة الكرتونة (Factor)': factor,
      'عدد الكراتين': cartons,
      'عدد القطع الفردية': pieces,
      'إجمالي القطع': item.totalPieces || cartons * factor + pieces,
      'جهة الصرف والتجهيز': isOctober ? '🔴 مخزن 6 أكتوبر المركزي (تحويل نواقص)' : '🟢 مخزن الفرع المحلي',
      'حالة التوفر': isOctober ? 'نواقص بالفرع - سحب مركزي' : 'متوفر بالمخزن',
      'سعر الكرتونة': item.unitPrice || item.product?.cartonPrice || 0,
      'الإجمالي': item.totalPrice || 0,
      'ملاحظات': item.notes || '',
    };
  });

  const wsAll = XLSX.utils.json_to_sheet(allRows);
  wsAll['!cols'] = [
    { wch: 6 },
    { wch: 14 },
    { wch: 36 },
    { wch: 18 },
    { wch: 18 },
    { wch: 12 },
    { wch: 12 },
    { wch: 12 },
    { wch: 14 },
    { wch: 32 },
    { wch: 22 },
    { wch: 14 },
    { wch: 16 },
    { wch: 24 },
  ];
  XLSX.utils.book_append_sheet(wb, wsAll, 'كشف_الصرف_الشامل');

  // Tab 2: Branch warehouse dispatch
  if (branchItems.length > 0) {
    const branchRows = branchItems.map((item, idx) => {
      const factor = item.cartonQuantity || item.product?.cartonQuantity || 1;
      return {
        'م': idx + 1,
        'كود الصنف': item.product?.code || '---',
        'اسم الصنف': item.product?.name || 'صنف',
        'شدة الكرتونة (Factor)': factor,
        'عدد الكراتين المطلوب': item.cartonCount || 0,
        'عدد القطع الفردية': item.pieceCount || 0,
        'إجمالي القطع': item.totalPieces || (item.cartonCount || 0) * factor + (item.pieceCount || 0),
        'رصيد الفرع الحالي': item.product?.branchStockActual || 0,
        'ملاحظات': item.notes || '',
      };
    });
    const wsBranch = XLSX.utils.json_to_sheet(branchRows);
    wsBranch['!cols'] = [
      { wch: 6 },
      { wch: 14 },
      { wch: 36 },
      { wch: 14 },
      { wch: 16 },
      { wch: 16 },
      { wch: 14 },
      { wch: 16 },
      { wch: 20 },
    ];
    XLSX.utils.book_append_sheet(wb, wsBranch, 'صرف_مخزن_الفرع_🟢');
  }

  // Tab 3: October warehouse transfer/dispatch
  if (octoberItems.length > 0) {
    const octoberRows = octoberItems.map((item, idx) => {
      const factor = item.cartonQuantity || item.product?.cartonQuantity || 1;
      return {
        'م': idx + 1,
        'كود الصنف': item.product?.code || '---',
        'اسم الصنف': item.product?.name || 'صنف',
        'شدة الكرتونة (Factor)': factor,
        'عدد الكراتين المطلوب تحويله': item.cartonCount || 0,
        'عدد القطع الفردية': item.pieceCount || 0,
        'إجمالي القطع': item.totalPieces || (item.cartonCount || 0) * factor + (item.pieceCount || 0),
        'رصيد مخزن 6 أكتوبر': item.product?.mainWarehouseActual || 0,
        'الفرع الطالب': invoice.branchName,
        'ملاحظات': item.notes || '',
      };
    });
    const wsOctober = XLSX.utils.json_to_sheet(octoberRows);
    wsOctober['!cols'] = [
      { wch: 6 },
      { wch: 14 },
      { wch: 36 },
      { wch: 14 },
      { wch: 20 },
      { wch: 16 },
      { wch: 14 },
      { wch: 18 },
      { wch: 22 },
      { wch: 20 },
    ];
    XLSX.utils.book_append_sheet(wb, wsOctober, 'طلب_تحويل_مخزن_أكتوبر_🔴');
  }

  // Tab 4: Invoice summary header
  const headerSummary = [
    ['شركة دريم للتجارة والتوزيع - إذن صرف وتحويل مخزني', ''],
    ['رقم الفاتورة / الطلبية', invoice.invoiceNumber],
    ['تاريخ الطلبية', `${invoice.date} ${invoice.time || ''}`],
    ['الفرع الطالب', invoice.branchName],
    ['المندوب المسئول', invoice.repName],
    ['اسم العميل', invoice.customerName],
    ['حالة الطلبية', invoice.status],
    ['إجمالي أصناف الفرع (🟢)', branchItems.length],
    ['إجمالي أصناف مخزن أكتوبر (🔴)', octoberItems.length],
    ['إجمالي الكراتين بالطلبية', invoice.totalCartons],
    ['إجمالي القطع بالطلبية', invoice.totalPieces],
    ['إجمالي القيمة الصافية', invoice.estimatedGrandTotal],
  ];
  const wsSummary = XLSX.utils.aoa_to_sheet(headerSummary);
  wsSummary['!cols'] = [{ wch: 28 }, { wch: 40 }];
  XLSX.utils.book_append_sheet(wb, wsSummary, 'بيانات_الإذن');

  XLSX.writeFile(wb, `إذن_صرف_مخزني_${invoice.invoiceNumber}_${invoice.branchName.replace(/[^\w\u0621-\u064A]/g, '_')}.xlsx`);
}

/**
 * Fetch and parse Customers from Google Sheets CSV URL
 */
export async function fetchCustomersFromGoogleSheetUrl(urlOrId: string): Promise<{
  customers: Customer[];
  errors: string[];
  totalRows: number;
}> {
  const csvUrl = buildGoogleSheetsPublicCsvUrl(urlOrId);
  const response = await fetch(csvUrl);
  if (!response.ok) {
    throw new Error(`فشل فتح رابط جوجل شيت (${response.statusText}). تأكد من أن الرابط متاح للعامة (Anyone with the link can view).`);
  }

  const arrayBuffer = await response.arrayBuffer();
  const csvText = decodeBufferSmart(arrayBuffer).replace(/^\uFEFF/, '');
  const wb = XLSX.read(csvText, { type: 'string', codepage: 65001 });
  const firstSheet = wb.Sheets[wb.SheetNames[0]];
  const rawRows: any[][] = XLSX.utils.sheet_to_json(firstSheet, { header: 1 });

  return parseRawRowsToCustomers(rawRows);
}

/**
 * Parse Excel file to Customer list
 */
export async function parseExcelCustomers(file: File): Promise<{
  customers: Customer[];
  errors: string[];
  totalRows: number;
}> {
  return new Promise((resolve) => {
    const reader = new FileReader();

    reader.onload = (e) => {
      try {
        const buffer = e.target?.result as ArrayBuffer;
        const workbook = parseExcelOrCsvBuffer(buffer, file.name);
        const firstSheetName = workbook.SheetNames[0];
        const worksheet = workbook.Sheets[firstSheetName];
        const rawRows: any[] = XLSX.utils.sheet_to_json(worksheet, { header: 1, defval: '' });
        resolve(parseRawRowsToCustomers(rawRows));
      } catch (err: any) {
        resolve({
          customers: [],
          errors: [`فشل في قراءة ملف العملاء: ${err?.message || 'خطأ غير معروف'}`],
          totalRows: 0,
        });
      }
    };

    reader.onerror = () => {
      resolve({
        customers: [],
        errors: ['حدث خطأ أثناء قراءة ملف العملاء من الجهاز'],
        totalRows: 0,
      });
    };

    reader.readAsArrayBuffer(file);
  });
}

/**
 * Generate sample Customers Excel template
 */
export function generateSampleCustomersTemplate(): void {
  const sampleCustomers: Customer[] = [
    {
      id: 'sample-cust-1',
      code: 'CUST-101',
      name: 'سوبر ماركت النور والبركة',
      storeName: 'سوبر ماركت النور والبركة',
      phone: '01011122233',
      branchName: 'فرع المنيا',
      repName: 'حسن محمد',
      salesRepName: 'حسن محمد',
      creditLimit: 50000,
      currentBalance: 8500,
      balance: 8500,
      address: 'شارع الجمهورية - المنيا',
      tier: 'مميز',
    },
    {
      id: 'sample-cust-2',
      code: 'CUST-102',
      name: 'معرض الأمل للأدوات والتجارة',
      storeName: 'معرض الأمل للأدوات والتجارة',
      phone: '01122233344',
      branchName: 'فرع المنيا',
      repName: 'علاء عمر',
      salesRepName: 'علاء عمر',
      creditLimit: 30000,
      currentBalance: 0,
      balance: 0,
      address: 'بندر المنيا - بجوار المحطة',
      tier: 'راقي',
    },
    {
      id: 'sample-cust-3',
      code: 'CUST-103',
      name: 'محلات الهلال والنجمة للتوزيع',
      storeName: 'محلات الهلال والنجمة للتوزيع',
      phone: '01233344455',
      branchName: 'فرع الفيوم',
      repName: 'محمود عبد الرحيم',
      salesRepName: 'محمود عبد الرحيم',
      creditLimit: 75000,
      currentBalance: 12300,
      balance: 12300,
      address: 'شارع البحر - الفيوم',
      tier: 'مميز',
    },
    {
      id: 'sample-cust-4',
      code: 'CUST-104',
      name: 'سنتر الفيروز ماركت',
      storeName: 'سنتر الفيروز ماركت',
      phone: '01099887766',
      branchName: 'فرع القاهرة',
      repName: 'أحمد محمود',
      salesRepName: 'أحمد محمود',
      creditLimit: 40000,
      currentBalance: 4200,
      balance: 4200,
      address: 'مدينة نصر - القاهرة',
      tier: 'متوسط',
    },
  ];

  exportCustomersToExcel(sampleCustomers);
}

/**
 * يمنع تصدير ملف ضخم قبل ما الجهاز يتجمّد.
 *
 * تصدير Excel شغال بالكامل على الـ main thread: الـ worksheet object model
 * بيتبني في الذاكرة، بعدين التنسيق، بعدين الضغط — كلها متزامنة. عند
 * 100,000 صف ده gigabyte من الـ heap وتاب بتتقفل (خصوصاً على موبايل
 * المندوب، وده الجهاز اللي بيتصدّر منه).
 *
 * الحد 50,000 صف أكبر بكتير من أي تقرير بيتعمله الإدارة حالياً (أكبر
 * قائمة في المشروع ~3,447 عميل)، فلو وصلنا هنا ففيه حاجة غلط في الفلتر.
 * بنحذّر ولا بنمنع — القرار للمستخدم، بس بنخبره قبل ما الـ tab يموت.
 */
const MAX_EXPORT_ROWS = 50_000;

function guardHugeExport(rowCount: number, label: string): boolean {
  if (rowCount <= MAX_EXPORT_ROWS) return true;
  const proceed = window.confirm(
    `تصدير ${label} فيه ${rowCount.toLocaleString('ar-EG-u-nu-latn')} صف.\n` +
    `Excel بيعمل الملف كله في الذاكرة، فعند الحجم ده الجهاز ممكن يعلّق أو يقفل التبويب.\n\n` +
    `تلغي وتضيّق الفلتر، ولا تكمل؟`
  );
  if (!proceed) {
    // نرجّع بدل ما نرمي: أزرار التصدير نداءات مباشرة في JSX من غير try/catch،
    // فرمي exception كان هيطلع كخطأ في الكونسول بس من غير أي رسالة للمستخدم.
    console.info(`تم إلغاء تصدير ${label} (${rowCount.toLocaleString('ar-EG-u-nu-latn')} صف) بناءً على اختيار المستخدم.`);
    return false;
  }
  return true;
}

/**
 * Export Customers List to Excel
 */
export function exportCustomersToExcel(customers: Customer[], branchName = 'الكل'): void {
  const wb = XLSX.utils.book_new();
  const listToExport = branchName === 'الكل' ? customers : customers.filter((c) => c.branchName === branchName);
  if (!guardHugeExport(listToExport.length, 'قائمة العملاء')) return;

  const headers = [
    'كود العميل',
    'اسم العميل / المحل',
    'الفرع التابع له',
    'اسم المندوب المسؤول',
    'المديونية الحالية (ج.م)',
    'الحد الائتماني (ج.م)',
    'المتبقي من الائتمان (ج.م)',
    'رقم الهاتف',
    'العنوان والمحافظة',
    'الرقم الضريبي',
  ];

  const rows = listToExport.map((c) => {
    const limit = Number(c.creditLimit) || 0;
    const balance = Number(c.currentBalance ?? c.balance ?? 0);
    const available = Math.max(0, limit - balance);
    return [
      c.code || '---',
      c.name,
      c.branchName || 'الفرع الرئيسي',
      c.salesRepName || c.repName || 'غير محدد',
      balance,
      limit,
      available,
      c.phone || '',
      c.address || c.governorate || '',
      c.taxNumber || '',
    ];
  });

  const ws = XLSX.utils.aoa_to_sheet([headers, ...rows]);
  ws['!cols'] = [
    { wch: 14 },
    { wch: 35 },
    { wch: 18 },
    { wch: 22 },
    { wch: 18 },
    { wch: 18 },
    { wch: 20 },
    { wch: 16 },
    { wch: 30 },
    { wch: 16 },
  ];

  XLSX.utils.book_append_sheet(wb, ws, 'سجل_العملاء');
  XLSX.writeFile(wb, `سجل_عملاء_دريم_${branchName}_${new Date().toISOString().split('T')[0]}.xlsx`);
}

/**
 * Standard Columns for Sales Target & Customer Debts Sheet (شيت تارجت المبيعات والعملاء والمتأخرات)
 * Matches the official Dream Group master accounting format
 */
export const CUSTOMER_SALES_TARGET_COLUMNS = [
  'Account Name',
  'الفرع',
  'المديونيه',
  'اورق الضمان',
  'الحد الائتماني',
  'طريقة الدفع',
  'طبيعة النشاط',
  'المحافظة',
  'المركز',
  'الخط',
  'خ/ك',
  'المندوب الحالي',
  'تعديلات',
  'الهدف السنوي',
  'اول المدة 2026',
  'متعامل 2026',
  'قابل /غير',
  'حالة دين العميل',
  '1 مبيعات',
  '2 مبيعات',
  '3 مبيعات',
  '4 مبيعات',
  '5 مبيعات',
  '6 مبيعات',
  '7 مبيعات',
  '8 مبيعات',
  '9 مبيعات',
  'اجمالي المبيعات',
  '1 تحصيل',
  '2 تحصيل',
  'تحصيل3',
  '4 تحصيل',
  '5 تحصيل',
  '6 تحصيل',
  '7 تحصيل',
  '8 تحصيل',
  '9 تحصيل',
  'اجمالي المتأخرات',
  'متاخرات 2025',
  'متاخرات 2026',
  'مستحق حتي نهاية اغسطس',
  'اجمالي مبيعات',
  'تحصيلات',
  'مبيعات 2024',
  'تحصيلات 2024',
];

/**
 * Export Sales Target & Debts Sheet to Excel with all detailed monthly columns
 */
export function exportCustomerTargetSheetToExcel(customers: Customer[]): void {
  const wb = XLSX.utils.book_new();

  // Find max active month across customers (at least 9)
  let maxMonth = 9;
  customers.forEach((c) => {
    if (c.monthlySales2026) {
      Object.keys(c.monthlySales2026).forEach((k) => {
        const m = parseInt(k, 10);
        if (m > maxMonth && m <= 12) maxMonth = m;
      });
    }
    if (c.monthlyCollections2026) {
      Object.keys(c.monthlyCollections2026).forEach((k) => {
        const m = parseInt(k, 10);
        if (m > maxMonth && m <= 12) maxMonth = m;
      });
    }
  });

  // Build dynamic headers based on maxMonth
  const salesHeaders: string[] = [];
  for (let m = 1; m <= maxMonth; m++) {
    salesHeaders.push(`${m} مبيعات`);
  }

  const collHeaders: string[] = [];
  for (let m = 1; m <= maxMonth; m++) {
    collHeaders.push(`${m} تحصيل`);
  }

  const headers = [
    'Account Name',
    'الفرع',
    'المديونيه',
    'اورق الضمان',
    'الحد الائتماني',
    'طريقة الدفع',
    'طبيعة النشاط',
    'المحافظة',
    'المركز',
    'الخط',
    'خ/ك',
    'المندوب الحالي',
    'تعديلات',
    'الهدف السنوي',
    'اول المدة 2026',
    'متعامل 2026',
    'قابل /غير',
    'حالة دين العميل',
    ...salesHeaders,
    'اجمالي المبيعات',
    ...collHeaders,
    'اجمالي المتأخرات',
    'متاخرات 2025',
    'متاخرات 2026',
    'مستحق حتي نهاية اغسطس',
    'اجمالي مبيعات',
    'تحصيلات',
    'مبيعات 2024',
    'تحصيلات 2024',
  ];

  const rows = customers.map((c) => {
    // Dynamic monthly sales row values
    const salesVals: number[] = [];
    let sumSales = 0;
    for (let m = 1; m <= maxMonth; m++) {
      const v = Number(c.monthlySales2026?.[m] ?? 0);
      salesVals.push(v);
      sumSales += v;
    }
    const totalSales = c.totalMonthlySales !== undefined && c.totalMonthlySales > 0 ? c.totalMonthlySales : sumSales;

    // Dynamic monthly collections row values
    const collVals: number[] = [];
    let sumColl = 0;
    for (let m = 1; m <= maxMonth; m++) {
      const v = Number(c.monthlyCollections2026?.[m] ?? 0);
      collVals.push(v);
      sumColl += v;
    }
    const totalColl = c.totalMonthlyCollections !== undefined && c.totalMonthlyCollections > 0 ? c.totalMonthlyCollections : sumColl;

    const overdue = resolveCustomerDuesValue(c);

    return [
      c.name,
      c.branchName || 'الفرع الرئيسي',
      Number(c.currentBalance ?? c.balance ?? 0),
      c.guaranteeDocs || 'إيصال أمانة',
      Number(c.creditLimit || 0),
      c.paymentTerms || 'آجل 15 يوم',
      c.activityType || 'سوبر ماركت',
      c.governorate || 'المنيا',
      c.district || '',
      c.route || '',
      c.clientType || 'خاص',
      c.salesRepName || c.repName || 'المندوب العام',
      Number(c.adjustments || 0),
      Number(c.annualTarget || 0),
      Number(c.openingBalance2026 ?? c.balance ?? 0),
      c.dealt2026 || (sumSales > 0 ? 'متعامل' : 'غير متعامل'),
      c.dealEligibility || 'قابل',
      c.debtStatus || (overdue > 0 ? 'متأخر' : 'منتظم'),
      ...salesVals,
      totalSales,
      ...collVals,
      overdue,
      Number(c.overdue2025 || 0),
      Number(c.overdue2026 || 0),
      Number(c.dueUntilPeriod || overdue),
      Number(c.totalOverallSales || totalSales),
      Number(c.totalOverallCollections || totalColl),
      Number(c.sales2024 || 0),
      Number(c.collections2024 || 0),
    ];
  });

  const ws = XLSX.utils.aoa_to_sheet([headers, ...rows]);
  XLSX.utils.book_append_sheet(wb, ws, 'تارجت_المبيعات_والعملاء');
  XLSX.writeFile(wb, `شيت_تارجت_المبيعات_والعملاء_${new Date().toISOString().split('T')[0]}.xlsx`);
}

/**
 * Generate Sample Customer Target Template with realistic rows matching user format
 */
export function generateSampleCustomerTargetTemplate(): void {
  const sampleCustomers: Customer[] = [
    {
      id: 'target-sample-1',
      code: 'CUST-TARGET-001',
      name: 'شركة وماركت الفيروز للتجارة والتوزيع',
      phone: '01012345678',
      address: 'شارع الجمهورية - بندر المنيا',
      branchName: 'فرع المنيا',
      currentBalance: 45000,
      balance: 45000,
      guaranteeDocs: 'شيك بنكي + إيصال أمانة',
      creditLimit: 150000,
      paymentTerms: 'آجل 21 يوم',
      activityType: 'هايبر ماركت وتجزئة',
      governorate: 'المنيا',
      district: 'بندر المنيا',
      route: 'خط الكورنيش والسوق',
      clientType: 'كبار',
      salesRepName: 'حسن محمد',
      repName: 'حسن محمد',
      adjustments: 10000,
      annualTarget: 1200000,
      openingBalance2026: 35000,
      dealt2026: 'متعامل',
      dealEligibility: 'قابل',
      debtStatus: 'منتظم',
      monthlySales2026: {
        1: 85000,
        2: 92000,
        3: 110000,
        4: 95000,
        5: 105000,
        6: 98000,
        7: 115000,
        8: 120000,
        9: 108000,
      },
      totalMonthlySales: 928000,
      monthlyCollections2026: {
        1: 80000,
        2: 90000,
        3: 100000,
        4: 95000,
        5: 100000,
        6: 95000,
        7: 110000,
        8: 115000,
        9: 105000,
      },
      totalMonthlyCollections: 890000,
      totalOverdueAndDue: 38000,
      overdueBalance: 38000,
      overdue2025: 0,
      overdue2026: 38000,
      dueUntilPeriod: 38000,
      duePeriodLabel: 'مستحق حتي نهاية اغسطس',
      totalOverallSales: 928000,
      totalOverallCollections: 890000,
      sales2024: 850000,
      collections2024: 820000,
    },
    {
      id: 'target-sample-2',
      code: 'CUST-TARGET-002',
      name: 'محلات الأمانة لتجارة المواد الغذائية',
      phone: '01123456789',
      address: 'طريق إطسا الزراعي - الفيوم',
      branchName: 'فرع الفيوم',
      currentBalance: 22000,
      balance: 22000,
      guaranteeDocs: 'إيصال أمانة معتمد',
      creditLimit: 60000,
      paymentTerms: 'آجل 14 يوم',
      activityType: 'سوبر ماركت',
      governorate: 'الفيوم',
      district: 'مركز إطسا',
      route: 'خط إطسا الزراعي',
      clientType: 'خاص',
      salesRepName: 'علاء عمر',
      repName: 'علاء عمر',
      adjustments: 0,
      annualTarget: 480000,
      openingBalance2026: 15000,
      dealt2026: 'متعامل',
      dealEligibility: 'قابل',
      debtStatus: 'متأخر جزئي',
      monthlySales2026: {
        1: 35000,
        2: 40000,
        3: 45000,
        4: 38000,
        5: 42000,
        6: 41000,
        7: 46000,
        8: 44000,
        9: 47000,
      },
      totalMonthlySales: 378000,
      monthlyCollections2026: {
        1: 30000,
        2: 35000,
        3: 40000,
        4: 35000,
        5: 40000,
        6: 38000,
        7: 42000,
        8: 40000,
        9: 42000,
      },
      totalMonthlyCollections: 342000,
      totalOverdueAndDue: 22000,
      overdueBalance: 22000,
      overdue2025: 5000,
      overdue2026: 17000,
      dueUntilPeriod: 22000,
      duePeriodLabel: 'مستحق حتي نهاية اغسطس',
      totalOverallSales: 378000,
      totalOverallCollections: 342000,
      sales2024: 320000,
      collections2024: 310000,
    },
  ];

  exportCustomerTargetSheetToExcel(sampleCustomers);
}

/**
 * Standard 19 Columns for Dream Group Product & Multi-branch Inventory
 *
 * عمود السعر بيحمل **سعر القطعة** — ده أساس التسعير في الشيت كله، وسعر الكرتونة
 * بيتحسب منه × شدة الكرتونة. التصدير بيكتب سعر القطعة، عشان الملف اللي بيطلع
 * من التطبيق يرجع يتقرأ بنفس الأرقام بالظبط (round-trip).
 */
export const DREAM_INVENTORY_EXCEL_COLUMNS = [
  'الكود الموحد',
  'كود المنتج',
  'اسم المنتج',
  'الحجم',
  'عدد القطع',
  'سعر القطعة',
  'Item group',
  'Family Name',
  'اللون',
  'البحيرة',
  'الفيوم',
  'القاهرة',
  'المنيا',
  'ديمشلت',
  'مخزون اكتوبر',
  'منوف',
  'منيا القمح',
  'سعر العرض',
  'لينك الصوره',
];

/**
 * سعر القطعة اللي بيتكتب في عمود السعر وقت التصدير.
 * لو الصنف متخزّن بسعر كرتونة (مفيش سعر قطعة)، بنقسّمه على الشدة.
 */
export function productSheetPiecePrice(p: Product): number {
  return resolveProductPricing({
    piecePrice: p.piecePrice ?? p.salesPrice,
    cartonPrice: p.cartonPrice,
    factor: p.cartonQuantity ?? p.factor,
  }).piecePrice;
}

/**
 * Export Products Catalog & Inventory to Excel matching the exact Dream spreadsheet format.
 * If user is branch-scoped (Sales Rep, Supervisor, Branch Manager) or a specific branch is selected,
 * only exports that specific branch's stock and details.
 */
/**
 * Daily end-of-day report for a branch manager or supervisor.
 *
 * One workbook, four tabs:
 *   1. الملخص        — branch, date, counts, totals
 *   2. المتوفر بالفرع — products whose BRANCH stock is above zero
 *   3. غير المتوفر    — the rest (need a transfer from the October warehouse)
 *   4. الفواتير المعتمدة — invoices approved and executed on the chosen day,
 *                        one row per invoice line so the branch can reconcile
 *                        what it gave out against what it had.
 *
 * "المتوفر" means the branch's own balance only. The October main warehouse is
 * deliberately not added in: stock sitting in the central warehouse is not stock
 * the branch can hand to a customer today.
 */
export const APPROVED_AND_EXECUTED_INVOICE_STATUSES: string[] = [
  'معتمدة',
  'معتمدة ومصروفة من المخزن',
  'جاري التجهيز',
  'تم وصول المنتجات',
  'قيد التوصيل',
  'تم التسليم',
  'إغلاق الطلبية',
];

const REPORT_PRODUCT_HEADERS = [
  'كود المنتج',
  'الكود الموحد',
  'اسم المنتج',
  'الحجم',
  'الكمية بالكرتونة',
  'شدة الكرتونة (ق/ك)',
  'إجمالي القطع',
  // The sheet stores the price of ONE piece. The carton price is that figure
  // multiplied by the carton factor — the same rule the importer and AppContext
  // already apply, so the report can never disagree with the rest of the app.
  'سعر القطعة',
  'سعر الكرتونة',
  'القيمة الإجمالية',
  'حالة الصنف',
  'فئة الصنف',
  'العائلة',
];

const REPORT_INVOICE_HEADERS = [
  'رقم الفاتورة',
  'التاريخ',
  'العميل',
  'كود العميل',
  'المندوب',
  'حالة الفاتورة',
  'كود المنتج',
  'الكود الموحد',
  'اسم المنتج',
  'عدد الكراتين',
  'شدة الكرتونة (ق/ك)',
  'إجمالي القطع',
  'مصروف من',
  'سعر الكرتونة',
  'إجمالي الفاتورة',
  'إجمالي الفروع',
];

const styleHeader = (ws: XLSX.WorkSheet, rowCount: number, colCount: number) => {
  for (let c = 0; c < colCount; c++) {
    const cell = ws[XLSX.utils.encode_cell({ r: 0, c })] as any;
    if (!cell) continue;
    cell.s = {
      font: { bold: true, color: { rgb: 'FFFFFF' }, sz: 11 },
      fill: { fgColor: { rgb: '0F766E' } },
      alignment: { horizontal: 'center', vertical: 'center', wrapText: true, readingOrder: 2 },
      border: { top: { style: 'thin' }, bottom: { style: 'thin' }, left: { style: 'thin' }, right: { style: 'thin' } },
    };
  }
  ws['!views'] = [{ rightToLeft: true, ySplit: rowCount > 0 ? 1 : 0 }];
  ws['!autofilter'] = rowCount > 1 ? { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: rowCount - 1, c: colCount - 1 } }) } : undefined;
};

const appendStyledSheet = (
  wb: XLSX.WorkBook,
  name: string,
  data: (string | number)[][],
  widths: number[],
  headerRowIndex = 0
) => {
  const ws = XLSX.utils.aoa_to_sheet(data.length ? data : [[]]);
  ws['!cols'] = widths.map((wch) => ({ wch }));
  styleHeader(ws, data.length, data[0]?.length || 1);
  if (headerRowIndex > 0) ws['!autofilter'] = undefined;
  XLSX.utils.book_append_sheet(wb, ws, name.slice(0, 31));
  return ws;
};

const round2 = (n: number): number => Math.round(n * 100) / 100;

/** Stock the branch itself holds, in cartons. Never includes the October warehouse. */
export function getBranchCartonStock(product: Product, branchName: string): number {
  const raw = getBranchStockForProduct(product, branchName);
  const n = Number(raw);
  return isFinite(n) ? n : 0;
}

export interface EndOfDayReportInput {
  products: Product[];
  invoices: Invoice[];
  branchName: string;
  currentUser?: User | null;
  /** yyyy-mm-dd. Empty string means "no date filter" — every approved invoice. */
  date?: string;
}

export function buildEndOfDayBranchWorkbook(input: EndOfDayReportInput): XLSX.WorkBook {
  const { products = [], invoices = [], branchName, currentUser, date = '' } = input;
  const wb = XLSX.utils.book_new();

  const toProductRow = (p: Product, stock: number): (string | number)[] => {
    const perCarton = Number(p.cartonQuantity || p.factor || 1) || 1;
    // Piece price first; fall back to the carton price divided by the factor for
    // older records that only stored the carton price.
    const savedPiece = Number(p.piecePrice || p.salesPrice || 0);
    const savedCarton = Number(p.cartonPrice || 0);
    // Keep the quotient at full precision: rounding it to 2 decimals first turned
    // 100 ÷ 24 into 4.17, and 4.17 × 24 gave 100.08 instead of 100.
    const exactPiece = savedPiece > 0 ? savedPiece : (savedCarton > 0 ? savedCarton / perCarton : 0);
    const piecePrice = Math.round(exactPiece * 10000) / 10000;
    const cartonPrice = round2(exactPiece * perCarton);
    return [
      cleanProductCode(p.code),
      p.unifiedCode || '',
      p.name || '',
      p.size || '',
      stock,
      perCarton,
      stock * perCarton,
      piecePrice,
      cartonPrice,
      stock * cartonPrice,
      p.status || '',
      p.itemGroup || p.department || p.category || '',
      p.familyName || p.classification || '',
    ];
  };

  const sorted = [...products].sort((a, b) => a.name.localeCompare(b.name, 'ar'));

  const available: (string | number)[][] = [REPORT_PRODUCT_HEADERS];
  const unavailable: (string | number)[][] = [REPORT_PRODUCT_HEADERS];

  sorted.forEach((p) => {
    const stock = getBranchCartonStock(p, branchName);
    (stock > 0 ? available : unavailable).push(toProductRow(p, stock));
  });

  const sumCartons = (rows: (string | number)[][]) =>
    rows.slice(1).reduce((s, r) => s + (Number(r[4]) || 0), 0);
  const sumValue = (rows: (string | number)[][]) =>
    rows.slice(1).reduce((s, r) => s + (Number(r[9]) || 0), 0);

  // ---- Invoices: approved + executed, scoped to the branch and the chosen day ----
  const branchKey = resolveBranchName(branchName) || branchName;
  const approved = invoices.filter((inv) => {
    if (!APPROVED_AND_EXECUTED_INVOICE_STATUSES.includes(inv.status)) return false;
    const invBranch = resolveBranchName(inv.branchName) || inv.branchName;
    if (branchKey && branchKey !== 'الكل' && invBranch !== branchKey) return false;
    if (!date) return true;
    return String(inv.date || '').slice(0, 10) === date;
  });

  const invoiceRows: (string | number)[][] = [REPORT_INVOICE_HEADERS];
  approved.forEach((inv) => {
    const items = inv.items || [];
    if (items.length === 0) {
      invoiceRows.push([
        inv.invoiceNumber, inv.date, inv.customerName, inv.customerCode || '',
        inv.repName || '', inv.status, '', '', '', 0, 0, 0, '',
        inv.totalCartons || 0, inv.estimatedGrandTotal || 0, '',
      ]);
      return;
    }
    items.forEach((it) => {
      const perCarton = Number(it.cartonQuantity || 1) || 1;
      const cartons = Number(it.cartonCount || 0) || 0;
      const pieces = Number(it.totalUnits ?? it.totalPieces ?? cartons * perCarton) || 0;
      invoiceRows.push([
        inv.invoiceNumber, inv.date, inv.customerName, inv.customerCode || '',
        inv.repName || '', inv.status,
        cleanProductCode(it.productCode), it.unifiedCode || '', it.productName || '',
        cartons, perCarton, pieces,
        it.fulfilledFrom === 'main_warehouse' ? 'المخزن الرئيسي' : it.fulfilledFrom === 'mixed' ? 'مختلط' : 'الفرع',
        Number(it.appliedPrice || it.pricePerCarton || 0) || 0,
        Number(it.netTotal || it.totalBeforeTax || 0) || 0,
        Number(inv.estimatedGrandTotal || 0) || 0,
      ]);
    });
  });

  const summaryRows: (string | number)[][] = [
    ['كشف نهاية اليوم —Branch & Stock Summary'],
    [],
    ['الفرع', branchName || 'الكل'],
    ['التاريخ', date || 'كل الفترات'],
    ['المستخدم', currentUser?.name || '—'],
    ['وقت الاستخراج', new Date().toLocaleString('ar-EG-u-nu-latn')],
    [],
    ['عدد الفواتير المعتمدة', approved.length],
    ['إجمالي قيمة الفواتير المعتمدة', approved.reduce((s, i) => s + (Number(i.estimatedGrandTotal) || 0), 0)],
    ['عدد سطور الفواتير', Math.max(0, invoiceRows.length - 1)],
    [],
    ['عدد الأصناف المتوفرة بالفرع', Math.max(0, available.length - 1)],
    ['إجمالي كراتين المتوفر', sumCartons(available)],
    ['قيمة المتوفر', sumValue(available)],
    [],
    ['عدد الأصناف غير المتوفرة', Math.max(0, unavailable.length - 1)],
    ['إجمالي كراتين غير المتوفر', sumCartons(unavailable)],
    ['قيمة غير المتوفر', sumValue(unavailable)],
  ];

  const summaryWs = XLSX.utils.aoa_to_sheet(summaryRows);
  summaryWs['!cols'] = [{ wch: 40 }, { wch: 34 }];
  summaryWs['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 1 } }];
  const titleCell = summaryWs['A1'] as any;
  if (titleCell) {
    titleCell.s = {
      font: { bold: true, sz: 14, color: { rgb: 'FFFFFF' } },
      fill: { fgColor: { rgb: '0F766E' } },
      alignment: { horizontal: 'center', vertical: 'center', readingOrder: 2 },
    };
  }
  summaryRows.forEach((row, r) => {
    if (r < 2 || row.length < 2) return;
    const a = summaryWs[XLSX.utils.encode_cell({ r, c: 0 })] as any;
    const b = summaryWs[XLSX.utils.encode_cell({ r, c: 1 })] as any;
    if (a) a.s = { font: { bold: true, sz: 11 }, alignment: { horizontal: 'right', readingOrder: 2 } };
    if (b) b.s = { alignment: { horizontal: 'right', readingOrder: 2 } };
  });
  summaryWs['!views'] = [{ rightToLeft: true }];
  XLSX.utils.book_append_sheet(wb, summaryWs, 'الملخص');

  const productWidths = [16, 16, 42, 12, 16, 16, 16, 14, 14, 16, 16, 18, 18];
  appendStyledSheet(wb, 'المتوفر بالفرع', available, productWidths);
  appendStyledSheet(wb, 'غير المتوفر', unavailable, productWidths);
  appendStyledSheet(wb, 'الفواتير المعتمدة', invoiceRows, [20, 14, 28, 16, 18, 24, 16, 16, 38, 14, 16, 14, 16, 14, 16, 16]);

  return wb;
}

export function exportEndOfDayBranchReport(input: EndOfDayReportInput): void {
  const wb = buildEndOfDayBranchWorkbook(input);
  const branch = (input.branchName || 'الكل').replace(/\s+/g, '_');
  const day = input.date || new Date().toISOString().slice(0, 10);
  XLSX.writeFile(wb, `كشف_نهاية_اليوم_${branch}_${day}.xlsx`);
}

export function exportProductsToExcel(
  products: Product[],
  branchName = 'الكل',
  currentUser?: User | null
): void {
  if (!guardHugeExport(products.length, 'كتالوج الأصناف')) return;
  const wb = XLSX.utils.book_new();

  const isBranchScoped =
    (currentUser && currentUser.role !== 'admin' && currentUser.role !== 'developer') ||
    (branchName && branchName !== 'الكل');

  const resolvedBranch = resolveBranchName(
    (currentUser && currentUser.role !== 'admin' && currentUser.role !== 'developer')
      ? (currentUser.branchName || branchName)
      : branchName
  ) || (currentUser?.branchName || branchName);

  if (isBranchScoped && resolvedBranch && resolvedBranch !== 'الكل') {
    // Single Branch Export: Strictly that branch's stock only!
    const headers = [
      'الكود الموحد',
      'كود المنتج',
      'اسم المنتج',
      'الحجم',
      'عدد القطع بالكرتونة',
      'سعر القطعة',
      'فئة الصنف',
      'العائلة',
      'اللون',
      `رصيد مخزون فرع (${resolvedBranch})`,
      'سعر العرض',
      'لينك الصورة',
    ];

    const rows = products.map((p) => {
      const stock = getBranchStockForProduct(p, resolvedBranch);
      return [
        p.unifiedCode || '',
        cleanProductCode(p.code),
        p.name,
        p.size || '',
        p.cartonQuantity || p.factor || 1,
        productSheetPiecePrice(p),
        p.itemGroup || p.department || p.category || '',
        p.familyName || p.classification || '',
        p.color || '',
        stock,
        p.promoPrice || p.offerPrice || '',
        p.imageUrl || '',
      ];
    });

    const data = [headers, ...rows];
    const ws = XLSX.utils.aoa_to_sheet(data);
    ws['!views'] = [{ rightToLeft: true }];
    ws['!cols'] = [
      { wch: 16 }, // الكود الموحد
      { wch: 16 }, // كود المنتج
      { wch: 42 }, // اسم المنتج
      { wch: 12 }, // الحجم
      { wch: 14 }, // عدد القطع
      { wch: 14 }, // سعر الكرتونة
      { wch: 18 }, // فئة الصنف
      { wch: 18 }, // العائلة
      { wch: 14 }, // اللون
      { wch: 24 }, // رصيد المخزون
      { wch: 14 }, // سعر العرض
      { wch: 48 }, // لينك الصورة
    ];

    XLSX.utils.book_append_sheet(wb, ws, `مخزون_${resolvedBranch.replace(/\s+/g, '_')}`);
    const repSuffix = currentUser?.name ? `_${currentUser.name.replace(/\s+/g, '_')}` : '';
    XLSX.writeFile(wb, `مخزون_${resolvedBranch.replace(/\s+/g, '_')}${repSuffix}_${new Date().toISOString().slice(0, 10)}.xlsx`);
    return;
  }

  const headers = [...DREAM_INVENTORY_EXCEL_COLUMNS];

  const rows = products.map((p) => {
    const stockBeheira = getBranchStockForProduct(p, 'البحيرة');
    const stockFayoum = getBranchStockForProduct(p, 'الفيوم');
    const stockCairo = getBranchStockForProduct(p, 'القاهرة');
    const stockMinya = getBranchStockForProduct(p, 'المنيا');
    const stockDimeshalt = getBranchStockForProduct(p, 'ديمشلت');
    const stockOctober =
      typeof p.mainWarehouseActual === 'number' && p.mainWarehouseActual > 0
        ? p.mainWarehouseActual
        : getBranchStockForProduct(p, 'أكتوبر');
    const stockMenouf = getBranchStockForProduct(p, 'منوف');
    const stockMeq = getBranchStockForProduct(p, 'منيا القمح');

    return [
      p.unifiedCode || '',
      cleanProductCode(p.code),
      p.name,
      p.size || '',
      p.cartonQuantity || p.factor || 1,
      productSheetPiecePrice(p),
      p.itemGroup || p.department || p.category || '',
      p.familyName || p.classification || '',
      p.color || '',
      stockBeheira,
      stockFayoum,
      stockCairo,
      stockMinya,
      stockDimeshalt,
      stockOctober,
      stockMenouf,
      stockMeq,
      p.promoPrice || p.offerPrice || '',
      p.imageUrl || '',
    ];
  });

  const data = [headers, ...rows];
  const ws = XLSX.utils.aoa_to_sheet(data);
  ws['!views'] = [{ rightToLeft: true }];

  ws['!cols'] = [
    { wch: 16 }, // الكود الموحد
    { wch: 16 }, // كود المنتج
    { wch: 40 }, // اسم المنتج
    { wch: 12 }, // الحجم
    { wch: 12 }, // عدد القطع
    { wch: 14 }, // سعر القطعة
    { wch: 18 }, // Item group
    { wch: 18 }, // Family Name
    { wch: 14 }, // اللون
    { wch: 12 }, // البحيرة
    { wch: 12 }, // الفيوم
    { wch: 12 }, // القاهرة
    { wch: 12 }, // المنيا
    { wch: 12 }, // ديمشلت
    { wch: 16 }, // مخزون اكتوبر
    { wch: 12 }, // منوف
    { wch: 14 }, // منيا القمح
    { wch: 14 }, // سعر العرض
    { wch: 48 }, // لينك الصوره
  ];

  XLSX.utils.book_append_sheet(wb, ws, 'مخزون_دريم');
  XLSX.writeFile(wb, `مخزون_شركة_دريم_${branchName}_${new Date().toISOString().slice(0, 10)}.xlsx`);
}

/**
 * Generate a blank template Excel file ready for import matching the exact 19 columns
 */
export function generateSampleExcelTemplate(): void {
  const sampleProducts: Product[] = [
    {
      id: 'sample-1',
      code: '1000061',
      unifiedCode: '#1000061',
      name: 'بمبونيرة 15010 جليز الوان',
      salesPriority: 'مرتفع',
      category: 'لوتس',
      itemGroup: 'لوتس',
      familyName: 'بمبونيرة',
      status: 'متاح',
      cartonQuantity: 6,
      size: 'وسط',
      color: 'ألوان مشكلة',
      branchStockActual: 150,
      branchStockReserved: 130,
      mainWarehouseActual: 2000,
      mainWarehouseReserved: 1800,
      branchStocks: {
        'البحيرة': 45,
        'الفيوم': 30,
        'القاهرة': 150,
        'المنيا': 60,
        'ديمشلت': 25,
        'مخزون اكتوبر': 2000,
        'أكتوبر': 2000,
        'منوف': 40,
        'منيا القمح': 55,
      },
      department: 'لوتس',
      classification: 'بمبونيرة',
      promoPrice: 320,
      piecePrice: 58.33,
      cartonPrice: 350,
      branchName: 'الفرع الرئيسي (المخزن المركزي - 6 أكتوبر)',
      imageUrl: 'https://lh3.googleusercontent.com/d/1sample_drive_id=w800',
    },
    {
      id: 'sample-2',
      code: '1000062',
      unifiedCode: '#1000062',
      name: 'طقم كاسات لوتس كلاسيك 6 ق كريستال',
      salesPriority: 'مرتفع',
      category: 'لوتس',
      itemGroup: 'لوتس',
      familyName: 'كاسات زجاج',
      status: 'متاح',
      cartonQuantity: 12,
      size: '300 مل',
      color: 'شفاف كرستال',
      branchStockActual: 80,
      branchStockReserved: 70,
      mainWarehouseActual: 1500,
      mainWarehouseReserved: 1400,
      branchStocks: {
        'البحيرة': 20,
        'الفيوم': 15,
        'القاهرة': 80,
        'المنيا': 35,
        'ديمشلت': 10,
        'مخزون اكتوبر': 1500,
        'أكتوبر': 1500,
        'منوف': 25,
        'منيا القمح': 30,
      },
      department: 'لوتس',
      classification: 'كاسات زجاج',
      promoPrice: 480,
      piecePrice: 43.33,
      cartonPrice: 520,
      branchName: 'الفرع الرئيسي (المخزن المركزي - 6 أكتوبر)',
      imageUrl: 'https://lh3.googleusercontent.com/d/2sample_drive_id=w800',
    },
  ];

  exportProductsToExcel(sampleProducts, 'نموذج_إدخال_الأصناف_دريم');
}

export const exportElectronicInvoiceToExcel = exportInvoiceToExcel;

/**
 * تصدير سجل الفواتير كملف إكسل واحد (نفس صفوف الجدول اللي المستخدم شايفها).
 *
 * الصفحة كانت بتصدّر الفاتورة **الواحدة** بملفها، لكن زر "تصدير Excel" في
 * شريط الفلاتر لازم يطلّع نتيجة البحث/الفلاتر الحالية كلها — نفس الرقم اللي
 * على الشاشة، عشان المراجعة الورقية تطابق الشاشة.
 */
export function exportInvoicesListToExcel(invoices: Invoice[], fileName = 'سجل_الفواتير'): void {
  const headers = [
    'رقم الفاتورة',
    'التاريخ',
    'الوقت',
    'العميل',
    'كود العميل',
    'المندوب',
    'الفرع',
    'عدد الكراتين',
    'عدد القطع',
    'الإجمالي (ج.م)',
    'طريقة السداد',
    'حالة الفاتورة',
  ];

  const rows = invoices.map((inv) => [
    inv.invoiceNumber,
    inv.date || '',
    inv.time || '',
    inv.customerName || '',
    inv.customerCode || '',
    inv.repName || '',
    inv.branchName || '',
    inv.totalCartons || 0,
    inv.totalPieces || 0,
    Math.round((inv.estimatedGrandTotal || 0) * 100) / 100,
    inv.paymentMethod || '',
    inv.status || '',
  ]);

  const ws = XLSX.utils.aoa_to_sheet([headers, ...rows]);
  ws['!views'] = [{ rightToLeft: true }];
  ws['!cols'] = [
    { wch: 16 }, // رقم الفاتورة
    { wch: 12 }, // التاريخ
    { wch: 10 }, // الوقت
    { wch: 32 }, // العميل
    { wch: 12 }, // كود العميل
    { wch: 18 }, // المندوب
    { wch: 24 }, // الفرع
    { wch: 12 }, // كراتين
    { wch: 12 }, // قطع
    { wch: 14 }, // الإجمالي
    { wch: 14 }, // طريقة السداد
    { wch: 24 }, // الحالة
  ];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'الفواتير');
  XLSX.writeFile(wb, `${fileName}_${new Date().toISOString().slice(0, 10)}.xlsx`);
}


/* ══════════════════════════════════════════════════════════════════════
 * فاتورة Invoice Excel **مبسطة** — بسيطة مش فخمة.
 * الأعمدة: كود الصنف / اسم الصنف / الوحدة / العدد / سعر القطعة /
 * سعر الشدة (الكرتونة) / إجمالي السطر + إجمالي المبلغ.
 * **مفيش باركود** (لا للعميل ولا للمندوب). من غير أي تنسيق/صور/ستايلات.
 * ══════════════════════════════════════════════════════════════════════ */
export function buildSimpleInvoiceRows(invoice: Invoice): (string | number)[][] {
  const cur = 'EGP';
  const rows: (string | number)[][] = [];
  rows.push(['فاتورة مبيعات مبسطة']);
  rows.push(['العميل', invoice.customerName || '']);
  rows.push(['رقم الفاتورة', invoice.invoiceNumber || '']);
  if ((invoice as any).dynamicsOrderNo) rows.push(['رقم أمر البيع (Dynamics)', String((invoice as any).dynamicsOrderNo)]);
  rows.push(['التاريخ', invoice.date || '']);
  rows.push(['العملة', cur]);
  rows.push([]);
  rows.push(['كود الصنف', 'اسم الصنف', 'الوحدة', 'العدد', 'سعر القطعة', 'سعر الشدة (الكرتونة)', 'إجمالي السطر']);

  const items = invoice.items || [];
  let grand = 0;
  for (const it of items) {
    const unit = invoiceItemUnitLabel(it);
    const count = Number(it.totalUnits ?? it.totalPieces ?? ((it.cartonCount || 0) + (it.pieceCount || 0))) || 0;
    const pricePiece = Number(it.pricePerPiece || 0);
    const priceCarton = Number(it.pricePerCarton || 0);
    const line = Number(
      it.netTotal ?? it.totalPrice ??
      (Number(it.totalBeforeTax || 0) - Number(it.discountAmount || 0) + Number(it.taxAmount || 0))
    ) || 0;
    grand += line;
    rows.push([
      String(it.productCode || ''),
      String(it.productName || ''),
      unit,
      count,
      pricePiece,
      priceCarton,
      Math.round((line + Number.EPSILON) * 100) / 100,
    ]);
  }
  rows.push([]);
  const total = Number((invoice as any).dynamicsGrandTotal ?? invoice.estimatedGrandTotal ?? (invoice as any).totalAmount ?? grand) || grand;
  rows.push(['إجمالي المبلغ', '', '', '', '', '', Math.round((total + Number.EPSILON) * 100) / 100]);
  return rows;
}

/**
 * تنزيل فاتورة Excel للعميل بشكل منظم وجاهز للطباعة:
 * هيدر شركة + عنوان + بيانات (عميل/رقم/SO/تاريخ/مندوب/فرع) + جدول بنود
 * مظلل بحدود وألوان متناوبة + إجماليات + ملاحظات. (بلا باركود.)
 * ملحوظة: ده إكسل العميل — تصدير الـ ERP الداخلي منفصل (exportInvoiceForERP).
 */
export function buildSimpleInvoiceWorksheet(invoice: Invoice): any {
  const ws: any = XLSX.utils.aoa_to_sheet([]);
  const NAVY = '0F2B38';
  const HEADER_FILL = '1B3A5C';
  const ALT_FILL = 'EEF2F7';
  const TOTAL_FILL = '0F766E';
  const thin = { style: 'thin', color: { rgb: 'CBD5E1' } };
  const borderAll = { top: thin, bottom: thin, left: thin, right: thin };
  const set = (r: number, c: number, v: string | number, style: any) => {
    const addr = XLSX.utils.encode_cell({ r, c });
    ws[addr] = { t: typeof v === 'number' ? 'n' : 's', v, s: style };
  };
  const merge = (r1: number, c1: number, r2: number, c2: number) =>
    ws['!merges'].push({ s: { r: r1, c: c1 }, e: { r: r2, c: c2 } });
  ws['!merges'] = [];
  // الباركود وتفاصيل المطابقة للمطور بس (مودال التطبيق) — مش في إكسل العميل.
  const hasBarcode = false;
  const LAST_COL = hasBarcode ? 9 : 8;
  ws['!cols'] = [
    { wch: 5 }, { wch: 14 }, { wch: 40 }, { wch: 12 }, { wch: 11 },
    { wch: 11 }, { wch: 15 }, { wch: 16 }, { wch: 17 },
    ...(hasBarcode ? [{ wch: 18 }] : []),
  ].map((c) => ({ ...c, width: c.wch } as any));
  // (SheetJS بيقرأ wch — الاحتفاظ بالاتنين آمن.)

  const companyName = (COMPANY_INFO as any)?.nameArabic || (COMPANY_INFO as any)?.name || 'شركة دريم للتجارة والتوزيع';
  const companyEn = (COMPANY_INFO as any)?.nameEnglish || (COMPANY_INFO as any)?.commercialNameEn || '';
  const regLine = `س.ت: ${(COMPANY_INFO as any)?.commercialRegister || '184920 - الجيزة'} • ب.ض: ${(COMPANY_INFO as any)?.taxNumber || '200-482-991'} • الخط الساخن: ${(COMPANY_INFO as any)?.customerService || '19000'}${companyEn ? ` • ${companyEn}` : ''}`;
  const right = { horizontal: 'right', vertical: 'center', wrapText: true };
  const center = { horizontal: 'center', vertical: 'center', wrapText: true };

  // 1) هيدر الشركة (ممركز) + خط هوية ذهبي تحت الاسم
  set(0, 0, companyEn ? `${companyName} — Dream` : companyName, { font: { bold: true, sz: 18, color: { rgb: NAVY } }, alignment: center });
  merge(0, 0, 0, LAST_COL);
  for (let c = 0; c <= LAST_COL; c++) {
    const addr = XLSX.utils.encode_cell({ r: 0, c });
    const prev: any = ws[addr] || { t: 's', v: '' };
    ws[addr] = { ...prev, s: { ...(prev.s || {}), border: { bottom: { style: 'medium', color: { rgb: 'C9A227' } } } } };
  }
  set(1, 0, regLine, { font: { sz: 10, color: { rgb: '64748B' } }, alignment: center });
  merge(1, 0, 1, LAST_COL);
  // 2) شريط العنوان + نوع الفاتورة (مبدئية قبل أمر البيع، حجز بعد وجود SO)
  const dynNoEarly = (invoice as any).dynamicsOrderNo ? String((invoice as any).dynamicsOrderNo) : '';
  const invoiceTypeLabel = dynNoEarly ? 'فاتورة حجز' : 'فاتورة مبدئية';
  set(2, 0, invoiceTypeLabel, {
    font: { bold: true, sz: 12, color: { rgb: '0F2B38' } },
    fill: { patternType: 'solid', fgColor: { rgb: 'FDE68A' } },
    alignment: center, border: borderAll,
  });
  merge(2, 0, 2, 1);
  set(2, 2, 'فاتورة مبيعات', {
    font: { bold: true, sz: 14, color: { rgb: 'FFFFFF' } },
    fill: { patternType: 'solid', fgColor: { rgb: NAVY } },
    alignment: center,
  });
  merge(2, 2, 2, LAST_COL);
  ws['!rows'] = [{ hpt: 22 }, { hpt: 15 }, { hpt: 26 }];

  // 3) البيانات
  const metaLabel = { font: { bold: true, sz: 11, color: { rgb: '334155' } }, fill: { patternType: 'solid', fgColor: { rgb: ALT_FILL } }, alignment: right, border: borderAll };
  const metaValue = { font: { sz: 11, color: { rgb: '0F172A' } }, alignment: right, border: borderAll };
  const metaRow = (r: number, label: string, value: string, label2?: string, value2?: string) => {
    set(r, 0, label, metaLabel);
    set(r, 1, value, metaValue);
    merge(r, 1, r, 3);
    if (label2 !== undefined) {
      set(r, 4, label2, metaLabel);
      set(r, 5, value2 || '', metaValue);
      merge(r, 5, r, LAST_COL);
    } else {
      merge(r, 1, r, LAST_COL);
    }
    ws['!rows'][r] = { hpt: 17 };
  };
  const dynNo = (invoice as any).dynamicsOrderNo ? String((invoice as any).dynamicsOrderNo) : '';
  const custAddress = String((invoice as any).customerAddress || (invoice as any).deliveryAddress || '').trim();
  metaRow(3, 'رقم الطلبية (التطبيق)', invoice.invoiceNumber || '—', 'رقم أمر البيع (Dynamics)', dynNo || '—');
  metaRow(4, 'التاريخ', invoice.date || '—', 'كود العميل', invoice.customerCode || '—');
  metaRow(5, 'اسم العميل', invoice.customerName || '—', 'المندوب', invoice.repName || '—');
  metaRow(6, 'العنوان', custAddress || '—', 'طريقة الدفع', invoice.paymentMethod || '—');
  metaRow(7, 'الفرع / المخزن', invoice.branchName || '—', 'نوع الفاتورة', invoiceTypeLabel);
  // تمييز القيم المهمة: رقم الطلبية واسم العميل عريض، ورقم SO بلون مميز.
  set(3, 1, invoice.invoiceNumber || '—', { font: { bold: true, sz: 12, color: { rgb: '0F172A' } }, alignment: right, border: borderAll });
  set(5, 1, invoice.customerName || '—', { font: { bold: true, sz: 12, color: { rgb: '0F172A' } }, alignment: right, border: borderAll });
  if (dynNo) {
    set(3, 5, dynNo, { font: { bold: true, sz: 12, color: { rgb: '047857' } }, alignment: right, border: borderAll });
  }

  // 4) جدول البنود
  const HEADER_ROW = 8;
  const headers = ['م', 'كود الصنف', 'اسم الصنف', 'المقاس', 'اللون', 'الوحدة', 'الكمية', 'سعر الوحدة', 'الإجمالي', ...(hasBarcode ? ['الباركود'] : [])];
  const headerStyle = {
    font: { bold: true, sz: 11, color: { rgb: 'FFFFFF' } },
    fill: { patternType: 'solid', fgColor: { rgb: HEADER_FILL } },
    alignment: center, border: borderAll,
  };
  headers.forEach((h, c) => set(HEADER_ROW, c, h, headerStyle));
  ws['!rows'][HEADER_ROW] = { hpt: 20 };

  const items = invoice.items || [];
  let grand = 0;
  let totalQty = 0;
  const setFormula = (r: number, c: number, formula: string, value: number, style: any) => {
    const addr = XLSX.utils.encode_cell({ r, c });
    ws[addr] = { t: 'n', v: value, f: formula, s: style };
  };
  items.forEach((it, i) => {
    const r = HEADER_ROW + 1 + i;
    const unit = invoiceItemUnitLabel(it);
    const isCarton = unit === 'كرتونة';
    const qty = isCarton
      ? (Number(it.cartonCount) > 0
          ? Number(it.cartonCount)
          : (Number(it.totalUnits ?? it.totalPieces ?? 0) || 0) / (Number(it.cartonQuantity) || 1))
      : Number(it.totalUnits ?? it.totalPieces ?? ((it.cartonCount || 0) + (it.pieceCount || 0))) || 0;
    const unitPrice = isCarton
      ? Number(it.pricePerCarton || it.appliedPrice || 0)
      : Number(it.pricePerPiece || it.appliedPrice || (Number(it.cartonQuantity) > 0 ? Number(it.pricePerCarton || 0) / Number(it.cartonQuantity) : 0));
    const line = Number(it.netTotal ?? it.totalPrice ?? (Number(it.totalBeforeTax || 0) - Number(it.discountAmount || 0) + Number(it.taxAmount || 0))) || 0;
    grand += line;
    totalQty += qty;
    const fill = i % 2 === 1 ? { patternType: 'solid', fgColor: { rgb: ALT_FILL } } : undefined;
    const base: any = { font: { sz: 11, color: { rgb: '1E293B' } }, border: borderAll, ...(fill ? { fill } : {}) };
    set(r, 0, i + 1, { ...base, alignment: center });
    set(r, 1, String(it.productCode || ''), { ...base, alignment: center, font: { sz: 11, bold: true, color: { rgb: '1E293B' } } });
    set(r, 2, it.productName || '', { ...base, alignment: right });
    set(r, 3, (it as any).size || (it as any).product?.size || '—', { ...base, alignment: center });
    set(r, 4, (it as any).color || '—', { ...base, alignment: center });
    set(r, 5, unit, { ...base, alignment: center, font: { sz: 11, bold: true, color: { rgb: '1E293B' } } });
    set(r, 6, qty, { ...base, alignment: center, numFmt: '#,##0' });
    set(r, 7, unitPrice, { ...base, alignment: center, numFmt: '#,##0.00' });
    // إجمالي السطر بمعادلة حية (كمية × سعر) وقيمة مخزنة للقراءات البسيطة.
    setFormula(r, 8, `G${r + 1}*H${r + 1}`, Math.round((line + Number.EPSILON) * 100) / 100, { ...base, alignment: center, numFmt: '#,##0.00', font: { sz: 11, bold: true, color: { rgb: '0F172A' } } });
    if (hasBarcode) {
      set(r, 9, String((it as any).barcode || (it as any).product?.barcode || '—'), { ...base, alignment: center, font: { sz: 10, color: { rgb: '334155' } } });
    }
    ws['!rows'][r] = { hpt: 17 };
  });

  // 5) الإجماليات
  let tr = HEADER_ROW + 1 + items.length;
  const totalLabelStyle = { font: { bold: true, sz: 11, color: { rgb: '334155' } }, alignment: right, border: borderAll };
  const totalValueStyle = { font: { sz: 11, color: { rgb: '0F172A' } }, alignment: center, numFmt: '#,##0.00', border: borderAll };
  const totalRow = (label: string, value: number, strong = false, formula?: string) => {
    set(tr, 5, label, strong ? { ...totalLabelStyle, font: { bold: true, sz: 12, color: { rgb: 'FFFFFF' } }, fill: { patternType: 'solid', fgColor: { rgb: TOTAL_FILL } } } : totalLabelStyle);
    merge(tr, 5, tr, 7);
    const vStyle = strong
      ? { font: { bold: true, sz: 14, color: { rgb: 'FFFFFF' } }, fill: { patternType: 'solid', fgColor: { rgb: TOTAL_FILL } }, alignment: center, numFmt: '#,##0.00', border: borderAll }
      : totalValueStyle;
    if (formula) setFormula(tr, 8, formula, Math.round((value + Number.EPSILON) * 100) / 100, vStyle);
    else set(tr, 8, Math.round((value + Number.EPSILON) * 100) / 100, vStyle);
    if (hasBarcode) merge(tr, 8, tr, 9);
    ws['!rows'][tr] = { hpt: strong ? 26 : 17 };
    tr += 1;
  };
  totalRow('عدد الأصناف', items.length);
  totalRow('إجمالي الكميات', totalQty);
  const subtotal = Number((invoice as any).subtotal ?? items.reduce((s, it) => s + (Number(it.totalBeforeTax) || 0), 0)) || 0;
  if (subtotal > 0 && Math.abs(subtotal - grand) > 0.001) totalRow('المجموع الفرعي', subtotal);
  if (Number(invoice.discountAmount) > 0) totalRow('خصم', -Number(invoice.discountAmount));
  if (Number(invoice.taxAmount) > 0) totalRow('ضريبة', Number(invoice.taxAmount));
  const dynGrand = Number((invoice as any).dynamicsGrandTotal);
  const grandTotal = Number((invoice as any).dynamicsGrandTotal ?? invoice.estimatedGrandTotal ?? (invoice as any).totalAmount ?? grand) || grand;
  const firstItemRow = HEADER_ROW + 2; // 1-based أول سطر بنود
  const lastItemRow = HEADER_ROW + 1 + items.length; // 1-based آخر سطر بنود
  const grandFormula =
    !Number.isFinite(dynGrand) && items.length > 0 ? `SUM(I${firstItemRow}:I${lastItemRow})` : undefined;
  totalRow('الإجمالي المستحق (ج.م)', grandTotal, true, grandFormula);

  // 6) ملاحظات
  set(tr + 1, 0, 'هذه نسخة من الفاتورة للعميل. الأسعار والبنود المعتمدة نهائيًا هي المسجلة على أمر البيع في Dynamics؛ وفاتورة الحجز الرسمية تُصدر من النظام وتُرسل لكم. شكرًا لتعاملكم معنا.', {
    font: { sz: 9, italic: true, color: { rgb: '64748B' } }, alignment: right,
  });
  merge(tr + 1, 0, tr + 1, LAST_COL);
  ws['!rows'][tr + 1] = { hpt: 28 };

  // 7) توقيعات الاستلام (مندوب / مشرف / إدارة)
  const sigRow = tr + 3;
  const sigStyle = { font: { bold: true, sz: 11, color: { rgb: '334155' } }, alignment: right };
  set(sigRow, 0, 'المندوب: ____________________', sigStyle);
  merge(sigRow, 0, sigRow, 2);
  set(sigRow, 3, 'المشرف: ____________________', sigStyle);
  merge(sigRow, 3, sigRow, 5);
  set(sigRow, 6, 'الإدارة: ____________________', sigStyle);
  merge(sigRow, 6, sigRow, LAST_COL);
  ws['!rows'][sigRow] = { hpt: 22 };

  // نطاق الورقة صراحةً — من غيره كاتب SheetJS بيكتب المدموجات والحدود بس
  // ويسيب الخلايا (الملف بيطلع فاضي في Excel).
  ws['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: sigRow, c: LAST_COL } });

  // إعدادات العرض والطباعة
  ws['!views'] = [{ rightToLeft: true, RTL: true } as any];
  ws['!pageSetUpPr'] = { fitToPage: true };
  ws['!pageSetup'] = { orientation: 'portrait', paperSize: 9, fitToWidth: 1, fitToHeight: 0 };
  ws['!printTitleRows'] = `${HEADER_ROW + 1}:${HEADER_ROW + 1}`;
  ws['!margins'] = { left: 0.3, right: 0.3, top: 0.4, bottom: 0.4, header: 0.2, footer: 0.2 };
  (ws as any)['!oddFooter'] = { center: { text: 'صفحة &P من &N', sz: 9, font: 'Calibri' } };

  return ws;
}

export function downloadSimpleInvoiceExcel(invoice: Invoice): void {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, buildSimpleInvoiceWorksheet(invoice), 'فاتورة');
  const safe = (invoice.invoiceNumber || 'order').replace(/[^\w\u0621-\u064A]/g, '_');
  XLSX.writeFile(wb, 'فاتورة_' + safe + '.xlsx');
}
