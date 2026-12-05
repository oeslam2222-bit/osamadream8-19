import { Invoice, Branch, Product } from '../types';
import { normalizeSaleUnit, saleUnitLabel } from './productPricing';
// Excel and PDF engines are loaded on demand: this module is imported by the app
// shell, and eagerly pulling them in would ship the whole xlsx + jsPDF stack to
// every rep on first paint.
import { resolveCustomerFinancials, isBranchMatch, normalizeBranchName } from './arabicMatchingService';
import { normalizeBarcodeValue, validateOrderLinesBarcode, summarizeBarcodeErrors, type BarcodeLineInput } from './barcodeGuard';
import { orderedSalesQuantity, salesPriceForUnit, packSizeOf } from './orderUnitPricing';
import { makeDynamicsFailure, type DynamicsErrorCode } from './orderErrorTaxonomy';
import {
  buildLineReference,
  buildRequestId,
  canDispatchToDynamics,
  deriveLifecycle,
  isFinalApprovedStatus,
  type OrderLifecycleState,
} from './orderLifecycle';

/**
 * Microsoft 365 Power Automate direct-invoke webhook.
 *
 * The URL carries a live `sig=` token, so it is NOT shipped in the bundle: a
 * public build would hand every visitor a working automation trigger. It is
 * configured once per device by an admin through the company settings screen,
 * stored in this browser only.
 */
export const POWER_AUTOMATE_URL_STORAGE_KEY = 'ms_power_automate_webhook_url';

/**
 * How long to wait for the Power Automate webhook before giving up. The payload
 * carries base64 PDF and Excel files, so a generous window is needed on slow
 * connections, but it must be finite.
 */
const SYNC_TIMEOUT_MS = 30000;

export function getMicrosoftWebhookUrl(): string {
  try {
    const saved = localStorage.getItem(POWER_AUTOMATE_URL_STORAGE_KEY);
    // أي رابط HTTP/HTTPS كافي — متطلبش `sig=` عشان ما نمنعش الإرسال لو التوقيع اتنقل أو الرابط تست.
    if (saved && saved.trim().startsWith('http')) return saved.trim();
  } catch {
    // ignore localStorage error
  }
  return '';
}

export function setMicrosoftWebhookUrl(url: string): void {
  try {
    const clean = (url || '').trim();
    if (!clean) {
      localStorage.removeItem(POWER_AUTOMATE_URL_STORAGE_KEY);
      return;
    }
    localStorage.setItem(POWER_AUTOMATE_URL_STORAGE_KEY, clean);
  } catch (e) {
    console.warn('Could not save Microsoft webhook URL to localStorage:', e);
  }
}

// In-memory cache to prevent duplicate automatic dispatches within 25 seconds
const recentDispatches = new Map<string, number>();

export function isRecentlyDispatched(invoiceId: string, windowMs = 25000): boolean {
  if (!invoiceId) return false;
  const lastTime = recentDispatches.get(invoiceId);
  if (!lastTime) return false;
  return Date.now() - lastTime < windowMs;
}

export function markInvoiceDispatched(invoiceId: string): void {
  if (invoiceId) {
    recentDispatches.set(invoiceId, Date.now());
  }
}

/**
 * يمسح علامة "تم الإرسال مؤخراً" بعد فشل المحاولة.
 * من غير المسح، إعادة المحاولة خلال 25 ثانية كانت ترجّع «تم إرسال مسبقاً»
 * بلا أي إرسال فعلي — يعني الطلبية تضيع من غير ما حد يعرف.
 */
export function unmarkInvoiceDispatched(invoiceId: string): void {
  if (invoiceId) recentDispatches.delete(invoiceId);
}

export interface MicrosoftOrderPayload {
  // Direct Power Automate Schema keys (exact matching trigger expressions)
  branch_name: string;
  salesman_name: string;
  customer_name: string;
  customer_code: string;
  debt: number | string;
  due_amount: number | string;
  total_amount: number | string;
  approved_by: string;

  // Email Routing & Attachments
  branch_email: string;
  notification_emails: string;
  email_subject: string;
  email_body: string;
  pdf_name: string;
  pdf_content: string;
  excel_name: string;
  excel_content: string;

  // Compatibility & extended fields
  submitted_by?: string;
  approver_name?: string;
  customer_balance_before?: number | string;
  customer_due?: number | string;
  debt_amount?: number | string;
  customer_phone?: string;
  customer_address?: string;
  customer_credit_limit?: number | string;
  customer_overdue?: number | string;
  payment_method?: string;
  invoice_number?: string;
  invoice_date?: string;
  invoice_time?: string;
  total_cartons?: number | string;
  total_pieces?: number | string;
  subtotal?: number | string;
  discount_amount?: number | string;
  tax_amount?: number | string;
  /**
   * معرّف الطلب الفريد (Idempotency) — يُعاد نفس القيمة في كل محاولة،
   * عشان الـ flow يقدر يميّز "إعادة إرسال لنفس الطلب" عن "طلب جديد"
   * وما ينشئش Header مكرراً.
   */
  request_id?: string;
  /** أصناف الطلبية — عشان الـPower Automate يعمل Sales order lines في Dynamics. */
  items?: Array<{
    item_number: string;
    unified_code: string;
    product_name: string;
    carton_count: number;
    piece_count: number;
    carton_quantity: number;
    unit_price: number;
    line_total: number;
    color?: string;
    item_group?: string;
    /** وحدة البيع: طقم / قطعة / كرتونة (تُرسل لـDynamics كـSalesUnitSymbol). */
    sales_unit?: string;
    /**
     * الباركود كما هو **نص** (الأصفار البادية محفوظة) — يُرسل لـDynamics
     * داخل الحقل `item/itemBarCode`. لازم يكون مسجّلاً لنفس `item_number`.
     */
    item_barcode?: string;
    /** مرجع فريد للسطر — يمنع تكرار السطر عند إعادة المحاولة. */
    line_reference?: string;
  }>;
}

export function cleanBase64(str: string | null | undefined): string {
  if (!str) return '';
  const trimmed = String(str).trim();
  return trimmed.includes(',') ? trimmed.split(',')[1] : trimmed;
}

