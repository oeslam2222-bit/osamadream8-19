/**
 * منطق صفحة متابعة طلبيات Dynamics المفتوحة (بيانات متزامنة من Dynamics):
 *  - المصدر الوحيد للمطلوب هو سطور Dynamics — طلبات التطبيق اللي لسه ما
 *    اتأكدتش ما بتدخلش في الحساب (بتظهر منفصلة «في الطريق للنظام»).
 *  - تخصيص المخزون على الطلبيات بالأقدم أولًا لكل (صنف+مخزن).
 * منطق نقي بلا آثار جانبية — الشاشة بتعرض بس.
 */

export interface OpenLine {
  salesOrder: string;
  lineId?: string;
  itemNumber: string;
  barcode?: string;
  description?: string;
  quantity: number;
  unit?: string;
  status?: string;
  size?: string;
  color?: string;
  customerCode?: string;
  customerName?: string;
  warehouse?: string;
  branch?: string;
  repName?: string;
  reference?: string; // CustomersOrderReference (DRM-… لطلبات التطبيق)
  createdAt?: string; // ميعاد إنشاء أمر البيع في Dynamics
}

export interface StockRow {
  itemNumber: string;
  barcode?: string;
  warehouse?: string;
  onHand: number;
  reserved?: number;
}

export interface ItemDemand {
  key: string;
  itemNumber: string;
  barcode?: string;
  description?: string;
  size?: string;
  color?: string;
  unit?: string;
  requiredQty: number;
  /** متاح للتوريد في نفس المخزن (OnHand − محجوز). */
  availableQty: number;
  shortageQty: number;
  warehouses: string[];
  orderNumbers: string[];
  lines: OpenLine[];
}

export interface OrderAllocation {
  line: OpenLine;
  /** الكمية الجاهزة من المخزون المتاح بعد تخصيص الأقدم أولًا. */
  readyQty: number;
  shortageQty: number;
  ready: boolean;
}

export interface OrderGroup {
  salesOrder: string;
  reference?: string;
  source: 'app' | 'system';
  customerName?: string;
  customerCode?: string;
  warehouse?: string;
  branch?: string;
  repName?: string;
  createdAt?: string;
  ageDays: number | null;
  lines: OpenLine[];
  allocations: OrderAllocation[];
  readyLines: number;
  shortageLines: number;
}

const norm = (s?: string | null): string => String(s || '').trim().toLowerCase();
const availOf = (s: StockRow): number => Math.max(0, (Number(s.onHand) || 0) - (Number(s.reserved) || 0));

/** تجميع المطلوب حسب الصنف (+مقاس/لون/وحدة) مقابل المتاح في المخزن — العجز = مطلوب − متاح. */
export function groupDemandByItem(lines: OpenLine[], stock: StockRow[]): ItemDemand[] {
  const stockByKey = new Map<string, number>();
  for (const s of stock) {
    const k = `${norm(s.itemNumber)}|${norm(s.warehouse)}`;
    stockByKey.set(k, (stockByKey.get(k) || 0) + availOf(s));
  }

  const groups = new Map<string, ItemDemand & { whQty: Map<string, number> }>();
  for (const l of lines) {
    const key = `${norm(l.itemNumber)}|${norm(l.size)}|${norm(l.color)}|${norm(l.unit)}`;
    const g =
      groups.get(key) ||
      {
        key,
        itemNumber: l.itemNumber,
        barcode: l.barcode,
        description: l.description,
        size: l.size,
        color: l.color,
        unit: l.unit,
        requiredQty: 0,
        availableQty: 0,
        shortageQty: 0,
        warehouses: [],
        orderNumbers: [],
        lines: [],
        whQty: new Map<string, number>(),
      };
    g.requiredQty += Number(l.quantity) || 0;
    g.lines.push(l);
    const wh = l.warehouse || l.branch || '';
    if (wh && !g.warehouses.includes(wh)) g.warehouses.push(wh);
    if (l.salesOrder && !g.orderNumbers.includes(l.salesOrder)) g.orderNumbers.push(l.salesOrder);
    g.whQty.set(wh, (g.whQty.get(wh) || 0) + (Number(l.quantity) || 0));
    if (!g.barcode && l.barcode) g.barcode = l.barcode;
    groups.set(key, g);
  }

  const out: ItemDemand[] = [];
  for (const g of groups.values()) {
    let available = 0;
    let shortage = 0;
    g.whQty.forEach((qty, wh) => {
      const avail = stockByKey.get(`${norm(g.itemNumber)}|${norm(wh)}`) || 0;
      available += avail;
      shortage += Math.max(0, qty - avail);
    });
    out.push({
      key: g.key,
      itemNumber: g.itemNumber,
      barcode: g.barcode,
      description: g.description,
      size: g.size,
      color: g.color,
      unit: g.unit,
      requiredQty: g.requiredQty,
      availableQty: available,
      shortageQty: shortage,
      warehouses: g.warehouses,
      orderNumbers: g.orderNumbers,
      lines: g.lines,
    });
  }
  return out.sort((a, b) => b.shortageQty - a.shortageQty || b.requiredQty - a.requiredQty);
}

