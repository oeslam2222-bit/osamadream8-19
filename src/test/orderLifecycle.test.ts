import { describe, expect, it } from 'vitest';
import {
  ORDER_LIFECYCLE,
  ORDER_LIFECYCLE_STATES,
  appendApprovalEvent,
  buildLineReference,
  buildRepOrderSummary,
  buildRequestId,
  canApprove,
  canDispatchToDynamics,
  canEditOrder,
  canIssueInvoice,
  canRejectOrder,
  canReachManagementApproved,
  canTransition,
  deriveLifecycle,
  hasManagementApproval,
  isFinalApprovedStatus,
  isLifecycleState,
  lifecycleForStatus,
  nextStates,
  requiredApprovalStage,
  statusForLifecycle,
  stageKeyFor,
  type ApprovalEvent,
  type OrderLifecycleState,
} from '../services/orderLifecycle';

describe('دورة حياة أمر البيع — الحالات الـ16', () => {
  it('عدد الحالات المطلوبة 16 وكلها موثقة بعربي', () => {
    const required: OrderLifecycleState[] = [
      'Draft',
      'Submitted',
      'PendingSupervisorApproval',
      'PendingManagementApproval',
      'ManagementApproved',
      'CheckingInventory',
      'StockReserved',
      'WaitingForStock',
      'PartiallyAvailable',
      'D365OrderCreated',
      'InvoicePending',
      'Invoiced',
      'Completed',
      'Rejected',
      'SyncFailed',
      'Cancelled',
    ];
    expect(ORDER_LIFECYCLE_STATES).toHaveLength(16);
    required.forEach((s) => {
      expect(ORDER_LIFECYCLE_STATES).toContain(s);
      expect(ORDER_LIFECYCLE[s].label.length).toBeGreaterThan(0);
    });
  });

  it('كل انتقال معلن يكون ضمن جدول الانتقالات', () => {
    ORDER_LIFECYCLE_STATES.forEach((s) => {
      nextStates(s).forEach((to) => {
        expect(canTransition(s, to).ok).toBe(true);
      });
    });
  });

  it('الحالات المنتهية لا تقبل أي انتقال', () => {
    (['Completed', 'Rejected', 'Cancelled'] as OrderLifecycleState[]).forEach((s) => {
      expect(nextStates(s)).toHaveLength(0);
      ORDER_LIFECYCLE_STATES.filter((t) => t !== s).forEach((t) => {
        expect(canTransition(s, t).ok).toBe(false);
      });
    });
  });
});