function safeStr(val: unknown, fallback = ''): string {
  if (val === null || val === undefined) return fallback;
  const s = String(val).trim();
  return s || fallback;
}

/** سطر أمر البيع زي ما الـ flow رجّعه بعد الإنشاء — للمطابقة مع الفاتورة. */
export interface DynamicsSyncLine {
  itemNumber: string;
  quantity: number | string;
  salesUnit: string;
  salesPrice: number | string;
  lineAmount: number | string;
  /** قراءة إضافية من Dynamics (لو الـ flow رجّعها). */
  description?: string;
  currency?: string;
  inventoryLotId?: string;
  lineStatus?: string;
  warehouseId?: string;
}

/**
 * إيصال الرفع: رقم أمر البيع + سطوره كما سجّلها Dynamics.
 *
 * `verified` = `true` فقط لو **اتأكدنا من وجود السطور والإجمالي داخل
 * Dynamics** — ومش مجرد HTTP 200/201.
 */
export interface DynamicsSyncReceipt {
  salesOrderNumber: string;
  invoiceNumber?: string;
  customerCode?: string;
  /** إجمالي الهيدر كما رجّعه Dynamics بعد الخصومات والضرائب والمصاريف. */
  totalAmount?: number | string;
  currency?: string;
  lines: DynamicsSyncLine[];
  receivedAt: string;
  /** هل تم التحقق من السطور فعلاً داخل Dynamics؟ */
  verified?: boolean;
  /** أسباب عدم التحقق / تفاصيل عدم التطابق (للسجل الإداري). */
  problems?: string[];
}

export interface MicrosoftSyncResponse {
  success: boolean;
  message: string;
  statusCode?: number;
  error?: string;
  timestamp?: string;
  /** بيانات أمر البيع اللي اتعمل فعلًا في Dynamics (لو الـ flow بيرجّعها). */
  receipt?: DynamicsSyncReceipt;
  /**
   * هل تم التحقق من أمر البيع داخل Dynamics (Header + Lines)؟
   * `false` يعني: الإرسال حصل لكن **لم يُؤكد** إنشاء أمر البيع فعلاً.
   */
  verified?: boolean;
  /** تفاصيل عدم التطابق للسجل الإداري (بدون أسرار). */
  problems?: string[];
  /** الإرسال انقطع بعد احتمال إنشاء الأوردر → مراجعة يدوية، بلا إعادة تلقائية. */
  needsReview?: boolean;
}

function pickValue(obj: any, keys: string[]): any {
  if (!obj || typeof obj !== 'object') return undefined;
  for (const key of keys) {
    const val = obj[key];
    if (val !== undefined && val !== null && String(val).trim() !== '') return val;
  }
  // مطابقة غير حساسة لحالة الأحرف: Dynamics بيرجّع الحقول PascalCase
  // (SalesPrice / LineAmount / OrderedSalesQuantity / ShippingWarehouseId…)
  // والتطبيق بيبعت snake_case — لازم الاتنين يتقرو.
  const lower = new Map<string, string>();
  for (const k of Object.keys(obj)) lower.set(k.toLowerCase(), k);
  for (const key of keys) {
    const actual = lower.get(key.toLowerCase());
    if (actual === undefined) continue;
    const val = obj[actual];
    if (val !== undefined && val !== null && String(val).trim() !== '') return val;
  }
  return undefined;
}

const UNIT_LABELS: Record<string, string> = { carton: 'كرتونة', pcs: 'قطعة', set: 'طقم' };

function unitLabel(value: unknown): string {
  const raw = safeStr(value);
  return UNIT_LABELS[raw.toLowerCase()] || raw;
}

/**
 * يحوّل جسم استجابة الـ flow لإيصال مفهوم (رقم أمر البيع + السطور).
 * بيرجّع `null` لو الـ flow لسه بيرد بالجسم القديم الفاضي — الرفع يبقى ناجح زي ما هو.
 */
export function parseDynamicsReceipt(body: any): DynamicsSyncReceipt | null {
  if (!body) return null;
  const payload = body.receipt ?? body.result ?? body.data ?? body;

  const salesOrderNumber = safeStr(
    pickValue(payload, ['salesOrderNumber', 'salesOrder', 'orderNumber', 'salesOrderNo', 'SalesOrderNumber'])
  );
  const rawLines = pickValue(payload, ['lines', 'items', 'salesOrderLines']);
  const lines: DynamicsSyncLine[] = Array.isArray(rawLines)
    ? rawLines
        .map((line: any) => ({
          itemNumber: safeStr(pickValue(line, ['itemNumber', 'item_number', 'ItemNumber'])),
          quantity: pickValue(line, ['quantity', 'orderedQuantity', 'qty', 'orderedSalesQuantity']) ?? '',
          salesUnit: unitLabel(pickValue(line, ['salesUnit', 'salesUnitSymbol', 'unit', 'sales_unit'])),
          salesPrice: pickValue(line, ['salesPrice', 'price', 'unitPrice']) ?? '',
          lineAmount: pickValue(line, ['lineAmount', 'amount', 'line_total', 'lineTotal']) ?? '',
          description: safeStr(pickValue(line, ['lineDescription', 'description', 'name'])) || undefined,
          currency: safeStr(pickValue(line, ['currency', 'currencyCode', 'CurrencyCode'])) || undefined,
          inventoryLotId: safeStr(pickValue(line, ['inventoryLotId', 'lotId'])) || undefined,
          lineStatus: safeStr(pickValue(line, ['salesOrderLineStatus', 'lineStatus', 'status'])) || undefined,
          warehouseId: safeStr(pickValue(line, ['shippingWarehouseId', 'warehouseId', 'warehouse'])) || undefined,
        }))
        .filter((line) => line.itemNumber || line.quantity !== '')
    : [];

  const totalAmount = pickValue(payload, ['totalAmount', 'total', 'total_amount', 'grandTotal', 'invoiceTotal']);
  if (!salesOrderNumber && lines.length === 0 && totalAmount === undefined) return null;

  return {
    salesOrderNumber,
    invoiceNumber: safeStr(pickValue(payload, ['invoiceNumber', 'invoice_number'])),
    customerCode: safeStr(pickValue(payload, ['customerCode', 'customer_code'])),
    totalAmount,
    currency: safeStr(pickValue(payload, ['currency', 'Currency', 'currencyCode'])),
    lines,
    receivedAt: new Date().toISOString(),
  };
}

