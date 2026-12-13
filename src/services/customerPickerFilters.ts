import type { Customer } from '../types';

/** فلتر القطاع في منتقي العملاء. */
export type CustomerSectorFilter = 'all' | 'home' | 'electrical';

const repOf = (c: Customer) => String(c.salesRepName || c.repName || '').trim();
const branchOf = (c: Customer) => String(c.branchName || '').trim();

/**
 * العميل تبع القطاع ده؟ عميل «مشترك» أو من غير قطاع متسجل بيظهر في
 * القطاعين — عشان الفلتر ما يخبّيش عملاء بياناتهم ناقصة.
 */
export function customerMatchesSector(c: Customer, sector: CustomerSectorFilter): boolean {
  if (sector === 'all') return true;
  const s = c.sector;
  if (!s || s === 'both' || s === 'all') return true;
  return s === sector;
}

export interface CustomerPickerFilters {
  sector: CustomerSectorFilter;
  branch: string; // 'all' أو اسم الفرع
  rep: string; // 'all' أو اسم المندوب
}

/**
 * فلاتر متسلسلة: القطاع ← الفرع ← المندوب.
 *  - الفروع المتاحة = فروع عملاء القطاع المختار.
 *  - المناديب المتاحين = مناديب عملاء القطاع + الفرع المختارين بس
 *    (اختيار «فرع المنيا» يقصّر قايمة المناديب على مناديب المنيا).
 */
export function customerPickerOptions(customers: readonly Customer[], f: CustomerPickerFilters) {
  const bySector = customers.filter((c) => customerMatchesSector(c, f.sector));
  const byBranch = f.branch === 'all' ? bySector : bySector.filter((c) => branchOf(c) === f.branch);
  const uniq = (xs: string[]) => Array.from(new Set(xs.filter(Boolean))).sort((a, b) => a.localeCompare(b, 'ar'));
  const sectors = new Set(customers.map((c) => c.sector).filter((s) => s === 'home' || s === 'electrical'));
  return {
    branches: uniq(bySector.map(branchOf)),
    reps: uniq(byBranch.map(repOf)),
    /** فيه عملاء من القطاعين؟ لو قطاع واحد بس، فلتر القطاع ملوش لازمة. */
    hasBothSectors: sectors.size > 1,
  };
}

/** العملاء بعد تطبيق القطاع + الفرع + المندوب. */
export function filterCustomersByPicker(customers: readonly Customer[], f: CustomerPickerFilters): Customer[] {
  return customers.filter(
    (c) =>
      customerMatchesSector(c, f.sector) &&
      (f.branch === 'all' || branchOf(c) === f.branch) &&
      (f.rep === 'all' || repOf(c) === f.rep),
  );
}
