import { beforeEach, describe, expect, it } from 'vitest';
import {
  AUTO_STOCK_SYNC_DISABLED,
  shouldBlockByStock,
  shouldFlagZeroStockShortage,
  shouldMutateStockOnOrders,
} from '../services/stockPolicy';
import {
  canApprove,
  canDispatchToDynamics,
  canReachManagementApproved,
  deriveLifecycle,
} from '../services/orderLifecycle';
import { detectChanges } from '../services/notificationEvents';

describe('سياسة تعطيل تحديث كميات الأصناف ومنع الحجز التلقائي', () => {
  it('تمنع إيقاف الطلبات أو تعديل الأرصدة عند غياب صلاحية سحب الرصيد اليومي', () => {
    expect(AUTO_STOCK_SYNC_DISABLED).toBe(true);
    expect(shouldBlockByStock()).toBe(false);
    expect(shouldMutateStockOnOrders()).toBe(false);
    expect(shouldFlagZeroStockShortage()).toBe(false);
  });

  it('تسمح بدورة الاعتماد الكاملة والإرسال لـ Dynamics بدون الاعتماد على الرصيد', () => {
    // 1) المندوب ينشئ طلبية → تنتظر المشرف أو مدير الفرع
    const s0 = deriveLifecycle({ status: 'قيد مراجعة المشرف' });
    expect(s0).toBe('PendingSupervisorApproval');
    expect(canApprove(s0, 'supervisor').allowed).toBe(true);
    expect(canApprove(s0, 'branch_manager').allowed).toBe(true);
    expect(canApprove(s0, 'sales_rep').allowed).toBe(false);
    expect(canReachManagementApproved(s0, { stage2ApprovedBy: 'adm-1', stage2ApprovedAt: '2026-12-04T12:00:00.000Z' }).ok).toBe(false);

    // 2) المشرف أو مدير الفرع يعتمد → تنتظر الإدارة
    const s1 = deriveLifecycle({ status: 'في انتظار اعتماد الإدارة' });
    expect(s1).toBe('PendingManagementApproval');
    expect(canApprove(s1, 'supervisor').allowed).toBe(false);
    expect(canApprove(s1, 'branch_manager').allowed).toBe(false);
    expect(canApprove(s1, 'admin').allowed).toBe(true);

    // 3) الإدارة تعتمد نهائياً مع stockCheckStatus='ok' → مسموح الإرسال إلى Dynamics
    const now = '2026-12-04T12:00:00.000Z';
    expect(
      canReachManagementApproved(s1, { stage2ApprovedBy: 'adm-1', stage2ApprovedAt: now }).ok
    ).toBe(true);

    const s2 = deriveLifecycle({
      status: 'معتمدة',
      managementApprovedBy: 'adm-1',
      managementApprovedAt: now,
      stockCheckStatus: 'ok',
    });
    expect(s2).toBe('ManagementApproved');
    expect(
      canDispatchToDynamics(s2, { stage2ApprovedBy: 'adm-1', stage2ApprovedAt: now }).allowed
    ).toBe(true);
  });
});

describe('إشعارات متابعة الطلبات وتحديثات Dynamics لكل اختصاص', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  const baseInput = (invoices: any[]) => ({
    customers: [],
    visits: [],
    targets: [],
    forecasts: [],
    invoices,
    year: 2026,
    month: 12,
    monthLabel: 'ديسمبر',
    fmt: (n: number) => `${n} ج.م`,
  });

  it('ترصد انتقالات الاعتماد و Dynamics للمشرف/مدير الفرع والمندوب بدون تكرار في التشغيل الأول', () => {
    // التشغيل الأول يبني snapshot فقط بدون إشعارات مزعجة
    const initEvents = detectChanges(
      'mgr-branch-1',
      'home',
      baseInput([
        {
          id: 'inv-1',
          invoiceNumber: 'DRM-001',
          customerName: 'شركة النور',
          status: 'قيد مراجعة المشرف',
          estimatedGrandTotal: 5000,
        },
      ]),
      { isManager: true, isRep: false }
    );
    expect(initEvents).toHaveLength(0);

    // إضافة طلب جديد + تحديث طلب إلى Dynamics لمدير الفرع/المشرف
    const afterEvents = detectChanges(
      'mgr-branch-1',
      'home',
      baseInput([
        {
          id: 'inv-1',
          invoiceNumber: 'DRM-001',
          customerName: 'شركة النور',
          status: 'معتمدة',
          dynamicsOrderNo: 'SO-9001',
          d365Status: 'open',
          estimatedGrandTotal: 5000,
        },
        {
          id: 'inv-2',
          invoiceNumber: 'DRM-002',
          customerName: 'معرض السلام',
          status: 'قيد مراجعة المشرف',
          branchName: 'فرع ديمشلت',
          estimatedGrandTotal: 2500,
        },
      ]),
      { isManager: true, isRep: false }
    );

    expect(afterEvents.some((e) => e.kind === 'order' && e.title.includes('Dynamics 365'))).toBe(true);
    expect(afterEvents.some((e) => e.kind === 'order' && e.title.includes('طلبية جديدة'))).toBe(true);
  });

  it('تُظهر للمندوب تحديثات طلباته عند اعتماد المشرف/الفرع والإدارة', () => {
    detectChanges(
      'rep-1',
      'home',
      baseInput([
        {
          id: 'inv-r1',
          invoiceNumber: 'DRM-101',
          customerName: 'عميل 1',
          status: 'قيد مراجعة المشرف',
          estimatedGrandTotal: 1200,
        },
      ]),
      { isManager: false, isRep: true, repId: 'rep-1', repName: 'مندوب 1' }
    );

    const repEvents = detectChanges(
      'rep-1',
      'home',
      baseInput([
        {
          id: 'inv-r1',
          invoiceNumber: 'DRM-101',
          customerName: 'عميل 1',
          status: 'في انتظار اعتماد الإدارة',
          estimatedGrandTotal: 1200,
        },
      ]),
      { isManager: false, isRep: true, repId: 'rep-1', repName: 'مندوب 1' }
    );

    expect(repEvents.some((e) => e.kind === 'order' && e.title.includes('اجتازت اعتماد المشرف/مدير الفرع'))).toBe(true);
  });
});