/**
 * التحقق من أن أمر البيع **فعلاً موجود داخل Dynamics** — مش مجرد HTTP 200.
 *
 * يفحص:
 *  1) وجود `SalesOrderNumber` (إنشاء الهيدر).
 *  2) وجود **كل** سطر مرسل داخل سطور Dynamics (إنشاء السطور).
 *  3) قراءة `SalesPrice` و `LineAmount` لكل سطر (السعر المعتمد من المصدر النهائي).
 *  4) وجود إجمالي الهيدر (لو الـ flow رجّعه) ومطابقته لمجموع السطور إن أمكن.
 *
 * @param expectedItems أرقام الأصناف المرسلة من التطبيق.
 */
export function verifyDynamicsReceipt(
  receipt: DynamicsSyncReceipt | null | undefined,
  expectedItems: string[] = []
): { ok: boolean; problems: string[] } {
  const problems: string[] = [];
  if (!receipt) {
    problems.push('لم يرجع أي إيصال من الـ flow — لا يمكن تأكيد إنشاء أمر البيع.');
    return { ok: false, problems };
  }
  if (!receipt.salesOrderNumber) {
    problems.push('الإيصال بلا SalesOrderNumber — إنشاء الهيدر غير مؤكد.');
  }
  const expected = [...new Set(expectedItems.map((s) => String(s || '').trim()).filter(Boolean))];
  const got = receipt.lines.map((l) => String(l.itemNumber || '').trim()).filter(Boolean);
  const missing: string[] = [];

  if (expected.length > 0) {
    missing.push(...expected.filter((item) => !got.includes(item)));
    if (missing.length) problems.push(`سطور غير موجودة داخل Dynamics: ${missing.join(', ')}`);
    if (got.length === 0) problems.push('Dynamics لم يرجّع أي Sales Order Line — الإنشاء غير مؤكد.');
  }

  receipt.lines.forEach((line) => {
    const label = line.itemNumber || '—';
    if (line.salesPrice === '' || line.salesPrice === undefined || line.salesPrice === null) {
      problems.push(`السطر ${label}: لم يُقرأ SalesPrice من Dynamics.`);
    }
    if (line.lineAmount === '' || line.lineAmount === undefined || line.lineAmount === null) {
      problems.push(`السطر ${label}: لم يُقرأ LineAmount من Dynamics.`);
    }
  });

  // مطابقة الإجمالي: مجموع السطور مقابل إجمالي الهيدر (لو الاتنين متاحين).
  if (receipt.totalAmount !== undefined && receipt.totalAmount !== '' && receipt.lines.length) {
    const headerTotal = Number(receipt.totalAmount);
    const sum = receipt.lines.reduce((acc, l) => {
      const v = Number(l.lineAmount);
      return acc + (Number.isFinite(v) ? v : 0);
    }, 0);
    if (Number.isFinite(headerTotal) && sum > 0 && Math.abs(headerTotal - sum) > 0.01) {
      // الاختلاف ممكن يكون ضرائب/خصومات/مصاريف — نسجّله كملاحظة لا كفشل.
      problems.push(
        `إجمالي الهيدر (${headerTotal}) يختلف عن مجموع LineAmount (${sum}) — راجع الخصومات والضرائب والمصاريف.`
      );
    }
  } else if (receipt.totalAmount === undefined || receipt.totalAmount === '') {
    problems.push('إجمالي الهيدر غير مقروء من Dynamics — الإجمالي المعتمد غير مؤكَّد.');
  }

  // السطور والإجمالي جوه Dynamics هم الفيصل: لازم الهيدر + **كل** السطور
  // المرسلة موجودة فعلاً (غياب أي سطر = الإنشاء غير مؤكد، مش نجاح).
  const structuralOk =
    Boolean(receipt.salesOrderNumber) &&
    (expected.length === 0
      ? receipt.lines.length > 0
      : missing.length === 0 && got.length > 0);
  return { ok: structuralOk, problems };
}

/** نص مختصر للمطابقة: بيتحط في رسالة النجاح وفي سجل الأحداث. */
export function formatDynamicsReceipt(receipt?: DynamicsSyncReceipt | null): string {
  if (!receipt) return '';
  const head: string[] = [];
  if (receipt.salesOrderNumber) head.push(`أمر بيع #${receipt.salesOrderNumber}`);
  if (receipt.totalAmount !== undefined && receipt.totalAmount !== '') {
    const num = Number(receipt.totalAmount);
    head.push(
      `الإجمالي ${
        Number.isFinite(num) ? num.toLocaleString('ar-EG-u-nu-latn', { minimumFractionDigits: 2 }) : String(receipt.totalAmount)
      }${receipt.currency ? ` ${receipt.currency}` : ''}`
    );
  }
  if (receipt.lines.length) head.push(`${receipt.lines.length} صنف`);

  const detail = receipt.lines
    .map((line) => {
      const price = Number(line.salesPrice);
      const amount = Number(line.lineAmount);
      return `${line.itemNumber || '—'}: ${line.quantity} ${line.salesUnit || ''}${
        Number.isFinite(price) ? ` × ${price.toLocaleString('ar-EG-u-nu-latn')}` : ''
      }${Number.isFinite(amount) ? ` = ${amount.toLocaleString('ar-EG-u-nu-latn')}` : ''}`;
    })
    .join(' | ');

  return `${head.join(' • ')}${detail ? ` — ${detail}` : ''}`;
}

/**
 * Resolves the notification email(s) for a given branch.
 * Uses smart Arabic normalization to match branches like "فرع ديمشلت" with "ديمشلت".
 * Falls back to the company-level email if the branch has none.
 */
