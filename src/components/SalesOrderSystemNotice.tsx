import React from 'react';
import { ShieldCheck } from 'lucide-react';

/**
 * شريط قصير دائم (الرئيسية + الكتالوج + الطلبات):
 * نظام أوامر البيع معتمد ومترابط مع Dynamics 365 — الرفع بعد اعتماد
 * الإدارة فقط، والسعر النهائي من Dynamics. التفاصيل التشغيلية الكاملة
 * (مراجعة العميل والأصناف والوحدة والكمية والسعر قبل الاعتماد والرفع)
 * مكانها شاشات الاعتماد والرفع نفسها، مش شريط دائم.
 */
export const SALES_ORDER_SYSTEM_NOTICE =
  'نظام أوامر البيع معتمد ومترابط مع Microsoft Dynamics 365 لرفع أوامر البيع — الرفع بعد اعتماد الإدارة فقط، والسعر النهائي من Dynamics.';

export const SALES_ORDER_SYSTEM_NOTICE_SHORT =
  'مترابط مع Microsoft Dynamics 365 لرفع أوامر البيع — بعد اعتماد الإدارة فقط.';

export const SalesOrderSystemNotice: React.FC<{ className?: string }> = ({ className }) => (
  <div
    role="note"
    className={
      'flex items-center gap-2 rounded-xl border border-teal-200 bg-teal-50/70 px-3 py-2 text-[11px] font-bold leading-relaxed text-teal-900 dark:border-teal-500/30 dark:bg-teal-500/10 dark:text-teal-100 ' +
      (className || '')
    }
  >
    <ShieldCheck size={15} className="shrink-0" />
    <span className="hidden sm:inline">{SALES_ORDER_SYSTEM_NOTICE}</span>
    <span className="sm:hidden">{SALES_ORDER_SYSTEM_NOTICE_SHORT}</span>
  </div>
);
