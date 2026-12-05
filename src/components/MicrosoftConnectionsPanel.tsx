import React, { useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  Save,
  Send,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import {
  getMicrosoftWebhookUrl,
  MicrosoftSyncResponse,
  setMicrosoftWebhookUrl,
  testMicrosoftWebhookConnection,
} from '../services/microsoftSyncService';

function validateWebhookUrlFormat(rawUrl: string): { valid: boolean; error?: string } {
  const clean = rawUrl.trim();
  if (!clean) return { valid: false, error: 'أدخل رابط HTTP POST URL من Power Automate أولاً.' };
  let parsed: URL;
  try {
    parsed = new URL(clean);
  } catch {
    return { valid: false, error: 'صيغة الرابط غير صحيحة. تأكد من نسخه كاملاً بدءاً من https://' };
  }
  if (parsed.protocol !== 'https:') {
    return { valid: false, error: 'يجب أن يبدأ الرابط ببروتوكول https://' };
  }
  const host = parsed.hostname.toLowerCase();
  if (host === 'make.powerautomate.com' || host === 'flow.microsoft.com') {
    return {
      valid: false,
      error:
        'هذا رابط صفحة المتصفح وليس رابط HTTP POST URL. افتح الـ Flow وانسخ رابط HTTP POST URL من الـ Trigger بعد الحفظ.',
    };
  }
  return { valid: true };
}

export const MicrosoftConnectionsPanel: React.FC = () => {
  const [powerAutomateUrl, setPowerAutomateUrl] = useState<string>(() => getMicrosoftWebhookUrl());
  const [showInvoiceUrl, setShowInvoiceUrl] = useState(false);
  const [powerAutomateSaved, setPowerAutomateSaved] = useState(false);
  const [isTestingWebhook, setIsTestingWebhook] = useState(false);
  const [webhookTestResult, setWebhookTestResult] = useState<MicrosoftSyncResponse | null>(null);

  const urlCheck = powerAutomateUrl.trim() ? validateWebhookUrlFormat(powerAutomateUrl) : null;

  return (
    <div className="space-y-4">
      <div className="border border-slate-200 dark:border-slate-700 rounded-2xl p-4 bg-slate-50 dark:bg-slate-900/60">
        <div className="flex items-start justify-between gap-2 mb-3">
          <div className="flex items-start gap-2">
            <ShieldCheck className="w-4 h-4 text-teal-600 mt-0.5 shrink-0" />
            <div>
              <h3 className="text-sm font-black text-slate-900 dark:text-white">
                ربط Microsoft Dynamics / Power Automate
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                يُحفظ رابط الإشعارات على هذا الجهاز فقط، بينما يتم إرسال أوامر البيع المعتمدة إلى Dynamics 365 عبر طابور السيرفر الآمن (<span dir="ltr" className="font-mono">d365-push</span>).
              </p>
            </div>
          </div>
          {getMicrosoftWebhookUrl() ? (
            <span className="shrink-0 text-[10px] font-black px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-700 border border-emerald-500/30">
              مضبوط ✓
            </span>
          ) : (
            <span className="shrink-0 text-[10px] font-bold px-2 py-0.5 rounded-md bg-slate-200/70 text-slate-600 border border-slate-300">
              غير مضبوط
            </span>
          )}
        </div>

        <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1.5">
          رابط HTTP POST URL (Power Automate)
        </label>
        <div className="flex flex-col sm:flex-row gap-2">
          <div className="relative flex-1 flex items-center">
            <input
              type={showInvoiceUrl ? 'text' : 'password'}
              value={powerAutomateUrl}
              onChange={(e) => setPowerAutomateUrl(e.target.value)}
              placeholder="https://...powerplatform.com/.../triggers/manual/paths/invoke?...&sig=..."
              dir="ltr"
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 pl-9 pr-3 py-2 text-xs font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:border-teal-600"
            />
            <button
              type="button"
              onClick={() => setShowInvoiceUrl((v) => !v)}
              className="absolute left-2.5 text-slate-400 hover:text-slate-700 cursor-pointer"
              title={showInvoiceUrl ? 'إخفاء الرابط' : 'إظهار الرابط'}
            >
              {showInvoiceUrl ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
            </button>
          </div>
          <button
            type="button"
            onClick={() => {
              setMicrosoftWebhookUrl(powerAutomateUrl);
              setPowerAutomateSaved(true);
              setTimeout(() => setPowerAutomateSaved(false), 3000);
            }}
            className="bg-slate-900 hover:bg-slate-800 text-white font-bold px-4 py-2 rounded-xl text-xs flex items-center justify-center gap-1.5 transition cursor-pointer shrink-0"
          >
            {powerAutomateSaved ? <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" /> : <Save className="w-3.5 h-3.5" />}
            <span>{powerAutomateSaved ? 'تم الحفظ' : 'حفظ الرابط'}</span>
          </button>
          <button
            type="button"
            disabled={isTestingWebhook}
            onClick={async () => {
              setMicrosoftWebhookUrl(powerAutomateUrl);
              setIsTestingWebhook(true);
              setWebhookTestResult(null);
              try {
                const res = await testMicrosoftWebhookConnection();
                setWebhookTestResult(res);
              } finally {
                setIsTestingWebhook(false);
              }
            }}
            className="bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-bold px-3.5 py-2 rounded-xl text-xs flex items-center justify-center gap-1.5 transition cursor-pointer shrink-0"
          >
            {isTestingWebhook ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
            <span>اختبار الاتصال</span>
          </button>
          {powerAutomateUrl.trim() && (
            <button
              type="button"
              onClick={() => {
                setPowerAutomateUrl('');
                setMicrosoftWebhookUrl('');
                setWebhookTestResult(null);
              }}
              className="px-2.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-slate-500 hover:text-rose-600 hover:border-rose-300 transition cursor-pointer shrink-0 flex items-center justify-center"
              title="مسح الرابط"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {urlCheck && !urlCheck.valid && (
          <div className="mt-2 rounded-xl px-3 py-2 text-[11px] font-bold bg-amber-50 border border-amber-200 text-amber-800 flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{urlCheck.error}</span>
          </div>
        )}

        {webhookTestResult && (
          <div
            className={`mt-2.5 rounded-xl px-3 py-2 text-xs font-bold border flex items-start gap-2 ${
              webhookTestResult.success
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : 'bg-rose-50 border-rose-200 text-rose-800'
            }`}
          >
            {webhookTestResult.success ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            )}
            <div className="min-w-0 flex-1">
              <div>{webhookTestResult.message}</div>
              {webhookTestResult.error && (
                <div className="text-[10px] font-mono mt-0.5 break-all opacity-80" dir="ltr">
                  {webhookTestResult.error}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
