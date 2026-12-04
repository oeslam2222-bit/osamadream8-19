import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Invoice, InvoiceItem } from '../types';

// محركات Excel/PDF بتتبنى ديناميكياً جوه الدالة — نعزلها عشان الاختبار يبقى
// يركز على البوابات والـpayload مش على توليد الملفات.
vi.mock('../services/excelService', async (importActual) => {
  const actual = await importActual<typeof import('../services/excelService')>();
  return { ...actual, generateInvoiceExcelBase64: () => 'UEsDBA==' };
});
vi.mock('../services/pdfService', () => ({
  generateInvoicePDFBase64: async () => 'JVBERi0xLjQ=',
}));

import { sendOrderToMicrosoft365, parseDynamicsReceipt, verifyDynamicsReceipt, lifecycleOfInvoice } from '../services/microsoftSyncService';

const WEBHOOK = 'https://example.test/powerautomate/hook';

const makeItem = (over: Partial<InvoiceItem>): InvoiceItem =>
  ({
    productId: 'p1',
    productCode: '1000067',
    productName: 'صنف ناجح',
    cartonCount: 1,
    pieceCount: 6,
    cartonQuantity: 6,
    pricePerPiece: 1300,
    pricePerCarton: 7800,
    appliedPrice: 7800,
    totalBeforeTax: 7800,
    discountAmount: 0,
    taxAmount: 0,
    netTotal: 7800,
    fulfilledFrom: 'branch',
    saleUnit: 'طقم',
    ...over,
  }) as InvoiceItem;

const makeInvoice = (over: Partial<Invoice>): Invoice =>
  ({
    id: `inv-test-${++invoiceSeq}`,
    invoiceNumber: 'DRM-2026-TEST-0001',
    customerName: 'عميل تجريبي',
    customerCode: 'CUST000061',
    date: '2026-12-04',
    time: '10:00 ص',
    repId: 'rep-1',
    repName: 'مندوب تجريبي',
    branchName: 'الفرع الرئيسي (المخزن المركزي - 6 أكتوبر)',
    items: [makeItem({})],
    totalCartons: 1,
    totalPieces: 6,
    subtotal: 7800,
    discountPercentage: 0,
    discountAmount: 0,
    taxPercentage: 0,
    taxAmount: 0,
    estimatedGrandTotal: 7800,
    paymentMethod: 'نقدي (كاش)',
    status: 'معتمدة',
    ...over,
  }) as Invoice;

let fetchMock: ReturnType<typeof vi.fn>;
/** كل اختبار بياخد معرّف طلبية فريد — منع تكرار الإرسال (25 ثانية) ما يقطعش اختبار تاني. */
let invoiceSeq = 0;

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('ms_power_automate_webhook_url', WEBHOOK);
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
});

const okResponse = (body: any, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
});

