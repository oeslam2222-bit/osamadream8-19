/**
 * تصنيف أخطاء تكامل Dynamics 365 / Power Automate.
 *
 * القاعدة: المندوب يشوف **رسالة عربية واضحة**، وسجل الإدارة يشوف **التفاصيل
 * الفنية**. أي سر من أسرار Power Automate (الرابط، الـ sig، الاتصال) ممنوع
 * يظهر في الواجهة — بيتسجّل في السجل الإداري فقط بشكل مقطوع.
 */

export type DynamicsErrorCode =
  | 'HEADER_CREATION_FAILED'
  | 'LINE_CREATION_FAILED'
  | 'BARCODE_MISMATCH'
  | 'INSUFFICIENT_STOCK'
  | 'RESERVATION_FAILED'
  | 'INVOICE_GENERATION_FAILED'
  | 'PDF_RETRIEVAL_FAILED'
  | 'POWER_AUTOMATE_TIMEOUT'
  | 'DUPLICATE_REQUEST';

export const DYNAMICS_ERROR_CODES: DynamicsErrorCode[] = [
  'HEADER_CREATION_FAILED',
  'LINE_CREATION_FAILED',
  'BARCODE_MISMATCH',
  'INSUFFICIENT_STOCK',
  'RESERVATION_FAILED',
  'INVOICE_GENERATION_FAILED',
  'PDF_RETRIEVAL_FAILED',
  'POWER_AUTOMATE_TIMEOUT',
  'DUPLICATE_REQUEST',
];

/** الرسالة العربية اللي بتوصل المندوب — بدون أي تفاصيل تقنية أو أسرار. */
const REP_MESSAGES: Record<DynamicsErrorCode, string> = {
  HEADER_CREATION_FAILED: 'تعذر إنشاء أمر البيع في Dynamics. لم يتم إنشاء أي فاتورة — راجع الإدارة.',
  LINE_CREATION_FAILED: 'تعذر إنشاء صنف واحد أو أكثر من أصناف الطلبية في Dynamics. راجع الإدارة لمعرفة الأصناف المتعثرة.',
  BARCODE_MISMATCH: 'بيانات الباركود لا تطابق رقم الصنف — تم إيقاف الإرسال قبل Dynamics حمايةً لصحة الصنف.',
  INSUFFICIENT_STOCK: 'الكمية المطلوبة غير متاحة حاليًا. الرصيد المتاح أقل من المطلوب.',
  RESERVATION_FAILED: 'تعذر حجز المخزون في Dynamics — لم تُحتسب الطلبية كمحجوزة ولم تُصدر فاتورة.',
  INVOICE_GENERATION_FAILED: 'تعذر إصدار الفاتورة في Dynamics. الطلبية ما زالت قيد التنفيذ.',
  PDF_RETRIEVAL_FAILED: 'تعذر جلب ملف الفاتورة PDF من Dynamics. يمكنك إعادة المحاولة لاحقًا.',
  POWER_AUTOMATE_TIMEOUT: 'انتهت مهلة الاتصال بPower Automate. تأكد من الإنترنت ثم أعد الإرسال.',
  DUPLICATE_REQUEST: 'الطلبية سبق إرسالها إلى Dynamics — تم استرجاع النتيجة السابقة بدون تكرار.',
};

/**
 * رسالة المندوب لخطأ معين.
 * @param availableQty يُمرَّر في أخطاء النقص ليعرض المخزون المتاح فعلًا.
 */
export function repMessageFor(code: DynamicsErrorCode, availableQty?: number): string {
  if (code === 'INSUFFICIENT_STOCK' && typeof availableQty === 'number' && Number.isFinite(availableQty)) {
    return `المنتج غير متوفر بالكمية المطلوبة حالياً، يوجد رصيد محجوز لطلبات أخرى. الكمية المتاحة حالياً: ${availableQty}.`;
  }
  return REP_MESSAGES[code];
}

/** تقطيع أي سر/رابط/رمز من نص خطأ قبل تسجيله أو عرضه. */
export function sanitizeErrorDetail(detail: unknown): string {
  let text = '';
  try {
    text = typeof detail === 'string' ? detail : JSON.stringify(detail ?? '');
  } catch {
    text = String(detail ?? '');
  }
  return text
    .replace(/https?:\/\/[^\s"']+/gi, '[REDACTED_URL]')
    .replace(/([?&](?:sig|sp|sv|api-version|code|token|key)=)[^&\s"']+/gi, '$1[REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, '[REDACTED_JWT]')
    .slice(0, 1000);
}

export interface DynamicsFailure {
  code: DynamicsErrorCode;
  /** رسالة المندوب (عربية واضحة). */
  message: string;
  /** تفاصيل تقنية للسجل الإداري فقط — مقطوعة من الأسرار. */
  detail: string;
  /** هل يمكن إعادة المحاولة دون خطر تكرار في Dynamics؟ */
  retryable: boolean;
  timestamp: string;
}

export function makeDynamicsFailure(
  code: DynamicsErrorCode,
  detail: unknown,
  opts?: { availableQty?: number; retryable?: boolean },
): DynamicsFailure {
  const defaultRetryable: Record<DynamicsErrorCode, boolean> = {
    HEADER_CREATION_FAILED: true,
    LINE_CREATION_FAILED: true,
    BARCODE_MISMATCH: false,
    INSUFFICIENT_STOCK: false,
    RESERVATION_FAILED: true,
    INVOICE_GENERATION_FAILED: true,
    PDF_RETRIEVAL_FAILED: true,
    POWER_AUTOMATE_TIMEOUT: true,
    DUPLICATE_REQUEST: false,
  };
  return {
    code,
    message: repMessageFor(code, opts?.availableQty),
    detail: sanitizeErrorDetail(detail),
    retryable: opts?.retryable ?? defaultRetryable[code],
    timestamp: new Date().toISOString(),
  };
}
