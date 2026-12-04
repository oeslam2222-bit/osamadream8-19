import { describe, expect, it } from 'vitest';
import type { Invoice } from '../types';
import type { ApprovalEvent, OrderLifecycleState } from '../services/orderLifecycle';
import {
  D365_TRACKING_COLUMNS,
  INTEGRATION_COLUMN_FAMILIES,
  LEGACY_DYNAMICS_COLUMNS,
  LIFECYCLE_COLUMNS,
  ORDER_INTEGRATION_COLUMNS,
  applyDispatchOutcome,
  approvalStageLabel,
  dynamicsStatusMeta,
  hasManagementStage,
  hasSupervisorStage,
  invoiceIntegrationPayload,
  isIntegrationColumn,
  isLifecycleMovable,
  lifecycleAfterDispatch,
  mapOrderIntegrationRow,
  selectWithIntegrationColumns,
} from '../services/orderIntegrationPersistence';

const makeInvoice = (over: Partial<Invoice> = {}): Invoice =>
  ({
    id: 'inv-persist-1',
    invoiceNumber: 'DRM-2026-P-0001',
    customerName: 'عميل تجريبي',
    customerCode: 'CUST000061',
    date: '2026-12-04',
    time: '10:00 ص',
    repId: 'rep-1',
    repName: 'مندوب تجريبي',
    branchName: 'الفرع الرئيسي',
    items: [],
    totalCartons: 1,
    totalPieces: 6,
    subtotal: 7800,
    discountPercentage: 0,
    discountAmount: 0,
    estimatedGrandTotal: 7800,
    paymentMethod: 'نقدي (كاش)',
    status: 'معتمدة',
    ...over,
  }) as Invoice;

const ev = (over: Partial<ApprovalEvent>): ApprovalEvent =>
  ({
    stage: 'supervisor',
    decision: 'approved',
    byId: 'u1',
    byName: 'مشرف',
    role: 'supervisor',
    at: '2026-12-04T10:00:00.000Z',
    fromState: 'PendingSupervisorApproval',
    toState: 'PendingManagementApproval',
    ...over,
  }) as ApprovalEvent;

/* ══════════════════════════════════════════════════════════════════════
   1) عائلات الأعمدة + القراءة (ممنوع إسقاط عمود ورا عمود)
   ══════════════════════════════════════════════════════════════════════ */
describe('عائلات أعمدة التكامل', () => {
  it('كل عمود تكامل ينتمي لعائلة واحدة بالضبط', () => {
    const seen = new Set<string>();
    for (const family of INTEGRATION_COLUMN_FAMILIES) {
      for (const col of family) {
        expect(seen.has(col)).toBe(false);
        seen.add(col);
      }
    }
    expect(seen.size).toBe(ORDER_INTEGRATION_COLUMNS.length);
    expect(ORDER_INTEGRATION_COLUMNS).toEqual([
      ...LEGACY_DYNAMICS_COLUMNS,
      ...LIFECYCLE_COLUMNS,
      ...D365_TRACKING_COLUMNS,
    ]);
  });

  it('بدون أعمدة ناقصة → كل العائلات تُضاف', () => {
    const cols = selectWithIntegrationColumns(['id', 'status'], new Set());
    expect(cols).toEqual([
      'id',
      'status',
      ...LEGACY_DYNAMICS_COLUMNS,
      ...LIFECYCLE_COLUMNS,
      ...D365_TRACKING_COLUMNS,
    ]);
  });

  it('عمود lifecycle ناقص → العائلة الثانية كلها تُشطب والقديمة تبقى', () => {
    const cols = selectWithIntegrationColumns(['id', 'status'], new Set(['reservation_no']));
    expect(cols).toEqual(['id', 'status', ...LEGACY_DYNAMICS_COLUMNS, ...D365_TRACKING_COLUMNS]);
    expect(cols).not.toContain('lifecycle_state');
    expect(cols).not.toContain('reservation_no');
  });

  it('عمود dynamics قديم ناقص → العائلة الأولى تُشطب والجديدة تبقى', () => {
    const cols = selectWithIntegrationColumns(['id', 'status'], new Set(['dynamics_order_no']));
    expect(cols).toEqual(['id', 'status', ...LIFECYCLE_COLUMNS, ...D365_TRACKING_COLUMNS]);
    expect(cols).not.toContain('dynamics_status');
  });

  it('د365_status ناقص → يشطب عمودين التتبّع بس ودورة الحياة تبقى', () => {
    const cols = selectWithIntegrationColumns(['id'], new Set(['d365_status']));
    expect(cols).toEqual(['id', ...LEGACY_DYNAMICS_COLUMNS, ...LIFECYCLE_COLUMNS]);
    expect(cols).not.toContain('d365_status_updated_at');
  });

  it('عمود خارج عائلاتنا (sector) لا يشطب أي عائلة تكامل', () => {
    const cols = selectWithIntegrationColumns(['id'], new Set(['sector']));
    expect(cols).toEqual([
      'id',
      ...LEGACY_DYNAMICS_COLUMNS,
      ...LIFECYCLE_COLUMNS,
      ...D365_TRACKING_COLUMNS,
    ]);
    expect(isIntegrationColumn('sector')).toBe(false);
    expect(isIntegrationColumn('dynamics_status')).toBe(true);
    expect(isIntegrationColumn('request_id')).toBe(true);
  });

  it('isIntegrationColumn يميّز أعمدتنا عن أعمدة الجدول الأخرى', () => {
    expect(isIntegrationColumn('sector')).toBe(false);
    expect(isIntegrationColumn('dynamics_status')).toBe(true);
    expect(isIntegrationColumn('request_id')).toBe(true);
    expect(isIntegrationColumn('reservation_no')).toBe(true);
  });
});

