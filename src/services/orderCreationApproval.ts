import type { ApprovalEvent } from './orderLifecycle';

/** أدوار بتعمل طلبية وهي نفسها صاحبة اعتماد المرحلة الأولى (المشرف/الفرع). */
const STAGE1_CREATORS = ['supervisor', 'branch_manager', 'admin', 'developer'];

/** منشئ الطلبية ده بيعدّي مرحلة المشرف؟ (الطلبية تبدأ عند «انتظار اعتماد الإدارة»). */
export function creatorSkipsSupervisorStage(role?: string | null): boolean {
  return STAGE1_CREATORS.includes(String(role || ''));
}

/**
 * حقول تسجيل المرحلة الأولى باسم منشئ الطلبية — لما المنشئ مشرف/مدير فرع/
 * إدارة/مطور. كده الشارات بتقول «المشرف: معتمد ✅ / الإدارة: في الانتظار»،
 * والإدارة لازم تعتمد (2/2) قبل الإرسال لـDynamics — نفس سكة أي طلبية تانية.
 * المندوب: مفيش حقول (الطلبية بتبدأ عند المشرف).
 */
export function creatorSupervisorStageFields(
  user: { id?: string | null; name?: string | null; role?: string | null } | null | undefined,
  nowIso: string = new Date().toISOString(),
): {
  lifecycleState?: 'PendingManagementApproval';
  lifecycleUpdatedAt?: string;
  supervisorApprovedBy?: string;
  supervisorApprovedByName?: string;
  supervisorApprovedAt?: string;
  approvalTrail?: ApprovalEvent[];
} {
  if (!user || !creatorSkipsSupervisorStage(user.role)) return {};
  const byId = String(user.id || user.role || 'supervisor');
  const byName = String(user.name || 'منشئ الطلبية');
  return {
    lifecycleState: 'PendingManagementApproval',
    lifecycleUpdatedAt: nowIso,
    supervisorApprovedBy: byId,
    supervisorApprovedByName: byName,
    supervisorApprovedAt: nowIso,
    approvalTrail: [
      {
        stage: 'supervisor',
        decision: 'approved',
        byId,
        byName,
        role: String(user.role),
        at: nowIso,
        note: 'اعتماد تلقائي للمرحلة الأولى — الطلبية أنشأها صاحب الصلاحية نفسه',
        toState: 'PendingManagementApproval',
      },
    ],
  };
}
