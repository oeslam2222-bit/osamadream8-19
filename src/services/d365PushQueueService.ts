import { supabase } from './supabaseService';

/**
 * طابور الإرسال إلى Dynamics 365 (المرحلة 2) — من المتصفح.
 *
 * ─────────────────────────────────────────────────────────────────────────
 * المتصفح ما بيكلمش الـflow أبداً: الزرار بيستدعي Edge Function `d365-push`،
 * وهي الوحيدة اللي عندها رابط الفلو (secret) والباركود. الحالة تُقرأ من العرض
 * الآمن `d365_push_status` (بلا باركود ولا حمولة) كل 5 ثواني.
 *
 * `needs_review` = الإرسال انقطع بعد احتمال إنشاء الأوردر في D365 — **ممنوع
 * إعادة الإرسال التلقائي**؛ الإدارة تفحص (lookup) أو تأكد (confirm_resend).
 */

export type D365QueueState = 'sent' | 'failed' | 'needs_review' | 'sending';

export interface D365QueueLine {
  itemNumber: string;
  quantity?: number;
  description?: string;
  unit?: string;
  unitPrice?: number;
  lineAmount?: number;
}

export interface D365QueueOutcome {
  state: D365QueueState;
  message: string;
  invoiceNumber?: string;
  salesOrder?: string;
  orderTotal?: number;
  lines: D365QueueLine[];
  errors: string[];
  /** الرد تجريبي (D365_FLOW_MOCK أو لا يوجد رابط flow على السيرفر). */
  mock?: boolean;
  /** الطلبية كانت مُرسلة فعلاً قبل كده (UNIQUE برقم الطلبية). */
  duplicate?: boolean;
  /** فحص الوجود: هل الأوردر موجود في Dynamics بالمرجع؟ */
  foundInDynamics?: boolean;
}

export interface DispatchStatusRow {
  invoice_id: string;
  invoice_number: string | null;
  status: string;
  sales_order: string | null;
  order_total: number | null;
  /** حالة أمر البيع في Dynamics بعد الرفع (يكتبها فلو مجدول — التطبيق يعرض بس). */
  d365_status: string | null;
  d365_status_updated_at: string | null;
  error_code: string | null;
  last_error: string | null;
  attempt_count: number | null;
  updated_at: string | null;
  lines: any;
  price_differences: any;
}

