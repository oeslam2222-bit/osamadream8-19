import { describe, expect, it } from 'vitest';
import {
  D365_ITEM_KEYS,
  D365_PAYLOAD_KEYS,
  buildD365PushPayload,
  comparePrices,
  orderedQuantityFor,
  parseD365FlowResponse,
  resolveShippingDate,
  verifyD365FlowResponse,
  type SentLineForVerification,
} from '../../supabase/functions/_shared/d365Payload';

/**
 * المرحلة 2 — الحمولة الثابتة والتحقق من رد الـflow.
 * الباركود سري: ممنوع يظهر في أي رسالة أو استجابة.
 */

const send = () =>
  buildD365PushPayload({
    customerCode: 'CUST-001',
    invoiceNumber: 'INV-1001',
    requestedShippingDate: '2026-12-04',
    lines: [
      { itemNumber: '1000067', barcode: '6774432370270', quantity: 2 },
      { itemNumber: '1000079', barcode: '0', quantity: 1 },
    ],
  });

describe('buildD365PushPayload — شكل ثابت بلا حقول زيادة', () => {
  it('المفاتيح المسموحة فقط (customer_code, invoice_number, requested_shipping_date, items)', () => {
    const result = send();
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(Object.keys(result.payload).sort()).toEqual([...D365_PAYLOAD_KEYS].sort());
    expect(D365_PAYLOAD_KEYS).toEqual([
      'customer_code',
      'invoice_number',
      'requested_shipping_date',
      'items',
    ]);
    for (const item of result.payload.items) {
      expect(Object.keys(item).sort()).toEqual([...D365_ITEM_KEYS].sort());
    }
    expect(result.payload.items).toEqual([
      { item_number: '1000067', barcode: '6774432370270', ordered_sales_quantity: 2 },
      { item_number: '1000079', barcode: '0', ordered_sales_quantity: 1 },
    ]);
  });

  it('لا أسعار ولا وحدات ولا unified_code في الحمولة', () => {
    const result = send();
    if (!result.ok) throw new Error('payload should be valid');
    const text = JSON.stringify(result.payload);
    for (const forbidden of ['unit_price', 'sales_price', 'line_total', 'unified_code', 'sales_unit']) {
      expect(text).not.toContain(forbidden);
    }
  });

  it('كود عميل أو رقم طلبية أو كمية غير صحيحة → رفض', () => {
    expect(
      buildD365PushPayload({
        customerCode: '',
        invoiceNumber: 'INV-1',
        requestedShippingDate: '2026-12-04',
        lines: [{ itemNumber: '1', barcode: '1234', quantity: 1 }],
      }).ok,
    ).toBe(false);

    const badQty = buildD365PushPayload({
      customerCode: 'C',
      invoiceNumber: 'INV-1',
      requestedShippingDate: '2026-12-04',
      lines: [{ itemNumber: '1', barcode: '1234', quantity: 1.5 }],
    });
    expect(badQty.ok).toBe(false);
    if (!badQty.ok) expect(badQty.problems.join(' ')).toContain('الكمية');
  });
});

describe('orderedQuantityFor / resolveShippingDate', () => {
  it('كرتونة = عدد الكرتونات، وطقم/قطعة = العدد بلا ضرب في الشدة', () => {
    expect(orderedQuantityFor({ saleUnit: 'كرتونة', cartonCount: 3, pieceCount: 12 })).toBe(3);
    expect(orderedQuantityFor({ saleUnit: 'قطعة', cartonCount: 1, pieceCount: 12 })).toBe(12);
    expect(orderedQuantityFor({ saleUnit: 'طقم', totalUnits: 4, pieceCount: 9 })).toBe(4);
  });

  it('تاريخ الشحن صيغة YYYY-MM-DD', () => {
    expect(resolveShippingDate('2026-12-04')).toBe('2026-12-04');
    expect(resolveShippingDate('2026-12-04T10:15:00.000Z')).toBe('2026-12-04');
    expect(resolveShippingDate('04/12/2026')).toBe('2026-12-04');
    expect(resolveShippingDate('', new Date('2026-11-30T00:00:00Z'))).toBe('2026-11-30');
  });
});

