import { describe, it, expect } from 'vitest';
import {
  buildPreliminaryOrderCopy,
  buildFinalOrderCopy,
  comparePreliminaryVsFinal,
  officialInvoiceNotice,
  lineTotalOf,
  PRELIMINARY_COPY_TITLE,
  PRELIMINARY_COPY_SUBTITLE,
  PRELIMINARY_COPY_BADGE,
  PRELIMINARY_DISCLAIMER,
  FINAL_COPY_TITLE,
  OFFICIAL_INVOICE_TITLE,
} from '../services/preliminaryOrderCopy';

/* ══════════════════════════════════════════════════════════════════════
 * القرار التصميمي: نسخة مبدئية → مراجعة Dynamics → فاتورة رسمية
 * ══════════════════════════════════════════════════════════════════════ */

describe('المرحلة 1 — نسخة مبدئية للعميل (ليست فاتورة ضريبية ولا سعرًا نهائيًا)', () => {
  it('العنوان/الشارة/الإفصاح الصحيحة + isInvoice=false + awaitingAdminApproval', () => {
    const c = buildPreliminaryOrderCopy({ customerName: 'عميل', orderNumber: 'MD-000125', items: [] });
    expect(c.title).toBe(PRELIMINARY_COPY_TITLE);
    expect(c.title).toBe('تأكيد طلب بيع مبدئي');
    expect(c.subtitle).toBe(PRELIMINARY_COPY_SUBTITLE);
    expect(c.subtitle).toBe('نسخة مبدئية للعميل');
    expect(c.badge).toBe(PRELIMINARY_COPY_BADGE);
    expect(c.badge).toBe('في انتظار اعتماد الإدارة');
    expect(c.disclaimer).toBe(PRELIMINARY_DISCLAIMER);
    expect(c.disclaimer).toContain('ليست فاتورة ضريبية');
    expect(c.disclaimer).toContain('ليست فاتورة');
    expect(c.disclaimer).toContain('Dynamics 365');
    expect(c.isInvoice).toBe(false);
    expect(c.awaitingAdminApproval).toBe(true);
    expect(c.priceSource).toBe('reference');
    expect(c.stage).toBe('preliminary');
  });

  it('الحالة المرجعية: توابل 7003 / 1000067 / طقم / كمية 2 / سعر 1300 → إجمالي سطر 2600', () => {
    const c = buildPreliminaryOrderCopy({
      customerName: 'عميل', orderNumber: 'MD-000125',
      items: [{ productCode: '1000067', productName: 'توابل 7003 سلندر', saleUnit: 'طقم', totalUnits: 2, unitPrice: 1300, appliedPrice: 1300, totalPrice: 2600 }],
    });
    expect(c.lines[0].itemNumber).toBe('1000067');
    expect(c.lines[0].unit).toBe('طقم');
    expect(c.lines[0].quantity).toBe(2);
    expect(c.lines[0].unitPrice).toBe(1300);
    expect(c.lines[0].lineTotal).toBe(2600);
    expect(c.lines[0].preliminaryUnitPrice).toBe(1300);
    expect(c.total).toBe(2600);
    expect(c.currencyCode).toBe('EGP');
  });

  it('إجمالي متعدد السطور يُجمع؛ والإجمالي المُمرَّر يتفوق', () => {
    const items = [
      { productCode: '1000067', productName: 'توابل 7003', saleUnit: 'طقم', totalUnits: 2, unitPrice: 1300, totalPrice: 2600 },
      { productCode: 'X', productName: 'منتج آخر', saleUnit: 'كرتونة', cartonCount: 3, unitPrice: 500, pricePerCarton: 500, totalPrice: 1500 },
    ];
    expect(buildPreliminaryOrderCopy({ customerName: 'ع', orderNumber: 'n', items }).total).toBe(4100);
    expect(buildPreliminaryOrderCopy({ customerName: 'ع', orderNumber: 'n', items, total: 9999 }).total).toBe(9999);
  });

  it('الباركود لا يُطبع افتراضيًا؛ فقط إذا طلب القالب طباعته', () => {
    const items = [{ productCode: '1000067', productName: 'توابل', saleUnit: 'طقم', totalUnits: 1, unitPrice: 1300, totalPrice: 1300, barcode: '6774432370270' }];
    expect(buildPreliminaryOrderCopy({ customerName: 'ع', orderNumber: 'n', items }).lines[0].barcode).toBeUndefined();
    expect(buildPreliminaryOrderCopy({ customerName: 'ع', orderNumber: 'n', items, showBarcode: true }).lines[0].barcode).toBe('6774432370270');
  });

  it('مثال توضيحي للمستخدم مش مستند صادر', () => {
    const c = buildPreliminaryOrderCopy({ customerName: 'عميل', orderNumber: 'MD-000125', items: [], isIllustrativeExample: true });
    expect(c.isIllustrativeExample).toBe(true);
    expect(c.isInvoice).toBe(false);
  });

  it('lineTotalOf: netTotal/totalPrice مباشرة أو (totalBeforeTax - discount + tax)', () => {
    expect(lineTotalOf({ netTotal: 5 })).toBe(5);
    expect(lineTotalOf({ totalPrice: 7 })).toBe(7);
    expect(lineTotalOf({ totalBeforeTax: 100, discountAmount: 10, taxAmount: 14 })).toBe(104);
    expect(lineTotalOf({})).toBe(0);
  });
});

