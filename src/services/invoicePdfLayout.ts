/**
 * تخطيط فاتورة دريم (HTML) — **وحدة نقية** بتُستخدم في:
 *   1) `pdfService.createInvoicePDFDocument` → html2canvas → PDF.
 *   2) معاينة/فحص بصري مستقل (بدون تسجيل دخول).
 *
 * الهوية اللونية موحّدة مع شيت الإكسل (`buildInvoiceExcelWorkbook`):
 *   كحلي  #0F2942، كحلي غامق #1E3A5F، ذهبي #C88A2B، ذهبي فاتح #FEF3C7،
 *   خطوط #E2E8F0، نص #0F172A، نص باهت #64748B.
 */

export interface InvoicePdfCompanyInfo {
  nameArabic?: string;
  nameEnglish?: string;
  taxNumber?: string;
  commercialRegister?: string;
  customerService?: string;
  activity?: string;
  headquarters?: string;
}

export interface InvoicePdfFinancials {
  debtBefore: number;
  debtAfter: number;
  creditLimit: number;
  isExceeded: boolean;
  requiredDown: number;
}

/** أقل بيانات محتاجة من الفاتورة — يسمح بالاستخدام في الاختبارات والمعاينة. */
export interface InvoicePdfData {
  invoiceNumber?: string;
  date?: string;
  time?: string;
  status?: string;
  customerName?: string;
  customerPhone?: string;
  customerAddress?: string;
  customerTaxNumber?: string;
  branchName?: string;
  repName?: string;
  supervisorName?: string;
  paymentMethod?: string;
  totalCartons?: number;
  subtotal?: number;
  discountAmount?: number;
  discountPercentage?: number;
  notes?: string;
  repComment?: string;
  estimatedGrandTotal?: number;
  isShortageInvoice?: boolean;
  hasShortageSplit?: boolean;
  parentInvoiceNumber?: string;
  shortageInvoiceNumber?: string;
  items?: Array<any>;
}

export const INVOICE_PALETTE = {
  navy: '#0F2942',
  navySoft: '#1E3A5F',
  gold: '#C88A2B',
  goldSoft: '#FEF3C7',
  goldLine: '#F2D08A',
  paper: '#FFFFFF',
  line: '#E2E8F0',
  ink: '#0F172A',
  inkSoft: '#334155',
  muted: '#64748B',
  zebra: '#F7FAFC',
  ok: '#15803D',
  okTint: '#DCFCE7',
  risk: '#B91C1C',
  riskTint: '#FEE2E2',
  infoTint: '#EEF2F7',
} as const;

function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** مبلغ بأرقام لاتينية وثابتة بين المتصفحات (بدون تنسيق محلي). */
export function invoiceMoney(value: unknown): string {
  const n = Number(value ?? 0);
  const safe = Number.isFinite(n) ? n : 0;
  return `${safe.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} ج.م`;
}

function qtyText(value: unknown): string {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? String(n) : '0';
}

/**
 * سطر واحد في جدول الأصناف: الوحدة + الكمية المعروضة + سعر الوحدة.
 * القاعدة المعتمدة: «طقم» بيتحاسب بسعر الطقم (من غير ضرب في الشدة)،
 * «قطعة» سعر القطعة، «كرتونة» سعر الكرتونة.
 */