/* ══════════════════════════════════════════════════════════════════════
   2) الكتابة → القراءة (round-trip) + تصفية القيم
   ══════════════════════════════════════════════════════════════════════ */
describe('payload و mapper — جولة كاملة', () => {
  it('الافتراضي: عائلة dynamics القديمة فقط (بدون lifecycle)', () => {
    const payload = invoiceIntegrationPayload(makeInvoice({ dynamicsStatus: 'sent', dynamicsOrderNo: 'SO-1' }));
    expect(payload.dynamics_status).toBe('sent');
    expect(payload.dynamics_order_no).toBe('SO-1');
    expect('lifecycle_state' in payload).toBe(false);
    expect('approval_trail' in payload).toBe(false);
  });

  it('مع includeLifecycleColumns → كل حقول دورة الحياة والاعتماد والحجز تُكتب', () => {
    const trail = [ev({ stage: 'management', decision: 'approved', toState: 'ManagementApproved' })];
    const inv = makeInvoice({
      lifecycleState: 'ManagementApproved',
      lifecycleUpdatedAt: '2026-12-04T11:00:00.000Z',
      requestId: 'DRMRQ-inv-persist-1',
      supervisorApprovedBy: 'sup-1',
      supervisorApprovedByName: 'المشرف أحمد',
      supervisorApprovedAt: '2026-12-04T10:00:00.000Z',
      managementApprovedBy: 'admin-1',
      managementApprovedByName: 'الإدارة',
      managementApprovedAt: '2026-12-04T11:00:00.000Z',
      approvalTrail: trail,
      stockCheckStatus: 'ok',
      reservationStatus: 'none',
      dynamicsGrandTotal: 7800,
      dynamicsPriceSource: 'reference',
      dynamicsInvoiceNo: 'INV-9',
      dynamicsInvoicePdfUrl: 'https://example.test/x.pdf',
    });
    const payload = invoiceIntegrationPayload(inv, { includeLifecycleColumns: true, includeLegacyDynamicsColumns: true });

    expect(payload.lifecycle_state).toBe('ManagementApproved');
    expect(payload.request_id).toBe('DRMRQ-inv-persist-1');
    expect(payload.supervisor_approved_by_name).toBe('المشرف أحمد');
    expect(payload.management_approved_at).toBe('2026-12-04T11:00:00.000Z');
    expect(payload.approval_trail).toEqual(trail);
    expect(payload.stock_check_status).toBe('ok');
    expect(payload.reservation_status).toBe('none');
    expect(payload.dynamics_grand_total).toBe(7800);
    expect(payload.dynamics_price_source).toBe('reference');
    expect(payload.dynamics_invoice_no).toBe('INV-9');
    expect(payload.dynamics_invoice_pdf_url).toBe('https://example.test/x.pdf');
  });

  it('includeD365Tracking → حالة أمر البيع تتكتب وتترجع في القراءة', () => {
    const inv = makeInvoice({ d365Status: 'invoiced', d365StatusUpdatedAt: '2026-12-04T12:00:00.000Z' });
    const row = invoiceIntegrationPayload(inv, { includeD365Tracking: true });
    expect(row.d365_status).toBe('invoiced');
    expect(row.d365_status_updated_at).toBe('2026-12-04T12:00:00.000Z');

    const back = mapOrderIntegrationRow(row);
    expect(back.d365Status).toBe('invoiced');
    expect(back.d365StatusUpdatedAt).toBe('2026-12-04T12:00:00.000Z');
  });

  it('بدون includeD365Tracking → لا يكتب d365_status (العمود لسه ما اتنفذش)', () => {
    const row = invoiceIntegrationPayload(makeInvoice({ d365Status: 'open' }), {
      includeLifecycleColumns: true,
    });
    expect('d365_status' in row).toBe(false);
  });

  it('الجولة الكاملة: payload ثم mapper يرجّع نفس الحقول', () => {
    const trail = [
      ev({ stage: 'supervisor', decision: 'approved', toState: 'PendingManagementApproval' }),
      ev({ stage: 'management', decision: 'approved', toState: 'ManagementApproved' }),
    ];
    const inv = makeInvoice({
      lifecycleState: 'StockReserved',
      requestId: 'DRMRQ-x',
      supervisorApprovedByName: 'المشرف',
      supervisorApprovedAt: '2026-12-04T10:00:00.000Z',
      managementApprovedByName: 'الإدارة',
      managementApprovedAt: '2026-12-04T11:00:00.000Z',
      approvalTrail: trail,
      stockCheckStatus: 'ok',
      reservationStatus: 'reserved',
      reservationNo: 'RSV-77',
      reservationQty: 6,
      reservationWarehouse: 'WH-01',
      dynamicsStatus: 'sent',
      dynamicsOrderNo: 'SO-123',
      dynamicsGrandTotal: 7800,
      dynamicsPriceSource: 'dynamics',
      dynamicsInvoiceNo: 'INV-77',
      dynamicsInvoiceAmount: 7800,
    });
    const row = invoiceIntegrationPayload(inv, { includeLifecycleColumns: true, includeLegacyDynamicsColumns: true });
    const back = mapOrderIntegrationRow(row);

    expect(back.lifecycleState).toBe('StockReserved');
    expect(back.requestId).toBe('DRMRQ-x');
    expect(back.supervisorApprovedByName).toBe('المشرف');
    expect(back.managementApprovedAt).toBe('2026-12-04T11:00:00.000Z');
    expect(back.approvalTrail).toEqual(trail);
    expect(back.stockCheckStatus).toBe('ok');
    expect(back.reservationStatus).toBe('reserved');
    expect(back.reservationNo).toBe('RSV-77');
    expect(back.reservationQty).toBe(6);
    expect(back.reservationWarehouse).toBe('WH-01');
    expect(back.dynamicsStatus).toBe('sent');
    expect(back.dynamicsOrderNo).toBe('SO-123');
    expect(back.dynamicsGrandTotal).toBe(7800);
    expect(back.dynamicsPriceSource).toBe('dynamics');
    expect(back.dynamicsInvoiceNo).toBe('INV-77');
    expect(back.dynamicsInvoiceAmount).toBe(7800);
  });

  it('payload بدون lifecycle → الـmapper لا يخترع حقول دورة حياة', () => {
    const back = mapOrderIntegrationRow(invoiceIntegrationPayload(makeInvoice()));
    expect(back.lifecycleState).toBeUndefined();
    expect(back.approvalTrail).toBeUndefined();
    expect(back.reservationStatus).toBeUndefined();
    expect(back.requestId).toBeUndefined();
  });

  it('قيم مرفوضة أو فارغة من الجدول لا تُقرأ أبداً', () => {
    const back = mapOrderIntegrationRow({
      lifecycle_state: 'NotAState',
      stock_check_status: 'nope',
      reservation_status: 'maybe',
      dynamics_price_source: 'guess',
      approval_trail: 'not-an-array',
      reservation_qty: 'abc',
      supervisor_approved_at: '',
      dynamics_grand_total: null,
    });
    expect(back.lifecycleState).toBeUndefined();
    expect(back.stockCheckStatus).toBeUndefined();
    expect(back.reservationStatus).toBeUndefined();
    expect(back.dynamicsPriceSource).toBeUndefined();
    expect(back.approvalTrail).toBeUndefined();
    expect(back.reservationQty).toBeUndefined();
    expect(back.supervisorApprovedAt).toBeUndefined();
    expect(back.dynamicsGrandTotal).toBeUndefined();
  });

  it('صف فاضي كله → {} بدون انفجار', () => {
    expect(mapOrderIntegrationRow(null)).toEqual({});
    expect(mapOrderIntegrationRow({})).toEqual({});
  });
});