describe('المرحلة 2 — مراجعة الأسعار بعد الرفع (Dynamics مصدر نهائي)', () => {
  const preliminary = buildPreliminaryOrderCopy({
    customerName: 'عميل', orderNumber: 'MD-000125',
    items: [{ productCode: '1000067', productName: 'توابل 7003', saleUnit: 'طقم', totalUnits: 2, unitPrice: 1300, totalPrice: 2600 }],
  });

  it('تقرأ SalesPrice/SalesUnitSymbol/LineAmount المُعادة من Dynamics + رقم الأمر + priceSource=dynamics', () => {
    const final = buildFinalOrderCopy({
      preliminary, customerName: 'عميل', orderNumber: 'MD-000125', salesOrderNumber: 'SO022861',
      lines: [{ itemNumber: '1000067', salesUnit: 'طقم', quantity: 2, salesPrice: 1300, lineAmount: 2600, lineDescription: 'توابل 7003', currencyCode: 'EGP', inventoryLotId: 'LOT-1' }],
      totalAmount: 2600,
    });
    expect(final.priceSource).toBe('dynamics');
    expect(final.salesOrderNumber).toBe('SO022861');
    expect(final.lines[0].unit).toBe('طقم');
    expect(final.lines[0].unitPrice).toBe(1300);
    expect(final.lines[0].lineTotal).toBe(2600);
    expect(final.lines[0].inventoryLotId).toBe('LOT-1');
    expect(final.isInvoice).toBe(false); // نسخة نهائية معتمدة ≠ فاتورة رسمية
    expect(final.awaitingAdminApproval).toBe(false);
    expect(final.title).toBe(FINAL_COPY_TITLE);
    expect(final.totalDifference).toBe(0);
    expect(final.hasPriceChanges).toBe(false);
  });

  it('اختلاف بسبب الوحدة/السعر: الإجمالي النهائي من Dynamics + فرق موضح', () => {
    const final = buildFinalOrderCopy({
      preliminary, customerName: 'عميل', orderNumber: 'MD-000125', salesOrderNumber: 'SO1',
      // نفس الكمية لكن وحدة تحولت لكرتونة وسعر مختلف
      lines: [{ itemNumber: '1000067', salesUnit: 'كرتونة', quantity: 2, salesPrice: 5200, lineAmount: 10400 }],
      totalAmount: 10400,
    });
    expect(final.total).toBe(10400);
    expect(final.totalDifference).toBe(7800);
    expect(final.hasPriceChanges).toBe(true);
    const cmp = comparePreliminaryVsFinal(preliminary, final);
    expect(cmp.hasChanges).toBe(true);
    expect(cmp.diffs.some((d) => d.kind === 'unit_changed')).toBe(true);
    expect(cmp.diffs.some((d) => d.kind === 'price_changed')).toBe(true);
    expect(cmp.reasonHints.join(' ')).toContain('الوحدة');
  });
});