export function invoiceItemRow(item: any): {
  saleUnit: string;
  quantityText: string;
  unitPrice: number;
} {
  const cartonQty = Number(item?.cartonQuantity || 1) || 1;
  const cCount = Number(item?.cartonCount || 0);
  const pCount = Number(item?.pieceCount || 0);
  const saleUnit = String(item?.saleUnit || 'كرتونة');
  const smallUnit = String(item?.smallUnit || (item?.product as any)?.smallUnit || '');
  const isSmallSet = saleUnit === 'طقم' && smallUnit === 'طقم';
  const qtyFactor = isSmallSet ? 1 : cartonQty;
  const totalUnits = Number(item?.totalUnits || item?.totalPieces || cCount * qtyFactor + pCount);
  const unitPrice =
    saleUnit === 'طقم'
      ? (isSmallSet
          ? Number(item?.appliedPrice || item?.pricePerPiece || 0)
          : Number(item?.appliedPrice || item?.pricePerCarton || 0))
      : saleUnit === 'قطعة'
        ? Number(
            item?.pricePerPiece ||
              (qtyFactor > 0 ? Number(item?.appliedPrice || 0) / qtyFactor : 0),
          )
        : Number(item?.appliedPrice || item?.pricePerCarton || 0);
  const small = smallUnit === 'طقم' ? 'طقم' : 'قطعة';
  const quantityText =
    saleUnit === 'طقم'
      ? `${qtyText(cCount)} طقم${pCount ? ` + ${qtyText(pCount)} ${small}` : ''}`
      : saleUnit === 'قطعة'
        ? `${qtyText(totalUnits)} قطعة`
        : `${qtyText(cCount)} كرتونة${pCount ? ` + ${qtyText(pCount)} ${small}` : ''}`;
  return { saleUnit, quantityText, unitPrice };
}

/**
 * بناء HTML الفاتورة كامل (794px عرض = A4 عند 96dpi).
 * @param invoiceAllowed هل الفاتورة معتمدة (بوابة canIssueInvoice)؟
 */
