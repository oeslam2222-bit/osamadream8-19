import { describe, it, expect } from 'vitest';
import { buildSimpleInvoiceRows } from '../services/excelService';
import type { Invoice } from '../types';

const inv = (over: Partial<Invoice> = {}): Invoice => ({
  id: '1', invoiceNumber: 'MD-000125', customerName: 'عميل', date: '2026-11-29', time: '', repName: '', branchName: '',
  items: [{
    productId: 'p', productCode: '1000067', productName: 'توابل 7003', cartonCount: 1, pieceCount: 1, cartonQuantity: 4,
    totalUnits: 5, pricePerPiece: 1300, pricePerCarton: 5200, appliedPrice: 5200, totalBeforeTax: 6500, discountAmount: 0,
    taxAmount: 0, netTotal: 6500, totalPrice: 6500, fulfilledFrom: 'branch', saleUnit: 'طقم', barcode: '6774432370270',
  } as any],
  totalCartons: 1, totalPieces: 1, estimatedGrandTotal: 6500, paymentMethod: 'كاش', status: 'معتمدة', ...over,
} as unknown as Invoice);

describe('فاتورة Invoice Excel مبسطة', () => {
  it('الأعمدة: كود/كود موحد/اسم/وحدة/عدد/سعر قطعة/سعر شدة/إجمالي سطر + إجمالي المبلغ', () => {
    const rows = buildSimpleInvoiceRows(inv());
    const header = rows.find((r) => r[0] === 'كود الصنف')!;
    expect(header).toEqual([
      'كود الصنف',
      'الكود الموحد',
      'اسم الصنف',
      'الوحدة',
      'العدد',
      'سعر القطعة',
      'سعر الشدة (الكرتونة)',
      'إجمالي السطر',
    ]);
    const data = rows.find((r) => r[0] === '1000067')!;
    expect(data[1]).toBe('');         // الكود الموحد (غير موجود في الصنف)
    expect(data[2]).toBe('توابل 7003');
    expect(data[3]).toBe('طقم');       // الوحدة
    expect(data[4]).toBe(5);           // العدد
    expect(data[5]).toBe(1300);        // مبلغ القطعة
    expect(data[6]).toBe(5200);        // مبلغ الشدة (الكرتونة)
    expect(data[7]).toBe(6500);        // إجمالي السطر
    const total = rows[rows.length - 1];
    expect(total[0]).toBe('إجمالي المبلغ');
    expect(total[7]).toBe(6500);
  });

  it('مفيش باركود في أي خلية', () => {
    const flat = buildSimpleInvoiceRows(inv()).flat().map((c) => String(c)).join('|');
    expect(flat).not.toContain('6774432370270');
    expect(flat.toLowerCase()).not.toContain('barcode');
    expect(flat).not.toContain('باركود');
  });

  it('الإجمالي المعتمد من Dynamics يُفضَّل لو موجود', () => {
    const rows = buildSimpleInvoiceRows(inv({ estimatedGrandTotal: 1, dynamicsGrandTotal: 6500 } as any));
    expect(rows[rows.length - 1][7]).toBe(6500);
  });

  it('بسيطة: مفيش صفوف تنسيق/صور؛ والحقول الأساسية موجودة', () => {
    const rows = buildSimpleInvoiceRows(inv());
    expect(rows.some((r) => r[0] === 'العميل' && r[1] === 'عميل')).toBe(true);
    expect(rows.some((r) => r[0] === 'رقم الفاتورة' && r[1] === 'MD-000125')).toBe(true);
    expect(rows.some((r) => r[0] === 'فاتورة مبيعات مبسطة')).toBe(true);
  });
});