describe('المقارنة المبدئي ↔ النهائي', () => {
  it('لا تغييرات → hasChanges=false', () => {
    const pre = buildPreliminaryOrderCopy({ customerName: 'ع', orderNumber: 'n', items: [{ productCode: '1000067', productName: 'x', saleUnit: 'طقم', totalUnits: 2, unitPrice: 1300, totalPrice: 2600 }] });
    const fin = buildFinalOrderCopy({ preliminary: pre, customerName: 'ع', orderNumber: 'n', salesOrderNumber: 'SO1', lines: [{ itemNumber: '1000067', salesUnit: 'طقم', quantity: 2, salesPrice: 1300, lineAmount: 2600 }], totalAmount: 2600 });
    expect(comparePreliminaryVsFinal(pre, fin).hasChanges).toBe(false);
  });

  it('تغيير الكمية فقط', () => {
    const pre = buildPreliminaryOrderCopy({ customerName: 'ع', orderNumber: 'n', items: [{ productCode: 'A', productName: 'x', saleUnit: 'قطعة', totalUnits: 1, unitPrice: 100, totalPrice: 100 }] });
    const fin = buildFinalOrderCopy({ preliminary: pre, customerName: 'ع', orderNumber: 'n', salesOrderNumber: 'SO1', lines: [{ itemNumber: 'A', salesUnit: 'قطعة', quantity: 3, salesPrice: 100, lineAmount: 300 }], totalAmount: 300 });
    const cmp = comparePreliminaryVsFinal(pre, fin);
    expect(cmp.diffs.some((d) => d.kind === 'quantity_changed')).toBe(true);
    expect(cmp.totalDifference).toBe(200);
  });

  it('صنف أُضيف / أُزيل في Dynamics', () => {
    const pre = buildPreliminaryOrderCopy({ customerName: 'ع', orderNumber: 'n', items: [{ productCode: 'A', productName: 'x', saleUnit: 'قطعة', totalUnits: 1, unitPrice: 100, totalPrice: 100 }] });
    const fin = buildFinalOrderCopy({ preliminary: pre, customerName: 'ع', orderNumber: 'n', salesOrderNumber: 'SO1', lines: [{ itemNumber: 'B', salesUnit: 'قطعة', quantity: 1, salesPrice: 100, lineAmount: 100 }], totalAmount: 100 });
    const cmp = comparePreliminaryVsFinal(pre, fin);
    expect(cmp.diffs.some((d) => d.kind === 'added')).toBe(true);
    expect(cmp.diffs.some((d) => d.kind === 'removed')).toBe(true);
  });

  it('بدون مبدئي → لا تغييرات مُبلَّغة', () => {
    const fin = buildFinalOrderCopy({ customerName: 'ع', orderNumber: 'n', salesOrderNumber: 'SO1', lines: [], totalAmount: 0 });
    expect(comparePreliminaryVsFinal(null, fin).hasChanges).toBe(false);
  });
});

describe('المرحلة 3 — الفاتورة الرسمية منفصلة', () => {
  it('الفاتورة الرسمية فقط بعد رقم فاتورة من Dynamics؛ وإلا نسخة مبدئية', () => {
    expect(officialInvoiceNotice('INV-9', 'http://x').title).toBe(OFFICIAL_INVOICE_TITLE);
    expect(officialInvoiceNotice('INV-9', 'http://x').hasOfficialInvoice).toBe(true);
    expect(officialInvoiceNotice(null, null).title).toBe(PRELIMINARY_COPY_TITLE);
    expect(officialInvoiceNotice('', null).hasOfficialInvoice).toBe(false);
  });
});