describe('الموافقة على المرحلتين — لا تجاوز للإدارة', () => {
  const APPROVAL = { stage2ApprovedBy: 'admin-1', stage2ApprovedAt: '2026-12-04T10:00:00.000Z' };

  it('المرحلتان فقط: مشرف/مدير فرع ثم إدارة', () => {
    expect(requiredApprovalStage('Submitted')).toBe('supervisor');
    expect(requiredApprovalStage('PendingSupervisorApproval')).toBe('supervisor');
    expect(requiredApprovalStage('PendingManagementApproval')).toBe('management');
    expect(requiredApprovalStage('Draft')).toBe('supervisor'); // «مسودة» بتتحوّل لمراجعة المشرف مباشرة
    expect(requiredApprovalStage('StockReserved')).toBeNull();
  });

  it('المندوب لا يوافق على أي مرحلة', () => {
    expect(canApprove('PendingSupervisorApproval', 'sales_rep').allowed).toBe(false);
    expect(canApprove('PendingManagementApproval', 'sales_rep').allowed).toBe(false);
  });

  it('المشرف ومدير الفرع يوافقون على المرحلة الأولى فقط', () => {
    expect(canApprove('PendingSupervisorApproval', 'supervisor').allowed).toBe(true);
    expect(canApprove('PendingSupervisorApproval', 'branch_manager').allowed).toBe(true);
    expect(canApprove('PendingManagementApproval', 'supervisor').allowed).toBe(false);
    expect(canApprove('PendingManagementApproval', 'branch_manager').allowed).toBe(false);
  });

  it('الإدارة (admin/developer) فقط تعتمد المرحلة الثانية', () => {
    expect(canApprove('PendingManagementApproval', 'admin').allowed).toBe(true);
    expect(canApprove('PendingManagementApproval', 'developer').allowed).toBe(true);
    expect(canApprove('PendingManagementApproval', 'warehouse_keeper').allowed).toBe(false);
    expect(canApprove('PendingManagementApproval', 'technical_support').allowed).toBe(false);
  });

  it('⛔ لا الوصول إلى ManagementApproved بدون اعتماد إدارة فعلي مسجّل', () => {
    const noApproval = canReachManagementApproved('PendingManagementApproval', {});
    expect(noApproval.ok).toBe(false);
    expect(noApproval.reason).toContain('اعتماد الإدارة غير مسجّل');

    const withApproval = canReachManagementApproved('PendingManagementApproval', APPROVAL);
    expect(withApproval.ok).toBe(true);
  });

  it('⛔ الانتقال من أي حالة أخرى إلى ManagementApproved مرفوض', () => {
    expect(canReachManagementApproved('PendingSupervisorApproval', APPROVAL).ok).toBe(false);
    expect(canReachManagementApproved('Draft', APPROVAL).ok).toBe(false);
    expect(canReachManagementApproved('StockReserved', APPROVAL).ok).toBe(false);
    expect(canTransition('PendingSupervisorApproval', 'ManagementApproved').ok).toBe(false);
    expect(canTransition('Draft', 'ManagementApproved').ok).toBe(false);
  });

  it('لا انتقال من انتظار الإدارة إلى انتظار المشرف (رجعان ممنوع)', () => {
    expect(canTransition('PendingManagementApproval', 'PendingSupervisorApproval').ok).toBe(false);
  });

  it('الرفض متاح في مرحلتي الاعتماد ومن نفس الصلاحيات', () => {
    expect(canRejectOrder('PendingSupervisorApproval', 'supervisor').allowed).toBe(true);
    expect(canRejectOrder('PendingManagementApproval', 'admin').allowed).toBe(true);
    expect(canRejectOrder('PendingManagementApproval', 'supervisor').allowed).toBe(false);
    expect(canRejectOrder('StockReserved', 'admin').allowed).toBe(false);
  });
});

describe('سياسة التعديل — هل يمكن التعديل ولا لا؟', () => {
  const owner = { isOwner: true, branchMatch: true };

  it('قبل الاعتماد النهائي: المندوب المالك يعدّل', () => {
    (['Draft', 'Submitted', 'PendingSupervisorApproval'] as OrderLifecycleState[]).forEach((s) => {
      const c = canEditOrder(s, 'sales_rep', owner);
      expect(c.allowed).toBe(true);
      expect(c.reason).toBe('');
    });
  });

  it('المندوب لا يعدّل طلبية لمندوب آخر ولا لفرع آخر', () => {
    expect(canEditOrder('PendingSupervisorApproval', 'sales_rep', { isOwner: false, branchMatch: true }).allowed).toBe(false);
    expect(canEditOrder('PendingSupervisorApproval', 'sales_rep', { isOwner: true, branchMatch: false }).allowed).toBe(false);
  });

  it('في انتظار الإدارة: المندوب لا يعدّل، المشرف يعدّل', () => {
    expect(canEditOrder('PendingManagementApproval', 'sales_rep', owner).allowed).toBe(false);
    expect(canEditOrder('PendingManagementApproval', 'supervisor').allowed).toBe(true);
    expect(canEditOrder('PendingManagementApproval', 'branch_manager').allowed).toBe(true);
  });

  it('بعد الاعتماد النهائي: المندوب والمشرف لا يعدّلون', () => {
    (['ManagementApproved', 'CheckingInventory', 'StockReserved', 'WaitingForStock'] as OrderLifecycleState[]).forEach((s) => {
      expect(canEditOrder(s, 'sales_rep', owner).allowed).toBe(false);
      expect(canEditOrder(s, 'supervisor').allowed).toBe(false);
      const c = canEditOrder(s, 'admin', { canEditFinalApproved: true });
      expect(c.allowed).toBe(true);
      expect(c.requiresAdminPermission).toBe(false);
    });
  });

  it('الإدارة بدون إذن صريح لا تعدّل بعد الاعتماد النهائي', () => {
    expect(canEditOrder('ManagementApproved', 'admin', {}).allowed).toBe(false);
    expect(canEditOrder('ManagementApproved', 'admin', {}).requiresAdminPermission).toBe(true);
  });

  it('أمر منشأ في Dynamics: بدون إذن لا تعديل، وبإذن «تعديل بعد التنفيذ» يُسمح مع إعادة مزامنة', () => {
    const adminNoPerm = canEditOrder('D365OrderCreated', 'admin', { canEditFinalApproved: true });
    expect(adminNoPerm.allowed).toBe(false);
    expect(adminNoPerm.requiresResync).toBe(true);

    const adminWithPerm = canEditOrder('D365OrderCreated', 'admin', { canEditExecutedOrders: true });
    expect(adminWithPerm.allowed).toBe(true);
    expect(adminWithPerm.requiresResync).toBe(true); // أي تعديل هنا يستلزم إعادة إرسال

    // الفاتورة صارت مستنداً مالياً → لا تعديل مباشر حتى بالإذن
    expect(canEditOrder('Invoiced', 'admin', { canEditExecutedOrders: true }).allowed).toBe(false);
    expect(canEditOrder('InvoicePending', 'admin', { canEditExecutedOrders: true }).allowed).toBe(false);
    expect(canEditOrder('Invoiced', 'sales_rep', owner).allowed).toBe(false);
    expect(canEditOrder('InvoicePending', 'supervisor').allowed).toBe(false);
  });

  it('الحالات المنتهية لا تعدّلها حتى الإدارة', () => {
    (['Completed', 'Rejected', 'Cancelled'] as OrderLifecycleState[]).forEach((s) => {
      expect(canEditOrder(s, 'admin', { canEditExecutedOrders: true }).allowed).toBe(false);
      expect(canEditOrder(s, 'developer', { canEditFinalApproved: true }).allowed).toBe(false);
    });
  });

  it('كل رفض يحمل سبباً عربياً واضحاً للعرض', () => {
    const samples: OrderLifecycleState[] = [
      'PendingManagementApproval',
      'StockReserved',
      'D365OrderCreated',
      'Completed',
      'Rejected',
      'Cancelled',
    ];
    samples.forEach((s) => {
      const c = canEditOrder(s, 'sales_rep', owner);
      if (!c.allowed) expect(c.reason.length).toBeGreaterThan(5);
    });
  });
});

