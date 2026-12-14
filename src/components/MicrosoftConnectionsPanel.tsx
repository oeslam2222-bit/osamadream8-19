import React from 'react';
import { ShieldCheck } from 'lucide-react';

/**
 * كان فيه هنا خانة لرابط Power Automate + زرار «اختبار الاتصال».
 * اتشالوا: الإرسال لـ Dynamics بقى من السيرفر بس، وروابط الفلوات في Supabase Secrets.
 */
export const MicrosoftConnectionsPanel: React.FC = () => (
  <div className="border border-slate-200 dark:border-slate-700 rounded-2xl p-4 bg-slate-50 dark:bg-slate-900/60">
    <div className="flex items-start gap-2">
      <ShieldCheck className="w-4 h-4 text-teal-600 mt-0.5 shrink-0" />
      <div>
        <h3 className="text-sm font-black text-slate-900 dark:text-white">الربط مع Microsoft Dynamics 365</h3>
        <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
          الإرسال لـ Dynamics 365 بيتم من السيرفر بس (<span dir="ltr" className="font-mono">d365-push</span>)، وروابط الفلوات محفوظة في أسرار السيرفر. مفيش أي إعداد مطلوب هنا.
        </p>
      </div>
    </div>
  </div>
);
