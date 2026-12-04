/**
 * دليل الفروع الثابتة اللي الإدارة بتشتغل عليها.
 *
 * الشيتات وقاعدة العملاء بيكتبوا الفرع بأشكال مختلفة
 * («فرع ديمشلت» / «ديمشلت» / «المنوفية» / «فرع المنيا»)، وده بيوحّدهم
 * في قائمة واحدة عشان فلتر الفرع في التحليلات يطلع صح.
 */
export const CANONICAL_BRANCHES = [
  'الفيوم',
  'ديمشلت',
  'منوف',
  'منيا القمح',
  'القاهرة',
  'البحيرة',
  'المنيا'
] as const;

export type CanonicalBranch = (typeof CANONICAL_BRANCHES)[number];

export const UNKNOWN_BRANCH = 'غير محدد';

const BRANCH_PATTERNS: Array<{ branch: CanonicalBranch; needles: string[] }> = [
  // لازم تتفحص قبل «المنيا» لأن الاسم بيحتوي «منيا»
  { branch: 'منيا القمح', needles: ['منياالقمح', 'منيالقمح', 'مالقمح', 'القمح'] },
  { branch: 'ديمشلت', needles: ['ديمشلت'] },
  { branch: 'منوف', needles: ['منوف'] },
  { branch: 'الفيوم', needles: ['الفيوم', 'فيوم', '16'] },
  { branch: 'القاهرة', needles: ['القاهره', 'قاهرة', 'cairo'] },
  { branch: 'البحيرة', needles: ['البحيره', 'بحيرة'] },
  { branch: 'المنيا', needles: ['المنيا', 'منيا'] }
];

function normalizeBranchText(raw?: string | null): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[\u064B-\u0652\u0640]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/(فرع|مخزن|منطقه|منطقة|مركز)/g, ' ')
    .replace(/[\s_\-\\/.,]+/g, '');
}

/** يرجّع الفرع المعتمد من أي نص، أو null لو النص مش تابع لفرع معروف. */
export function normalizeBranchName(raw?: string | null): CanonicalBranch | null {
  const text = normalizeBranchText(raw);
  if (!text) return null;
  const hit = BRANCH_PATTERNS.find((pattern) =>
    pattern.needles.some((needle) => text.includes(needle))
  );
  return hit ? hit.branch : null;
}

/** اسم الفرع النهائي للعرض/الفلترة (مع «غير محدد» كبديل). */
export function resolveBranchLabel(raw?: string | null): CanonicalBranch | string {
  return normalizeBranchName(raw) || UNKNOWN_BRANCH;
}

/**
 * أسماء مخزن أكتوبر اللي ممكن تيجي في branchStocks (الشيت بيكتبه بأكتر من شكل).
 * مكان واحد بدل ما كل شاشة تدوّر على اسمين بس وتفوّت الباقي.
 */
export const OCTOBER_STOCK_KEYS = [
  'مخزون اكتوبر',
  'مخزون أكتوبر',
  'الفرع الرئيسي (المخزن المركزي - 6 أكتوبر)',
  'متاح اكتوبر',
  'متاح أكتوبر',
  'مخزن اكتوبر',
  'مخزن أكتوبر',
] as const;

/** رصيد مخزن أكتوبر: العمود الرئيسي، وإلا أول اسم موجود في branchStocks. */
export function getOctoberStock(p: {
  mainWarehouseActual?: number;
  branchStocks?: Record<string, number>;
}): number {
  if (p.mainWarehouseActual) return p.mainWarehouseActual;
  for (const key of OCTOBER_STOCK_KEYS) {
    const value = p.branchStocks?.[key];
    if (value !== undefined && value !== null) return Number(value) || 0;
  }
  return 0;
}

/**
 * رصيد فرع واحد من branchStocks. الشيت بيكتب الفرع باسمين («فرع القاهرة» و«القاهرة»)
 * ومزامنة D365 بتكتب «فرع القاهرة» — فبنقرا «فرع X» الأول وبعدين «X».
 * يرجّع undefined لو الفرع مش موجود خالص.
 */
export function readBranchStock(
  branchStocks: Record<string, number> | undefined | null,
  branch: string
): number | undefined {
  if (!branchStocks) return undefined;
  const bare = String(branch || '').replace(/^فرع\s+/, '').trim();
  const value = branchStocks[`فرع ${bare}`] ?? branchStocks[bare];
  return typeof value === 'number' && !Number.isNaN(value) ? value : undefined;
}

/**
 * إجمالي رصيد الفروع التشغيلية (من غير أكتوبر). كل فرع بيتحسب مرة واحدة:
 * الجمع على كل مفاتيح branchStocks كان بيحسب «فرع القاهرة» و«القاهرة» مرتين.
 */
export function sumOperationalBranchStock(
  branchStocks: Record<string, number> | undefined | null
): number | undefined {
  if (!branchStocks) return undefined;
  let total = 0;
  let countedAny = false;
  for (const branch of CANONICAL_BRANCHES) {
    const value = readBranchStock(branchStocks, branch);
    if (value === undefined) continue;
    total += Math.max(0, value);
    countedAny = true;
  }
  return countedAny ? total : undefined;
}