export function getBranchEmails(branchName: string, branches: Branch[], companyEmail?: string): string[] {
  const emails: string[] = [];

  // 1. Check custom saved branch settings (from CompanySettingsModal)
  try {
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem('dream_dist_branch_company_info_v1');
      if (saved) {
        const parsed = JSON.parse(saved);
        const norm = normalizeBranchName(branchName);
        const branchCustom = parsed[norm] || parsed[branchName];
        if (branchCustom) {
          if (Array.isArray(branchCustom.notificationEmails)) {
            for (const ne of branchCustom.notificationEmails) {
              if (ne && typeof ne === 'string' && ne.includes('@') && !emails.includes(ne.trim())) {
                emails.push(ne.trim());
              }
            }
          }
          const customEmail = branchCustom.email;
          if (customEmail && typeof customEmail === 'string' && customEmail.includes('@') && !emails.includes(customEmail.trim())) {
            emails.push(customEmail.trim());
          }
        }
      }
    }
  } catch {
    // ignore parse error
  }

  // 2. Check branches list
  if (branchName) {
    const branch = branches.find((b) => 
      b.name === branchName || 
      isBranchMatch(b.name, branchName, { allowUnassigned: false })
    );

    if (branch?.notificationEmails && branch.notificationEmails.length > 0) {
      for (const ne of branch.notificationEmails) {
        if (ne && ne.includes('@') && !emails.includes(ne.trim())) {
          emails.push(ne.trim());
        }
      }
    }
    if (branch?.email && branch.email.includes('@') && !emails.includes(branch.email.trim())) {
      emails.push(branch.email.trim());
    }
  }

  // 3. Fallback to company level email if nothing found
  if (emails.length === 0 && companyEmail && companyEmail.includes('@')) {
    emails.push(companyEmail.trim());
  }

  return emails;
}

/**
 * Builds the exact Arabic HTML body requested by the user for Power Automate email notification.
 * Note: Approval Date is intentionally omitted as requested.
 */
function buildEmailContent(
  invoice: Invoice,
  approver: string,
  customerCode: string,
  debtAmount: number,
  dueAmount: number,
  totalAmount: number
): { subject: string; body: string } {
  const subject = `اعتماد طلبية بيع #${invoice.invoiceNumber} - ${invoice.customerName} - ${invoice.branchName}`;

  const body = `<div dir="rtl" style="font-family: 'Segoe UI', Tahoma, Arial, sans-serif; color: #1e293b; line-height: 1.6; max-width: 600px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 8px; padding: 24px; background-color: #ffffff;">
  <p style="font-size: 16px; margin-bottom: 16px;">السلام عليكم ورحمة الله وبركاته،</p>
  <p style="font-size: 14px; color: #475569; margin-bottom: 20px;">تم اعتماد طلب العميل بنجاح، وفيما يلي تفاصيل الطلب:</p>
  
  <!-- بيانات العميل -->
  <div style="background-color: #f8fafc; border-right: 4px solid #2563eb; padding: 12px 16px; margin-bottom: 16px; border-radius: 4px;">
    <h3 style="margin: 0 0 8px 0; color: #1e40af; font-size: 15px;">👤 بيانات العميل</h3>
    <p style="margin: 4px 0; font-size: 14px;"><strong>اسم العميل:</strong> ${invoice.customerName || 'عميل عام'}</p>
    <p style="margin: 4px 0; font-size: 14px;"><strong>كود العميل:</strong> ${customerCode || 'غير محدد'}</p>
    <p style="margin: 4px 0; font-size: 14px;"><strong>الفرع:</strong> ${invoice.branchName || 'الفرع الرئيسي'}</p>
    <p style="margin: 4px 0; font-size: 14px;"><strong>المندوب:</strong> ${invoice.repName || 'مندوب المبيعات'}</p>
  </div>

  <!-- البيانات المالية -->
  <div style="background-color: #f8fafc; border-right: 4px solid #059669; padding: 12px 16px; margin-bottom: 16px; border-radius: 4px;">
    <h3 style="margin: 0 0 8px 0; color: #065f46; font-size: 15px;">💰 البيانات المالية</h3>
    <p style="margin: 4px 0; font-size: 14px;"><strong>المديونية:</strong> ${debtAmount.toLocaleString('ar-EG-u-nu-latn')} جنيه</p>
    <p style="margin: 4px 0; font-size: 14px;"><strong>المبلغ المستحق:</strong> ${dueAmount.toLocaleString('ar-EG-u-nu-latn')} جنيه</p>
    <p style="margin: 4px 0; font-size: 14px;"><strong>الإجمالي:</strong> ${totalAmount.toLocaleString('ar-EG-u-nu-latn')} جنيه</p>
  </div>

  <!-- بيانات الاعتماد -->
  <div style="background-color: #f8fafc; border-right: 4px solid #d97706; padding: 12px 16px; margin-bottom: 20px; border-radius: 4px;">
    <h3 style="margin: 0 0 8px 0; color: #92400e; font-size: 15px;">✅ بيانات الاعتماد</h3>
    <p style="margin: 4px 0; font-size: 14px;"><strong>تمت الموافقة بواسطة:</strong> ${approver || 'الإدارة'}</p>
  </div>

  <div style="font-size: 13px; background-color: #eff6ff; color: #1d4ed8; padding: 10px 14px; border-radius: 6px; text-align: center; margin-bottom: 16px;">
    📎 <strong>تم إرفاق الملفات الخاصة بالطلب:</strong> ملف PDF وملف Excel
  </div>

  <p style="font-size: 14px; color: #475569;">برجاء مراجعة المرفقات واتخاذ ما يلزم.</p>
  
  <hr style="border: none; border-top: 1px solid #e2e8f0; margin: 20px 0;" />
  <p style="font-size: 13px; color: #64748b; margin: 0;">مع خالص التحية،<br><strong>شركة دريم للتجارة والتوزيع</strong></p>
</div>`;

  return { subject, body };
}

/**
 * دليل اعتماد الإدارة قبل الإرسال إلى Dynamics.
 *
 * الطلبات **القديمة** (اللي اعتمدت قبل وجود سجل الموافقة المزدوج) حالتها
 * العربية «معتمدة / معتمدة ومصروفة من المخزن» هي دليل الاعتماد — منعها
 * كان هيكسر تكامل شغّال بدون سبب. أما الطلبات الجديدة فلا بد من سجل إدارة
 * صريح (`managementApprovedBy` + `managementApprovedAt`).
 */