/** تجميع حسب أمر البيع + تخصيص مخزون (الأقدم أولًا) + عمر الطلبية. */
export function groupOrdersWithAllocation(
  lines: OpenLine[],
  stock: StockRow[],
  now: Date = new Date(),
): OrderGroup[] {
  const stockLeft = new Map<string, number>();
  for (const s of stock) {
    const k = `${norm(s.itemNumber)}|${norm(s.warehouse)}`;
    stockLeft.set(k, (stockLeft.get(k) || 0) + availOf(s));
  }

  const byOrder = new Map<string, OpenLine[]>();
  for (const l of lines) {
    const arr = byOrder.get(l.salesOrder) || [];
    arr.push(l);
    byOrder.set(l.salesOrder, arr);
  }

  const groups: OrderGroup[] = [];
  // الأقدم أولًا في التخصيص.
  const sortedOrders = Array.from(byOrder.entries()).sort((a, b) => {
    const da = a[1].find((x) => x.createdAt)?.createdAt || '';
    const db = b[1].find((x) => x.createdAt)?.createdAt || '';
    return da.localeCompare(db);
  });

  for (const [salesOrder, orderLines] of sortedOrders) {
    const first = orderLines[0];
    const allocations: OrderAllocation[] = orderLines.map((line) => {
      const wh = line.warehouse || line.branch || '';
      const k = `${norm(line.itemNumber)}|${norm(wh)}`;
      const left = stockLeft.get(k) || 0;
      const need = Number(line.quantity) || 0;
      const readyQty = Math.max(0, Math.min(need, left));
      stockLeft.set(k, left - readyQty);
      return { line, readyQty, shortageQty: need - readyQty, ready: readyQty >= need && need > 0 };
    });
    const created = orderLines.find((x) => x.createdAt)?.createdAt;
    const ageDays = created
      ? Math.max(0, Math.floor((now.getTime() - new Date(created).getTime()) / 86_400_000))
      : null;
    groups.push({
      salesOrder,
      reference: orderLines.find((x) => x.reference)?.reference,
      source: orderLines.some((x) => String(x.reference || '').startsWith('DRM-')) ? 'app' : 'system',
      customerName: first.customerName,
      customerCode: first.customerCode,
      warehouse: first.warehouse,
      branch: first.branch,
      repName: first.repName,
      createdAt: created,
      ageDays,
      lines: orderLines,
      allocations,
      readyLines: allocations.filter((a) => a.ready).length,
      shortageLines: allocations.filter((a) => a.shortageQty > 0).length,
    });
  }
  return groups;
}

/** هل السطر/الأمر «في الطريق للنظام» (طلبية تطبيق لسه ما اتأكدتش)؟ */
export function isInTransitToDynamics(status?: string | null): boolean {
  const s = String(status || '').trim().toLowerCase();
  return s === 'pending' || s === 'sending' || s === 'pending_confirmation' || s === 'needs_review' || s === 'unverified';
}
