import { CustomerItemSaleRecord, Product } from '../types';
import { MONTH_LABELS, sumSalesAmount, sumSalesQuantity } from './customerItemSalesInsights';

/**
 * طبقة تحليلات لوحة «مبيعات الأصناف» (Item-centric dashboard).
 *
 * كل الدوال Pure وبتشتغل على نفس السجلات المفلترة بالصلاحيات، عشان الأرقام
 * تفضل متسقة بين الكروت والرسوم والجداول. مفيش أي اعتماد على تصميم الواجهة.
 */

export const GROUP_COLORS = [
  '#102b4e',
  '#c99a43',
  '#0e9f8a',
  '#2563EB',
  '#8b5cf6',
  '#ef7d3a',
  '#94a3b8'
];

const amountOf = (record: CustomerItemSaleRecord): number => {
  const value = Number(record.amount);
  return Number.isFinite(value) ? value : 0;
};

const quantityOf = (record: CustomerItemSaleRecord): number => {
  const value = Number(record.quantity);
  return Number.isFinite(value) ? value : 0;
};

const monthOf = (record: CustomerItemSaleRecord): number => {
  const value = Number(record.month);
  return Number.isFinite(value) && value >= 1 && value <= 12 ? value : 0;
};

const normalizeItemCode = (value?: string): string =>
  (value || '').trim().replace(/^#/, '').toLowerCase();

/**
 * هوية الصنف في كل تحليلات مبيعات الأصناف.
 *
 * كود المنتج ممكن يتكرر (نفس المنتج بألوان مختلفة)، والكود الموحد هو
 * اللي بيفرّق اللون وبيبقى فريد — فبنعتمد عليه أولاً، وبعده كود الصنف.
 * البادئة (u:/c:) بتمنع أي تطابق عشوائي بين كود موحد وكود منتج بنفس الرقم.
 */
export function resolveItemKey(record: CustomerItemSaleRecord): string {
  const unified = normalizeItemCode(record.unifiedCode);
  if (unified) return `u:${unified}`;
  const code = normalizeItemCode(record.itemCode);
  if (code) return `c:${code}`;
  return (record.itemName || '').trim() || 'غير محدد';
}

const itemKeyOf = (record: CustomerItemSaleRecord): string => resolveItemKey(record);

const customerKeyOf = (record: CustomerItemSaleRecord): string =>
  (record.customerAccount || record.invoicingName || '').trim();

/**
 * قيم عائلة غير مفيدة (فاضية/عامة) — ممكن يجيبها الشيت أو التحويل.
 * بنساوي بين «عام» و«عامة» و«أصناف عامة» (أشكال الكتابة العربية).
 */
const normalizeFamilyText = (value: string): string =>
  value
    .trim()
    .replace(/[إأآا]/g, 'ا')
    .replace(/[ىي]/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/\s+/g, ' ');

const GENERIC_FAMILY_VALUES = new Set(
  ['عام', 'عامة', 'أصناف عامة', 'غير محدد', 'بدون تصنيف', 'بدون', 'الكل', '---', '-', '0', ''].map(normalizeFamilyText)
);

export const isGenericFamilyValue = (value?: string | null): boolean => {
  const text = String(value ?? '').trim();
  if (!text) return true;
  return GENERIC_FAMILY_VALUES.has(normalizeFamilyText(text));
};

/**
 * هل القيمة شكلها كود صنف ولا اسم/نص؟
 * الكود الموحد في بعض الشيتات بييجي كنص (اسم الصنف مثلاً) — وده كان بيظهر
 * مكان الكود تحت اسم الصنف في الجدول، فبنلغيه ويرجع كود الصنف.
 */
export const looksLikeItemCode = (value?: string | null): boolean => {
  const text = String(value ?? '').trim();
  if (!text || text.length > 30) return false;
  if (/[\u0600-\u06FF]/.test(text)) return false;
  if (/\s/.test(text)) return false;
  return /^[A-Za-z0-9\u0660-\u0669._#\-\/\\]+$/.test(text);
};

/** عائلة الصنف من كتالوج المنتجات (Family Name ثم الفئة ثم القسم...). */
export const resolveProductFamily = (product?: Product | null): string => {
  if (!product) return '';
  const candidates = [
    product.familyName,
    product.classification,
    product.department,
    product.itemGroup,
    product.category
  ];
  for (const candidate of candidates) {
    const text = String(candidate ?? '').trim();
    if (text && !isGenericFamilyValue(text)) return text;
  }
  return '';
};

/**
 * فهرس كتالوج المنتجات لمطابقة حركات المبيعات بالكود/الكود الموحد.
 * بنيطة Map بدل find لكل حركة — عشان مئات الآلاف من الصفوف.
 */
export const buildProductFamilyLookup = (products: Product[]) => {
  const byCode = new Map<string, Product>();
  const byUnified = new Map<string, Product>();
  const byName = new Map<string, Product>();

  const normalize = (raw?: string | null): string => {
    const text = String(raw ?? '').trim().toLowerCase();
    if (!text) return '';
    // تطبيع عربي + شيل الرموز والمسافات: أسماء الأصناف في الشيت والكتالوج
    // بتختلف في الهمزات والتاء المربوطة والشرطات، وده كان بيمنع مطابقة العائلة.
    const cleaned = text
      .replace(/[\u064B-\u0652\u0640]/g, '')
      .replace(/[\u0623\u0625\u0622\u0627]/g, '\u0627')
      .replace(/[\u0649\u064A]/g, '\u064A')
      .replace(/\u0629/g, '\u0647')
      .replace(/[^\p{L}\p{N}]+/gu, '')
      .replace(/\.0+$/, '');
    // أكواد رقمية بأصفار بادئة («01004028» في الشيت مقابل «1004028» في الكتالوج)
    return /^\d+$/.test(cleaned) ? cleaned.replace(/^0+(?=\d)/, '') : cleaned;
  };

  (products || []).forEach((product) => {
    if (!product) return;
    const code = normalize(product.code);
    const unified = normalize(product.unifiedCode);
    const name = normalize(product.name);
    if (code && !byCode.has(code)) byCode.set(code, product);
    if (unified && !byUnified.has(unified)) byUnified.set(unified, product);
    // فهرس بالاسم كمان: شيتات المبيعات كتير أكوادها مش متطابقة مع الكتالوج،
    // فمطابقة اسم الصنف (بعد تطبيع المسافات والرموز) هي آخر وسيلة نجيب
    // بيها العائلة بدل ما كل الصفوف تفضل «عام».
    if (name && !byName.has(name)) byName.set(name, product);
  });

  const find = (record: CustomerItemSaleRecord): Product | undefined => {
    const unified = normalize(record.unifiedCode);
    if (unified && byUnified.has(unified)) return byUnified.get(unified);
    const code = normalize(record.itemCode);
    if (code && byCode.has(code)) return byCode.get(code);
    const name = normalize(record.itemName);
    if (name && byName.has(name)) return byName.get(name);
    return undefined;
  };

  return { byCode, byUnified, byName, find };
};

/**
 * مجموعة/فئة الصنف المعتمدة للعرض.
 * الأولوية لعمود «التعريفات» لأنه هو التصنيف الحقيقي في شيت الـ ERP
 * (Item group عندهم بيكون «عام» لكل الصفوف فمش مفيد)، وبعده Item group
 * ثم Family Dimension.
 */
export function resolveItemGroup(record: CustomerItemSaleRecord): string {
  const definitions = (record.definitions || '').trim();
  if (!isGenericFamilyValue(definitions)) return definitions;
  const group = (record.itemGroup || '').trim();
  if (!isGenericFamilyValue(group)) return group;
  const family = (record.familyDimension || '').trim();
  if (!isGenericFamilyValue(family)) return family;
  return 'عام';
}

/**
 * resolver للعائلة: الشيت الأول، ولو القيمة عامة («عام») بنجيب عائلة الصنف
 * من الكتالوج بالكود/الكود الموحد/الاسم. فيه كاش عشان مئات آلاف الصفوف.
 */
export function createFamilyResolver(lookup: ReturnType<typeof buildProductFamilyLookup>) {
  const cache = new Map<string, string>();
  return (record: CustomerItemSaleRecord): string => {
    const fromSheet = resolveItemGroup(record);
    if (!isGenericFamilyValue(fromSheet)) return fromSheet;
    const key = `${record.itemCode || ''}|${record.unifiedCode || ''}|${record.itemName || ''}`;
    const cached = cache.get(key);
    if (cached !== undefined) return cached;
    const fromCatalog = resolveProductFamily(lookup.find(record));
    const resolved = fromCatalog && !isGenericFamilyValue(fromCatalog) ? fromCatalog : fromSheet || 'عام';
    if (cache.size > 200000) cache.clear();
    cache.set(key, resolved);
    return resolved;
  };
}

export const growthPct = (current: number, previous: number): number | null =>
  previous > 0 ? ((current - previous) / previous) * 100 : null;

/* ------------------------------------------------------------------ */
/* 1) توزيع المبيعات حسب الفئات (Donut)                                */
/* ------------------------------------------------------------------ */

export interface GroupShareInsight {
  name: string;
  amount: number;
  quantity: number;
  itemsCount: number;
  customersCount: number;
  sharePct: number;
  color: string;
}

export interface GroupMixResult {
  groups: GroupShareInsight[];
  totalAmount: number;
  totalQuantity: number;
  totalItems: number;
}

export function buildGroupInsights(
  records: CustomerItemSaleRecord[],
  maxSlices = 6,
  resolveFamily: (record: CustomerItemSaleRecord) => string = resolveItemGroup
): GroupMixResult {
  const map = new Map<
    string,
    { amount: number; quantity: number; items: Set<string>; customers: Set<string> }
  >();

  records.forEach((record) => {
    const name = resolveFamily(record);
    const entry =
      map.get(name) ||
      { amount: 0, quantity: 0, items: new Set<string>(), customers: new Set<string>() };
    entry.amount += amountOf(record);
    entry.quantity += quantityOf(record);
    entry.items.add(itemKeyOf(record));
    const customer = customerKeyOf(record);
    if (customer) entry.customers.add(customer);
    map.set(name, entry);
  });

  const totalAmount = Array.from(map.values()).reduce((acc, entry) => acc + entry.amount, 0);
  const allItems = new Set<string>();
  records.forEach((record) => allItems.add(itemKeyOf(record)));

  const sorted = Array.from(map.entries()).sort((a, b) => b[1].amount - a[1].amount);
  const head = sorted.slice(0, maxSlices);
  const tail = sorted.slice(maxSlices);
  const tailAmount = tail.reduce((acc, [, entry]) => acc + entry.amount, 0);
  const tailQuantity = tail.reduce((acc, [, entry]) => acc + entry.quantity, 0);
  const tailItems = new Set<string>();
  const tailCustomers = new Set<string>();
  tail.forEach(([, entry]) => {
    entry.items.forEach((item) => tailItems.add(item));
    entry.customers.forEach((customer) => tailCustomers.add(customer));
  });

  const groups: GroupShareInsight[] = head.map(([name, entry], index) => ({
    name,
    amount: entry.amount,
    quantity: entry.quantity,
    itemsCount: entry.items.size,
    customersCount: entry.customers.size,
    sharePct: totalAmount > 0 ? (entry.amount / totalAmount) * 100 : 0,
    color: GROUP_COLORS[index % GROUP_COLORS.length]
  }));

  if (tail.length > 0) {
    groups.push({
      name: `أخرى (${tail.length})`,
      amount: tailAmount,
      quantity: tailQuantity,
      itemsCount: tailItems.size,
      customersCount: tailCustomers.size,
      sharePct: totalAmount > 0 ? (tailAmount / totalAmount) * 100 : 0,
      color: GROUP_COLORS[GROUP_COLORS.length - 1]
    });
  }

  return {
    groups,
    totalAmount,
    totalQuantity: sumSalesQuantity(records),
    totalItems: allItems.size
  };
}
/* ------------------------------------------------------------------ */
/* 2) ترتيب الأصناف (أعلى قيمة / أعلى كمية / أقل حركة)                 */
/* ------------------------------------------------------------------ */

export type ItemRankingMetric = 'amount' | 'quantity';

export interface ItemRankingRow {
  itemCode: string;
  itemName: string;
  itemGroup: string;
  unit: string;
  amount: number;
  quantity: number;
  customersCount: number;
  sharePct: number;
  growthPct: number | null;
  /** آخر شهر فيه حركة بيع للصنف داخل النطاق الكامل */
  lastMonth: number | null;
  lastMonthLabel: string;
}

interface ItemAccumulator {
  itemCode: string;
  itemName: string;
  itemGroup: string;
  unit: string;
  amount: number;
  quantity: number;
  customers: Set<string>;
  lastMonth: number | null;
}

function accumulateItems(records: CustomerItemSaleRecord[]): Map<string, ItemAccumulator> {
  const map = new Map<string, ItemAccumulator>();

  records.forEach((record) => {
    const key = itemKeyOf(record);
    const entry: ItemAccumulator =
      map.get(key) || {
        itemCode: (record.unifiedCode || record.itemCode || '').trim(),
        itemName: record.itemName || record.definitions || 'صنف غير محدد',
        itemGroup: resolveItemGroup(record),
        unit: record.unit || 'وحدة',
        amount: 0,
        quantity: 0,
        customers: new Set<string>(),
        lastMonth: null
      };

    if (record.itemName) entry.itemName = record.itemName;
    if (record.unit) entry.unit = record.unit;
    entry.itemGroup = resolveItemGroup(record);
    entry.amount += amountOf(record);
    entry.quantity += quantityOf(record);
    const customer = customerKeyOf(record);
    if (customer) entry.customers.add(customer);
    const month = monthOf(record);
    if (month > 0 && (entry.lastMonth === null || month > entry.lastMonth)) {
      entry.lastMonth = month;
    }
    map.set(key, entry);
  });

  return map;
}

export interface BuildItemRankingOptions {
  metric?: ItemRankingMetric;
  limit?: number;
  order?: 'desc' | 'asc';
  /** استبعاد الأصناف اللي مفيهاش أي حركة (افتراضي: نعم) */
  excludeZero?: boolean;
}

export function buildItemRanking(
  records: CustomerItemSaleRecord[],
  previousRecords: CustomerItemSaleRecord[] = [],
  options: BuildItemRankingOptions = {}
): ItemRankingRow[] {
  const { metric = 'amount', limit = 10, order = 'desc', excludeZero = true } = options;

  const current = accumulateItems(records);
  const previous = accumulateItems(previousRecords);
  const total = Array.from(current.values()).reduce(
    (acc, entry) => acc + (metric === 'quantity' ? entry.quantity : entry.amount),
    0
  );

  const rows: ItemRankingRow[] = Array.from(current.entries()).map(([key, entry]) => {
    const previousEntry = previous.get(key);
    const previousValue = previousEntry
      ? metric === 'quantity'
        ? previousEntry.quantity
        : previousEntry.amount
      : 0;
    const value = metric === 'quantity' ? entry.quantity : entry.amount;

    return {
      itemCode: entry.itemCode,
      itemName: entry.itemName,
      itemGroup: entry.itemGroup,
      unit: entry.unit,
      amount: entry.amount,
      quantity: entry.quantity,
      customersCount: entry.customers.size,
      sharePct: total > 0 ? (value / total) * 100 : 0,
      growthPct: growthPct(value, previousValue),
      lastMonth: entry.lastMonth,
      lastMonthLabel: entry.lastMonth ? MONTH_LABELS[entry.lastMonth] : '—'
    };
  });

  const filtered = excludeZero
    ? rows.filter((row) => (metric === 'quantity' ? row.quantity : row.amount) > 0)
    : rows;

  filtered.sort((a, b) => {
    const first = metric === 'quantity' ? a.quantity : a.amount;
    const second = metric === 'quantity' ? b.quantity : b.amount;
    return order === 'asc' ? first - second : second - first;
  });

  return filtered.slice(0, limit);
}

/**
 * يحسب قوائم أعلى الأصناف بالقيمة والكمية والأصناف الأقل حركة في لفة واحدة فقط
 * بدلاً من بناء خريطة الأصناف 3 مرات متكررة (6 لفات على 100 ألف صف → لفتين فقط).
 */
export function buildItemRankingsBundle(
  records: CustomerItemSaleRecord[],
  previousRecords: CustomerItemSaleRecord[] = [],
  limits: { topAmountLimit?: number; topQtyLimit?: number; slowLimit?: number } = {}
): {
  topByAmount: ItemRankingRow[];
  topByQuantity: ItemRankingRow[];
  slowMovers: ItemRankingRow[];
} {
  const { topAmountLimit = 10, topQtyLimit = 10, slowLimit = 6 } = limits;
  const current = accumulateItems(records);
  const previous = accumulateItems(previousRecords);

  let totalAmount = 0;
  let totalQuantity = 0;
  current.forEach((entry) => {
    totalAmount += entry.amount;
    totalQuantity += entry.quantity;
  });

  const amountRows: ItemRankingRow[] = [];
  const qtyRows: ItemRankingRow[] = [];

  current.forEach((entry, key) => {
    const prevEntry = previous.get(key);
    const base = {
      itemCode: entry.itemCode,
      itemName: entry.itemName,
      itemGroup: entry.itemGroup,
      unit: entry.unit,
      amount: entry.amount,
      quantity: entry.quantity,
      customersCount: entry.customers.size,
      lastMonth: entry.lastMonth,
      lastMonthLabel: entry.lastMonth ? MONTH_LABELS[entry.lastMonth] : '—',
    };

    if (entry.amount > 0) {
      amountRows.push({
        ...base,
        sharePct: totalAmount > 0 ? (entry.amount / totalAmount) * 100 : 0,
        growthPct: growthPct(entry.amount, prevEntry ? prevEntry.amount : 0),
      });
    }
    if (entry.quantity > 0) {
      qtyRows.push({
        ...base,
        sharePct: totalQuantity > 0 ? (entry.quantity / totalQuantity) * 100 : 0,
        growthPct: growthPct(entry.quantity, prevEntry ? prevEntry.quantity : 0),
      });
    }
  });

  const byAmountDesc = [...amountRows].sort((a, b) => b.amount - a.amount);
  const slowAsc = [...amountRows].sort((a, b) => a.amount - b.amount);
  const byQtyDesc = [...qtyRows].sort((a, b) => b.quantity - a.quantity);

  return {
    topByAmount: byAmountDesc.slice(0, topAmountLimit),
    topByQuantity: byQtyDesc.slice(0, topQtyLimit),
    slowMovers: slowAsc.slice(0, slowLimit),
  };
}

/* ------------------------------------------------------------------ */
/* 3) الأداء الشهري (آخر 6 أشهر)                                      */
/* ------------------------------------------------------------------ */

export interface MonthlyPerformancePoint {
  month: number;
  label: string;
  amount: number;
  quantity: number;
  orders: number;
  itemsCount: number;
  customersCount: number;
}

export function buildMonthlyPerformance(
  records: CustomerItemSaleRecord[],
  months = 6
): MonthlyPerformancePoint[] {
  const amounts = new Array<number>(13).fill(0);
  const quantities = new Array<number>(13).fill(0);
  const orders = Array.from({ length: 13 }, () => new Set<string>());
  const items = Array.from({ length: 13 }, () => new Set<string>());
  const customers = Array.from({ length: 13 }, () => new Set<string>());
  let latest = 0;

  records.forEach((record) => {
    const month = monthOf(record);
    if (!month) return;
    amounts[month] += amountOf(record);
    quantities[month] += quantityOf(record);
    const order = (record.salesOrder || '').trim();
    if (order) orders[month].add(order);
    items[month].add(itemKeyOf(record));
    const customer = customerKeyOf(record);
    if (customer) customers[month].add(customer);
    if (amounts[month] > 0 || quantities[month] > 0 || orders[month].size > 0) {
      if (month > latest) latest = month;
    }
  });

  const endMonth = latest > 0 ? latest : 12;
  const points: MonthlyPerformancePoint[] = [];

  for (let month = 1; month <= endMonth; month += 1) {
    points.push({
      month,
      label: MONTH_LABELS[month],
      amount: amounts[month],
      quantity: quantities[month],
      orders: orders[month].size,
      itemsCount: items[month].size,
      customersCount: customers[month].size
    });
  }

  return points.slice(-Math.max(1, months));
}



/* ------------------------------------------------------------------ */
/* 4) التحليل الشهري للعملاء (جدول)                                    */
/* ------------------------------------------------------------------ */

export interface MonthlyCustomerRow {
  month: number;
  label: string;
  orders: number;
  amount: number;
  quantity: number;
  itemsCount: number;
  customersCount: number;
  growthPct: number | null;
}

export function buildMonthlyCustomerAnalysis(
  records: CustomerItemSaleRecord[]
): MonthlyCustomerRow[] {
  const amounts = new Array<number>(13).fill(0);
  const quantities = new Array<number>(13).fill(0);
  const orders = Array.from({ length: 13 }, () => new Set<string>());
  const items = Array.from({ length: 13 }, () => new Set<string>());
  const customers = Array.from({ length: 13 }, () => new Set<string>());

  records.forEach((record) => {
    const month = monthOf(record);
    if (!month) return;
    amounts[month] += amountOf(record);
    quantities[month] += quantityOf(record);
    const order = (record.salesOrder || '').trim();
    // الشيتات اللي مفيهاش رقم أمر بيع (sales_order=null) بنحسب فيها الطلب
    // من تركيبة (عميل + تاريخ + فرع) كبديل عشان ما يظهرش صفر في كل الشهور.
    const fallbackOrder = `${(record.customerAccount || record.invoicingName || '').trim()}|${(record.date || '').trim()}|${(record.warehouse || '').trim()}`;
    orders[month].add(order || fallbackOrder);
    items[month].add(itemKeyOf(record));
    const customer = customerKeyOf(record);
    if (customer) customers[month].add(customer);
  });

  const rows: MonthlyCustomerRow[] = [];

  for (let month = 1; month <= 12; month += 1) {
    const hasData = amounts[month] > 0 || quantities[month] > 0 || orders[month].size > 0;
    if (!hasData) continue;
    const previousAmount = month > 1 ? amounts[month - 1] : 0;

    rows.push({
      month,
      label: MONTH_LABELS[month],
      orders: orders[month].size,
      amount: amounts[month],
      quantity: quantities[month],
      itemsCount: items[month].size,
      customersCount: customers[month].size,
      growthPct: growthPct(amounts[month], previousAmount)
    });
  }

  return rows;
}

/* ------------------------------------------------------------------ */
/* 5) أداء المناديب                                                    */
/* ------------------------------------------------------------------ */

export interface RepPerformanceInsight {
  repName: string;
  amount: number;
  quantity: number;
  orders: number;
  customersCount: number;
  itemsCount: number;
  sharePct: number;
}

export function buildRepPerformance(
  records: CustomerItemSaleRecord[],
  limit = 6
): RepPerformanceInsight[] {
  const map = new Map<
    string,
    {
      amount: number;
      quantity: number;
      orders: Set<string>;
      customers: Set<string>;
      items: Set<string>;
    }
  >();

  records.forEach((record) => {
    const name = (record.repName || 'غير محدد').trim() || 'غير محدد';
    const entry =
      map.get(name) ||
      { amount: 0, quantity: 0, orders: new Set<string>(), customers: new Set<string>(), items: new Set<string>() };
    entry.amount += amountOf(record);
    entry.quantity += quantityOf(record);
    const order = (record.salesOrder || '').trim();
    if (order) entry.orders.add(order);
    const customer = customerKeyOf(record);
    if (customer) entry.customers.add(customer);
    entry.items.add(itemKeyOf(record));
    map.set(name, entry);
  });

  const total = Array.from(map.values()).reduce((acc, entry) => acc + entry.amount, 0);

  return Array.from(map.entries())
    .map(([repName, entry]) => ({
      repName,
      amount: entry.amount,
      quantity: entry.quantity,
      orders: entry.orders.size,
      customersCount: entry.customers.size,
      itemsCount: entry.items.size,
      sharePct: total > 0 ? (entry.amount / total) * 100 : 0
    }))
    .sort((a, b) => b.amount - a.amount)
    .slice(0, limit);
}

/* ------------------------------------------------------------------ */
/* 6) الأصناف الراكدة / بدون حركة                                      */
/* ------------------------------------------------------------------ */

export interface IdleItemInsight {
  itemCode: string;
  itemName: string;
  itemGroup: string;
  stock: number;
  status: string;
  lastMonth: number | null;
  lastMonthLabel: string;
}

export interface IdleItemsResult {
  items: IdleItemInsight[];
  /** عدد الأصناف اللي عليها رصيد وبدون أي حركة في الفترة */
  totalIdle: number;
  /** عدد أصناف الكتالوج اللي عليها رصيد فعلي */
  catalogWithStock: number;
  /** هل الحساب اتعمل من الكتالوج ولا من سجل المبيعات (الكتالوج فاضي) */
  source: 'catalog' | 'sales-history' | 'none';
}

const productStockOf = (product: Product): number =>
  (Number(product.branchStockActual) || 0) + (Number(product.mainWarehouseActual) || 0);

/**
 * الأصناف الراكدة = أصناف الكتالوج اللي عليها رصيد فعلي وبدون أي حركة بيع
 * في الفترة المحددة. لو الكتالوج غير محمّل، بنرجع لأصناف اتباعت قبل كده
 * واختفت من الفترة الحالية (مؤشر توقف حركة).
 */
export function buildIdleItems(
  periodRecords: CustomerItemSaleRecord[],
  allRecords: CustomerItemSaleRecord[],
  products: Product[],
  limit = 6
): IdleItemsResult {
  const soldInPeriod = new Set<string>();
  periodRecords.forEach((record) => {
    soldInPeriod.add(itemKeyOf(record));
    const unified = normalizeItemCode(record.unifiedCode);
    const code = normalizeItemCode(record.itemCode);
    if (unified) soldInPeriod.add(`u:${unified}`);
    if (code) {
      soldInPeriod.add(`c:${code}`);
      soldInPeriod.add(code);
    }
  });

  const lastSoldByCode = new Map<string, number>();
  allRecords.forEach((record) => {
    const month = monthOf(record);
    if (!month) return;
    const keys = [itemKeyOf(record), normalizeItemCode(record.itemCode)].filter(Boolean);
    keys.forEach((key) => {
      const previous = lastSoldByCode.get(key);
      if (previous === undefined || month > previous) lastSoldByCode.set(key, month);
    });
  });

  const catalogMap = new Map<string, IdleItemInsight>();
  let catalogWithStock = 0;

  (products || []).forEach((product) => {
    const stock = productStockOf(product);
    if (stock <= 0) return;
    const code = (product.code || '').trim();
    if (!code) return;
    const unified = normalizeItemCode(product.unifiedCode);
    const normalizedCode = normalizeItemCode(product.code);
    const identity = unified ? `u:${unified}` : `c:${normalizedCode}`;
    if (catalogMap.has(identity)) return;
    catalogWithStock += 1;
    if (
      soldInPeriod.has(identity) ||
      soldInPeriod.has(code) ||
      (normalizedCode && soldInPeriod.has(normalizedCode))
    ) {
      return;
    }
    const lastMonth =
      lastSoldByCode.get(identity) ?? (normalizedCode ? lastSoldByCode.get(normalizedCode) : null) ?? null;
    catalogMap.set(identity, {
      itemCode: code,
      itemName: product.name || 'صنف غير محدد',
      itemGroup: (product.itemGroup || product.category || product.department || 'عام').trim() || 'عام',
      stock,
      status: product.status || '—',
      lastMonth,
      lastMonthLabel: lastMonth ? MONTH_LABELS[lastMonth] : 'لم يُبع'
    });
  });

  if (catalogWithStock > 0) {
    const items = Array.from(catalogMap.values())
      .sort((a, b) => b.stock - a.stock)
      .slice(0, limit);
    return {
      items,
      totalIdle: items.length,
      catalogWithStock,
      source: 'catalog'
    };
  }

  // Fallback: أصناف اتباعت في السنة واختفت من الفترة المحددة
  const periodItemKeys = new Set<string>();
  periodRecords.forEach((record) => periodItemKeys.add(itemKeyOf(record)));
  const history = accumulateItems(allRecords);
  const idleFromHistory: IdleItemInsight[] = [];

  history.forEach((entry, key) => {
    if (periodItemKeys.has(key)) return;
    if (entry.amount <= 0 && entry.quantity <= 0) return;
    idleFromHistory.push({
      itemCode: entry.itemCode,
      itemName: entry.itemName,
      itemGroup: entry.itemGroup,
      stock: 0,
      status: 'بدون حركة',
      lastMonth: entry.lastMonth,
      lastMonthLabel: entry.lastMonth ? MONTH_LABELS[entry.lastMonth] : '—'
    });
  });

  const idleItems = idleFromHistory
    .sort((a, b) => (b.lastMonth || 0) - (a.lastMonth || 0))
    .slice(0, limit);

  return {
    items: idleItems,
    totalIdle: idleItems.length,
    catalogWithStock: 0,
    source: idleFromHistory.length > 0 ? 'sales-history' : 'none'
  };
}

/* ------------------------------------------------------------------ */
/* 7) إجمالي الفترة (للكروت العلوية)                                    */
/* ------------------------------------------------------------------ */

export interface ItemSalesPeriodTotals {
  amount: number;
  quantity: number;
  itemsCount: number;
  customersCount: number;
  ordersCount: number;
}

export function buildPeriodTotals(records: CustomerItemSaleRecord[]): ItemSalesPeriodTotals {
  const items = new Set<string>();
  const customers = new Set<string>();
  const orders = new Set<string>();

  records.forEach((record) => {
    items.add(itemKeyOf(record));
    const customer = customerKeyOf(record);
    if (customer) customers.add(customer);
    const order = (record.salesOrder || '').trim();
    if (order) orders.add(order);
  });

  return {
    amount: sumSalesAmount(records),
    quantity: sumSalesQuantity(records),
    itemsCount: items.size,
    customersCount: customers.size,
    ordersCount: orders.size
  };
}

