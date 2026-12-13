/**
 * حقول التكامل الدائمة لجدول `orders` — دورة الحياة، الاعتماد، الحجز،
 * ونتيجة الإرسال إلى Dynamics 365.
 *
 * ─────────────────────────────────────────────────────────────────────────
 * الملف **نقي تماماً** (بدون supabase، بدون شبكة، بدون DOM) عشان يتاختبر
 * لوحده، وعشان `supabaseService` يستورده من غير دورة استيراد.
 *
 * ─────────────────────────────────────────────────────────────────────────
 * عائلات الأعمدة: كل عائلة تُشطَّب **كاملة** لو عمود واحد منها ناقص على
 * الجدول. السبب: `fetchInvoicesFromSupabase` كان بيقطع عمود واحد فقط ويعيد
 * المحاولة — لو الأعمدة الجديدة ناقصة (الـmigration لسه ما اتنفذش) كان هيفضل
 * في خطأ 42703 ويهبط بقراءة الجدول كله = اختفاء كل الفواتير. الشطب الكامل
 * بيخلي القراءة ترجع للعمودين/القائمة القديمة سليمة.
 *
 * ثلاث عائلات:
 *   A) `LEGACY_DYNAMICS_COLUMNS` — موجودة أصلاً على `orders` (قد تنقص على `invoices`).
 *   B) `LIFECYCLE_COLUMNS`      — جديدة، لازم `supabase/add_order_lifecycle_columns.sql`.
 *   C) `D365_TRACKING_COLUMNS`  — حالة أمر البيع بعد الرفع، لازم
 *      `supabase/add_d365_status_tracking.sql` (منفصلة عشان نقصها مايشطبش B).
 */

import type { Invoice } from '../types';
import { isLifecycleState, ORDER_LIFECYCLE, type OrderLifecycleState } from './orderLifecycle';

/* ══════════════════════════════════════════════════════════════════════
   1) تعريف الأعمدة
   ══════════════════════════════════════════════════════════════════════ */

/** موجودة أصلاً على جدول `orders` (اتأكدنا منها: `dynamics_*`). */
export const LEGACY_DYNAMICS_COLUMNS = [
  'dynamics_status',
  'dynamics_order_no',
  'dynamics_sent_by',
  'dynamics_sent_at',
  'dynamics_error',
] as const;

/**
 * أعمدة جديدة — **لا تُقرأ ولا تُكتب** إلا بعد تنفيذ
 * `supabase/add_order_lifecycle_columns.sql` (كلها `ADD COLUMN IF NOT EXISTS`).
 */
export const LIFECYCLE_COLUMNS = [
  // دورة الحياة
  'lifecycle_state',
  'lifecycle_updated_at',
  'request_id',
  // المرحلة 1: المشرف / مدير الفرع
  'supervisor_approved_by',
  'supervisor_approved_by_name',
  'supervisor_approved_at',
  'supervisor_approval_note',
  // المرحلة 2: الإدارة
  'management_approved_by',
  'management_approved_by_name',
  'management_approved_at',
  'management_approval_note',
  // سجل الاعتماد الكامل (JSON مصفوفة)
  'approval_trail',
  // التحقق من المخزون والحجز الفعلي
  'stock_check_status',
  'stock_check_at',
  'reservation_status',
  'reservation_no',
  'reservation_qty',
  'reservation_warehouse',
  'reservation_at',
  'reservation_error',
  // نتيجة قراءة Dynamics (الأسعار والإجماليات من المصدر النهائي)
  'dynamics_grand_total',
  'dynamics_price_source',
  'dynamics_error_code',
  // الفاتورة الصادرة فعلياً من Dynamics
  'dynamics_invoice_no',
  'dynamics_invoice_date',
  'dynamics_invoice_amount',
  'dynamics_invoice_pdf_url',
] as const;

/**
 * تتبّع أمر البيع بعد الرفع — عائلة مستقلة عشان نقصها (لو الملف
 * `supabase/add_d365_status_tracking.sql` لسه ما اتنفذش) مايشطبش أعمدة
 * دورة الحياة كلها.
 */
