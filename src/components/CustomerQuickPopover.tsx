import React, { useMemo, useState } from 'react';
import { CalendarDays, Phone, ShoppingCart, UserRound, Wallet, X, RotateCcw } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { formatCurrency } from '../services/invoiceService';
import { openCustomerProfile } from '../services/appNav';
import type { Customer } from '../types';

/**
 * بوب أوب صغير بيظهر أول ما المندوب يختار العميل اللي رايحله زيارة:
 * المديونية والمتأخر، آخر زيارة، آخر طلبية، مرتجع مفتوح، وزرار يفتح بروفايل العميل.
 * شكل فقط + قراءة من البيانات الموجودة — مفيش أي حفظ.
 */
interface Props {
  customer: Customer;
}

const fmtDate = (d?: string) => {
  if (!d) return '—';
  const x = new Date(d);
  if (Number.isNaN(x.getTime())) return d;
  return x.toLocaleDateString('ar-EG-u-nu-latn', { day: 'numeric', month: 'short' });
};

const daysSince = (d?: string) => {
  if (!d) return null;
  const t = Date.parse(d);
  if (!t) return null;
  return Math.max(0, Math.floor((Date.now() - t) / 86400000));
};

export const CustomerQuickPopover: React.FC<Props> = ({ customer }) => {
  const { visits, invoices } = useApp();
  const [hidden, setHidden] = useState<string | null>(null);

  const info = useMemo(() => {
    const cv = (visits || []).filter((v) => v.customerId === customer.id && v.status !== 'مجدولة');
    let lastVisit: (typeof cv)[number] | undefined;
    for (const v of cv) if (!lastVisit || (v.date || '') > (lastVisit.date || '')) lastVisit = v;
    const openReturn = cv.some((v) => (v as any).isReturn && (v as any).returnStatus && (v as any).returnStatus !== 'مغلق' && (v as any).returnStatus !== 'مرفوض');
    const ci = (invoices || []).filter((i) => i.customerId === customer.id || i.customerId === customer.code);
    let lastInv: (typeof ci)[number] | undefined;
    for (const i of ci) if (!lastInv || (i.date || '') > (lastInv.date || '')) lastInv = i;
    return { lastVisit, lastInv, openReturn };
  }, [visits, invoices, customer.id, customer.code]);

  if (hidden === customer.id) return null;

  const debt = Number(customer.currentBalance ?? customer.balance ?? 0);
  const overdue = Number(customer.overdueBalance ?? 0);
  const lastVisitDays = daysSince(info.lastVisit?.date);
  const lastOrderDate = info.lastInv?.date || customer.lastOrderDate;
  const lastOrderAmt = Number((info.lastInv as any)?.totalAmount ?? (info.lastInv as any)?.subtotal ?? 0);

  return (
    <div className="cqp" role="dialog" aria-label={`ملخص العميل ${customer.name}`}>
      <div className="cqp__head">
        <span className="cqp__avatar"><UserRound className="w-4 h-4" /></span>
        <div className="cqp__title">
          <strong>{customer.name}</strong>
          <span>كود {customer.code || '—'}{customer.address ? ` • ${customer.address}` : ''}</span>
        </div>
        <button type="button" className="cqp__close" onClick={() => setHidden(customer.id)} aria-label="إخفاء">
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="cqp__grid">
        <div className={`cqp__tile ${debt > 0 ? 'is-debt' : ''}`}>
          <Wallet className="w-3.5 h-3.5" />
          <span>المديونية</span>
          <b>{formatCurrency(debt)}</b>
        </div>
        <div className={`cqp__tile ${overdue > 0 ? 'is-warn' : ''}`}>
          <Wallet className="w-3.5 h-3.5" />
          <span>متأخرات</span>
          <b>{formatCurrency(overdue)}</b>
        </div>
        <div className={`cqp__tile ${lastVisitDays !== null && lastVisitDays > 30 ? 'is-warn' : ''}`}>
          <CalendarDays className="w-3.5 h-3.5" />
          <span>آخر زيارة</span>
          <b>{lastVisitDays === null ? 'أول زيارة' : lastVisitDays === 0 ? 'النهارده' : `من ${lastVisitDays} يوم`}</b>
        </div>
        <div className="cqp__tile">
          <ShoppingCart className="w-3.5 h-3.5" />
          <span>آخر طلبية</span>
          <b>{fmtDate(lastOrderDate)}{lastOrderAmt > 0 ? ` • ${formatCurrency(lastOrderAmt)}` : ''}</b>
        </div>
      </div>

      {info.openReturn && (
        <div className="cqp__alert">
          <RotateCcw className="w-3.5 h-3.5" /> العميل ده عليه مرتجع لسه مفتوح — تابعه في الزيارة
        </div>
      )}

      <div className="cqp__actions">
        <button type="button" className="cqp__btn cqp__btn--primary" onClick={() => openCustomerProfile(customer.id)}>
          <UserRound className="w-4 h-4" /> بروفايل العميل
        </button>
        {customer.phone ? (
          <a className="cqp__btn" href={`tel:${customer.phone}`}>
            <Phone className="w-4 h-4" /> اتصال
          </a>
        ) : null}
      </div>
    </div>
  );
};

export default CustomerQuickPopover;