describe('parseD365FlowResponse', () => {
  it('يقرأ { status, sales_order, lines[], order_total, errors[] }', () => {
    const parsed = parseD365FlowResponse({
      status: 'success',
      sales_order: 'SO000123',
      order_total: 250.5,
      lines: [{ item_number: '1000067', ordered_sales_quantity: 2, description: 'طقم توزيع استيل' }],
      errors: [],
    });
    expect(parsed.status).toBe('success');
    expect(parsed.salesOrder).toBe('SO000123');
    expect(parsed.orderTotal).toBe(250.5);
    expect(parsed.lines[0]).toEqual({
      itemNumber: '1000067',
      quantity: 2,
      unit: '',
      unitPrice: undefined,
      lineAmount: undefined,
      description: 'طقم توزيع استيل',
    });
  });

  it('يقرأ أسعار ووحدات السطور: unit / unit_price / line_amount', () => {
    const parsed = parseD365FlowResponse({
      status: 'success',
      sales_order: 'SO1',
      order_total: 1300,
      lines: [
        {
          description: 'طقم توزيع استيل',
          quantity: 1,
          unit: 'طقم',
          unit_price: 1300,
          line_amount: 1300,
        },
      ],
    });
    expect(parsed.lines[0]).toMatchObject({
      unit: 'طقم',
      unitPrice: 1300,
      lineAmount: 1300,
    });
  });

  it('status = partial يُعامَل كغير ناجح', () => {
    const parsed = parseD365FlowResponse({ status: 'partial', sales_order: 'SO1', order_total: 5 });
    expect(parsed.status).toBe('partial');
  });

  it('يقرأ صيغ Dynamics OData وغلاف Power Automate outputs.body', () => {
    const parsed = parseD365FlowResponse({
      outputs: {
        body: {
          SalesOrderNumber: 'SO-OData-55',
          TotalAmount: 2600,
          lines: {
            value: [
              {
                ItemNumber: '1000067',
                OrderedSalesQuantity: 2,
                SalesUnitSymbol: 'طقم',
                SalesPrice: 1300,
                LineAmount: 2600,
                LineDescription: 'طقم توزيع استيل',
              },
            ],
          },
        },
      },
    });
    expect(parsed.status).toBe('success');
    expect(parsed.salesOrder).toBe('SO-OData-55');
    expect(parsed.orderTotal).toBe(2600);
    expect(parsed.lines[0]).toMatchObject({
      itemNumber: '1000067',
      quantity: 2,
      unit: 'طقم',
      unitPrice: 1300,
      lineAmount: 2600,
      description: 'طقم توزيع استيل',
    });
  });

  it('يستخرج أخطاء Power Automate / Logic Apps ويرجّع status=failed بدلاً من unknown', () => {
    const parsed = parseD365FlowResponse({
      error: {
        code: 'BadRequest',
        message: 'Customer CUST-999 not found in legal entity',
      },
    });
    expect(parsed.status).toBe('failed');
    expect(parsed.errors).toEqual(['Customer CUST-999 not found in legal entity']);

    // جسم فارغ (مثل HTTP 202 بلا رد) يفضل unknown ليُحوَّل إلى needs_review
    expect(parseD365FlowResponse({}).status).toBe('unknown');
  });
});