/* ══════════════════════════════════════════════════════════════════════
   3) lifecycleAfterDispatch — الرجوع للخلف ممنوع، الحالات النهائية ثابتة
   ══════════════════════════════════════════════════════════════════════ */
describe('lifecycleAfterDispatch — ترتيب الحالات', () => {
  const verified = { success: true, verified: true, receipt: { salesOrderNumber: 'SO-1' } };
  const failed = { success: false, error: 'boom' };
  const unverified = { success: true, verified: false };

  const terminal: OrderLifecycleState[] = ['Completed', 'Rejected', 'Cancelled'];

  it('الحالات النهائية لا تتحرك إطلاقًا (نجاح/فشل/غير مؤكَّد)', () => {
    for (const state of terminal) {
      expect(lifecycleAfterDispatch(state, verified)).toBe(state);
      expect(lifecycleAfterDispatch(state, failed)).toBe(state);
      expect(lifecycleAfterDispatch(state, unverified)).toBe(state);
    }
  });

  it('نجاح مؤكَّد → D365OrderCreated من أي مرحلة قبلها', () => {
    const before: OrderLifecycleState[] = [
      'Draft', 'Submitted', 'PendingSupervisorApproval', 'PendingManagementApproval',
      'ManagementApproved', 'CheckingInventory', 'StockReserved', 'WaitingForStock',
      'PartiallyAvailable', 'SyncFailed',
    ];
    for (const state of before) {
      expect(lifecycleAfterDispatch(state, verified)).toBe('D365OrderCreated');
    }
  });

  it('نجاح مؤكَّد ما يرجّعش مرحلة مالية متقدمة للخلف', () => {
    expect(lifecycleAfterDispatch('D365OrderCreated', verified)).toBe('D365OrderCreated');
    expect(lifecycleAfterDispatch('InvoicePending', verified)).toBe('InvoicePending');
    expect(lifecycleAfterDispatch('Invoiced', verified)).toBe('Invoiced');
  });

  it('فشل → SyncFailed فقط من مرحلة ما قبل إنشاء أمر البيع', () => {
    const retryable: OrderLifecycleState[] = [
      'Draft', 'Submitted', 'PendingSupervisorApproval', 'PendingManagementApproval',
      'ManagementApproved', 'CheckingInventory', 'WaitingForStock', 'PartiallyAvailable', 'StockReserved',
    ];
    for (const state of retryable) {
      expect(lifecycleAfterDispatch(state, failed)).toBe('SyncFailed');
    }
    // أمر بيع منشأ فعلاً → الفشل ما يمسّش الحالة (ممنوع نضيّع أمر قائم)
    expect(lifecycleAfterDispatch('D365OrderCreated', failed)).toBe('D365OrderCreated');
    expect(lifecycleAfterDispatch('InvoicePending', failed)).toBe('InvoicePending');
    expect(lifecycleAfterDispatch('Invoiced', failed)).toBe('Invoiced');
    expect(lifecycleAfterDispatch('SyncFailed', failed)).toBe('SyncFailed');
  });

  it('إرسال بدون تأكيد (unverified) لا يغيّر الحالة', () => {
    expect(lifecycleAfterDispatch('StockReserved', unverified)).toBe('StockReserved');
    expect(lifecycleAfterDispatch('ManagementApproved', unverified)).toBe('ManagementApproved');
    expect(lifecycleAfterDispatch('Draft', unverified)).toBe('Draft');
  });

  it('isLifecycleMovable: الحالات النهائية غير قابلة للحركة', () => {
    expect(isLifecycleMovable('Completed')).toBe(false);
    expect(isLifecycleMovable('Rejected')).toBe(false);
    expect(isLifecycleMovable('Cancelled')).toBe(false);
    expect(isLifecycleMovable('Draft')).toBe(true);
    expect(isLifecycleMovable('StockReserved')).toBe(true);
  });
});

