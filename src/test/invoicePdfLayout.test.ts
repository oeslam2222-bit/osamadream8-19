import { describe, it, expect } from 'vitest';
import { buildInvoiceHtml, invoiceItemRow, INVOICE_PALETTE } from '../services/invoicePdfLayout';
import { buildInvoiceExcelWorkbook } from '../services/excelService';
import type { Invoice } from '../types';

const item = (over: Record<string, any> = {}) => ({
  productId: 'p1',
  productCode: '1000067',
  productName: 'توابل 7003',
  cartonCount: 2,
  pieceCount: 0,
  cartonQuantity: 6,
  saleUnit: 'كرتونة',
  appliedPrice: 600,
  pricePerPiece: 100,
  pricePerCarton: 600,
  totalUnits: 12,
  netTotal: 1200,
  totalBeforeTax: 1200,
  totalPrice: 1200,
  ...over,
});

const invoice = (over: Partial<Invoice> = {}): Invoice => ({
  id: 'inv-1',
  invoiceNumber: 'MD-000125',
  customerName: 'عميل تجريبي',
  customerPhone: '01000000000',
  customerAddress: 'طنطا',
  date: '2026-12-05',
  time: '10:30',
  repName: 'مندوب',
  branchName: 'فرع طنطا',
  paymentMethod: 'كاش',
  status: 'معتمدة',
  items: [item() as any],
  totalCartons: 2,
  subtotal: 1200,
  discountAmount: 0,
  discountPercentage: 0,
  estimatedGrandTotal: 1200,
  notes: '',
  ...over,
} as unknown as Invoice);

const fin = {
  debtBefore: 0,
  debtAfter: 1200,
  creditLimit: 5000,
  isExceeded: false,
  requiredDown: 0,
};

describe('تخطيط فاتورة PDF — الوحدة والكمية والسعر', () => {
  it('طقم: الكمية بعدد الأطقم والسعر سعر الطقم (من غير ضرب في الشدة)', () => {
    const row = invoiceItemRow(item({ saleUnit: 'طقم', cartonCount: 2, pieceCount: 0, cartonQuantity: 6, appliedPrice: 1300 }));
    expect(row.saleUnit).toBe('طقم');
    expect(row.quantityText).toBe('2 طقم');
    expect(row.unitPrice).toBe(1300);
  });

  it('قطعة: الكمية = إجمالي القطع والسعر سعر القطعة', () => {
    const row = invoiceItemRow(item({ saleUnit: 'قطعة', cartonCount: 0, pieceCount: 6, cartonQuantity: 6, appliedPrice: 600, pricePerPiece: 100, totalUnits: 6 }));
    expect(row.quantityText).toBe('6 قطعة');
    expect(row.unitPrice).toBe(100);
  });

  it('كرتونة: الكمية عدد الكراتين + القطع الفردية', () => {
    const row = invoiceItemRow(item({ saleUnit: 'كرتونة', cartonCount: 2, pieceCount: 3, cartonQuantity: 6, appliedPrice: 600, pricePerCarton: 600 }));
    expect(row.quantityText).toBe('2 كرتونة + 3 قطعة');
    expect(row.unitPrice).toBe(600);
  });
});

describe('تخطيط فاتورة PDF — الشكل والألوان', () => {
  it('يحتوي الهوية اللونية الموحّدة مع الإكسل (كحلي + ذهبي)', () => {
    const html = buildInvoiceHtml(invoice() as any, { nameArabic: 'شركة دريم للتجارة والتوزيع' }, fin, {
      customerCode: 'C-100',
      invoiceAllowed: true,
    });
    expect(html).toContain(INVOICE_PALETTE.navy);
    expect(html).toContain(INVOICE_PALETTE.gold);
    // الخطوط: Cairo مفروض على الحاوية الخارجية في pdfService، والقيم هنا نص عربي سليم
    expect(html).toContain('شركة دريم للتجارة والتوزيع');
    expect(html).toContain('الصافي المطلوب سداده');
    expect(html).toContain('توقيع واستلام العميل');
    expect(html).toContain('1,200.00');
  });

  it('الفاتورة غير المعتمدة تظهر كأمر بيع مبدئي مش فاتورة', () => {
    const html = buildInvoiceHtml(invoice({ invoiceNumber: 'MD-9' }) as any, {}, fin, {
      invoiceAllowed: false,
    });
    expect(html).toContain('أمر بيع مبدئي');
  });

  it('نهروب الحقول المدخلة (منع HTML injection في اسم العميل)', () => {
    const html = buildInvoiceHtml(invoice({ customerName: '<b>خطر</b>' }) as any, {}, fin);
    expect(html).not.toContain('<b>خطر</b>');
    expect(html).toContain('&lt;b&gt;خطر&lt;/b&gt;');
  });
});

describe('شيت الإكسل — التنسيق الفعلي', () => {
  it('اتجاه الورقة RTL مكتوب على مستوى المصنّف', () => {
    const wb = buildInvoiceExcelWorkbook(invoice());
    expect(wb.Workbook?.Views?.[0]?.RTL).toBe(true);
  });

  it('خلايا الهيدر والأصناف عليها ستايل (تعبئة/لون/حدود) مش نص فقط', () => {
    const wb = buildInvoiceExcelWorkbook(invoice());
    const ws = wb.Sheets[wb.SheetNames[0]] as any;
    const filled = Object.keys(ws).filter((k) => k[0] !== '!' && ws[k]?.s?.fill);
    expect(filled.length).toBeGreaterThan(5);
    const headerCell = Object.keys(ws).find((k) => k[0] !== '!' && ws[k]?.v === 'اسم المنتج');
    expect(headerCell).toBeTruthy();
    expect(ws[headerCell!].s.fill.fgColor.rgb).toBeTruthy();
    expect(ws[headerCell!].s.font.bold).toBe(true);
  });

  it('عمود سعر الوحدة يعرض سعر الطقم مش مضروب في الشدة', () => {
    const wb = buildInvoiceExcelWorkbook(invoice({
      items: [item({ saleUnit: 'طقم', cartonCount: 1, pieceCount: 0, cartonQuantity: 6, appliedPrice: 1300, netTotal: 1300 })] as any,
    }));
    const ws = wb.Sheets[wb.SheetNames[0]] as any;
    const values = Object.keys(ws).filter((k) => k[0] !== '!').map((k) => ws[k]?.v);
    expect(values).toContain(1300);
    expect(values).not.toContain(7800);
  });
});

describe('شيت الإكسل — الملف المكتوب فعليًا', () => {
  it('بعد الكتابة والقراءة يرجع اتجاه RTL محفوظ (rightToLeft="1" في XML)', async () => {
    const XLSX = await import('xlsx-js-style');
    const wb = buildInvoiceExcelWorkbook(invoice());
    const buf = (XLSX as any).write(wb, { bookType: 'xlsx', type: 'array', cellStyles: true });
    const readBack = (XLSX as any).read(buf, { type: 'array', cellStyles: true });
    expect(readBack.Workbook?.Views?.[0]?.RTL).toBe(true);
  });
});