describe('بوابة الاعتماد — لا إرسال إلى Dynamics قبل الاعتماد النهائي', () => {
  it('⛔ طلب في انتظار المشرف يتوقف قبل أي اتصال', async () => {
    const res = await sendOrderToMicrosoft365(makeInvoice({ status: 'قيد مراجعة المشرف' }), 'المشرف');
    expect(res.success).toBe(false);
    expect(res.message).toContain('الاعتماد النهائي');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('⛔ طلب في انتظار الإدارة يتوقف قبل أي اتصال', async () => {
    const res = await sendOrderToMicrosoft365(makeInvoice({ status: 'في انتظار اعتماد الإدارة' }), 'المشرف');
    expect(res.success).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('⛔ مسودة لا تُرسل', async () => {
    const res = await sendOrderToMicrosoft365(makeInvoice({ status: 'مسودة' }));
    expect(res.success).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('⛔ طلب مرفوض أو ملغى لا يُرسل', async () => {
    for (const status of ['مرفوضة / ملغاة', 'ملغاة']) {
      const res = await sendOrderToMicrosoft365(makeInvoice({ status }));
      expect(res.success).toBe(false);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('⛔ ManagementApproved بدون سجل إدارة صريح لا يُرسل', async () => {
    const res = await sendOrderToMicrosoft365(
      makeInvoice({ status: 'قيد المراجعة', lifecycleState: 'ManagementApproved' })
    );
    expect(res.success).toBe(false);
    expect(res.message).toContain('الاعتماد النهائي');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('✅ ManagementApproved بسجل إدارة صريح يُرسل', async () => {
    fetchMock.mockResolvedValue(
      okResponse({
        salesOrderNumber: 'SO-1001',
        lines: [{ itemNumber: '1000067', quantity: 1, salesPrice: 7800, lineAmount: 7800 }],
        totalAmount: 7800,
      })
    );
    const res = await sendOrderToMicrosoft365(
      makeInvoice({
        status: 'قيد المراجعة',
        lifecycleState: 'ManagementApproved',
        managementApprovedBy: 'admin-1',
        managementApprovedByName: 'الإدارة',
        managementApprovedAt: '2026-12-04T10:00:00.000Z',
      })
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(res.success).toBe(true);
    expect(res.verified).toBe(true);
  });
});

describe('بوابة الباركود — توقف قبل Dynamics', () => {
  it('⛔ باركود لا يطابق ItemNumber → لا يُرسل ولا يُنشأ أمر بيع', async () => {
    const res = await sendOrderToMicrosoft365(
      makeInvoice({
        items: [
          makeItem({
            productCode: '1000067',
            barcode: '9999999999999',
            product: { code: '1000067', barcode: '6774432370270' } as any,
          }),
        ],
      })
    );
    expect(res.success).toBe(false);
    expect(res.message).toContain('الباركود');
    expect(res.message).not.toContain('http');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('⛔ صنف بدون باركود (والطلب فيه بيانات باركود) يتوقف', async () => {
    const res = await sendOrderToMicrosoft365(
      makeInvoice({
        items: [
          makeItem({ productCode: '1000067', barcode: '6774432370270' }),
          makeItem({ productCode: '1000254', barcode: '' }),
        ],
      })
    );
    expect(res.success).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('✅ طلب قديم بلا أي بيانات باركود يُرسل (سلوك اليوم — بلا قيمة وهمية)', async () => {
    fetchMock.mockResolvedValue(
      okResponse({
        salesOrderNumber: 'SO-1002',
        lines: [{ itemNumber: '1000067', quantity: 1, salesPrice: 7800, lineAmount: 7800 }],
        totalAmount: 7800,
      })
    );
    const res = await sendOrderToMicrosoft365(
      makeInvoice({ items: [makeItem({ productCode: '1000067', barcode: undefined })] })
    );
    expect(res.success).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('الإرسال — الـpayload والـIdempotency', () => {
  it('الـpayload يحمل request_id ثابتاً + item_barcode نصياً بأصفار بادية', async () => {
    fetchMock.mockResolvedValue(
      okResponse({
        salesOrderNumber: 'SO-1003',
        lines: [{ itemNumber: '1000254', quantity: 1, salesPrice: 5700, lineAmount: 5700 }],
        totalAmount: 5700,
      })
    );
    const inv = makeInvoice({
      items: [makeItem({ productCode: '1000254', barcode: '0012345678901', saleUnit: 'كرتونة' })],
    });
    const res = await sendOrderToMicrosoft365(inv);
    expect(res.success).toBe(true);

    const [, init] = fetchMock.mock.calls[0];
    const body = JSON.parse(init.body);

    expect(body.request_id).toBe(`DRMRQ-${inv.id}`);
    expect(body.customer_code).toBe('CUST000061');
    expect(body.items).toHaveLength(1);
    expect(body.items[0].item_number).toBe('1000254');
    expect(body.items[0].item_barcode).toBe('0012345678901');
    expect(typeof body.items[0].item_barcode).toBe('string');
    expect(body.items[0].sales_unit).toBe('كرتونة');
    expect(body.items[0].line_reference).toContain(`DRMRQ-${inv.id}`);
  });

  it('نفس الطلبية في إعادة المحاولة يبعت نفس request_id (Header لا يتكرر)', async () => {
    fetchMock.mockResolvedValue(
      okResponse({
        salesOrderNumber: 'SO-1004',
        lines: [{ itemNumber: '1000067', quantity: 1, salesPrice: 7800, lineAmount: 7800 }],
        totalAmount: 7800,
      })
    );
    const inv = makeInvoice({ items: [makeItem({ barcode: '6774432370270' })] });
    const a = await sendOrderToMicrosoft365(inv, undefined, [], undefined, { force: true });
    const b = await sendOrderToMicrosoft365(inv, undefined, [], undefined, { force: true });
    expect(a.success && b.success).toBe(true);
    const id1 = JSON.parse(fetchMock.mock.calls[0][1].body).request_id;
    const id2 = JSON.parse(fetchMock.mock.calls[1][1].body).request_id;
    expect(id1).toBe(id2);
  });

  it('العميل يجيء ديناميكياً من customer_code بدون كود ثابت', async () => {
    fetchMock.mockResolvedValue(
      okResponse({
        salesOrderNumber: 'SO-1005',
        lines: [{ itemNumber: '1000067', quantity: 1, salesPrice: 7800, lineAmount: 7800 }],
        totalAmount: 7800,
      })
    );
    await sendOrderToMicrosoft365(makeInvoice({ customerCode: 'CUST000999' }));
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.customer_code).toBe('CUST000999');
  });

  it('فشل المحاولة يسمح بإعادة المحاولة فوراً (مش «تم إرسال مسبقاً» كاذبة)', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 500, text: async () => 'flow error' });
    fetchMock.mockResolvedValueOnce(
      okResponse({
        salesOrderNumber: 'SO-2001',
        lines: [{ itemNumber: '1000067', quantity: 1, salesPrice: 7800, lineAmount: 7800 }],
        totalAmount: 7800,
      })
    );
    const inv = makeInvoice({ items: [makeItem({ barcode: '6774432370270' })] });

    const first = await sendOrderToMicrosoft365(inv);
    expect(first.success).toBe(false);

    const second = await sendOrderToMicrosoft365(inv);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(second.success).toBe(true);
  });
});

describe('الاستقبال — التحقق من Dynamics وليس من HTTP', () => {
  const sent = ['1000067', '1000254'];

  it('parseDynamicsReceipt يقرأ الحقول المطلوبة', () => {
    const r = parseDynamicsReceipt({
      salesOrderNumber: 'SO-9',
      totalAmount: 13500,
      currency: 'EGP',
      lines: [
        {
          ItemNumber: '1000067',
          OrderedSalesQuantity: 1,
          SalesUnitSymbol: 'طقم',
          SalesPrice: 1300,
          LineAmount: 1300,
          CurrencyCode: 'EGP',
          InventoryLotId: 'LOT-1',
          SalesOrderLineStatus: 'Backorder',
          ShippingWarehouseId: 'WH-6OCT',
          LineDescription: 'صنف ناجح',
        },
      ],
    });
    expect(r?.salesOrderNumber).toBe('SO-9');
    expect(r?.currency).toBe('EGP');
    expect(r?.lines[0].itemNumber).toBe('1000067');
    expect(r?.lines[0].salesPrice).toBe(1300);
    expect(r?.lines[0].lineAmount).toBe(1300);
    expect(r?.lines[0].warehouseId).toBe('WH-6OCT');
    expect(r?.lines[0].inventoryLotId).toBe('LOT-1');
    expect(r?.lines[0].lineStatus).toBe('Backorder');
  });

  it('✅ تحقق كامل: هيدر + كل السطور + الأسعار + الإجمالي', () => {
    const receipt = parseDynamicsReceipt({
      salesOrderNumber: 'SO-10',
      totalAmount: 13500,
      lines: [
        { itemNumber: '1000067', quantity: 1, salesPrice: 1300, lineAmount: 1300 },
        { itemNumber: '1000254', quantity: 2, salesPrice: 5700, lineAmount: 11400 },
      ],
    });
    const v = verifyDynamicsReceipt(receipt, sent);
    expect(v.ok).toBe(true);
    // ملاحظة اختلاف الإجمالي (ضرائب/خصومات) ممكن تظهر لكن لا تكسر الهيكل
    expect(v.problems.every((p) => !p.includes('غير موجودة داخل Dynamics'))).toBe(true);
  });

  it('⛔ 200 لكن بدون SalesOrderNumber → غير مؤكد', () => {
    const receipt = parseDynamicsReceipt({ lines: [{ itemNumber: '1000067', quantity: 1, salesPrice: 1, lineAmount: 1 }] });
    const v = verifyDynamicsReceipt(receipt, sent);
    expect(v.ok).toBe(false);
    expect(v.problems.join(' ')).toContain('SalesOrderNumber');
  });

  it('⛔ نقص سطر واحد من Dynamics → فشل', () => {
    const receipt = parseDynamicsReceipt({
      salesOrderNumber: 'SO-11',
      totalAmount: 1300,
      lines: [{ itemNumber: '1000067', quantity: 1, salesPrice: 1300, lineAmount: 1300 }],
    });
    const v = verifyDynamicsReceipt(receipt, sent);
    expect(v.ok).toBe(false);
    expect(v.problems.join(' ')).toContain('1000254');
  });

  it('⛔ بدون سطور أصلاً → فشل', () => {
    const receipt = parseDynamicsReceipt({ salesOrderNumber: 'SO-12', totalAmount: 0, lines: [] });
    const v = verifyDynamicsReceipt(receipt, sent);
    expect(v.ok).toBe(false);
  });

  it('⛔ بدون إيصال أصلاً → فشل', () => {
    const v = verifyDynamicsReceipt(null, sent);
    expect(v.ok).toBe(false);
    expect(v.problems[0]).toContain('لم يرجع أي إيصال');
  });

  it('الإجمالي المختلف عن مجموع السطور يُسجَّل كملاحظة (ضرائب/خصومات)', () => {
    const receipt = parseDynamicsReceipt({
      salesOrderNumber: 'SO-13',
      totalAmount: 20000,
      lines: [
        { itemNumber: '1000067', quantity: 1, salesPrice: 1300, lineAmount: 1300 },
        { itemNumber: '1000254', quantity: 2, salesPrice: 5700, lineAmount: 11400 },
      ],
    });
    const v = verifyDynamicsReceipt(receipt, sent);
    expect(v.ok).toBe(true);
    expect(v.problems.join(' ')).toContain('يختلف عن مجموع LineAmount');
  });

  it('⛔ HTTP 200 وجسم فاضي → النجاح بلا تأكيد (مش "تم بنجاح")', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200, text: async () => '' });
    const res = await sendOrderToMicrosoft365(makeInvoice({ items: [makeItem({ barcode: '6774432370270' })] }));
    expect(res.success).toBe(true);
    expect(res.verified).toBe(false);
    expect(res.message).toContain('غير مؤكَّد');
    expect(res.message).not.toContain('بنجاح');
  });

  it('⛔ HTTP 200 ورقم أمر بيع بدون سطور → فشل حقيقي', async () => {
    fetchMock.mockResolvedValue(okResponse({ salesOrderNumber: 'SO-14', lines: [], totalAmount: 0 }));
    const res = await sendOrderToMicrosoft365(
      makeInvoice({ items: [makeItem({ productCode: '1000067', barcode: '6774432370270' })] })
    );
    expect(res.success).toBe(false);
    expect(res.verified).toBe(false);
    expect(res.message).toContain('صنف');
  });

  it('✅ إيصال مكتمل → نجاح مؤكَّد مع رقم أمر البيع', async () => {
    fetchMock.mockResolvedValue(
      okResponse({
        salesOrderNumber: 'SO-15',
        totalAmount: 7800,
        currency: 'EGP',
        lines: [{ itemNumber: '1000067', quantity: 1, salesUnit: 'طقم', salesPrice: 7800, lineAmount: 7800 }],
      })
    );
    const res = await sendOrderToMicrosoft365(makeInvoice({ items: [makeItem({ barcode: '6774432370270' })] }));
    expect(res.success).toBe(true);
    expect(res.verified).toBe(true);
    expect(res.receipt?.salesOrderNumber).toBe('SO-15');
    expect(res.message).toContain('SO-15');
    expect(res.message).toContain('تأكيد');
  });
});

describe('lifecycleOfInvoice', () => {
  it('يشتق الحالة من الحالة العربية والأعلام', () => {
    expect(lifecycleOfInvoice(makeInvoice({ status: 'مسودة' }))).toBe('Draft');
    expect(lifecycleOfInvoice(makeInvoice({ status: 'في انتظار اعتماد الإدارة' }))).toBe('PendingManagementApproval');
    expect(lifecycleOfInvoice(makeInvoice({ status: 'معتمدة', dynamicsOrderNo: 'SO-1' }))).toBe('D365OrderCreated');
    expect(lifecycleOfInvoice(makeInvoice({ status: 'معتمدة', reservationStatus: 'reserved' }))).toBe('StockReserved');
    expect(lifecycleOfInvoice(makeInvoice({ status: 'ملغاة' }))).toBe('Cancelled');
  });
});
