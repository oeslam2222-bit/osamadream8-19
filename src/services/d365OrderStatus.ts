/**
 * حالة أمر البيع في Dynamics **بعد** الرفع — مصدر واحد للترجمة للعربي.
 *
 * اللي بيغيّر الحالة هو Dynamics (تجهيز/تسليم/فوترة/إلغاء)، وفلو مجدول بيقراها
 * ويكتبها على الطلبية عبر `d365-status-sync`. التطبيق بيعرض بس — **لا يلغي
 * أمر بيع من عنده**.
 *
 * الملف نقي (بدون supabase/DOM) عشان يتاختبر لوحده.
 */

export type D365OrderStatus = 'open' | 'delivered' | 'invoiced' | 'canceled';

export type D365StatusTone = 'ok' | 'warn' | 'risk' | 'muted';

export interface D365OrderStatusView {
  key: D365OrderStatus;
  /** النص المعروض في التطبيق. */
  label: string;
  tone: D365StatusTone;
  hint: string;
}

const VIEWS: Record<D365OrderStatus, D365OrderStatusView> = {
  open: {
    key: 'open',
    label: 'تم الرفع · قيد التجهيز',
    tone: 'warn',
    hint: 'أمر البيع موجود في Dynamics وحالته Open order / Backorder.',
  },
  delivered: {
    key: 'delivered',
    label: 'تم التسليم',
    tone: 'ok',
    hint: 'Dynamics: Delivered.',
  },
  invoiced: {
    key: 'invoiced',
    label: 'تمت الفوترة',
    tone: 'ok',
    hint: 'Dynamics: Invoiced.',
  },
  canceled: {
    key: 'canceled',
    label: 'ملغاة في Dynamics',
    tone: 'risk',
    hint: 'أمر البيع اتلغى في Dynamics — والإلغاء بيتم في Dynamics نفسه.',
  },
};

/** ترتيب التقدّم — يمنع رجوع الحالة للخلف (ملغاة نهائية). */
export const D365_STATUS_RANK: Record<D365OrderStatus, number> = {
  open: 1,
  delivered: 2,
  invoiced: 3,
  canceled: 4,
};

/**
 * ترجمة أي قيمة جاية من Dynamics (`Open order` / `Backorder` / `Delivered` /
 * `Invoiced` / `Canceled`) إلى مفتاح واحد. `null` = قيمة غير معروفة.
 */
export function normalizeD365OrderStatus(raw: unknown): D365OrderStatus | null {
  const s = String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '');

  if (!s) return null;
  if (s === 'open' || s === 'openorder' || s === 'backorder' || s === 'openorderbackorder') return 'open';
  if (s === 'delivered' || s === 'received') return 'delivered';
  if (s === 'invoiced' || s === 'invoice' || s === 'billed') return 'invoiced';
  if (s === 'canceled' || s === 'cancelled' || s === 'cancel') return 'canceled';
  return null;
}

/** هل القيمة الجاية أقدم من الحالية؟ (ممنوع نرجّع الحالة للخلف) */
export function isD365StatusRegression(
  current: D365OrderStatus | null | undefined,
  next: D365OrderStatus,
): boolean {
  if (!current) return false;
  if (current === 'canceled') return true;
  return D365_STATUS_RANK[next] < D365_STATUS_RANK[current];
}

export function describeD365OrderStatus(
  status: string | null | undefined,
): D365OrderStatusView | null {
  const key = normalizeD365OrderStatus(status);
  return key ? VIEWS[key] : null;
}

/** السطر الدائم على الفاتورة بعد نجاح الرفع. */
export function formatDynamicsUploadLine(salesOrder?: string | null): string {
  const no = String(salesOrder ?? '').trim();
  return no ? `تم الرفع على Dynamics · ${no}` : 'تم الرفع على Dynamics';
}

/** هل الطلبية اترفعت فعلاً (عندها أمر بيع) — يمنع أي إلغاء من التطبيق. */
export function isUploadedToDynamics(input: {
  dynamicsOrderNo?: string | null;
  d365Status?: string | null;
}): boolean {
  if (describeD365OrderStatus(input.d365Status)) return true;
  return Boolean(String(input.dynamicsOrderNo ?? '').trim());
}