describe('بوابة الإرسال إلى Dynamics وبوابة الفاتورة', () => {
  const APPROVAL = { stage2ApprovedBy: 'admin-1', stage2ApprovedAt: '2026-12-04T10:00:00.000Z' };

  it('⛔ لا إرسال إلى Dynamics قبل الاعتماد النهائي', () => {
    (['Draft', 'Submitted', 'PendingSupervisorApproval', 'PendingManagementApproval'] as OrderLifecycleState[]).forEach((s) => {
      expect(canDispatchToDynamics(s, APPROVAL).allowed).toBe(false);
    });
    expect(canDispatchToDynamics('PendingManagementApproval', {}).allowed).toBe(false);
  });

  it('الإرسال مسموح بعد الاعتماد النهائي', () => {
    expect(canDispatchToDynamics('ManagementApproved', APPROVAL).allowed).toBe(true);
    expect(canDispatchToDynamics('StockReserved', APPROVAL).allowed).toBe(true);
    expect(canDispatchToDynamics('SyncFailed', APPROVAL).allowed).toBe(true);
  });

  it('⛔ لا فاتورة قبل الاعتماد النهائي مهما كان الحجز', () => {
    const preApproval: OrderLifecycleState[] = ['Draft', 'Submitted', 'PendingSupervisorApproval', 'PendingManagementApproval'];
    preApproval.forEach((s) => {
      const c = canIssueInvoice(s, { status: 'reserved' });
      expect(c.allowed).toBe(false);
      expect(c.reason).toContain('الاعتماد النهائي');
    });
    // بعد الاعتماد مباشرة: الحجز لم يبدأ بعد → برضه لا فاتورة
    expect(canIssueInvoice('ManagementApproved', { status: 'reserved' }).allowed).toBe(false);
    expect(canIssueInvoice('ManagementApproved', { status: 'reserved' }).reason).toContain('حجز المخزون');
  });

  it('⛔ لا فاتورة لو فشل الحجز أو التوفر غير مكتمل', () => {
    expect(canIssueInvoice('StockReserved', { status: 'failed' }).allowed).toBe(false);
    expect(canIssueInvoice('WaitingForStock', { status: 'reserved' }).allowed).toBe(false);
    expect(canIssueInvoice('PartiallyAvailable', { status: 'reserved' }).allowed).toBe(false);
    expect(canIssueInvoice('CheckingInventory', {}).allowed).toBe(false);
    expect(canIssueInvoice('SyncFailed', {}).allowed).toBe(false);
  });

  it('الفاتورة مسموح بعد الحجز الكامل + الاعتماد', () => {
    expect(canIssueInvoice('StockReserved', { status: 'reserved' }).allowed).toBe(true);
    expect(canIssueInvoice('D365OrderCreated', { status: 'reserved' }).allowed).toBe(true);
  });

  it('الحالات المنتهية لا تُصدر فاتورة', () => {
    expect(canIssueInvoice('Rejected', { status: 'reserved' }).allowed).toBe(false);
    expect(canIssueInvoice('Cancelled', { status: 'released' }).allowed).toBe(false);
    expect(canIssueInvoice('Completed', { status: 'reserved' }).allowed).toBe(false);
  });
});

