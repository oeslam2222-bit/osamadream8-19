import { BarChart3, Loader2 } from 'lucide-react';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { formatCurrency } from '../../services/invoiceService';
import {
  buildItemSalesAggregates,
  fetchItemSalesAggregates,
  ItemSalesAggDoc,
  ItemSalesSector,
  saveItemSalesAggregates,
} from '../../services/itemSalesAggregateService';
import { MONTH_NAMES_MAP } from '../../services/customerItemSalesService';
import { CustomerItemSaleRecord } from '../../types';

interface MonthlyAggregateCardProps {
  sector: 'all' | 'home' | 'electrical';
  /** الصفوف المحلية — بتستخدم لبناء الملخص مرة واحدة، مش بتنزّل حاجة من السيرفر. */
  records: CustomerItemSaleRecord[];
  resolveSector: (record: CustomerItemSaleRecord) => ItemSalesSector;
}

/**
 * ملخص مبيعات الأصناف بالشهر من طبقة التجميع.
 *
 * بتقرأ صف أو اتنين لكل شهر (20-80KB) بدل ما الصفحة تنزّل الجدول الخام
 * (~100 ألف صف). الأرقام هنا نفس أرقام الكروت لأنها من نفس المصدر.
 */
export const MonthlyAggregateCard: React.FC<MonthlyAggregateCardProps> = ({ sector, records, resolveSector }) => {
  const [docs, setDocs] = useState<ItemSalesAggDoc[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isBuilding, setIsBuilding] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const autoBuildDoneForRef = useRef<number>(-1);

  const load = useCallback(async () => {
    setIsLoading(true);
    try {
      const res = await fetchItemSalesAggregates(sector === 'all' ? undefined : { sector });
      setDocs(res.docs);
      if (!res.success && res.error) setMessage(res.error);
    } finally {
      setIsLoading(false);
    }
  }, [sector]);

  useEffect(() => {
    void load();
  }, [load]);

  // تجميع تلقائي بدل زر: أول ما الصفوف تكون متاحة والملخص مش موجود، يتبني.
  useEffect(() => {
    if (isLoading || isBuilding || docs.length > 0) return;
    if (records.length === 0) return;
    if (autoBuildDoneForRef.current === records.length) return;
    autoBuildDoneForRef.current = records.length;
    // التجميع بيلف على كل الصفوف — بنأجّله بعد أول رسم عشان الصفحة ما تتجمّدش.
    const timer = window.setTimeout(() => void handleBuild(), 1200);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docs.length, isLoading, isBuilding, records.length]);

  const handleBuild = async () => {
    if (records.length === 0) {
      setMessage('مفيش صفوف محلية لبناء الملخص. استورد الشيت أو اجلب البيانات الأول.');
      return;
    }
    setIsBuilding(true);
    setMessage(null);
    try {
      const built = buildItemSalesAggregates(records, {
        resolveSector,
        // الكارت بيعرض إجماليات بس — منخزّنش أسماء ومبالغ العملاء في صف مشترك.
        maxCustomers: 0,
      });
      const filtered = sector === 'all' ? built : built.filter((doc) => doc.sector === sector);
      const res = await saveItemSalesAggregates(filtered);
      if (res.success) {
        setMessage(`تم تحديث الملخص: ${res.saved} شهر/قطاع (${filtered.reduce((sum, doc) => sum + doc.rows, 0).toLocaleString('ar-EG-u-nu-latn')} صف تم تجميعه).`);
        await load();
      } else {
        setMessage(res.error || 'فشل حفظ الملخص');
      }
    } finally {
      setIsBuilding(false);
    }
  };

  const totals = docs.reduce(
    (acc, doc) => ({
      amount: acc.amount + doc.totals.a,
      pieces: acc.pieces + doc.totals.p,
      rows: acc.rows + doc.rows,
    }),
    { amount: 0, pieces: 0, rows: 0 }
  );

  const [showAll, setShowAll] = useState(false);
  const nf = (n: number) => Math.round(n).toLocaleString('en-US');
  const mil = (n: number) => (Math.abs(n) >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)} مليون` : nf(n));
  // الأحدث فوق
  const ordered = [...docs].sort((x, y) => y.month - x.month || x.sector.localeCompare(y.sector));
  const maxAmount = Math.max(1, ...docs.map((d) => d.totals.a));
  const bestMonth = docs.reduce<ItemSalesAggDoc | null>((b, d) => (!b || d.totals.a > b.totals.a ? d : b), null);
  const visible = showAll ? ordered : ordered.slice(0, 4);
  const multiSector = new Set(docs.map((d) => d.sector)).size > 1;

  return (
    <section className="cis-osama mac bg-white rounded-2xl border border-[var(--tg-line)] shadow-[0_2px_10px_rgba(15,43,56,0.04)] overflow-hidden">
      <div className="mac__head px-4 py-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="w-8 h-8 rounded-xl bg-[var(--app-navy-tint)] text-[var(--app-navy-text)] inline-flex items-center justify-center shrink-0">
            <BarChart3 className="w-4 h-4" />
          </span>
          <div className="min-w-0">
            <h3 className="text-sm font-black text-slate-900">المبيعات بالشهور</h3>
            <p className="text-[11px] font-bold text-[var(--tg-muted)] truncate">
              {isBuilding ? 'جارٍ تجميع الشهور…' : `${docs.length} شهر • الأحدث فوق`}
            </p>
          </div>
        </div>
        {isBuilding && <Loader2 className="w-4 h-4 animate-spin text-[var(--tg-muted)] shrink-0" />}
      </div>

      {isLoading ? (
        <div className="p-6 text-center text-xs font-bold text-[var(--tg-muted)]">
          <Loader2 className="w-5 h-5 animate-spin mx-auto mb-2" />
          جارٍ قراءة الملخص…
        </div>
      ) : docs.length === 0 ? (
        <div className="p-6 text-center space-y-1">
          <div className="text-xs font-black text-slate-700">مفيش ملخص محفوظ لسه</div>
          <div className="text-[11px] font-bold text-[var(--tg-muted)]">
            الملخص بيتبني لوحده بعد استيراد الشيت.
          </div>
        </div>
      ) : (
        <>
          <div className="mac__sum">
            <div><span>الإجمالي</span><b className="tg-num">{mil(totals.amount)}</b></div>
            <div><span>القطع</span><b className="tg-num">{nf(totals.pieces)}</b></div>
            <div><span>متوسط الشهر</span><b className="tg-num">{mil(totals.amount / Math.max(1, docs.length))}</b></div>
            {bestMonth && <div><span>أعلى شهر</span><b>{MONTH_NAMES_MAP[bestMonth.month]}</b></div>}
          </div>

          <ul className="mac__list">
            {visible.map((doc) => {
              const topItem = doc.items[0];
              const pct = Math.round((doc.totals.a / maxAmount) * 100);
              const isBest = bestMonth === doc;
              return (
                <li key={`${doc.sector}-${doc.month}`} className={`mac__row${isBest ? ' is-best' : ''}`}>
                  <div className="mac__top">
                    <span className="mac__month">
                      {MONTH_NAMES_MAP[doc.month] || 'غير محدد'}
                      {multiSector && <em>{doc.sector === 'electrical' ? 'كهرباء' : 'منزلي'}</em>}
                    </span>
                    <b className="mac__amt tg-num" title={formatCurrency(doc.totals.a)}>{mil(doc.totals.a)}</b>
                  </div>
                  <div className="mac__bar"><i style={{ width: `${pct}%` }} /></div>
                  <div className="mac__meta">
                    <span>{nf(doc.totals.cu)} عميل</span>
                    <span>{nf(doc.totals.p)} قطعة</span>
                    <span>{nf(doc.items.length)} صنف</span>
                    {topItem && <span className="mac__top-item" title={topItem.n}>الأعلى: {topItem.n}</span>}
                  </div>
                </li>
              );
            })}
          </ul>

          {ordered.length > 4 && (
            <button type="button" className="mac__more" onClick={() => setShowAll((v) => !v)}>
              {showAll ? 'عرض أقل' : `عرض كل الشهور (${ordered.length})`}
            </button>
          )}
          {message && (
            <div className="px-4 py-2 text-[11px] font-bold text-[var(--tg-muted)] border-t border-[var(--tg-line)]">
              {message}
            </div>
          )}
        </>
      )}
    </section>
  );
};