describe('verifyD365FlowResponse', () => {
  const sentLines: SentLineForVerification[] = [
    { itemNumber: '1000067', barcode: '6774432370270', quantity: 2, productName: 'طقم توزيع استيل' },
    { itemNumber: '1000079', barcode: '0', quantity: 1, productName: 'صنف باركود صفر مسموح' },
  ];

  const okResponse = () =>
    parseD365FlowResponse({
      status: 'success',
      sales_order: 'SO000123',
      order_total: 250.5,
      lines: [
        { item_number: '1000067', ordered_sales_quantity: 2, description: 'طقم توزيع استيل' },
        { item_number: '1000079', ordered_sales_quantity: 1, description: 'صنف باركود صفر مسموح' },
      ],
      errors: [],
    });

  it('✅ رد سليم ومطابق', () => {
    const result = verifyD365FlowResponse(sentLines, okResponse());
    expect(result.ok).toBe(true);
    expect(result.zeroMismatch).toHaveLength(0);
    expect(result.descriptionMismatches).toHaveLength(0);
  });

  it('تحذير وصف مختلف لسطر بباركود عادي (بلا فشل)', () => {
    const response = parseD365FlowResponse({
      status: 'success',
      sales_order: 'SO1',
      order_total: 100,
      lines: [
        { item_number: '1000067', ordered_sales_quantity: 2, description: 'منتج آخر تماماً' },
        { item_number: '1000079', ordered_sales_quantity: 1, description: 'صنف باركود صفر مسموح' },
      ],
    });
    const result = verifyD365FlowResponse(sentLines, response);
    expect(result.ok).toBe(true);
    expect(result.descriptionMismatches).toEqual(['طقم توزيع استيل']);
  });

  it('⛔ باركود "0" رجع منتجاً مختلفاً → فاتورة failed', () => {
    const response = parseD365FlowResponse({
      status: 'success',
      sales_order: 'SO000123',
      order_total: 250.5,
      lines: [
        { item_number: '1000067', ordered_sales_quantity: 2, description: 'طقم توزيع استيل' },
        { item_number: '1000079', ordered_sales_quantity: 1, description: 'حلة ضغط 5 لتر' },
      ],
    });
    const result = verifyD365FlowResponse(sentLines, response);
    expect(result.ok).toBe(false);
    expect(result.zeroMismatch).toEqual(['صنف باركود صفر مسموح']);
    // الرسالة باسم الصنف فقط — بلا باركود
    expect(result.problems.join(' ')).not.toContain('6774432370270');
  });

  it('⛔ رد فاشل أو ناقص sales_order/order_total', () => {
    expect(
      verifyD365FlowResponse(
        sentLines,
        parseD365FlowResponse({ status: 'failed', errors: ['Item not found'] }),
      ).ok,
    ).toBe(false);

    const missingHeader = parseD365FlowResponse({
      status: 'success',
      order_total: 10,
      lines: [{ description: 'طقم توزيع استيل' }],
    });
    expect(verifyD365FlowResponse(sentLines, missingHeader).ok).toBe(false);
  });

  it('⛔ كمية أو عدد سطور مختلف عن المرسل', () => {
    const wrongQty = parseD365FlowResponse({
      status: 'success',
      sales_order: 'SO1',
      order_total: 10,
      lines: [
        { item_number: '1000067', ordered_sales_quantity: 5, description: 'طقم توزيع استيل' },
        { item_number: '1000079', ordered_sales_quantity: 1, description: 'صنف باركود صفر مسموح' },
      ],
    });
    expect(verifyD365FlowResponse(sentLines, wrongQty).ok).toBe(false);

    const oneLine = parseD365FlowResponse({
      status: 'success',
      sales_order: 'SO1',
      order_total: 10,
      lines: [{ item_number: '1000067', ordered_sales_quantity: 2, description: 'طقم توزيع استيل' }],
    });
    expect(verifyD365FlowResponse(sentLines, oneLine).ok).toBe(false);
  });
});

describe('comparePrices — فرق السعر عن التقديري', () => {
  it('يحسب الفرق لكل سطر وللإجمالي (موجب = Dynamics أغلى)', () => {
    const response = parseD365FlowResponse({
      status: 'success',
      sales_order: 'SO1',
      order_total: 1200,
      lines: [
        { item_number: '1000067', description: 'طقم أ', line_amount: 900 },
        { item_number: '1000079', description: 'صنف ب', line_amount: 300 },
      ],
    });
    const result = comparePrices(
      [
        { itemNumber: '1000067', estimatedTotal: 1000 },
        { itemNumber: '1000079', estimatedTotal: 250 },
      ],
      response,
    );
    expect(result.estimated_total).toBe(1250);
    expect(result.actual_total).toBe(1200);
    expect(result.difference).toBe(-50);
    expect(result.lines[0]).toMatchObject({ estimated_total: 1000, actual_total: 900, difference: -100 });
    expect(result.lines[1]).toMatchObject({ difference: 50 });
  });
});