export const D365_TRACKING_COLUMNS = ['d365_status', 'd365_status_updated_at'] as const;

/** كل أعمدة التكامل بالترتيب (للاستخدام في `select`). */
export const ORDER_INTEGRATION_COLUMNS: readonly string[] = [
  ...LEGACY_DYNAMICS_COLUMNS,
  ...LIFECYCLE_COLUMNS,
  ...D365_TRACKING_COLUMNS,
];

/** العائلات — تُشطَّب كلها معاً لو فشل أي عمود منها. */
export const INTEGRATION_COLUMN_FAMILIES: readonly (readonly string[])[] = [
  LEGACY_DYNAMICS_COLUMNS,
  LIFECYCLE_COLUMNS,
  D365_TRACKING_COLUMNS,
];

const INTEGRATION_COLUMN_SET = new Set(ORDER_INTEGRATION_COLUMNS);

export function isIntegrationColumn(column: string): boolean {
  return INTEGRATION_COLUMN_SET.has(column);
}

/**
 * تُرجع قائمة أعمدة القراءة بعد إسقاط العائلات الناقصة على هذا الجدول.
 * @param base الأعمدة الأساسية (اللي دايماً موجودة)
 * @param missing أعمدة ناقصة متذكَّرة لهذا الجدول (TTL قصير)
 */
export function selectWithIntegrationColumns(base: readonly string[], missing: ReadonlySet<string>): string[] {
  const out = [...base];
  for (const family of INTEGRATION_COLUMN_FAMILIES) {
    const familyMissing = family.some((c) => missing.has(c));
    if (!familyMissing) out.push(...family);
  }
  return out;
}

/* ══════════════════════════════════════════════════════════════════════
   2) الكتابة: من Invoice إلى صف Supabase
   ══════════════════════════════════════════════════════════════════════ */

/**
 * حقول التكامل بصيغة أعمدة `orders`.
 * تُدمج في الـpayload **فقط** لو العائلة الثانية متاحة على الجدول
 * (الجرَّب بيتم في `supabaseService` مرة واحدة لكل جلسة).
 */
export function invoiceIntegrationPayload(
  invoice: Invoice,
  opts: {
    includeLifecycleColumns?: boolean;
    includeLegacyDynamicsColumns?: boolean;
    includeD365Tracking?: boolean;
  } = {}
): Record<string, unknown> {
  const out: Record<string, unknown> = {};

  if (opts.includeLegacyDynamicsColumns !== false) {
    out.dynamics_status = invoice.dynamicsStatus ?? null;
    out.dynamics_order_no = invoice.dynamicsOrderNo ?? null;
    out.dynamics_sent_by = invoice.dynamicsSentBy ?? null;
    out.dynamics_sent_at = invoice.dynamicsSentAt ?? null;
    out.dynamics_error = invoice.dynamicsError ?? null;
  }

  // حالة Dynamics بيكتبها الفلو المجدول — لا نكتب `null` من المتصفح عشان
  // ما نمسحش القيمة اللي السيرفر حطها قبل ما الطلبية تتحفظ تاني.
  if (opts.includeD365Tracking === true) {
    if (invoice.d365Status !== undefined) out.d365_status = invoice.d365Status;
    if (invoice.d365StatusUpdatedAt !== undefined) {
      out.d365_status_updated_at = invoice.d365StatusUpdatedAt;
    }
  }

  if (opts.includeLifecycleColumns !== true) return out;

  out.lifecycle_state = invoice.lifecycleState ?? null;
  out.lifecycle_updated_at = invoice.lifecycleUpdatedAt ?? null;
  out.request_id = invoice.requestId ?? null;

  out.supervisor_approved_by = invoice.supervisorApprovedBy ?? null;
  out.supervisor_approved_by_name = invoice.supervisorApprovedByName ?? null;
  out.supervisor_approved_at = invoice.supervisorApprovedAt ?? null;
  out.supervisor_approval_note = invoice.supervisorApprovalNote ?? null;

  out.management_approved_by = invoice.managementApprovedBy ?? null;
  out.management_approved_by_name = invoice.managementApprovedByName ?? null;
  out.management_approved_at = invoice.managementApprovedAt ?? null;
  out.management_approval_note = invoice.managementApprovalNote ?? null;

  out.approval_trail = Array.isArray(invoice.approvalTrail) && invoice.approvalTrail.length > 0
    ? invoice.approvalTrail
    : null;

  out.stock_check_status = invoice.stockCheckStatus ?? null;
  out.stock_check_at = invoice.stockCheckAt ?? null;

  out.reservation_status = invoice.reservationStatus ?? null;
  out.reservation_no = invoice.reservationNo ?? null;
  out.reservation_qty = invoice.reservationQty ?? null;
  out.reservation_warehouse = invoice.reservationWarehouse ?? null;
  out.reservation_at = invoice.reservationAt ?? null;
  out.reservation_error = invoice.reservationError ?? null;

  out.dynamics_grand_total = invoice.dynamicsGrandTotal ?? null;
  out.dynamics_price_source = invoice.dynamicsPriceSource ?? null;
  out.dynamics_error_code = invoice.dynamicsErrorCode ?? null;

  out.dynamics_invoice_no = invoice.dynamicsInvoiceNo ?? null;
  out.dynamics_invoice_date = invoice.dynamicsInvoiceDate ?? null;
  out.dynamics_invoice_amount = invoice.dynamicsInvoiceAmount ?? null;
  out.dynamics_invoice_pdf_url = invoice.dynamicsInvoicePdfUrl ?? null;

  return out;
}