describe('الجسر مع الحالات العربية القديمة', () => {
  it('اشتقاق الحالات الأساسية', () => {
    expect(deriveLifecycle({ status: 'مسودة' })).toBe('Draft');
    expect(deriveLifecycle({ status: 'قيد مراجعة المشرف' })).toBe('PendingSupervisorApproval');
    expect(deriveLifecycle({ status: 'معلقة بانتظار اعتماد الفرع' })).toBe('PendingSupervisorApproval');
    expect(deriveLifecycle({ status: 'في انتظار اعتماد الإدارة' })).toBe('PendingManagementApproval');
    expect(deriveLifecycle({ status: 'معتمدة' })).toBe('ManagementApproved');
    expect(deriveLifecycle({ status: 'مرفوضة / ملغاة' })).toBe('Rejected');
    expect(deriveLifecycle({ status: 'ملغاة' })).toBe('Cancelled');
    expect(deriveLifecycle({ status: 'تم التسليم' })).toBe('Completed');
    expect(deriveLifecycle({ status: 'إغلاق الطلبية' })).toBe('Completed');
    expect(deriveLifecycle({ status: 'مرتجع جزئي' })).toBe('Completed');
  });

  it('الأعلام أقوى من الحالة العربية (Dynamics / الحجز)', () => {
    expect(deriveLifecycle({ status: 'معتمدة', dynamicsOrderNo: 'SO-1', dynamicsInvoiceNo: 'INV-9' })).toBe('Invoiced');
    expect(deriveLifecycle({ status: 'معتمدة', dynamicsOrderNo: 'SO-1' })).toBe('D365OrderCreated');
    expect(deriveLifecycle({ status: 'معتمدة', reservationStatus: 'reserved' })).toBe('StockReserved');
    expect(deriveLifecycle({ status: 'معتمدة', dynamicsStatus: 'failed', dynamicsError: 'boom' })).toBe('SyncFailed');
    expect(deriveLifecycle({ status: 'معتمدة', stockCheckStatus: 'waiting' })).toBe('WaitingForStock');
    expect(deriveLifecycle({ status: 'معتمدة', stockCheckStatus: 'partial' })).toBe('PartiallyAvailable');
    expect(deriveLifecycle({ status: 'معتمدة', managementApprovedAt: '2026-12-04' })).toBe('ManagementApproved');
  });

  it('الحالة الصريحة lifecycleState تتقدم على الباقي (ما عدا الحالات المنتهية)', () => {
    expect(deriveLifecycle({ status: 'معتمدة', lifecycleState: 'CheckingInventory' })).toBe('CheckingInventory');
    expect(deriveLifecycle({ status: 'ملغاة', lifecycleState: 'CheckingInventory' })).toBe('Cancelled');
  });

  it('حالة "معتمدة ومصروفة من المخزن" تُعامل كـManagementApproved (تتبّع الإملاء الصحيح)', () => {
    expect(deriveLifecycle({ status: 'معتمدة ومصروفة من المخزن' })).toBe('ManagementApproved');
    expect(stageKeyFor(deriveLifecycle({ status: 'معتمدة ومصروفة من المخزن' }))).toBe('prep');
    expect(isFinalApprovedStatus('معتمدة ومصروفة من المخزن')).toBe(true);
  });

  it('statusForLifecycle يرجّع الحالة العربية الصحيحة لكل حالة', () => {
    expect(statusForLifecycle('Draft')).toBe('مسودة');
    expect(statusForLifecycle('PendingManagementApproval')).toBe('في انتظار اعتماد الإدارة');
    expect(statusForLifecycle('StockReserved')).toBe('معتمدة ومصروفة من المخزن');
    expect(statusForLifecycle('Invoiced')).toBe('قيد التوصيل');
    expect(statusForLifecycle('Completed')).toBe('إغلاق الطلبية');
    expect(statusForLifecycle('Rejected')).toBe('مرفوضة / ملغاة');
    expect(statusForLifecycle('Cancelled')).toBe('ملغاة');
  });

  it('الحالات الأساسية تعود لنفس العربية عند الدوران (مع أعلامها)', () => {
    const round: Array<[OrderLifecycleState, Record<string, string>]> = [
      ['Draft', {}],
      ['PendingSupervisorApproval', {}],
      ['PendingManagementApproval', {}],
      ['ManagementApproved', {}],
      // "مصروفة من المخزن" = الاعتماد النهائي في التطبيق الحالي، فلا تُشتق
      // StockReserved من النص وحده — لازم علم الحجز (الحاجة اللي بنشير لها).
      ['StockReserved', { reservationStatus: 'reserved' }],
      ['Completed', {}],
      ['Rejected', {}],
      ['Cancelled', {}],
    ];
    round.forEach(([s, flags]) => {
      expect(deriveLifecycle({ status: statusForLifecycle(s), ...flags })).toBe(s);
    });
  });

  it('stageKeyFor يطابق مراحل شاشة الأوامر', () => {
    expect(stageKeyFor('PendingSupervisorApproval')).toBe('supervisor');
    expect(stageKeyFor('PendingManagementApproval')).toBe('admin');
    expect(stageKeyFor('StockReserved')).toBe('prep');
    expect(stageKeyFor('D365OrderCreated')).toBe('prep');
    expect(stageKeyFor('Invoiced')).toBe('delivery');
    expect(stageKeyFor('Completed')).toBe('closed');
    expect(stageKeyFor('Cancelled')).toBe('cancelled');
  });

  it('isLifecycleState يرفض القيم الخاطئة', () => {
    expect(isLifecycleState('StockReserved')).toBe(true);
    expect(isLifecycleState('stock_reserved')).toBe(false);
    expect(isLifecycleState('')).toBe(false);
    expect(isLifecycleState(null)).toBe(false);
  });
});

