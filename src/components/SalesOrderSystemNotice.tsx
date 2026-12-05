import React from 'react';
import { Info } from 'lucide-react';

/**
 * إشعار دائم (الصفحة الرئيسية + الكتالوج):
 * نظام أوامر البيع تمت إضافته على التطبيق، ولا يتم الرفع إلى Dynamics 365
 * قبل مراجعة الفاتورة من المشرف ومدير الفرع + اعتماد الإدارة، ثم الرفع
 * من الإدارة بضغط زر واحد. النسخة المبدئية للعميل مبدئية وليست فاتورة.
 */
export const SALES_ORDER_SYSTEM_NOTICE =
  'انتباه: نظام أوامر البيع تمت إضافته على التطبيق، وهذا التطبيق مدمج ومتزامن مع Microsoft Dynamics 365. ' +
  'لا تعتمد ولا ترفع أي فاتورة أو طلبية قبل مراجعتها والتأكد من العميل والأصناف والوحدة والكمية والسعر، ' +
  'لأن الرفع على Dynamics 365 يُنشئ أمر بيع فعلي. ' +
  'لا يتم الرفع قبل مراجعة المشرف ومدير الفرع + اعتماد الإدارة، ثم الرفع للنظام بضغط زر واحد فقط للإدارة (admin) والمطورين (developer) — ليس للمندوب ولا المشرف ولا مدير الفرع. ' +
  'النسخة المبدئية للعميل مبدئية وليست فاتورة ضريبية رسمية، والسعر النهائي من Dynamics 365.';

/ نسخة مختصرة للشاشات الصغيرة. */
export const SALES_ORDER_SYSTEM_NOTICE_SHORT =
  'مدمج ومتزامن مع Microsoft Dynamics 365 — لا تعتمد أي فاتورة قبل التأكد. الرفع يُنشئ أمر بيع فعلي: مشرف + مدير فرع ← إدارة ← زر واحد.';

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