function approvalEvidence(invoice: Invoice): { stage2ApprovedBy: string | null; stage2ApprovedAt: string | null } {
  if (isFinalApprovedStatus(invoice.status)) {
    return {
      stage2ApprovedBy: invoice.managementApprovedBy || invoice.supervisorName || 'legacy-status',
      stage2ApprovedAt: invoice.managementApprovedAt || invoice.createdAt || invoice.date || new Date().toISOString(),
    };
  }
  return {
    stage2ApprovedBy: invoice.managementApprovedBy ?? null,
    stage2ApprovedAt: invoice.managementApprovedAt ?? null,
  };
}

/** دورة الحياة المُشتقّة للفاتورة — تُستخدم لكل بوابات الإرسال. */
export function lifecycleOfInvoice(invoice: Invoice): OrderLifecycleState {
  return deriveLifecycle({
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
}

/** بناء سطور التحقق من الباركود من أصناف الفاتورة. */
function buildBarcodeLines(invoice: Invoice): BarcodeLineInput[] {
  return (invoice.items || []).map((item: any) => ({
    itemNumber: String(item?.productCode || item?.unifiedCode || '').trim(),
    // الباركود يُؤخذ من السطر نفسه، وإلا من مرجع المنتج — بلا أي قيمة بديلة.
    barcode: item?.barcode !== undefined && item?.barcode !== null ? item.barcode : item?.product?.barcode,
    productName: item?.productName || item?.product?.name,
    product: (item?.product as Product | undefined) ?? null,
  }));
}

/**
 * إرسال مُعتمد إلى Microsoft 365 Power Automate
 * - Resolves customer code, debt, due amount accurately
 * - Prevents duplicate automatic dispatches
 * - Generates PDF (base64) and Excel (base64) in-memory
 *
 * ⛔ البوابات (قبل أي اتصال):
 *   1) لا إرسال قبل الاعتماد النهائي من الإدارة.
 *   2) لا إرسال لو الباركود لا يطابق ItemNumber في أي سطر.
 */
/**
 * ⛔ المرحلة 2: الإرسال المباشر من المتصفح **مقفول نهائياً**.
 *
 * رابط Power Automate (فيه `sig` سري) والباركود ممنوع يوصلوا للمتصفح. المسار
 * الوحيد بقي طابور السيرفر: `supabase/functions/d365-push` عبر
 * `enqueueInvoiceDispatch`. الدالة دي تفضل كمرجع لمنطق البوابات والتحقق
 * (تستخدمها الاختبارات في بيئة Node فقط) وترفض أي تشغيل في المتصفح الحقيقي.
 */
function isBrowserAppRuntime(): boolean {
  if (typeof window === 'undefined' || typeof (window as any).document === 'undefined') return false;
  const env = (import.meta as any)?.env;
  if (env?.VITEST || env?.MODE === 'test') return false;
  return true;
}

export async function sendOrderToMicrosoft365(
  invoice: Invoice,
  submittedBy?: string,
  branches: Branch[] = [],
  companyEmail?: string,
  options?: { force?: boolean; catalog?: Product[] | null }
): Promise<MicrosoftSyncResponse> {
  if (isBrowserAppRuntime()) {
    return {
      success: false,
      message:
        'الإرسال المباشر من المتصفح مقفول — الطلبية بتتبعت من طابور السيرفر الآمن. اضغط «إرسال الطلبية للنظام» تاني.',
      error: 'BROWSER_DISPATCH_DISABLED',
      timestamp: new Date().toLocaleTimeString('ar-EG-u-nu-latn'),
    };
  }

  const webhookUrl = getMicrosoftWebhookUrl();
  if (!webhookUrl) {
    console.warn('[Power Automate] no webhook URL saved on this device');
    return {
      success: false,
      message: 'رابط Power Automate غير مهيأ على هذا الجهاز. افتح الإعدادات → التكاملات → الصق الرابط → حفظ.',
      error: 'Missing webhook URL',
    };
  }

  if (!invoice) {
    return {
      success: false,
      message: 'بيانات الفاتورة غير صحيحة.',
    };
  }

  const requestId = buildRequestId(invoice.id || invoice.invoiceNumber || '');
  const failGate = (code: DynamicsErrorCode, detail: string, extra?: { availableQty?: number }): MicrosoftSyncResponse => {
    const failure = makeDynamicsFailure(code, detail, { availableQty: extra?.availableQty });
    console.warn('[Power Automate] gate blocked dispatch', { invoiceNumber: invoice.invoiceNumber, code });
    saveOrderDispatchRecord(invoice.id, false, `${code}: ${failure.detail}`);
    return {
      success: false,
      message: failure.message,
      error: failure.detail,
      timestamp: new Date().toLocaleTimeString('ar-EG-u-nu-latn'),
    };
  };

  // ── بوابة 1: الاعتماد النهائي ────────────────────────────────────────
  const lifecycle = lifecycleOfInvoice(invoice);
  const dispatchGate = canDispatchToDynamics(lifecycle, approvalEvidence(invoice));
  if (!dispatchGate.allowed) {
    // مش خطأ في Dynamics: الطلبية لسه ما اعتمدت نهائيًا. بنرجّع سبب البوابة
    // كما هو (عربي واضح للمندوب) **من غير** تصنيفه كفشل إنشاء أمر بيع، ومن غير
    // ما نسجّل محاولة إرسال — مفيش fetch أصلاً.
    console.warn('[Power Automate] dispatch blocked before final approval', {
      invoiceNumber: invoice.invoiceNumber,
      lifecycle,
      reason: dispatchGate.reason,
    });
    return {
      success: false,
      message: dispatchGate.reason,
      error: `DISPATCH_BLOCKED_NOT_APPROVED (lifecycle=${lifecycle}): ${dispatchGate.reason}`,
      timestamp: new Date().toLocaleTimeString('ar-EG-u-nu-latn'),
    };
  }

  // ── بوابة 2: مطابقة الباركود (تتوقف قبل أي اتصال) ───────────────────
  const barcodeLines = buildBarcodeLines(invoice);
  const hasAnyBarcode = barcodeLines.some((l) => normalizeBarcodeValue(l.barcode) !== '');
  // طلب قديم بلا أي بيانات باركود → نسمح بغيابها (وممنوع نخترع قيمة وهمية)
  // ونكمل بنفس سلوك اليوم؛ أما الطلبات اللي معاها باركود فنطبق الصرامة كاملة.
  const barcodeCheck = validateOrderLinesBarcode(barcodeLines, options?.catalog ?? null, {
    allowMissing: !hasAnyBarcode,
  });
  if (!barcodeCheck.ok) {
    return failGate('BARCODE_MISMATCH', summarizeBarcodeErrors(barcodeCheck.errors));
  }

  // Prevent duplicate automated notifications within 25 seconds unless forced
  if (!options?.force && isRecentlyDispatched(invoice.id)) {
    console.info(`[Power Automate] Invoice #${invoice.invoiceNumber} already dispatched recently. Skipping duplicate.`);
    return {
      success: true,
      message: `تم إرسال إشعار الفاتورة #${invoice.invoiceNumber} مسبقاً (تم منع التكرار التلقائي).`,
      timestamp: new Date().toISOString(),
    };
  }

  try {
    const safeInvNum = invoice.invoiceNumber || 'INV';
    const safeCust = (invoice.customerName || 'عميل').replace(/[^\w\u0621-\u064A]/g, '_');
    const approver = safeStr(submittedBy || invoice.supervisorName, 'الإدارة');

    // Resolve true customer code & financials
    const { resolveSafeCustomerCode, generateInvoiceExcelBase64 } = await import('./excelService');
    const financials = resolveCustomerFinancials(invoice);
    const resolvedCustomerCode = resolveSafeCustomerCode(invoice, financials.matchedCustomer);

    const debtNum = Number(
      invoice.customerBalanceBefore !== undefined && invoice.customerBalanceBefore !== null
        ? invoice.customerBalanceBefore
        : financials.debtBefore ?? 0
    );

    const totalNum = Number(invoice.estimatedGrandTotal || 0);

    const dueNum = Number(
      invoice.customerBalanceAfter !== undefined && invoice.customerBalanceAfter !== null
        ? invoice.customerBalanceAfter
        : financials.debtAfter ?? (debtNum + totalNum)
    );

    // Resolve branch notification emails
    const emails = getBranchEmails(invoice.branchName, branches || [], companyEmail);
    const branchEmail = emails.length > 0 ? emails[0] : (companyEmail || '');
    const allEmails = emails.join(';');

    // 1. Generate Base64 for Excel
    const excelContent = generateInvoiceExcelBase64(invoice);
    const excelName = `طلب_بيع_${safeInvNum}_${safeCust}.xlsx`;

    // 2. Generate Base64 for PDF
    let pdfContent = '';
    try {
      const { generateInvoicePDFBase64 } = await import('./pdfService');
      pdfContent = await generateInvoicePDFBase64(invoice);
    } catch (pdfErr) {
      console.warn('PDF base64 generation warning, proceeding with fallback:', pdfErr);
    }
    const pdfName = `طلب_بيع_${safeInvNum}_${safeCust}.pdf`;

    // 3. Build email content using requested template
    const { subject, body } = buildEmailContent(
      invoice,
      approver,
      resolvedCustomerCode,
      debtNum,
      dueNum,
      totalNum
    );

    // 4. Prepare payload adhering strictly to Power Automate Trigger Schema & Flow Expressions
    const payload: MicrosoftOrderPayload = {
      // Primary keys expected in triggerBody()?['...']
      branch_name: safeStr(invoice.branchName, 'الفرع الرئيسي'),
      salesman_name: safeStr(invoice.repName, 'مندوب المبيعات'),
      customer_name: safeStr(invoice.customerName, 'عميل عام'),
      customer_code: resolvedCustomerCode,
      debt: debtNum,
      due_amount: dueNum,
      total_amount: totalNum,
      approved_by: approver,

      // Routing & attachments
      branch_email: branchEmail,
      notification_emails: allEmails,
      email_subject: subject,
      email_body: body,
      pdf_name: pdfName,
      pdf_content: cleanBase64(pdfContent),
      excel_name: excelName,
      excel_content: cleanBase64(excelContent),

      // Aliases for maximum compatibility with any Power Automate step variations
      submitted_by: approver,
      approver_name: approver,
      customer_balance_before: debtNum,
      customer_due: dueNum,
      debt_amount: debtNum,
      customer_phone: safeStr(invoice.customerPhone),
      customer_address: safeStr(invoice.customerAddress),
      customer_credit_limit: financials.creditLimit || 0,
      customer_overdue: financials.overdue || 0,
      payment_method: safeStr(invoice.paymentMethod, 'نقدي (كاش)'),
      invoice_number: safeInvNum,
      invoice_date: safeStr(invoice.date),
      invoice_time: safeStr(invoice.time),
      total_cartons: Number(invoice.totalCartons || 0),
      total_pieces: Number(invoice.totalPieces || 0),
      subtotal: Number(invoice.subtotal || 0),
      discount_amount: Number(invoice.discountAmount || 0),
      tax_amount: Number(invoice.taxAmount || 0),

      // Idempotency: نفس القيمة في كل محاولة — الـ flow ما ينشئش Header مكرراً.
      request_id: requestId,

      // الأصناف: يقرأها الـflow لإنشاء Sales order lines في Dynamics
      items: (invoice.items || []).map((item: any, idx: number) => {
        const itemNumber = safeStr(item.productCode || item.unifiedCode);
        // الباركود نص كما هو (أصفار بادية محفوظة) — بلا أي قيمة بديلة وهمية.
        const rawBarcode = item.barcode !== undefined && item.barcode !== null ? item.barcode : item.product?.barcode;
        return {
          item_number: itemNumber,
          unified_code: safeStr(item.unifiedCode),
          product_name: safeStr(item.productName),
          carton_count: Number(item.cartonCount || 0),
          piece_count: Number(item.pieceCount || 0),
          // ⚠️ `carton_quantity` = **شدة الكرتونة (pack size)**، ليس الكمية المطلوبة!
          carton_quantity: packSizeOf(item as any),
          // سعر الوحدة المطابق للكمية المبعتة (`ordered_sales_quantity`):
          // كرتونة = سعر الكرتونة، طقم/قطعة = سعر الطقم/القطعة. نفس `sales_price`.
          unit_price: salesPriceForUnit(item as any),
          // العدد الفعلي بالوحدة + السعر لكل وحدة (مرجعي؛ النهائي من Dynamics).
          // `OrderedSalesQuantity` = الكمية كما هي للباركود المحدد، **بدون ضرب في الشدة**.
          ordered_sales_quantity: orderedSalesQuantity(item as any),
          quantity: orderedSalesQuantity(item as any),
          sales_price: salesPriceForUnit(item as any),
          line_total: Number(item.netTotal || item.totalPrice || item.totalBeforeTax || 0),
          // نبعت الحقول دي دايمًا (حتى لو فاضية) عشان الـschema بتطلبها.
          color: safeStr(item.color),
          item_group: safeStr(item.itemGroup),
          // وحدة البيع (طقم / قطعة / كرتونة) — الافتراضي "كرتونة".
          // بتتحط كـ SalesUnitSymbol في سطر أمر البيع بالـDynamics.
          sales_unit: saleUnitLabel(
            normalizeSaleUnit(item.saleUnit ?? item.product?.saleUnit) ?? 'carton'
          ),
          // الحقل التقني للباركود: item/itemBarCode (كما في الاختبار الناجح)
          item_barcode: normalizeBarcodeValue(rawBarcode),
          // مرجع فريد للسطر — يمنع تكرار السطر عند إعادة المحاولة.
          line_reference: item.lineReference || buildLineReference(requestId, idx, itemNumber),
        };
      }),
    };

    // Mark as dispatched before fetch to prevent double hits
    markInvoiceDispatched(invoice.id);
    console.info('[Power Automate] sending', {
      invoiceNumber: safeInvNum,
      customer: payload.customer_name,
      itemsCount: payload.items?.length || 0,
      hasWebhook: Boolean(webhookUrl),
    });

    // 5. HTTP POST to Microsoft Power Automate
    // The webhook is a third-party endpoint, so the request gets a hard timeout.
    // Without it a stalled network leaves the call pending until the browser
    // gives up, and the UI sits on a pending state the whole time.
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), SYNC_TIMEOUT_MS);
    let response: Response;
    try {
      response = await fetch(webhookUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
    } catch (err: any) {
      const isTimeout = err?.name === 'AbortError';
      const detail = isTimeout
        ? `انتهت مهلة الاتصال بعد ${SYNC_TIMEOUT_MS / 1000} ثانية`
        : err?.message || String(err);
      const failure = makeDynamicsFailure(
        isTimeout ? 'POWER_AUTOMATE_TIMEOUT' : 'HEADER_CREATION_FAILED',
        detail
      );
      const result: MicrosoftSyncResponse = {
        success: false,
        message: failure.message,
        error: failure.detail,
        timestamp: new Date().toLocaleTimeString('ar-EG-u-nu-latn'),
      };
      // A timed-out request may still reach the flow, so the dispatch is not
      // recorded as sent: the user must be able to retry immediately.
      unmarkInvoiceDispatched(invoice.id);
      saveOrderDispatchRecord(invoice.id, false, `${failure.code}: ${failure.detail}`);
      return result;
    } finally {
      clearTimeout(timeoutId);
    }

    const isOk = response.ok || response.status === 202 || response.status === 200;

    if (isOk) {
      // الـ flow بيرجّع بيانات أمر البيع اللي اتعمل فعلًا (رقم الأمر + السطور)،
      // فبنحتفظ بيها للمطابقة وبنعرض ملخصها في رسالة النجاح.
      let receipt: DynamicsSyncReceipt | null = null;
      try {
        const bodyText = await response.text();
        if (bodyText && bodyText.trim()) receipt = parseDynamicsReceipt(JSON.parse(bodyText));
      } catch {
        // الـ flow ممكن يرد فاضي (202) — الرفع نفسه حصل، بس الإنشاء **غير مؤكَّد**
      }

      // ⛔ HTTP 200 وحده مش دليل نجاح — لازم نتأكد من الهيدر والسطور جوّا Dynamics.
      const expectedItems = (invoice.items || [])
        .map((item: any) => String(item?.productCode || item?.unifiedCode || '').trim())
        .filter(Boolean);
      const verification = verifyDynamicsReceipt(receipt, expectedItems);

      if (receipt && !verification.ok) {
        const failure = makeDynamicsFailure(
          receipt.salesOrderNumber ? 'LINE_CREATION_FAILED' : 'HEADER_CREATION_FAILED',
          verification.problems.join(' | ')
        );
        console.warn('[Power Automate] receipt verification failed', verification.problems);
        unmarkInvoiceDispatched(invoice.id);
        saveOrderDispatchRecord(invoice.id, false, `${failure.code}: ${failure.detail}`);
        return {
          success: false,
          statusCode: response.status,
          message: failure.message,
          error: failure.detail,
          timestamp: new Date().toLocaleTimeString('ar-EG-u-nu-latn'),
          receipt: { ...receipt, verified: false, problems: verification.problems },
          verified: false,
          problems: verification.problems,
        };
      }

      if (!receipt) {
        // الـ flow القديم بيرجّع جسم فاضي — نبلّغ بصراحة إن الإنشاء لم يُؤكَّد
        // (ممنوع نقول "تم بنجاح" لمجرد 200).
        const msg = `تم إرسال الطلبية #${safeInvNum} إلى Power Automate — لكن الـ flow لم يرجع رقم أمر البيع، لذا إنشاء أمر البيع في Dynamics غير مؤكَّد بعد. افتح الطلبية لاحقاً للمتابعة.`;
        saveOrderDispatchRecord(invoice.id, true, 'receipt missing — unverified', undefined);
        return {
          success: true,
          statusCode: response.status,
          message: msg,
          timestamp: new Date().toLocaleTimeString('ar-EG-u-nu-latn'),
          verified: false,
          problems: verification.problems,
        };
      }

      const receiptText = formatDynamicsReceipt(receipt);
      const verifiedReceipt: DynamicsSyncReceipt = { ...receipt, verified: true, problems: verification.problems };
      const totalNote = verification.problems.length ? ` ⚠️ ${verification.problems[0]}` : '';
      const result: MicrosoftSyncResponse = {
        success: true,
        statusCode: response.status,
        message: `تم إنشاء أمر البيع #${safeInvNum} في Dynamics وتأكيد ${
          receipt.lines.length
        } سطر داخل النظام! 📨${receiptText ? ` — ${receiptText}` : ''}${totalNote} (${allEmails || 'بدون بريد محدد'})`,
        timestamp: new Date().toLocaleTimeString('ar-EG-u-nu-latn'),
        receipt: verifiedReceipt,
        verified: true,
        problems: verification.problems,
      };
      saveOrderDispatchRecord(invoice.id, true, undefined, verifiedReceipt);
      return result;
    } else {
      const errText = await response.text().catch(() => '');
      const failure = makeDynamicsFailure(
        response.status === 409 ? 'DUPLICATE_REQUEST' : 'HEADER_CREATION_FAILED',
        `HTTP ${response.status}: ${errText}`
      );
      const result: MicrosoftSyncResponse = {
        success: false,
        statusCode: response.status,
        message: failure.message,
        error: failure.detail,
        timestamp: new Date().toLocaleTimeString('ar-EG-u-nu-latn'),
      };
      unmarkInvoiceDispatched(invoice.id);
      saveOrderDispatchRecord(invoice.id, false, `${failure.code}: HTTP ${response.status}: ${errText}`);
      return result;
    }
  } catch (err: any) {
    console.error('Error dispatching order to Microsoft Power Automate:', err);
    const result: MicrosoftSyncResponse = {
      success: false,
      message: 'فشل الاتصال برابط مايكروسوفت Power Automate',
      error: err?.message || String(err),
      timestamp: new Date().toLocaleTimeString('ar-EG-u-nu-latn'),
    };
    unmarkInvoiceDispatched(invoice.id);
    saveOrderDispatchRecord(invoice.id, false, err?.message || String(err));
    return result;
  }
}

/**
 * Send a test ping to the Microsoft Webhook to verify end-to-end connectivity
 */
export async function testMicrosoftWebhookConnection(): Promise<MicrosoftSyncResponse> {
  const webhookUrl = getMicrosoftWebhookUrl();
  if (!webhookUrl) {
    return {
      success: false,
      message: 'الرابط غير موجود',
      error: 'Empty URL',
    };
  }

  try {
    const testPayload: MicrosoftOrderPayload = {
      branch_name: 'فرع_اختبار_الاتصال',
      branch_email: '',
      notification_emails: '',
      submitted_by: 'فحص الربط السحابي - مسؤول النظام',
      salesman_name: 'نظام التجربة',
      customer_name: 'شركة دريم - اختبار مايكروسوفت 365',
      customer_code: 'TEST-001',
      customer_phone: '',
      customer_address: '',
      customer_balance_before: '0',
      customer_credit_limit: '0',
      customer_overdue: '0',
      customer_due: '0',
      debt: '0',
      due_amount: '0',
      approved_by: 'مسؤول النظام',
      total_amount: '1.0',
      payment_method: 'نقدي (كاش)',
      invoice_number: 'TEST-001',
      invoice_date: new Date().toISOString().slice(0, 10),
      invoice_time: new Date().toLocaleTimeString('ar-EG-u-nu-latn'),
      total_cartons: '0',
      total_pieces: '0',
      subtotal: '1.0',
      discount_amount: '0',
      tax_amount: '0',
      email_subject: 'اختبار اتصال - نظام دريم للتوزيع',
      email_body: '<div dir="rtl"><p>هذه رسالة اختبار للتحقق من اتصال Power Automate.</p></div>',
      pdf_name: 'test_sample.pdf',
      pdf_content: '',
      excel_name: 'test_sample.xlsx',
      excel_content: '',
    };

    const testController = new AbortController();
    const testTimeoutId = setTimeout(() => testController.abort(), SYNC_TIMEOUT_MS);
    let response: Response;
    try {
      response = await fetch(webhookUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(testPayload),
        signal: testController.signal,
      });
    } catch (e: any) {
      clearTimeout(testTimeoutId);
      return {
        success: false,
        message: e?.name === 'AbortError'
          ? 'انتهت مهلة الاتصال. قد تكون الشبكة محجوبة أو الـ Flow متوقف.'
          : 'فشل الاتصال بخادم Power Automate',
        error: e?.message || String(e),
      };
    } finally {
      clearTimeout(testTimeoutId);
    }

    if (response.ok || response.status === 202 || response.status === 200) {
      return {
        success: true,
        statusCode: response.status,
        message: 'تم الاتصال بمايكروسوفت بنجاح واستلام الطلب في Power Automate! 🟢',
      };
    } else {
      const errText = await response.text().catch(() => '');
      return {
        success: false,
        statusCode: response.status,
        message: `استجاب السيرفر بكود خطأ: ${response.status}`,
        error: errText,
      };
    }
  } catch (e: any) {
    return {
      success: false,
      message: 'فشل الاتصال برابط مايكروسوفت',
      error: e?.message || String(e),
    };
  }
}

function saveOrderDispatchRecord(
  invoiceId: string,
  success: boolean,
  error?: string,
  receipt?: DynamicsSyncReceipt
): void {
  try {
    const key = `ms_dispatch_${invoiceId}`;
    // بنحتفظ بإيصال آخر رفع ناجح حتى لو المحاولة الجديدة فشلت، عشان المطابقة ما تضيعش.
    const previous = getOrderDispatchRecord(invoiceId);
    localStorage.setItem(
      key,
      JSON.stringify({
        success,
        time: new Date().toISOString(),
        error,
        receipt: receipt ?? previous?.receipt,
      })
    );
  } catch {
    // ignore
  }
}

export function getOrderDispatchRecord(
  invoiceId: string
): { success: boolean; time: string; error?: string; receipt?: DynamicsSyncReceipt } | null {
  try {
    const val = localStorage.getItem(`ms_dispatch_${invoiceId}`);
    return val ? JSON.parse(val) : null;
  } catch {
    return null;
  }
}