/* ══════════════════════════════════════════════════════════════════════
   4) applyDispatchOutcome — ترجمة نتيجة الإرسال إلى حقول الطلبية
   ══════════════════════════════════════════════════════════════════════ */
describe('applyDispatchOutcome', () => {
  it('نجاح مؤكَّد: sent + رقم أمر البيع + إجمالي Dynamics + D365OrderCreated', () => {
    const inv = makeInvoice({ requestId: 'DRMRQ-a', lifecycleState: 'StockReserved' });
    const patch = applyDispatchOutcome(
      inv,
      { success: true, verified: true, receipt: { salesOrderNumber: 'SO-15', totalAmount: 7800 } },
      { sentBy: 'الإدارة', currentLifecycle: 'StockReserved' },
    );
    expect(patch.dynamicsStatus).toBe('sent');
    expect(patch.dynamicsOrderNo).toBe('SO-15');
    expect(patch.dynamicsGrandTotal).toBe(7800);
    expect(patch.dynamicsPriceSource).toBe('dynamics');
    expect(patch.dynamicsError).toBeUndefined();
    expect(patch.dynamicsErrorCode).toBeUndefined();
    expect(patch.lifecycleState).toBe('D365OrderCreated');
    expect(patch.dynamicsSentBy).toBe('الإدارة');
    expect(patch.requestId).toBe('DRMRQ-a');
    // مصدر العرض العربي (status) لا يُلمس أبداً
    expect('status' in patch).toBe(false);
  });

  it('إرسال بدون تأكيد → unverified بدون خطأ وبدون تغيير حالة', () => {
    const patch = applyDispatchOutcome(
      makeInvoice(),
      { success: true, verified: false },
      { currentLifecycle: 'StockReserved' },
    );
    expect(patch.dynamicsStatus).toBe('unverified');
    expect(patch.dynamicsError).toBeUndefined();
    expect(patch.dynamicsErrorCode).toBeUndefined();
    expect(patch.lifecycleState).toBeUndefined();
  });

  it('فشل → failed + كود + SyncFailed من ManagementApproved', () => {
    const patch = applyDispatchOutcome(
      makeInvoice({ requestId: 'DRMRQ-b' }),
      { success: false, error: 'HTTP 500' },
      { sentBy: 'الإدارة', currentLifecycle: 'ManagementApproved' },
    );
    expect(patch.dynamicsStatus).toBe('failed');
    expect(patch.dynamicsError).toBe('HTTP 500');
    expect(patch.dynamicsErrorCode).toBe('HEADER_CREATION_FAILED');
    expect(patch.lifecycleState).toBe('SyncFailed');
    expect(patch.dynamicsOrderNo).toBeUndefined();
    expect(patch.dynamicsPriceSource).toBeUndefined();
  });

  it('استخراج كود الخطأ من الرسالة (بدون لمس أي سر)', () => {
    const code = (error: string) =>
      applyDispatchOutcome(makeInvoice(), { success: false, error }).dynamicsErrorCode;
    expect(code('BARCODE_MISMATCH: 6774432370270 → صنف آخر')).toBe('BARCODE_MISMATCH');
    expect(code('انتهت مهلة الاتصال')).toBe('POWER_AUTOMATE_TIMEOUT');
    expect(code('DUPLICATE_REQUEST (409)')).toBe('DUPLICATE_REQUEST');
    expect(code('INSUFFICIENT_STOCK: المتاح 0')).toBe('INSUFFICIENT_STOCK');
    expect(code('LINE_CREATION_FAILED: سطر 2')).toBe('LINE_CREATION_FAILED');
    expect(code('PDF_RETRIEVAL_FAILED')).toBe('PDF_RETRIEVAL_FAILED');
  });

  it('فشل بعد D365OrderCreated ما يرجّعش الحالة للخلف', () => {
    const patch = applyDispatchOutcome(
      makeInvoice(),
      { success: false, error: 'timeout' },
      { currentLifecycle: 'D365OrderCreated' },
    );
    expect(patch.dynamicsStatus).toBe('failed');
    expect(patch.lifecycleState).toBeUndefined();
  });
});

