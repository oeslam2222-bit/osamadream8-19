import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Clock, Download, Package, RefreshCw, Truck } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { supabase } from '../services/supabaseService';
import { formatCurrency } from '../services/invoiceService';
import {
  groupDemandByItem,
  groupOrdersWithAllocation,
  isInTransitToDynamics,
  type OpenLine,
  type StockRow,
} from '../services/d365OpenOrders';

/**
 * متابعة طلبيات Dynamics المفتوحة (بيانات متزامنة قراءة-فقط عبر d365-sync):
 *  - المطلوب محسوب من سطور Dynamics بس — طلبات التطبيق غير المؤكدة منفصلة.
 *  - النطاق حسب الدور: إدارة/مطور/دعم = الكل؛ مدير فرع/مشرف = مخزنه؛ مندوب = عملاؤه.
 *  - الباركود للمطور بس.
 */

const numOr0 = (v: any): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

export const D365OpenOrdersPage: React.FC = () => {
  const { currentUser, invoices, customers } = useApp() as any;
  const role = String(currentUser?.role || '');
  const isDeveloper = role === 'developer';

  const [lines, setLines] = useState<OpenLine[]>([]);
  const [stock, setStock] = useState<StockRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [view, setView] = useState<'items' | 'orders'>('items');
  const [warehouseFilter, setWarehouseFilter] = useState('all');
  const [customerSearch, setCustomerSearch] = useState('');
  const [repFilter, setRepFilter] = useState('all');
  const [itemSearch, setItemSearch] = useState('');
  const [shortageOnly, setShortageOnly] = useState(false);
  const [ageDaysFilter, setAgeDaysFilter] = useState(7);

  const load = async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const [lRes, sRes] = await Promise.all([
        supabase.from('d365_open_lines').select('*').order('created_at', { ascending: true }).limit(5000),
        supabase.from('d365_stock').select('*').limit(5000),
      ]);
      if (lRes.error) throw new Error(lRes.error.message);
      if (sRes.error) throw new Error(sRes.error.message);
      setLines(
        (lRes.data || []).map((r: any) => ({
          salesOrder: String(r.sales_order || ''),
          lineId: r.line_id || undefined,
          itemNumber: String(r.item_number || ''),
          barcode: r.barcode || undefined,
          description: r.description || undefined,
          quantity: numOr0(r.quantity),
          unit: r.unit || undefined,
          status: r.status || undefined,
          size: r.size || undefined,
          color: r.color || undefined,
          customerCode: r.customer_code || undefined,
          customerName: r.customer_name || undefined,
          warehouse: r.warehouse || undefined,
          branch: r.branch || undefined,
          repName: r.rep_name || undefined,
          reference: r.reference || undefined,
          createdAt: r.created_at || undefined,
        })),
      );
      setStock(
        (sRes.data || []).map((r: any) => ({
          itemNumber: String(r.item_number || ''),
          barcode: r.barcode || undefined,
          warehouse: r.warehouse || undefined,
          onHand: numOr0(r.on_hand),
          reserved: numOr0(r.reserved),
        })),
      );
    } catch (e: any) {
      setErrorMsg(
        /d365_open_lines|schema cache|42P01/i.test(String(e?.message || ''))
          ? 'جداول المزامنة لسه ما اتعملتش — شغّل supabase/add_d365_open_sync.sql في Supabase أولاً.'
          : `تعذر تحميل بيانات Dynamics: ${e?.message || e}`,
      );
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void load(); }, []);

  const myCustomerCodes = useMemo(() => {
    const set = new Set<string>();
    (customers || []).forEach((c: any) => {
      if (c.repName === currentUser?.name || c.salesRepName === currentUser?.name) {
        if (c.code) set.add(String(c.code));
      }
    });
    return set;
  }, [customers, currentUser?.name]);

  const scopedLines = useMemo(() => {
    let arr = lines;
    if (role === 'branch_manager' || role === 'supervisor') {
      const br = String(currentUser?.branchName || '');
      arr = arr.filter((l) => !br || l.warehouse === br || l.branch === br);
    } else if (role === 'sales_rep') {
      arr = arr.filter(
        (l) => l.repName === currentUser?.name || (l.customerCode ? myCustomerCodes.has(l.customerCode) : false),
      );
    }
    return arr;
  }, [lines, role, currentUser?.branchName, currentUser?.name, myCustomerCodes]);

  const warehouseOptions = useMemo(() => {
    const set = new Set<string>();
    scopedLines.forEach((l) => { const w = l.warehouse || l.branch; if (w) set.add(w); });
    return Array.from(set).sort();
  }, [scopedLines]);

  const repOptions = useMemo(() => {
    const set = new Set<string>();
    scopedLines.forEach((l) => { if (l.repName) set.add(l.repName); });
    return Array.from(set).sort();
  }, [scopedLines]);

  const filteredLines = useMemo(() => {
    const cs = customerSearch.trim().toLowerCase();
    const is = itemSearch.trim().toLowerCase();
    return scopedLines.filter((l) => {
      if (warehouseFilter !== 'all' && (l.warehouse || l.branch) !== warehouseFilter) return false;
      if (repFilter !== 'all' && l.repName !== repFilter) return false;
      if (cs && !`${l.customerName || ''} ${l.customerCode || ''}`.toLowerCase().includes(cs)) return false;
      if (is && !`${l.itemNumber} ${l.description || ''} ${l.barcode || ''}`.toLowerCase().includes(is)) return false;
      return true;
    });
  }, [scopedLines, warehouseFilter, repFilter, customerSearch, itemSearch]);

  const itemGroupsAll = useMemo(() => groupDemandByItem(filteredLines, stock), [filteredLines, stock]);
  const itemGroups = useMemo(
    () => (shortageOnly ? itemGroupsAll.filter((g) => g.shortageQty > 0) : itemGroupsAll),
    [itemGroupsAll, shortageOnly],
  );
  const orderGroupsAll = useMemo(() => groupOrdersWithAllocation(filteredLines, stock), [filteredLines, stock]);
  const orderGroups = useMemo(
    () => (shortageOnly ? orderGroupsAll.filter((g) => g.shortageLines > 0) : orderGroupsAll),
    [orderGroupsAll, shortageOnly],
  );
  const oldOrders = useMemo(
    () => orderGroupsAll.filter((g) => g.ageDays !== null && g.ageDays >= ageDaysFilter),
    [orderGroupsAll, ageDaysFilter],
  );

  const inTransit = useMemo(
    () => (invoices || []).filter((inv: any) => isInTransitToDynamics(inv.dynamicsStatus) && !inv.dynamicsOrderNo),
    [invoices],
  );

  const openAppOrder = (drmNumber?: string) => {
    if (!drmNumber) return;
    try { localStorage.setItem('orders_search_prefill', drmNumber); } catch { /* ignore */ }
    window.dispatchEvent(new CustomEvent('tantawy:navigate-orders'));
  };

  const th = 'p-2 text-center bg-slate-900 text-white font-bold';
  const td = 'p-2 border-b border-[var(--app-border)]';

  return (
    <div className="p-3 sm:p-4 space-y-3" dir="rtl">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <h2 className="font-black text-base flex items-center gap-2">
          <Truck size={18} className="text-blue-600" />
          متابعة طلبيات Dynamics المفتوحة
        </h2>
        <button type="button" onClick={() => void load()} disabled={loading} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-blue-600 text-white text-xs font-black disabled:opacity-50">
          <RefreshCw size={14} className={loading ? 'animate-spin' : ''} /> تحديث
        </button>
      </div>
      <div className="text-[11px] font-bold text-[var(--app-text-muted)]">
        البيانات متزامنة من Dynamics (قراءة فقط) — المطلوب محسوب من سطور Dynamics بس، وطلبات التطبيق غير المؤكدة منفصلة تحت ومش داخلة في الحساب.
      </div>

      {errorMsg && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 dark:bg-rose-500/10 text-rose-700 dark:text-rose-200 text-xs font-bold px-3 py-2 flex items-center gap-2">
          <AlertTriangle size={15} /> {errorMsg}
        </div>
      )}

      {oldOrders.length > 0 && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 dark:bg-amber-500/10 text-amber-800 dark:text-amber-200 text-xs font-black px-3 py-2 flex items-center gap-2 flex-wrap">
          <Clock size={15} />
          تنبيه: {oldOrders.length} أمر بيع مفتوح من أكتر من {ageDaysFilter} يوم:
          {oldOrders.slice(0, 8).map((g) => (
            <span key={g.salesOrder} className="font-mono" dir="ltr">{g.salesOrder} ({g.ageDays} يوم)</span>
          ))}
        </div>
      )}

      <div className="flex gap-1.5 flex-wrap">
        <button type="button" onClick={() => setView('items')} className={`px-3 py-1.5 rounded-xl text-xs font-black border ${view === 'items' ? 'bg-blue-600 text-white border-blue-600' : 'bg-[var(--app-card)] text-[var(--app-text)] border-[var(--app-border)]'}`}>
          <Package size={13} className="inline ms-1" /> حسب الصنف
        </button>
        <button type="button" onClick={() => setView('orders')} className={`px-3 py-1.5 rounded-xl text-xs font-black border ${view === 'orders' ? 'bg-blue-600 text-white border-blue-600' : 'bg-[var(--app-card)] text-[var(--app-text)] border-[var(--app-border)]'}`}>
          حسب الطلبية
        </button>
        <span className="ms-auto flex items-center gap-2 flex-wrap">
          <select value={warehouseFilter} onChange={(e) => setWarehouseFilter(e.target.value)} className="tg-input !py-1.5 text-[11px]">
            <option value="all">كل المخازن</option>
            {warehouseOptions.map((w) => <option key={w} value={w}>{w}</option>)}
          </select>
          <select value={repFilter} onChange={(e) => setRepFilter(e.target.value)} className="tg-input !py-1.5 text-[11px]">
            <option value="all">كل المناديب</option>
            {repOptions.map((r) => <option key={r} value={r}>{r}</option>)}
          </select>
          <input type="search" value={customerSearch} onChange={(e) => setCustomerSearch(e.target.value)} placeholder="بحث عميل/كود…" className="tg-input !py-1.5 text-[11px] w-36" />
          <input type="search" value={itemSearch} onChange={(e) => setItemSearch(e.target.value)} placeholder="بحث صنف/باركود…" className="tg-input !py-1.5 text-[11px] w-36" />
          <label className="inline-flex items-center gap-1 text-[11px] font-black">
            <input type="checkbox" checked={shortageOnly} onChange={(e) => setShortageOnly(e.target.checked)} />
            ناقص بس
          </label>
          <label className="inline-flex items-center gap-1 text-[11px] font-black">
            عمر أكتر من
            <select value={ageDaysFilter} onChange={(e) => setAgeDaysFilter(Number(e.target.value))} className="tg-input !py-1 !px-1.5 text-[11px]">
              <option value={3}>3 أيام</option>
              <option value={7}>7 أيام</option>
              <option value={14}>14 يوم</option>
            </select>
          </label>
        </span>
      </div>

      {loading && <div className="text-xs font-black text-center py-10">جاري تحميل بيانات Dynamics…</div>}

      {!loading && view === 'items' && (
        <div className="tg-card overflow-x-auto">
          <table className="w-full text-[11px]">
            <thead>
              <tr>
                <th className={th}>كود الصنف</th>
                {isDeveloper && <th className={th}>الباركود</th>}
                <th className={th}>الصنف</th>
                <th className={th}>المقاس / اللون</th>
                <th className={th}>الوحدة</th>
                <th className={th}>المطلوب للعملاء</th>
                <th className={th}>المتاح بالمخزن</th>
                <th className={th}>العجز (محتاج توريد)</th>
                <th className={th}>المخازن</th>
                <th className={th}>أوامر مستنياه</th>
              </tr>
            </thead>
            <tbody>
              {itemGroups.length === 0 && (
                <tr><td colSpan={isDeveloper ? 10 : 9} className="p-4 text-center font-bold text-[var(--app-text-muted)]">لا توجد سطور مفتوحة بالفلاتر الحالية</td></tr>
              )}
              {itemGroups.map((g) => (
                <tr key={g.key} className={g.shortageQty > 0 ? 'bg-rose-50/60 dark:bg-rose-500/5' : ''}>
                  <td className={`${td} font-mono font-black text-center`}>{g.itemNumber}</td>
                  {isDeveloper && <td className={`${td} font-mono text-center`}>{g.barcode || '—'}</td>}
                  <td className={td}>{g.description || '—'}</td>
                  <td className={`${td} text-center`}>{[g.size, g.color].filter(Boolean).join(' / ') || '—'}</td>
                  <td className={`${td} text-center font-bold`}>{g.unit || '—'}</td>
                  <td className={`${td} text-center font-black`}>{g.requiredQty}</td>
                  <td className={`${td} text-center font-black`}>{g.availableQty}</td>
                  <td className={`${td} text-center font-black ${g.shortageQty > 0 ? 'text-rose-700' : 'text-emerald-700'}`}>
                    {g.shortageQty > 0 ? `${g.shortageQty} ⚠️` : '—'}
                  </td>
                  <td className={`${td} text-center`}>{g.warehouses.join('، ') || '—'}</td>
                  <td className={td}>
                    <span className="flex flex-wrap gap-1">
                      {g.orderNumbers.slice(0, 6).map((so) => (
                        <span key={so} className="px-1.5 py-0.5 rounded-full bg-[var(--app-card-secondary)] border border-[var(--app-border)] font-mono text-[9px] font-black" dir="ltr">{so}</span>
                      ))}
                      {g.orderNumbers.length > 6 && <span className="text-[9px] font-bold">+{g.orderNumbers.length - 6}</span>}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {!loading && view === 'orders' && (
        <div className="space-y-2">
          {orderGroups.length === 0 && (
            <div className="tg-card p-4 text-center text-xs font-bold text-[var(--app-text-muted)]">لا توجد طلبيات مفتوحة بالفلاتر الحالية</div>
          )}
          {orderGroups.map((g) => (
            <div key={g.salesOrder} className={`tg-card p-3 ${g.ageDays !== null && g.ageDays >= ageDaysFilter ? 'border-amber-300' : ''}`}>
              <div className="flex items-center justify-between gap-2 flex-wrap mb-1.5">
                <div className="font-black text-sm">
                  <span className="font-mono" dir="ltr">{g.salesOrder}</span>
                  <span className={`ms-2 px-2 py-0.5 rounded-full border text-[9px] font-black ${g.source === 'app' ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-slate-50 text-slate-600 border-slate-300'}`}>
                    المصدر: {g.source === 'app' ? 'تطبيق مندوب دريم' : 'النظام مباشرة'}
                  </span>
                  {g.ageDays !== null && (
                    <span className={`ms-1.5 px-2 py-0.5 rounded-full border text-[9px] font-black ${g.ageDays >= ageDaysFilter ? 'bg-amber-50 text-amber-700 border-amber-300' : 'bg-[var(--app-card-secondary)] border-[var(--app-border)]'}`}>
                      منذ {g.ageDays} يوم
                    </span>
                  )}
                </div>
                <div className="text-[11px] font-bold text-[var(--app-text-muted)]">
                  {g.customerName || '—'} {g.customerCode ? `(${g.customerCode})` : ''} • {g.warehouse || g.branch || '—'} • جاهز {g.readyLines}/{g.lines.length}
                  {g.shortageLines > 0 && <span className="text-rose-700 font-black"> • ناقص {g.shortageLines}</span>}
                </div>
              </div>
              {g.reference && g.source === 'app' && (
                <button type="button" onClick={() => openAppOrder(g.reference)} className="text-[10px] font-black text-blue-700 dark:text-blue-300 underline mb-1.5">
                  فتح الطلبية في التطبيق: <span className="font-mono" dir="ltr">{g.reference}</span>
                </button>
              )}
              <div className="space-y-1">
                {g.allocations.map((a, i) => (
                  <div key={i} className="flex items-center gap-2 flex-wrap text-[11px] font-bold border border-[var(--app-border)] rounded-lg px-2 py-1.5">
                    <span className="font-mono font-black" dir="ltr">{a.line.itemNumber}</span>
                    {isDeveloper && a.line.barcode && <span className="font-mono text-[10px] text-[var(--app-text-muted)]" dir="ltr">{a.line.barcode}</span>}
                    <span className="flex-1 min-w-[120px] truncate">{a.line.description || '—'}</span>
                    <span>{a.line.quantity} {a.line.unit || ''}</span>
                    {a.ready ? (
                      <span className="px-1.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-[9px] font-black">جاهز للتحضير ✅</span>
                    ) : (
                      <span className="px-1.5 py-0.5 rounded-full bg-rose-50 text-rose-700 border border-rose-200 text-[9px] font-black">ناقص {a.shortageQty} — يحتاج توريد</span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {inTransit.length > 0 && (
        <div className="tg-card p-3 border-dashed">
          <div className="font-black text-xs mb-1.5">في الطريق للنظام ({inTransit.length}) — لسه ما اتأكدتش في Dynamics، مش داخلة في حساب المطلوب</div>
          <div className="flex flex-wrap gap-1.5">
            {inTransit.slice(0, 30).map((inv: any) => (
              <button
                key={inv.id}
                type="button"
                onClick={() => openAppOrder(inv.invoiceNumber)}
                className="px-2 py-1 rounded-lg border border-[var(--app-border)] bg-[var(--app-card-secondary)] text-[10px] font-black font-mono"
                dir="ltr"
              >
                {inv.invoiceNumber}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
