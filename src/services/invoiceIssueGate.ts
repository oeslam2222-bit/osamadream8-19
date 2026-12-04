import type { Invoice } from '../types';
import { canIssueInvoice, deriveLifecycle } from './orderLifecycle';

/**
 * بوابة الفاتورة المالية: **لا "فاتورة مبيعات معتمدة" قبل الاعتماد النهائي + نجاح الحجز**.
 *
 * قبل كده الشاشة والـPDF والـExcel كانوا بيكتبوا «فاتورة مبيعات معتمدة» على أي
 * طلبية حتى لو لسه قيد المراجعة أو مرفوضة. `canIssueInvoice` كانت معمولة ومش
 * مستخدمة. الطباعة نفسها مسموحة دايماً (نسخة مبدئية / أمر بيع) — اللي بيتقفل هو
 * تسمية "فاتورة معتمدة" والترحيل للمحاسبة.
 */
export interface InvoiceIssueGate {
  allowed: boolean;
  reason: string;
}

export function invoiceIssueGate(invoice: Invoice | null | undefined): InvoiceIssueGate {
  if (!invoice) return { allowed: false, reason: 'الطلبية غير محددة.' };
  const state = deriveLifecycle({
    status: invoice.status,
    lifecycleState: invoice.lifecycleState,
    dynamicsOrderNo: invoice.dynamicsOrderNo,
    dynamicsStatus: invoice.dynamicsStatus,
    dynamicsError: invoice.dynamicsError,
    dynamicsInvoiceNo: invoice.dynamicsInvoiceNo,
    reservationStatus: invoice.reservationStatus,
    stockCheckStatus: invoice.stockCheckStatus,
    supervisorApprovedAt: invoice.supervisorApprovedAt,
    managementApprovedAt: invoice.managementApprovedAt,
    cancelledAt: invoice.cancelledAt,
  });
  const gate = canIssueInvoice(state, { status: invoice.reservationStatus });
  if (gate.allowed) return { allowed: true, reason: '' };

  // طلبية اتقفلت/اتسلّمت/اترجع جزء منها: فاتورتها اتصدرت قبل كده — التسمية صح.
  // (canIssueInvoice بترفض Completed بمعنى "ما تصدرش فاتورة جديدة"، مش "دي مش فاتورة").
  if (state === 'Completed' || state === 'Invoiced') return { allowed: true, reason: '' };

  // الاعتماد النهائي في التطبيق ده بيخصم المخزون من الفرع مباشرةً. لو نظام الحجز
  // مش مستخدم للطلبية (مفيش reservationStatus خالص)، الاعتماد نفسه هو الصرف.
  const reservation = String(invoice.reservationStatus || '').trim();
  if (state === 'ManagementApproved' && !reservation) return { allowed: true, reason: '' };

  return { allowed: false, reason: gate.reason };
}

/** عنوان المستند حسب البوابة (فاتورة معتمدة / أمر بيع مبدئي). */
export function invoiceDocumentTitle(
  invoice: Invoice | null | undefined,
  approvedTitle: string,
  draftTitle = 'أمر بيع مبدئي — ليس فاتورة معتمدة'
): string {
  return invoiceIssueGate(invoice).allowed ? approvedTitle : draftTitle;
}