/* ══════════════════════════════════════════════════════════════════════
   5) ترجمة حالة الإرسال للعربية (مصدر واحد للعرض)
   ══════════════════════════════════════════════════════════════════════ */
describe('dynamicsStatusMeta', () => {
  it('الكلمة المفتاحية → التسمية والدرجة الصحيحة', () => {
    expect(dynamicsStatusMeta('sending')).toMatchObject({ label: 'جاري الإرسال إلى Dynamics', tone: 'warn' });
    expect(dynamicsStatusMeta('sent')).toMatchObject({ label: 'تم الإرسال وتأكيد أمر البيع', tone: 'ok' });
    expect(dynamicsStatusMeta('failed')).toMatchObject({ label: 'فشل الإرسال إلى Dynamics', tone: 'risk' });
    expect(dynamicsStatusMeta(undefined)).toMatchObject({ label: 'لم يُرسل إلى Dynamics بعد', tone: 'muted' });
    expect(dynamicsStatusMeta('')).toMatchObject({ status: 'pending' });
  });

  it('unverified لا يُعرض كأنه «تم الإرسال»', () => {
    const un = dynamicsStatusMeta('unverified');
    expect(un.label).toContain('بانتظار تأكيد');
    expect(un.label).not.toBe(dynamicsStatusMeta('sent').label);
    expect(un.tone).toBe('warn');
  });

  it('غير حساس لحالة الأحرف والمسافات', () => {
    expect(dynamicsStatusMeta('  SENT ').status).toBe('sent');
    expect(dynamicsStatusMeta('Failed').status).toBe('failed');
  });
});

