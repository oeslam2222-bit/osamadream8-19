import React from 'react';
import { Info } from 'lucide-react';

/**
 * إشعار دائم (كتالوج الأصناف):
 * نظام الفواتير متوافق مع مايكروسوفت 365 ومتكامل مع Dynamics 365 —
 * التأكد من الأصناف وتوافر المخزون قبل تسجيل الطلبية، وبعد موافقة
 * الإدارة يُحجز أمر البيع للعميل على Dynamics 365 بزر واحد للإدارة.
 */
export const SALES_ORDER_SYSTEM_NOTICE =
  'انتباه: نظام الفواتير متوافق مع نظام مايكروسوفت 365 ومتكامل مع Microsoft Dynamics 365. ' +
  'فيرجى التأكد من الأصناف وتوافر المخزون قبل تسجيل الطلبية. ' +
  'بعد موافقة الإدارة يتم حجز أمر البيع للعميل على Microsoft Dynamics 365 — ' +
  'بضغطة زر واحدة للإدارة (admin) والمطورين (developer) فقط، لأن الرفع يُنشئ أمر بيع فعلي. ' +
  'النسخة المبدئية للعميل مبدئية وليست فاتورة ضريبية رسمية، والسعر النهائي من Dynamics 365.';

/* نسخة مختصرة للشاشات الصغيرة. */
export const SALES_ORDER_SYSTEM_NOTICE_SHORT =
  'نظام الفواتير متوافق مع مايكروسوفت 365 ومتكامل مع Dynamics 365 — تأكد من الأصناف وتوافر المخزون قبل تسجيل الطلبية. بعد موافقة الإدارة يُحجز أمر البيع للعميل على Dynamics 365.';

export const SalesOrderSystemNotice: React.FC<{ className?: string }> = ({ className }) => (
  <div
    role="note"
    className={
      'flex items-start gap-2 rounded-xl border border-teal-200 bg-teal-50/70 px-3 py-2.5 text-[12px] font-bold leading-relaxed text-teal-900 dark:border-teal-500/30 dark:bg-teal-500/10 dark:text-teal-100 ' +
      (className || '')
    }
  >
    <Info size={16} className="mt-0.5 shrink-0" />
    <span className="hidden sm:inline">{SALES_ORDER_SYSTEM_NOTICE}</span>
    <span className="sm:hidden">{SALES_ORDER_SYSTEM_NOTICE_SHORT}</span>
  </div>
);