function mapResponse(data: any): D365QueueOutcome {
  const status = String(data?.status || '').toLowerCase();
  const lines: D365QueueLine[] = Array.isArray(data?.lines)
    ? data.lines.map((line: any) => ({
        itemNumber: String(line?.item_number ?? line?.itemNumber ?? ''),
        quantity: Number.isFinite(Number(line?.ordered_sales_quantity))
          ? Number(line.ordered_sales_quantity)
          : undefined,
        description: line?.description ? String(line.description) : undefined,
        unit: line?.unit ? String(line.unit) : undefined,
        unitPrice: Number.isFinite(Number(line?.unit_price)) ? Number(line.unit_price) : undefined,
        lineAmount: Number.isFinite(Number(line?.line_amount)) ? Number(line.line_amount) : undefined,
      }))
    : [];
  const errors: string[] = Array.isArray(data?.errors) ? data.errors.map((e: unknown) => String(e)) : [];
  const salesOrder = data?.sales_order ? String(data.sales_order) : undefined;
  const totalNumber = Number(data?.order_total);
  const orderTotal = Number.isFinite(totalNumber) && data?.order_total !== null ? totalNumber : undefined;
  const mock = data?.mock === true;
  const invoiceNumber = data?.invoice_number ? String(data.invoice_number) : undefined;
  const foundInDynamics = typeof data?.found === 'boolean' ? data.found : undefined;

  if (status === 'sent') {
    return {
      state: 'sent',
      message: `تم إنشاء أمر البيع${salesOrder ? ` #${salesOrder}` : ''} في Dynamics${
        orderTotal !== undefined ? ` بإجمالي ${orderTotal.toLocaleString('ar-EG-u-nu-latn')}` : ''
      } ✅${mock ? ' (رد تجريبي — لم يُرسل فعلياً)' : ''}`,
      invoiceNumber,
      salesOrder,
      orderTotal,
      lines,
      errors: [],
      mock,
      duplicate: data?.duplicate === true || data?.recovered === true,
      foundInDynamics,
    };
  }

  if (status === 'sending' || status === 'processing') {
    return {
      state: 'sending',
      message: data?.message ? String(data.message) : 'الطلبية في طابور الإرسال — استنى النتيجة.',
      invoiceNumber,
      lines: [],
      errors: [],
      mock,
    };
  }

  if (status === 'needs_review') {
    const message =
      errors[0] ||
      'الإرسال انقطع — الأوردر قد يكون اتعمل في Dynamics. راجع الفاتورة قبل أي إعادة إرسال.';
    return {
      state: 'needs_review',
      message,
      invoiceNumber,
      salesOrder,
      orderTotal,
      lines,
      errors: errors.length ? errors : [message],
      mock,
    };
  }

  const message = errors[0] || 'فشل إرسال الطلبية إلى Dynamics.';
  return {
    state: 'failed',
    message,
    invoiceNumber,
    salesOrder,
    orderTotal,
    lines,
    errors,
    mock,
    foundInDynamics,
  };
}

/** يحاول يقرأ رسالة الخطأ العربية من استجابة الدالة (4xx/5xx). */
async function readInvokeError(error: any): Promise<string> {
  const fallback = error?.message ? String(error.message) : 'تعذر الوصول إلى طابور الإرسال.';
  try {
    const context = error?.context;
    if (context && typeof context.json === 'function') {
      const payload = await context.json();
      if (payload?.error) return String(payload.error);
      if (Array.isArray(payload?.errors) && payload.errors.length) return payload.errors.join(' | ');
    }
  } catch {
    // الرسالة الأصلية كافية
  }
  return fallback;
}

async function invokeQueue(
  orderId: string,
  action: 'push' | 'lookup_order' | 'confirm_resend',
): Promise<D365QueueOutcome> {
  const clean = String(orderId || '').trim();
  if (!clean) {
    return { state: 'failed', message: 'الطلبية غير محددة.', lines: [], errors: ['order_id مفقود'] };
  }

  try {
    const { data, error } = await supabase.functions.invoke('d365-push', {
      body: { order_id: clean, action },
    });

    if (error) {
      const message = await readInvokeError(error);
      return { state: 'failed', message, lines: [], errors: [message] };
    }
    if (data?.error) {
      const message = String(data.error);
      return { state: 'failed', message, lines: [], errors: [message], foundInDynamics: data?.found };
    }
    return mapResponse(data);
  } catch (err) {
    const message =
      err instanceof Error ? `تعذر الاتصال بطابور الإرسال: ${err.message}` : 'تعذر الاتصال بطابور الإرسال.';
    return { state: 'failed', message, lines: [], errors: [message] };
  }
}

/** يضع الطلبية في طابور الإرسال ويجيب النتيجة (بلا باركود). */
export function enqueueInvoiceDispatch(orderId: string): Promise<D365QueueOutcome> {
  return invokeQueue(orderId, 'push');
}

/** يسأل الـflow: هل يوجد أوردر بنفس `CustomersOrderReference` (رقم الطلبية)؟ */
export function lookupInvoiceOrder(orderId: string): Promise<D365QueueOutcome> {
  return invokeQueue(orderId, 'lookup_order');
}

/** تأكيد الإدارة أن الأوردر غير موجود → إعادة إرسال واحدة بعد الفحص. */
export function confirmResendInvoice(orderId: string): Promise<D365QueueOutcome> {
  return invokeQueue(orderId, 'confirm_resend');
}

/** حالة الطلبية في الطابور من العرض الآمن — تُقرأ بالـpolling كل 5 ثواني. */
export async function fetchInvoiceDispatchStatus(invoiceId: string): Promise<DispatchStatusRow | null> {
  const clean = String(invoiceId || '').trim();
  if (!clean) return null;
  try {
    const base = 'invoice_id, invoice_number, status, sales_order, order_total, error_code, last_error, attempt_count, updated_at, lines, price_differences';
    let res: any = await supabase
      .from('d365_push_status')
      .select(`${base}, d365_status, d365_status_updated_at`)
      .eq('invoice_id', clean)
      .maybeSingle();
    // العرض القديم (قبل supabase/add_d365_status_tracking.sql): نقرأ بدونه.
    if (res.error) {
      res = await supabase.from('d365_push_status').select(base).eq('invoice_id', clean).maybeSingle();
    }
    if (res.error) return null;
    return (res.data as DispatchStatusRow) ?? null;
  } catch {
    return null;
  }
}