export function buildInvoiceHtml(
  invoice: InvoicePdfData,
  company: InvoicePdfCompanyInfo,
  financials: InvoicePdfFinancials,
  options?: { customerCode?: string; invoiceAllowed?: boolean },
): string {
  const c = INVOICE_PALETTE;
  const customerCode = options?.customerCode || '---';
  const invoiceAllowed = options?.invoiceAllowed !== false;
  const isShortage = Boolean(
    invoice.isShortageInvoice ||
      (invoice.invoiceNumber && String(invoice.invoiceNumber).endsWith('-NQ')) ||
      invoice.notes?.includes('نواقص'),
  );

  const { debtBefore, debtAfter, creditLimit, isExceeded, requiredDown } = financials;

  const items = Array.isArray(invoice.items) ? invoice.items : [];
  const itemsHtml = items
    .map((item, idx) => {
      const { saleUnit, quantityText, unitPrice } = invoiceItemRow(item);
      const unifiedCode = item?.unifiedCode || item?.product?.unifiedCode || '';
      const unified =
        unifiedCode && String(unifiedCode).replace('#', '') !== String(item?.productCode)
          ? `<div style="font-size:9px;color:#3730A3;margin-top:2px;font-weight:800;">#${esc(String(unifiedCode).replace('#', ''))}</div>`
          : '';
      return `
      <tr style="background:${idx % 2 === 1 ? c.zebra : c.paper};">
        <td style="padding:6px 6px;border-bottom:1px solid ${c.line};text-align:center;font-size:10.5px;font-weight:800;color:${c.muted};width:26px;">${idx + 1}</td>
        <td style="padding:6px 6px;border-bottom:1px solid ${c.line};text-align:center;font-size:10.5px;font-weight:900;color:${c.ink};white-space:nowrap;width:76px;">
          <div style="font-family:'Cairo',Tahoma,Arial,sans-serif;">${esc(item?.productCode)}</div>${unified}
        </td>
        <td style="padding:6px 8px;border-bottom:1px solid ${c.line};font-size:11px;font-weight:800;color:${c.ink};line-height:1.45;">
          ${esc(item?.productName)}
          ${item?.fulfilledFrom === 'main_warehouse' ? `<span style="display:inline-block;background:${c.goldSoft};color:#92400E;font-size:9px;font-weight:900;padding:1px 5px;border-radius:4px;margin-right:4px;">مخزن 6 أكتوبر</span>` : ''}
        </td>
        <td style="padding:6px 6px;border-bottom:1px solid ${c.line};text-align:center;font-size:10.5px;font-weight:800;color:${c.navySoft};width:56px;">${esc(saleUnit)}</td>
        <td style="padding:6px 6px;border-bottom:1px solid ${c.line};text-align:center;font-size:10.5px;font-weight:900;color:#7C4A03;width:98px;background:${c.goldSoft};">${esc(quantityText)}</td>
        <td style="padding:6px 6px;border-bottom:1px solid ${c.line};text-align:left;font-size:10.5px;color:${c.inkSoft};width:78px;direction:ltr;"><span style="unicode-bidi:isolate;display:inline-block;">${invoiceMoney(unitPrice)}</span></td>
        <td style="padding:6px 6px;border-bottom:1px solid ${c.line};text-align:left;font-size:11px;font-weight:900;color:${c.ink};width:88px;direction:ltr;"><span style="unicode-bidi:isolate;display:inline-block;">${invoiceMoney(item?.netTotal ?? item?.totalBeforeTax ?? 0)}</span></td>
      </tr>`;
    })
    .join('');

  const chip = invoiceAllowed
    ? isShortage
      ? 'فاتورة نواقص معتمدة (صرف من أكتوبر)'
      : 'فاتورة مبيعات معتمدة (صرف من الفرع)'
    : 'أمر بيع مبدئي — ليس فاتورة معتمدة';

  const metaLine = (label: string, value: string, opts?: { mono?: boolean; tone?: string }) =>
    `<div style="margin-top:4px;font-size:10.5px;color:${c.muted};"><span style="color:${c.muted};">${esc(label)}</span>
      <strong style="color:${opts?.tone || c.ink};font-size:11.5px;${opts?.mono ? 'font-family:monospace;direction:ltr;display:inline-block;' : ''}">${value}</strong></div>`;

  const totalsCell = (label: string, value: string, strong = false) => `
    <td style="width:33.33%;padding:8px 10px;border-right:1px dashed ${c.goldLine};">
      <div style="font-size:10px;font-weight:800;color:${c.muted};margin-bottom:2px;">${esc(label)}</div>
      <div style="font-size:${strong ? '15px' : '12.5px'};font-weight:900;color:${strong ? '#7C4A03' : c.ink};direction:ltr;text-align:right;"><span style="unicode-bidi:isolate;display:inline-block;">${value}</span></div>
    </td>`;

  return `
  <div style="border:2px solid ${c.navy};border-radius:14px;overflow:hidden;background:${c.paper};">

    <!-- الهيدر -->
    <div style="background:${c.navy};padding:14px 18px;color:#FFFFFF;">
      <table style="width:100%;border-collapse:collapse;">
        <tr>
          <td style="text-align:right;vertical-align:middle;">
            <table style="border-collapse:collapse;">
              <tr>
                <td style="vertical-align:middle;">
                  <img src="/tantawy-logo.png" alt="دريم" style="width:46px;height:46px;object-fit:contain;background:#FFFFFF;border-radius:10px;padding:3px;" />
                </td>
                <td style="vertical-align:middle;padding-right:10px;">
                  <div style="font-size:19px;font-weight:900;color:#FFFFFF;line-height:1.2;">${esc(company.nameArabic || 'شركة دريم للتجارة والتوزيع')}</div>
                  <div style="font-size:10px;font-weight:800;color:${c.goldLine};letter-spacing:1.2px;margin-top:2px;">${esc(company.nameEnglish || 'DREAM TRADING & DISTRIBUTION')}</div>
                </td>
              </tr>
            </table>
          </td>
          <td style="text-align:left;vertical-align:top;width:230px;">
            <div style="display:inline-block;background:${c.gold};color:#1A1204;font-size:10px;font-weight:900;padding:4px 10px;border-radius:6px;">${esc(chip)}</div>
            <div style="font-size:16px;font-weight:900;color:#FFFFFF;margin-top:6px;font-family:monospace;direction:ltr;text-align:left;">${esc(invoice.invoiceNumber)}</div>
            <div style="font-size:10px;color:#CBD5E1;margin-top:2px;">التاريخ: <span dir="ltr" style="unicode-bidi:isolate;display:inline-block;">${esc(invoice.date)}${invoice.time ? ` — ${esc(invoice.time)}` : ''}</span></div>
            <div style="font-size:10px;color:${c.goldLine};font-weight:800;">الحالة: ${esc(invoice.status)}</div>
          </td>
        </tr>
      </table>
    </div>
    <div style="height:4px;background:${c.gold};"></div>

    ${isShortage ? `
      <div style="margin:10px 14px 0;background:#E0E7FF;border:1px solid #818CF8;border-radius:8px;padding:6px 10px;font-size:10.5px;font-weight:900;color:#312E81;">
        📦 بيان نواقص: محولة للصرف والاستلام من المخزن المركزي بمدينة 6 أكتوبر
        ${invoice.parentInvoiceNumber ? ` — الفاتورة الأصلية: <strong>${esc(invoice.parentInvoiceNumber)}</strong>` : ''}
      </div>` : invoice.hasShortageSplit ? `
      <div style="margin:10px 14px 0;background:${c.goldSoft};border:1px solid ${c.gold};border-radius:8px;padding:6px 10px;font-size:10.5px;font-weight:900;color:#92400E;">
        ✅ فاتورة الأصناف المتوفرة بالفرع — تم إنشاء فاتورة نواقص منفصلة للأصناف المتبقية
        ${invoice.shortageInvoiceNumber ? ` — فاتورة النواقص: <strong>${esc(invoice.shortageInvoiceNumber)}</strong>` : ''}
      </div>` : ''}

    <!-- بيانات العميل والطلبية -->
    <table style="width:100%;border-collapse:separate;border-spacing:10px 0;margin:8px 0 0;padding:0 8px;">
      <tr>
        <td style="width:52%;vertical-align:top;background:${c.zebra};border:1px solid ${c.line};border-radius:10px;padding:10px 12px;">
          <div style="font-size:9.5px;font-weight:900;color:${c.gold};letter-spacing:.6px;margin-bottom:4px;">بيانات العميل</div>
          <div style="font-size:12.5px;font-weight:900;color:${c.ink};">${esc(invoice.customerName)}</div>
          ${metaLine('كود العميل: ', esc(customerCode), { mono: true, tone: '#3730A3' })}
          ${metaLine('هاتف: ', esc(invoice.customerPhone || '---'), { mono: true })}
          ${metaLine('العنوان: ', esc(invoice.customerAddress || '---'))}
          ${invoice.customerTaxNumber ? metaLine('البطاقة الضريبية: ', esc(invoice.customerTaxNumber), { mono: true }) : ''}
        </td>
        <td style="width:48%;vertical-align:top;background:${c.infoTint};border:1px solid ${c.line};border-radius:10px;padding:10px 12px;">
          <div style="font-size:9.5px;font-weight:900;color:${c.gold};letter-spacing:.6px;margin-bottom:4px;">بيانات الطلبية</div>
          ${metaLine('الفرع المنفذ: ', esc(invoice.branchName))}
          ${metaLine('المندوب: ', esc(invoice.repName))}
          ${invoice.supervisorName ? metaLine('المشرف: ', esc(invoice.supervisorName)) : ''}
          ${metaLine('طريقة السداد: ', esc(invoice.paymentMethod), { tone: '#047857' })}
          ${metaLine('إجمالي الكراتين: ', `${qtyText(invoice.totalCartons)} كرتونة`)}
        </td>
      </tr>
    </table>

    <!-- جدول الأصناف -->
    <div style="padding:4px 14px 0;">
      <table style="width:100%;border-collapse:collapse;text-align:right;">
        <thead>
          <tr style="background:${c.navySoft};color:#FFFFFF;font-size:10.5px;">
            <th style="padding:7px 6px;border:1px solid ${c.navySoft};text-align:center;font-weight:900;">م</th>
            <th style="padding:7px 6px;border:1px solid ${c.navySoft};text-align:center;font-weight:900;">الكود</th>
            <th style="padding:7px 8px;border:1px solid ${c.navySoft};font-weight:900;">اسم الصنف والبيان</th>
            <th style="padding:7px 6px;border:1px solid ${c.navySoft};text-align:center;font-weight:900;">الوحدة</th>
            <th style="padding:7px 6px;border:1px solid ${c.navySoft};text-align:center;font-weight:900;">الكمية</th>
            <th style="padding:7px 6px;border:1px solid ${c.navySoft};text-align:left;font-weight:900;">سعر الوحدة</th>
            <th style="padding:7px 6px;border:1px solid ${c.navySoft};text-align:left;font-weight:900;">الصافي</th>
          </tr>
        </thead>
        <tbody>${itemsHtml || `<tr><td colspan="7" style="padding:14px;text-align:center;color:${c.muted};font-size:11px;font-weight:800;">لا توجد أصناف</td></tr>`}</tbody>
      </table>
    </div>

    <!-- شريط الإجماليات -->
    <div style="padding:10px 14px 0;">
      <table style="width:100%;border-collapse:collapse;background:${c.goldSoft};border:1px solid ${c.goldLine};border-radius:10px;overflow:hidden;">
        <tr>
          ${totalsCell(
            Number(invoice.discountAmount || 0) > 0 ? 'إجمالي البضاعة قبل الخصم' : 'إجمالي البضاعة',
            invoiceMoney(invoice.subtotal),
          )}
          ${Number(invoice.discountAmount || 0) > 0
            ? totalsCell(`الخصم (${qtyText(invoice.discountPercentage)}%)`, `- ${invoiceMoney(invoice.discountAmount)}`)
            : totalsCell('عدد الأصناف', `${items.length} صنف`)}
          ${totalsCell('الصافي المطلوب سداده', invoiceMoney(invoice.estimatedGrandTotal), true)}
        </tr>
      </table>
    </div>

    <!-- الموقف المالي للعميل -->
    <div style="padding:10px 14px 0;">
      <div style="border:1px solid ${c.line};border-radius:10px;background:${c.zebra};padding:10px 12px;">
        <div style="display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid ${c.line};padding-bottom:4px;margin-bottom:5px;">
          <span style="font-size:10.5px;font-weight:900;color:${c.navy};">📊 موقف حساب العميل المالي والائتماني</span>
          <span style="font-size:9px;padding:2px 7px;border-radius:5px;${isExceeded
            ? `background:${c.riskTint};color:${c.risk};font-weight:900;`
            : creditLimit > 0
              ? `background:${c.okTint};color:${c.ok};font-weight:800;`
              : `background:#F1F5F9;color:#475569;font-weight:800;`}">
            ${isExceeded ? '⚠️ تجاوز الائتمان' : creditLimit > 0 ? '✅ ائتمان سليم' : 'سداد نقدي'}
          </span>
        </div>
        <table style="width:100%;border-collapse:collapse;font-size:10.5px;table-layout:fixed;">
          <tr>
            <td style="width:27%;padding:3px 0;color:${c.muted};">المديونية السابقة للعميل</td>
            <td style="width:23%;padding:3px 8px;text-align:left;font-family:monospace;font-weight:800;color:${c.ink};direction:ltr;"><span style="unicode-bidi:isolate;display:inline-block;">${invoiceMoney(debtBefore)}</span></td>
            <td style="width:27%;padding:3px 0 3px 12px;color:${c.muted};">قيمة هذه الفاتورة</td>
            <td style="width:23%;padding:3px 8px;text-align:left;font-family:monospace;font-weight:800;color:${c.ink};direction:ltr;"><span style="unicode-bidi:isolate;display:inline-block;">${invoiceMoney(invoice.estimatedGrandTotal)}</span></td>
          </tr>
          <tr>
            <td style="width:27%;padding:3px 0;color:${c.muted};">المديونية بعد الفاتورة</td>
            <td style="width:23%;padding:3px 8px;text-align:left;font-family:monospace;font-weight:900;color:${isExceeded ? c.risk : '#B45309'};direction:ltr;"><span style="unicode-bidi:isolate;display:inline-block;">${invoiceMoney(debtAfter)}</span></td>
            <td style="width:27%;padding:3px 0 3px 12px;color:${c.muted};">الحد الائتماني المعتمد</td>
            <td style="width:23%;padding:3px 8px;text-align:left;font-family:monospace;font-weight:800;color:#1E40AF;direction:ltr;"><span style="unicode-bidi:isolate;display:inline-block;">${creditLimit > 0 ? invoiceMoney(creditLimit) : 'لا يوجد حد (نقدي)'}</span></td>
          </tr>
        </table>
        ${isExceeded ? `
          <div style="margin-top:5px;padding:4px 8px;background:${c.riskTint};border:1px solid #FECACA;border-radius:5px;color:${c.risk};font-size:9.5px;font-weight:900;">
            ⚠️ تجاوز الحد الائتماني — دفعة نقدية مطلوبة: <span style="font-family:monospace;">${invoiceMoney(requiredDown)}</span>
          </div>` : ''}
      </div>
    </div>

    ${String(invoice.repComment || '').trim() ? `
      <div style="margin:8px 14px 0;font-size:10px;color:#92400E;background:${c.goldSoft};border:1px solid ${c.goldLine};padding:5px 9px;border-radius:7px;">
        <strong>تعليق المندوب:</strong> ${esc(String(invoice.repComment).trim())}
      </div>` : ''}

    ${invoice.notes ? `
      <div style="margin:6px 14px 0;font-size:10px;color:${c.inkSoft};background:#F1F5F9;padding:5px 9px;border-radius:7px;">
        <strong>ملاحظات:</strong> ${esc(invoice.notes)}
      </div>` : ''}

    <!-- التوقيعات -->
    <div style="margin:14px 14px 0;padding-top:9px;border-top:1px dashed #94A3B8;">
      <table style="width:100%;border-collapse:collapse;text-align:center;font-size:10px;">
        <tr>
          <td style="width:33.33%;padding:0 6px;">
            <div style="font-weight:800;color:#475569;margin-bottom:22px;">توقيع واستلام العميل / المفوض</div>
            <div style="border-top:1px dotted #94A3B8;padding-top:3px;color:${c.muted};">(الاسم / التوقيع / الختم)</div>
          </td>
          <td style="width:33.33%;padding:0 6px;">
            <div style="font-weight:800;color:#475569;margin-bottom:22px;">مندوب التسليم</div>
            <div style="border-top:1px dotted #94A3B8;padding-top:3px;color:${c.ink};font-weight:900;">${esc(invoice.repName)}</div>
          </td>
          <td style="width:33.33%;padding:0 6px;">
            <div style="font-weight:800;color:#475569;margin-bottom:22px;">اعتماد الفرع / أمين المخزن</div>
            <div style="border-top:1px dotted #94A3B8;padding-top:3px;color:${c.muted};">(مستودع الصرف والتسليم)</div>
          </td>
        </tr>
      </table>
    </div>

    <!-- الفوتر -->
    <div style="margin-top:12px;background:${c.navy};padding:9px 16px;text-align:center;color:#FFFFFF;">
      <div style="font-size:11px;font-weight:900;">✨ شكرًا لثقتكم بشركة دريم للتجارة والتوزيع — مجموعة الطنطاوي ❤️</div>
      <div style="font-size:8.5px;color:#CBD5E1;margin-top:3px;">
        ${company.taxNumber ? `البطاقة الضريبية: <span dir="ltr" style="unicode-bidi:isolate;">${esc(company.taxNumber)}</span>` : ''}
        ${company.commercialRegister ? ` • السجل التجاري: <span dir="ltr" style="unicode-bidi:isolate;">${esc(company.commercialRegister)}</span>` : ''}
        ${company.customerService ? ` • خدمة العملاء: <span dir="ltr" style="unicode-bidi:isolate;">${esc(company.customerService)}</span>` : ''}
      </div>
      ${company.headquarters ? `<div style="font-size:8.5px;color:#94A3B8;margin-top:2px;">${esc(company.headquarters)}</div>` : ''}
    </div>
  </div>`;
}
