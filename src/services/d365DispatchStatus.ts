/**
 * عرض حالة الإرسال إلى Dynamics في التطبيق (المرحلة 2).
 *
 * المصدر: `d365_push_status` (عرض آمن فوق `d365_push_queue` — بلا باركود ولا
 * حمولة). العرض بيقرأ الحالة كل 5 ثواني ويعرض للمندوب بالعربي:
 *   بانتظار الاعتماد / جاري الإرسال / تم SOxxxx / فشل / غير متوفر / يحتاج مراجعة.
 *
 * الملف نقي (بدون supabase/DOM) عشان يتاختبر لوحده.
 */

import { describeD365OrderStatus } from './d365OrderStatus';

export type DispatchStatusKey =
  | 'awaiting_approval'
  | 'not_sent'
  | 'queued'
  | 'sending'
  | 'sent'
  | 'failed'
  | 'needs_review'
  | 'out_of_stock';

export type DispatchTone = 'muted' | 'warn' | 'ok' | 'risk';

export interface DispatchStatusInput {
  /** صف `d365_push_status` (null = لم يدخل الطابور بعد). */
  queueStatus?: string | null;
  salesOrder?: string | null;
  invoiceApproved?: boolean;
  /** الطلبية في انتظار رصيد/حجز (غير متوفر). */
  stockUnavailable?: boolean;
  /** حالة أمر البيع في Dynamics بعد الرفع (open/delivered/invoiced/canceled). */
  d365Status?: string | null;
  errorMessage?: string | null;
  orderTotal?: number | null;
  estimatedTotal?: number | null;
}

export interface DispatchStatusView {
  key: DispatchStatusKey;
  label: string;
  tone: DispatchTone;
  detail?: string;
  /** فرق إجمالي Dynamics عن التقديري (موجب = أغلى). */
  priceDifference?: number;
}

export function describeDispatchStatus(input: DispatchStatusInput): DispatchStatusView {
  const status = String(input.queueStatus || '').toLowerCase().trim();
  const orderNo = String(input.salesOrder || '').trim();
  const error = String(input.errorMessage || '').trim();

  const priceDifference =
    typeof input.orderTotal === 'number' && Number.isFinite(input.orderTotal) &&
    typeof input.estimatedTotal === 'number' && Number.isFinite(input.estimatedTotal)
      ? Math.round((input.orderTotal - input.estimatedTotal + Number.EPSILON) * 100) / 100
      : undefined;

  const withPrice = (base: DispatchStatusView): DispatchStatusView =>
    priceDifference !== undefined && priceDifference !== 0
      ? { ...base, priceDifference }
      : base;

  if (status === 'sent') {
    // بعد الرفع: الحالة الجاية من Dynamics هي اللي تهم (تجهيز/تسليم/فوترة/إلغاء).
    const live = describeD365OrderStatus(input.d365Status);
    if (live) {
      return withPrice({
        key: 'sent',
        label: live.label,
        tone: live.tone,
      });
    }
    return withPrice({
      key: 'sent',
      label: orderNo ? `تم ${orderNo}` : 'تم الإرسال',
      tone: 'ok',
    });
  }
  if (status === 'needs_review') {
    return {
      key: 'needs_review',
      label: 'فشل — يحتاج مراجعة',
      tone: 'risk',
      detail: error || 'الإرسال انقطع — راجع Dynamics قبل أي إعادة إرسال.',
    };
  }
  if (status === 'failed') {
    return { key: 'failed', label: 'فشل', tone: 'risk', detail: error || undefined };
  }
  if (status === 'sending' || status === 'processing') {
    return { key: 'sending', label: 'جاري الإرسال', tone: 'warn' };
  }
  if (status === 'pending') {
    return { key: 'queued', label: 'في طابور الإرسال', tone: 'warn' };
  }

  // مفيش صف في الطابور بعد
  if (input.stockUnavailable) {
    return { key: 'out_of_stock', label: 'غير متوفر', tone: 'warn' };
  }
  if (input.invoiceApproved) {
    return { key: 'not_sent', label: 'لم يُرسل بعد', tone: 'muted' };
  }
  return { key: 'awaiting_approval', label: 'بانتظار الاعتماد', tone: 'muted' };
}

/** نص فرق السعر للعرض (فارغ لو مفيش فرق). */
export function formatPriceDifference(difference?: number): string {
  if (difference === undefined || !Number.isFinite(difference) || difference === 0) return '';
  const sign = difference > 0 ? '+' : '-';
  // أرقام لاتينية ثابتة (بدل ar-EG) عشان النص ما يتغيّرش بين المتصفح والاختبار.
  return `${sign}${Math.abs(difference).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ج.م`;
}