/* ══════════════════════════════════════════════════════════════════════
   3) القراءة: من صف Supabase إلى Invoice
   ══════════════════════════════════════════════════════════════════════ */

const str = (v: unknown): string | undefined => {
  if (v === null || v === undefined) return undefined;
  const s = String(v).trim();
  return s || undefined;
};

const num = (v: unknown): number | undefined => {
  if (v === null || v === undefined || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
};

/** يقرأ حقول التكامل من صف الجدول. كل الحقول اختيارية — الغياب يعني `undefined`. */
export function mapOrderIntegrationRow(row: any): Partial<Invoice> {
  if (!row) return {};
  const out: Partial<Invoice> = {};

  const lifecycle = row.lifecycle_state;
  if (isLifecycleState(lifecycle)) out.lifecycleState = lifecycle;
  out.lifecycleUpdatedAt = str(row.lifecycle_updated_at);
  out.requestId = str(row.request_id);

  out.supervisorApprovedBy = str(row.supervisor_approved_by);
  out.supervisorApprovedByName = str(row.supervisor_approved_by_name);
  out.supervisorApprovedAt = str(row.supervisor_approved_at);
  out.supervisorApprovalNote = str(row.supervisor_approval_note);

  out.managementApprovedBy = str(row.management_approved_by);
  out.managementApprovedByName = str(row.management_approved_by_name);
  out.managementApprovedAt = str(row.management_approved_at);
  out.managementApprovalNote = str(row.management_approval_note);

  const trail = row.approval_trail;
  if (Array.isArray(trail)) out.approvalTrail = trail as Invoice['approvalTrail'];

  const stockCheck = str(row.stock_check_status);
  if (stockCheck === 'checking' || stockCheck === 'ok' || stockCheck === 'partial' || stockCheck === 'waiting') {
    out.stockCheckStatus = stockCheck;
  }
  out.stockCheckAt = str(row.stock_check_at);

  const resv = str(row.reservation_status);
  if (resv === 'none' || resv === 'reserved' || resv === 'failed' || resv === 'released') {
    out.reservationStatus = resv;
  }
  out.reservationNo = str(row.reservation_no);
  out.reservationQty = num(row.reservation_qty);
  out.reservationWarehouse = str(row.reservation_warehouse);
  out.reservationAt = str(row.reservation_at);
  out.reservationError = str(row.reservation_error);

  out.dynamicsStatus = str(row.dynamics_status);
  out.dynamicsOrderNo = str(row.dynamics_order_no);
  out.dynamicsSentBy = str(row.dynamics_sent_by);
  out.dynamicsSentAt = str(row.dynamics_sent_at);
  out.dynamicsError = str(row.dynamics_error);
  out.dynamicsErrorCode = str(row.dynamics_error_code);
  out.dynamicsGrandTotal = num(row.dynamics_grand_total);
  const priceSource = str(row.dynamics_price_source);
  if (priceSource === 'reference' || priceSource === 'dynamics') out.dynamicsPriceSource = priceSource;

  const d365 = str(row.d365_status);
  if (d365 === 'open' || d365 === 'delivered' || d365 === 'invoiced' || d365 === 'canceled') {
    out.d365Status = d365;
  }
  out.d365StatusUpdatedAt = str(row.d365_status_updated_at);
  out.d365RunId = str(row.d365_run_id);
  if (Array.isArray(row.d365_lines)) out.d365Lines = row.d365_lines;
  out.d365CheckedAt = str(row.d365_checked_at);

  out.dynamicsInvoiceNo = str(row.dynamics_invoice_no);
  out.dynamicsInvoiceDate = str(row.dynamics_invoice_date);
  out.dynamicsInvoiceAmount = num(row.dynamics_invoice_amount);
  out.dynamicsInvoicePdfUrl = str(row.dynamics_invoice_pdf_url);

  return out;
}

/* ══════════════════════════════════════════════════════════════════════
   4) نتيجة الإرسال → تغييرات على الطلبية
   ══════════════════════════════════════════════════════════════════════ */

/** قيم `dynamics_status` المقبولة (بنطابقها مع شاشة الفاتورة الإلكترونية). */
export type DynamicsStatusValue = 'pending' | 'sending' | 'sent' | 'unverified' | 'failed' | 'needs_review' | 'pending_confirmation' | 'not_found';

export interface DynamicsStatusMeta {
  status: DynamicsStatusValue;
  label: string;
  tone: 'muted' | 'warn' | 'ok' | 'risk';
}

/**
 * ترجمة حالة الإرسال للعربية — مصدر واحد للعرض في كل الشاشات.
 * `unverified` = الرفع حصل لكن الإنشاء داخل Dynamics **غير مؤكَّد**
 * (ممنوع نعرضه كأنه «تم الإرسال»).
 */
export function dynamicsStatusMeta(status?: string | null): DynamicsStatusMeta {
  const s = String(status || '').trim().toLowerCase();
  switch (s) {
    case 'sending':
      return { status: 'sending', label: 'جاري الإرسال إلى Dynamics', tone: 'warn' };
    case 'pending_confirmation':
      return { status: 'pending_confirmation', label: 'جاري التأكيد من Dynamics…', tone: 'warn' };
    case 'sent':
      return { status: 'sent', label: 'تم الإرسال وتأكيد أمر البيع', tone: 'ok' };
    case 'unverified':
      return { status: 'unverified', label: 'أُرسل — بانتظار تأكيد Dynamics', tone: 'warn' };
    case 'failed':
      return { status: 'failed', label: 'فشل الإرسال إلى Dynamics', tone: 'risk' };
    case 'needs_review':
      return {
        status: 'needs_review',
        label: 'محتاج مراجعة — اضغط فحص في Dynamics',
        tone: 'warn',
      };
    case 'not_found':
      return {
        status: 'not_found',
        label: 'لا يوجد أمر بيع في Dynamics بهذا المرجع',
        tone: 'warn',
      };
    default:
      return { status: 'pending', label: 'لم يُرسل إلى Dynamics بعد', tone: 'muted' };
  }
}

/** مخرجات الإرسال كما ترجعها `sendOrderToMicrosoft365` (واجهة محايدة). */
export interface DispatchOutcome {
  success: boolean;
  verified?: boolean;
  message?: string;
  error?: string;
  receipt?: {
    salesOrderNumber?: string;
    totalAmount?: number | string;
    verified?: boolean;
  } | null;
  /** الأوردر قد يكون اتعمل — مراجعة يدوية بدل الإرسال التلقائي. */
  needsReview?: boolean;
  /** حالة صريحة من الطابور (pending_confirmation بعد 202) تتجاوز الاستنتاج. */
  dynamicsStatus?: DynamicsStatusValue;
  /** run_id الفلو عند الاستلام الفوري. */
  runId?: string;
}

/**
 * ترتيب حالات دورة الحياة — يمنع أي تحديث من «الرجوع للخلف».
 * الحالات المنتهية (Completed/Rejected/Cancelled) لا تدخل الجدول أبداً:
 * تُعامَل كحالة لا تتحرك.
 */
const LIFECYCLE_RANK: Record<OrderLifecycleState, number> = {
  Draft: 0,
  Submitted: 1,
  PendingSupervisorApproval: 2,
  PendingManagementApproval: 3,
  ManagementApproved: 4,
  CheckingInventory: 5,
  WaitingForStock: 6,
  PartiallyAvailable: 6,
  StockReserved: 6,
  SyncFailed: 7,
  D365OrderCreated: 8,
  InvoicePending: 9,
  Invoiced: 10,
  Completed: 11,
  Rejected: 11,
  Cancelled: 11,
};

/**
 * الحالة بعد محاولة إرسال:
 *  • نجاح مؤكَّد (هيدر + سطور جوه Dynamics) → `D365OrderCreated`.
 *  • فشل → `SyncFailed` **فقط** لو كنا في مرحلة ما قبل إنشاء أمر البيع
 *    (مش بعد `D365OrderCreated` — إحنا أصلاً عندنا أمر هناك).
 *  • نجاح غير مؤكَّد → ما نغيّرش الحالة (نفضل نستنى).
 *  • الحالات المنتهية لا تتحرك أبداً.
 */
export function lifecycleAfterDispatch(
  current: OrderLifecycleState,
  outcome: DispatchOutcome
): OrderLifecycleState {
  if (current === 'Completed' || current === 'Rejected' || current === 'Cancelled') return current;

  // الإرسال انقطع بعد احتمال إنشاء الأوردر: الحالة لا تتحرك، وممنوع الإرسال
  // التلقائي — الإدارة تراجع Dynamics أولاً.
  if (outcome.needsReview) return current;
  // استلام فوري (202) بانتظار التأكيد: لا حركة في دورة الحياة لحد الفحص.
  if (outcome.dynamicsStatus === 'pending_confirmation') return current;

  if (outcome.success && outcome.verified) {
    return LIFECYCLE_RANK.D365OrderCreated >= LIFECYCLE_RANK[current] ? 'D365OrderCreated' : current;
  }
  if (!outcome.success) {
    // الفشل بيعيد الطلبية لحالة «قابل لإعادة المحاولة» بس لو ما وصلناش لأمر بيع.
    if (LIFECYCLE_RANK[current] <= LIFECYCLE_RANK.StockReserved) return 'SyncFailed';
    return current;
  }
  return current;
}

/** هل الطلبية في حالة أن الإرسال ممكن يغيّر حالتها؟ (لمنع الرجوع للخلف) */
export function isLifecycleMovable(state: OrderLifecycleState): boolean {
  return ORDER_LIFECYCLE[state]?.open === true;
}

/**
 * تغييرات الطلبية بعد نتيجة إرسال — تُطبَّق على النسخة في الذاكرة ثم تُحفظ.
 * لا تُغيّر الحالة العربية (`status`) إطلاقاً: مصدر العرض يفضل هو نفسو.
 */
export function applyDispatchOutcome(
  invoice: Invoice,
  outcome: DispatchOutcome,
  opts: { sentBy?: string; currentLifecycle?: OrderLifecycleState } = {}
): Partial<Invoice> {
  const now = new Date().toISOString();
  const current = opts.currentLifecycle;
  const statusValue: DynamicsStatusValue =
    outcome.dynamicsStatus
      ? outcome.dynamicsStatus
      : outcome.success
        ? outcome.verified
          ? 'sent'
          : 'unverified'
        : outcome.needsReview
          ? 'needs_review'
          : 'failed';

  const patch: Partial<Invoice> = {
    dynamicsStatus: statusValue,
    dynamicsSentAt: now,
    dynamicsError: outcome.success ? undefined : (outcome.error || outcome.message || 'فشل الإرسال'),
    dynamicsErrorCode: outcome.success ? undefined : deriveErrorCode(outcome),
    requestId: invoice.requestId || undefined,
    lifecycleUpdatedAt: now,
  };
  if (outcome.runId) patch.d365RunId = outcome.runId;
  if (statusValue === 'pending_confirmation' || outcome.success || outcome.needsReview) {
    patch.d365CheckedAt = now;
  }

  if (opts.sentBy) patch.dynamicsSentBy = opts.sentBy;

  const orderNo = str(outcome.receipt?.salesOrderNumber);
  if (orderNo) {
    patch.dynamicsOrderNo = orderNo;
    patch.dynamicsPriceSource = 'dynamics';
  }
  const total = num(outcome.receipt?.totalAmount);
  if (total !== undefined) {
    patch.dynamicsGrandTotal = total;
    patch.dynamicsPriceSource = 'dynamics';
  }

  if (current) {
    const next = lifecycleAfterDispatch(current, outcome);
    if (next !== current) patch.lifecycleState = next;
  }

  return patch;
}

/** استخراج كود الخطأ من الرسالة (من غير لمس الأسرار — الرسالة مُنقّاة أصلاً). */
function deriveErrorCode(outcome: DispatchOutcome): string | undefined {
  const text = `${outcome.error || ''} ${outcome.message || ''}`;
  if (/BARCODE_MISMATCH|BARCODE_NOT_REGISTERED|BARCODE_MISSING|ITEM_NUMBER_MISSING/.test(text)) return 'BARCODE_MISMATCH';
  if (/POWER_AUTOMATE_TIMEOUT|انتهت مهلة/.test(text)) return 'POWER_AUTOMATE_TIMEOUT';
  if (/DUPLICATE_REQUEST|409/.test(text)) return 'DUPLICATE_REQUEST';
  if (/INSUFFICIENT_STOCK|المخزون|المتاح/.test(text)) return 'INSUFFICIENT_STOCK';
  if (/RESERVATION|حجز/.test(text)) return 'RESERVATION_FAILED';
  if (/PDF/.test(text)) return 'PDF_RETRIEVAL_FAILED';
  if (/LINE_CREATION_FAILED|سطور/.test(text)) return 'LINE_CREATION_FAILED';
  return 'HEADER_CREATION_FAILED';
}

/* ══════════════════════════════════════════════════════════════════════
   5) ملخص الاعتماد + سياسة التعديل للعرض
   ══════════════════════════════════════════════════════════════════════ */

/** هل سُجّلت مرحلة 1 (المشرف/مدير الفرع)؟ */
export function hasSupervisorStage(invoice: Invoice): boolean {
  if (invoice.supervisorApprovedAt) return true;
  return Array.isArray(invoice.approvalTrail)
    ? invoice.approvalTrail.some((e) => e?.stage === 'supervisor' && e?.decision === 'approved')
    : false;
}

/** هل سُجّلت مرحلة 2 (الإدارة) فعلاً؟ */
export function hasManagementStage(invoice: Invoice): boolean {
  if (invoice.managementApprovedAt && invoice.managementApprovedByName) return true;
  if (!Array.isArray(invoice.approvalTrail)) return false;
  const events = invoice.approvalTrail
    .filter((e) => e && e.stage === 'management')
    .slice()
    .sort((a, b) => String(a.at).localeCompare(String(b.at)));
  const last = events[events.length - 1];
  return Boolean(last && last.decision === 'approved');
}

/** نص جاهز للعرض: «معتمد ✅» / «في الانتظار» / «لم تُرسل». */
export function approvalStageLabel(done: boolean, options: { isDraft?: boolean } = {}): string {
  if (done) return 'معتمد ✅';
  return options.isDraft ? 'لم تُرسل' : 'في الانتظار';
}