describe('سجل الاعتماد', () => {
  const ev = (over: Partial<ApprovalEvent>): ApprovalEvent => ({
    stage: 'supervisor',
    decision: 'approved',
    byId: 'sup-1',
    byName: 'أحمد المشرف',
    role: 'supervisor',
    at: '2026-12-04T09:00:00.000Z',
    ...over,
  });

  it('الإضافة تحافظ على الترتيب الزمني', () => {
    let trail: ApprovalEvent[] = [];
    trail = appendApprovalEvent(trail, ev({ at: '2026-12-04T10:00:00.000Z', stage: 'management', byId: 'adm', byName: 'الإدارة', role: 'admin' }));
    trail = appendApprovalEvent(trail, ev({}));
    expect(trail).toHaveLength(2);
    expect(trail[0].stage).toBe('supervisor');
    expect(trail[1].stage).toBe('management');
  });

  it('الضغط المزدوج على زر الاعتماد لا يكرر السجل', () => {
    let trail: ApprovalEvent[] = [];
    trail = appendApprovalEvent(trail, ev({}));
    trail = appendApprovalEvent(trail, ev({}));
    expect(trail).toHaveLength(1);
  });

  it('آخر قرار إدارة يحكم: رفض حديث يُلغي الموافقة السابقة', () => {
    const trail = [
      ev({}),
      ev({ stage: 'management', byId: 'adm', byName: 'الإدارة', role: 'admin', at: '2026-12-04T11:00:00.000Z' }),
      ev({ stage: 'management', decision: 'rejected', byId: 'adm', byName: 'الإدارة', role: 'admin', at: '2026-12-04T12:00:00.000Z' }),
    ];
    expect(hasManagementApproval(trail)).toBeNull();

    const approvedLast = [
      ev({ stage: 'management', decision: 'rejected', byId: 'adm', byName: 'الإدارة', role: 'admin', at: '2026-12-04T11:00:00.000Z' }),
      ev({ stage: 'management', byId: 'adm', byName: 'الإدارة', role: 'admin', at: '2026-12-04T12:00:00.000Z' }),
    ];
    expect(hasManagementApproval(approvedLast)?.decision).toBe('approved');

    expect(hasManagementApproval([])).toBeNull();
    expect(hasManagementApproval(null)).toBeNull();
  });
});