/* ══════════════════════════════════════════════════════════════════════
   6) ملخص الاعتماد للعرض
   ══════════════════════════════════════════════════════════════════════ */
describe('ملخص الاعتماد', () => {
  it('hasSupervisorStage: من الحقل أو من السجل', () => {
    expect(hasSupervisorStage(makeInvoice())).toBe(false);
    expect(hasSupervisorStage(makeInvoice({ supervisorApprovedAt: '2026-12-04T10:00:00Z' }))).toBe(true);
    expect(hasSupervisorStage(makeInvoice({ approvalTrail: [ev({ stage: 'supervisor' })] }))).toBe(true);
    expect(hasSupervisorStage(makeInvoice({ approvalTrail: [ev({ stage: 'management' })] }))).toBe(false);
  });

  it('hasManagementStage: أحدث قرار إدارة هو الفيصل (الرفض يُبطل الموافقة)', () => {
    expect(hasManagementStage(makeInvoice())).toBe(false);
    expect(
      hasManagementStage(makeInvoice({ managementApprovedAt: '2026-12-04T11:00:00Z', managementApprovedByName: 'الإدارة' })),
    ).toBe(true);
    // سجل فيه موافقة ثم رفض لاحق → لا اعتماد إدارة ساري
    expect(
      hasManagementStage(
        makeInvoice({
          approvalTrail: [
            ev({ stage: 'management', decision: 'approved', at: '2026-12-04T11:00:00Z' }),
            ev({ stage: 'management', decision: 'rejected', at: '2026-12-04T12:00:00Z' }),
          ],
        }),
      ),
    ).toBe(false);
    // موافقة إدارة بعد رفض → سارية
    expect(
      hasManagementStage(
        makeInvoice({
          approvalTrail: [
            ev({ stage: 'management', decision: 'rejected', at: '2026-12-04T11:00:00Z' }),
            ev({ stage: 'management', decision: 'approved', at: '2026-12-04T12:00:00Z' }),
          ],
        }),
      ),
    ).toBe(true);
  });

  it('approvalStageLabel: معتمد / في الانتظار / لم تُرسل للمسودة', () => {
    expect(approvalStageLabel(true)).toBe('معتمد ✅');
    expect(approvalStageLabel(false)).toBe('في الانتظار');
    expect(approvalStageLabel(false, { isDraft: true })).toBe('لم تُرسل');
  });
});