describe('منع تكرار الطلب (Idempotency)', () => {
  it('Request ID ثابت لكل طلبية عبر كل المحاولات', () => {
    expect(buildRequestId('inv-123')).toBe('DRMRQ-inv-123');
    expect(buildRequestId('inv-123')).toBe(buildRequestId('inv-123'));
    expect(buildRequestId('inv 123/أ')).toBe('DRMRQ-inv123');
    expect(buildRequestId('')).toBe('DRMRQ-UNKNOWN');
  });

  it('مرجع فريد لكل سطر ولا يتكرر عند إعادة الإرسال', () => {
    const req = buildRequestId('inv-123');
    const a = buildLineReference(req, 0, '1000067');
    const b = buildLineReference(req, 1, '1000067');
    const c = buildLineReference(req, 0, '1000254');
    expect(a).not.toBe(b);
    expect(a).not.toBe(c);
    expect(buildLineReference(req, 0, '1000067')).toBe(a);
    expect(a).toContain('1000067');
  });
});

describe('lifecycleForStatus — الحالة الصريحة تتحرك مع الحالة العربية', () => {
  it('يحوّل حالات الفلو الأساسية صح', () => {
    expect(lifecycleForStatus('مسودة')).toBe('Draft');
    expect(lifecycleForStatus('قيد مراجعة المشرف')).toBe('PendingSupervisorApproval');
    expect(lifecycleForStatus('في انتظار اعتماد الإدارة')).toBe('PendingManagementApproval');
    expect(lifecycleForStatus('معتمدة')).toBe('ManagementApproved');
    expect(lifecycleForStatus('جاري التجهيز')).toBe('CheckingInventory');
    expect(lifecycleForStatus('قيد التوصيل')).toBe('D365OrderCreated');
    expect(lifecycleForStatus('تم التسليم')).toBe('Completed');
    expect(lifecycleForStatus('إغلاق الطلبية')).toBe('Completed');
  });

  it('الإلغاء والرفض والمرتجع حالات نهائية', () => {
    expect(lifecycleForStatus('ملغاة')).toBe('Cancelled');
    expect(lifecycleForStatus('مرفوضة / ملغاة')).toBe('Rejected');
    expect(lifecycleForStatus('مرتجع')).toBe('Completed');
  });

  it('قيد التوصيل مع فاتورة Dynamics = Invoiced، والحالة المجهولة = undefined', () => {
    expect(lifecycleForStatus('قيد التوصيل', { dynamicsInvoiceNo: 'INV-1' })).toBe('Invoiced');
    expect(lifecycleForStatus('حالة غريبة')).toBeUndefined();
    expect(lifecycleForStatus(null)).toBeUndefined();
  });
});

describe('ملخص واجهة المندوب', () => {
  it('يعرض المشرف والإدارة وسبب تعذّر التعديل', () => {
    const waiting = buildRepOrderSummary({
      status: 'قيد مراجعة المشرف',
      role: 'sales_rep',
      editOptions: { isOwner: true, branchMatch: true },
    });
    expect(waiting.label).toBe('في انتظار موافقة المشرف');
    expect(waiting.supervisorApproval).toBe('في الانتظار');
    expect(waiting.managementApproval).toBe('في الانتظار');
    expect(waiting.edit.allowed).toBe(true);
    expect(waiting.open).toBe(true);

    const approved = buildRepOrderSummary({
      status: 'معتمدة',
      supervisorApprovedAt: '2026-12-04T09:00:00.000Z',
      managementApprovedAt: '2026-12-04T10:00:00.000Z',
      role: 'sales_rep',
      editOptions: { isOwner: true, branchMatch: true },
    });
    expect(approved.supervisorApproval).toContain('معتمدة');
    expect(approved.managementApproval).toContain('معتمدة');
    expect(approved.edit.allowed).toBe(false);
    expect(approved.edit.reason.length).toBeGreaterThan(5);
  });
});
