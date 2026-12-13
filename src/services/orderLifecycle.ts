/**
 * دورة حياة أمر البيع + سياسة الاعتماد والتعديل.
 *
 * ─────────────────────────────────────────────────────────────────────────
 * الهدف: نظام اعتماد **مرتب ومنظّم** فوق الحالات العربية القديمة، بدون
 * حذف أو استبدال أي وظيفة موجودة. الحالة العربية تفضل هي مصدر العرض
 * للواجهات القديمة، والحالة هنا (`OrderLifecycleState`) هي مصدر الحقيقة
 * لمنطق التكامل مع Dynamics 365.
 *
 * ─────────────────────────────────────────────────────────────────────────
 * سلّم الاعتماد (مرحلتان، لا يتجاوزهما أحد):
 *
 *   المرحلة 1 — المشرف أو مدير الفرع
 *        PendingSupervisorApproval ──approve──▶ PendingManagementApproval
 *   المرحلة 2 — الإدارة (admin / developer فقط)
 *        PendingManagementApproval ──approve──▶ ManagementApproved
 *
 *   ⛔ ممنوع الوصول إلى `ManagementApproved` إلا عبر `approveOrder`
 *      بدور الإدارة — أي مسار آخر يُرفض بـ`canTransition`.
 *
 * ─────────────────────────────────────────────────────────────────────────
 * السياسة: الأسعار والإجماليات المعروضة للمندوب **مرجعية/تقديرية**، و
 * Dynamics 365 هو المصدر النهائي المعتمد بعد إنشاء أمر البيع.
 */

import type { OrderStatus, UserRole } from '../types';

/* ══════════════════════════════════════════════════════════════════════
   1) الحالات الـ16
   ══════════════════════════════════════════════════════════════════════ */

export type OrderLifecycleState =
  | 'Draft'
  | 'Submitted'
  | 'PendingSupervisorApproval'
  | 'PendingManagementApproval'
  | 'ManagementApproved'
  | 'CheckingInventory'
  | 'StockReserved'
  | 'WaitingForStock'
  | 'PartiallyAvailable'
  | 'D365OrderCreated'
  | 'InvoicePending'
  | 'Invoiced'
  | 'Completed'
  | 'Rejected'
  | 'SyncFailed'
  | 'Cancelled';

export type LifecycleGroup = 'approval' | 'inventory' | 'dynamics' | 'closed';

export interface LifecycleMeta {
  state: OrderLifecycleState;
  /** اسم عربي للعرض للمندوب/الإدارة. */
  label: string;
  /** وصف قصير يظهر بجوار الرقم في الكروت. */
  hint: string;
  group: LifecycleGroup;
  /** هل الطلبية ما زالت مفتوحة (تُعرض في الأوامر النشطة)؟ */
  open: boolean;
  /** هل يعني وجود الحالة أن الاعتماد النهائي اكتمل فعلاً؟ */
  finalApproved: boolean;
}

export const ORDER_LIFECYCLE: Record<OrderLifecycleState, LifecycleMeta> = {
  Draft: { state: 'Draft', label: 'مسودة', hint: 'لم تُرسل بعد', group: 'approval', open: true, finalApproved: false },
  Submitted: { state: 'Submitted', label: 'أُرسلت', hint: 'في طريقها للمشرف', group: 'approval', open: true, finalApproved: false },
  PendingSupervisorApproval: {
    state: 'PendingSupervisorApproval',
    label: 'في انتظار موافقة المشرف',
    hint: 'المرحلة 1/2 — المشرف أو مدير الفرع',
    group: 'approval',
    open: true,
    finalApproved: false,
  },
  PendingManagementApproval: {
    state: 'PendingManagementApproval',
    label: 'في انتظار موافقة الإدارة',
    hint: 'المرحلة 2/2 — الإدارة فقط',
    group: 'approval',
    open: true,
    finalApproved: false,
  },
  ManagementApproved: {
    state: 'ManagementApproved',
    label: 'تمت الموافقة',
    hint: 'اعتماد نهائي — لم يبدأ الحجز بعد',
    group: 'inventory',
    open: true,
    finalApproved: true,
  },
  CheckingInventory: {
    state: 'CheckingInventory',
    label: 'جاري التحقق من المخزون',
    hint: 'إعادة فحص التوفر قبل الحجز',
    group: 'inventory',
    open: true,
    finalApproved: true,
  },
  StockReserved: { state: 'StockReserved', label: 'تم حجز المخزون', hint: 'حجز حقيقي في Dynamics', group: 'inventory', open: true, finalApproved: true },
  WaitingForStock: {
    state: 'WaitingForStock',
    label: 'المنتج غير متوفر حالياً',
    hint: 'الرصيد محجوز لطلب آخر',
    group: 'inventory',
    open: true,
    finalApproved: true,
  },
  PartiallyAvailable: {
    state: 'PartiallyAvailable',
    label: 'توفر جزئي',
    hint: 'بعض الأصناف متاحة وبعضها ينقص',
    group: 'inventory',
    open: true,
    finalApproved: true,
  },
  D365OrderCreated: { state: 'D365OrderCreated', label: 'تم إنشاء أمر البيع', hint: 'رقم Sales Order تم تسجيله', group: 'dynamics', open: true, finalApproved: true },
  InvoicePending: { state: 'InvoicePending', label: 'جاري تجهيز الفاتورة', hint: 'بانتظار مستند Dynamics', group: 'dynamics', open: true, finalApproved: true },
  Invoiced: { state: 'Invoiced', label: 'الفاتورة جاهزة', hint: 'صدرت في Dynamics', group: 'dynamics', open: true, finalApproved: true },
  Completed: { state: 'Completed', label: 'مكتملة', hint: 'تم التسليم والإغلاق', group: 'closed', open: false, finalApproved: true },
  Rejected: { state: 'Rejected', label: 'مرفوضة', hint: 'أُوقفت قبل التنفيذ', group: 'closed', open: false, finalApproved: false },
  SyncFailed: { state: 'SyncFailed', label: 'تعذر تنفيذ الطلب', hint: 'خطأ في التكامل — قابل لإعادة المحاولة', group: 'inventory', open: true, finalApproved: true },
  Cancelled: { state: 'Cancelled', label: 'ملغاة', hint: 'أُلغيت وحُرّر الحجز', group: 'closed', open: false, finalApproved: false },
};

export const ORDER_LIFECYCLE_STATES: OrderLifecycleState[] = Object.keys(ORDER_LIFECYCLE) as OrderLifecycleState[];

export function isLifecycleState(v: unknown): v is OrderLifecycleState {
  return typeof v === 'string' && Object.prototype.hasOwnProperty.call(ORDER_LIFECYCLE, v);
}

/* ══════════════════════════════════════════════════════════════════════
   2) الانتقالات — كل انتقال لازم يكون في القائمة، وإلا يُرفض
   ══════════════════════════════════════════════════════════════════════ */

const TRANSITIONS: Record<OrderLifecycleState, readonly OrderLifecycleState[]> = {
  Draft: ['Submitted', 'Cancelled'],
  Submitted: ['PendingSupervisorApproval', 'Rejected', 'Cancelled'],
  // المرحلة 1: المشرف/مدير الفرع يحيلها للإدارة فقط (أو يرفض/يلغي)
  PendingSupervisorApproval: ['PendingManagementApproval', 'Rejected', 'Cancelled'],
  // المرحلة 2: الإدارة فقط توصلها إلى ManagementApproved
  PendingManagementApproval: ['ManagementApproved', 'Rejected', 'Cancelled'],
  ManagementApproved: ['CheckingInventory', 'SyncFailed', 'Rejected', 'Cancelled'],
  CheckingInventory: ['StockReserved', 'WaitingForStock', 'PartiallyAvailable', 'SyncFailed', 'Cancelled'],
  StockReserved: ['D365OrderCreated', 'WaitingForStock', 'SyncFailed', 'Cancelled'],
  WaitingForStock: ['CheckingInventory', 'StockReserved', 'Rejected', 'Cancelled'],
  PartiallyAvailable: ['CheckingInventory', 'StockReserved', 'WaitingForStock', 'Cancelled'],
  D365OrderCreated: ['InvoicePending', 'Invoiced', 'SyncFailed', 'Cancelled'],
  InvoicePending: ['Invoiced', 'SyncFailed'],
  Invoiced: ['Completed'],
  Completed: [],
  Rejected: [],
  SyncFailed: ['CheckingInventory', 'ManagementApproved', 'Rejected', 'Cancelled'],
  Cancelled: [],
};

export function nextStates(from: OrderLifecycleState): readonly OrderLifecycleState[] {
  return TRANSITIONS[from] ?? [];
}

export interface TransitionCheck {
  ok: boolean;
  reason: string;
}

export function canTransition(from: OrderLifecycleState, to: OrderLifecycleState): TransitionCheck {
  if (!isLifecycleState(from) || !isLifecycleState(to)) {
    return { ok: false, reason: 'حالة غير معروفة.' };
  }
  if (from === to) return { ok: false, reason: `الطلبية بالفعل في حالة «${ORDER_LIFECYCLE[to].label}».` };
  if (!ORDER_LIFECYCLE[from].open && TRANSITIONS[from].length === 0) {
    return { ok: false, reason: `الطلبية منتهية (${ORDER_LIFECYCLE[from].label}) — لا تقبل انتقالات جديدة.` };
  }
  if (TRANSITIONS[from].includes(to)) return { ok: true, reason: '' };
  return {
    ok: false,
    reason: `انتقال غير مسموح: من «${ORDER_LIFECYCLE[from].label}» إلى «${ORDER_LIFECYCLE[to].label}».`,
  };
}

/**
 * ⛔ حارس خاص: لا يُسمح بالوصول إلى `ManagementApproved` إلا بموافقة
 * إدارة فعلية مسجّلة. أي محاولة (زر، استدعاء، مزامنة) تُرفض.
 */
export function canReachManagementApproved(
  from: OrderLifecycleState,
  approval: { stage2ApprovedBy?: string | null; stage2ApprovedAt?: string | null },
): TransitionCheck {
  const base = canTransition(from, 'ManagementApproved');
  if (!base.ok) return base;
  if (from !== 'PendingManagementApproval') {
    return {
      ok: false,
      reason: 'لا يمكن الانتقال إلى «تمت الموافقة» إلا من حالة انتظار موافقة الإدارة بعد اعتماد المشرف.',
    };
  }
  if (!approval.stage2ApprovedBy || !approval.stage2ApprovedAt) {
    return { ok: false, reason: 'اعتماد الإدارة غير مسجّل (اسم المعتمد أو الوقت ناقص) — تم إيقاف الانتقال.' };
  }
  return { ok: true, reason: '' };
}

/* ══════════════════════════════════════════════════════════════════════
   3) من يحق له يوافق؟
   ══════════════════════════════════════════════════════════════════════ */

export type ApprovalStage = 'supervisor' | 'management';

export interface ApprovalCheck {
  allowed: boolean;
  /** المرحلة المطلوبة للحالة الحالية (null = لا توجد موافقة منتظرة). */
  stage: ApprovalStage | null;
  reason: string;
}

const STAGE1_ROLES: UserRole[] = ['supervisor', 'branch_manager', 'admin', 'developer'];
const STAGE2_ROLES: UserRole[] = ['admin', 'developer'];

/** المرحلة التي تتطلبها الحالة الآن. */
export function requiredApprovalStage(state: OrderLifecycleState): ApprovalStage | null {
  // «مسودة» في التطبيق الحالي بتظهر فعلاً في مرحلة المشرف وزرار الاعتماد
  // شغّال عليها — فبنسمح بمرحلة 1 منها. ده ما بيقوّيش شرط الاعتماد النهائي:
  // الوصول لـ`ManagementApproved` لسه محتاج مرحلة 2 بسجل إدارة صريح.
  if (state === 'Draft' || state === 'Submitted' || state === 'PendingSupervisorApproval') return 'supervisor';
  if (state === 'PendingManagementApproval') return 'management';
  return null;
}

export function canApprove(state: OrderLifecycleState, role: UserRole | string | null | undefined): ApprovalCheck {
  const stage = requiredApprovalStage(state);
  const r = String(role || '');
  if (!stage) {
    return { allowed: false, stage: null, reason: `الطلبية في حالة «${ORDER_LIFECYCLE[state]?.label ?? state}» — لا توجد موافقة منظورة.` };
  }
  if (stage === 'supervisor') {
    if (!STAGE1_ROLES.includes(r as UserRole)) {
      return { allowed: false, stage, reason: 'الموافقة على المرحلة الأولى للمشرف أو مدير الفرع (والإدارة).' };
    }
    return { allowed: true, stage, reason: '' };
  }
  if (!STAGE2_ROLES.includes(r as UserRole)) {
    return { allowed: false, stage, reason: 'الاعتماد النهائي للإدارة (admin / developer) فقط.' };
  }
  return { allowed: true, stage, reason: '' };
}

/** الرفض متاح في مرحلتي الاعتماد فقط، ومن الصلاحيات نفسها. */
export function canRejectOrder(state: OrderLifecycleState, role: UserRole | string | null | undefined): ApprovalCheck {
  const check = canApprove(state, role);
  if (check.allowed) return check;
  if (requiredApprovalStage(state)) return check;
  return { allowed: false, stage: null, reason: 'لا يوجد خيار رفض في هذه الحالة — استخدم الإلغاء إن وُجد.' };
}

/* ══════════════════════════════════════════════════════════════════════
   3ب) هل الطلبية اترفعت لـDynamics فعلًا؟ (أمر بيع موجود هناك)
   ══════════════════════════════════════════════════════════════════════ */

export interface DispatchMarkers {
  dynamicsOrderNo?: string | null;
  dynamicsStatus?: string | null;
  d365Status?: string | null;
  status?: string | null;
}

/**
 * طلبية مُرسلة = لها أمر بيع في Dynamics (رقم SO رجع، أو حالة إرسال
 * ناجحة/قيد التنفيذ/تحتاج مراجعة، أو حالة منفذة نهائية). تعديلها محليًا
 * مش بيعدّل أمر البيع هناك — الصح إلغاؤه في Dynamics وإنشاء طلبية جديدة.
 * «فشل» الإرسال قبل إنشاء الأمر لا يُحسب إرسالًا.
 */
export function isDispatchedToDynamics(inv: DispatchMarkers): boolean {
  if (String(inv?.dynamicsOrderNo || '').trim()) return true;
  const ds = String(inv?.dynamicsStatus || '').toLowerCase().trim();
  if (ds === 'sent' || ds === 'unverified' || ds === 'needs_review' || ds === 'sending') return true;
  const xo = String(inv?.d365Status || '').toLowerCase().trim();
  if (xo === 'open' || xo === 'delivered' || xo === 'invoiced') return true;
  return ['معتمدة ومصروفة من المخزن', 'تم التسليم', 'إغلاق الطلبية'].includes(String(inv?.status || ''));
}

/* ══════════════════════════════════════════════════════════════════════
   3ج) تبديل عميل الطلبية / نسخها لعميل آخر — قبل اعتماد الإدارة والرفع بس
   ══════════════════════════════════════════════════════════════════════ */

/**
 * تبديل العميل أو نسخ الطلبية لعميل تاني (تصحيح اختيار غلط) مسموح به
 * **قبل اعتماد الإدارة النهائي وقبل الرفع لـDynamics** فقط: الطلبية لسه
 * معلقة (مسودة/مراجعة مشرف/انتظار إدارة) وما اترفعتش. بعد الاعتماد
 * النهائي أو الرفع: الصح إلغاء القديم في Dynamics + طلبية جديدة.
 */
export function canChangeInvoiceCustomer(inv: {
  status?: string | null;
  dynamicsOrderNo?: string | null;
  dynamicsStatus?: string | null;
  d365Status?: string | null;
}): boolean {
  if (isDispatchedToDynamics(inv)) return false;
  return [
    'مسودة',
    'قيد مراجعة المشرف',
    'معلقة بانتظار اعتماد الفرع',
    'قيد المراجعة',
    'في انتظار اعتماد الإدارة',
  ].includes(String(inv?.status || ''));
}

/**
 * الحذف النهائي من التطبيق: للإدارة والمشرف (ومدير الفرع) فقط، ولطلبية
 * **لم تُرفع** لـDynamics بعد. المُرسلة ممنوعة — إلغاؤها يتم في Dynamics.
 */
export function canPermanentlyDeleteInvoice(
  inv: {
    status?: string | null;
    dynamicsOrderNo?: string | null;
    dynamicsStatus?: string | null;
    d365Status?: string | null;
  },
  role?: string | null,
): boolean {
  const r = String(role || '');
  if (!['admin', 'developer', 'supervisor', 'branch_manager'].includes(r)) return false;
  return !isDispatchedToDynamics(inv);
}

/**
 * حذف قسري تجريبي: للمطور فقط، ولطلبية **مرفوعة فعلًا** لـDynamics (لها أمر بيع).
 * للتنظيف أثناء التجارب قبل التشغيل الرسمي — الحذف من التطبيق ما بيمسحش
 * أمر البيع في Dynamics، ولازم يتلغى/يتمسح هناك كمان.
 */
export function canForceDeleteDispatchedInvoiceTest(
  inv: DispatchMarkers,
  role?: string | null,
): boolean {
  return String(role || '') === 'developer' && isDispatchedToDynamics(inv);
}

/* ══════════════════════════════════════════════════════════════════════
   4) سياسة التعديل — "هل يمكن التعديل ولا لا؟"
   ══════════════════════════════════════════════════════════════════════ */

export interface EditCheck {
  allowed: boolean;
  /** السبب بالعربي — يُعرض كما هو للمندوب. */
  reason: string;
  /** هل يحتاج مهلة/إذن خاص من الإدارة (صلاحيات موجودة)؟ */
  requiresAdminPermission: boolean;
  /** هل التعديل بعد هذه الحالة يستلزم إعادة إرسال إلى Dynamics؟ */
  requiresResync: boolean;
}

export interface EditOptions {
  /** هل هو مالك الطلبية (نفس المندوب)؟ */
  isOwner?: boolean;
  /** هل الطلبية تابعة لفرعه؟ */
  branchMatch?: boolean;
  /** إذن صريح من نظام الصلاحيات: تعديل بعد الاعتماد النهائي. */
  canEditFinalApproved?: boolean;
  /** إذن صريح: تعديل أمر أُنشى بالفعل في Dynamics. */
  canEditExecutedOrders?: boolean;
}

const STAGE1_EDIT_ROLES: UserRole[] = ['sales_rep', 'supervisor', 'branch_manager', 'admin', 'developer'];

export function canEditOrder(
  state: OrderLifecycleState,
  role: UserRole | string | null | undefined,
  opts: EditOptions = {},
): EditCheck {
  const r = String(role || '');
  const meta = ORDER_LIFECYCLE[state];
  const label = meta?.label ?? String(state);

  const deny = (reason: string, requiresAdminPermission = false, requiresResync = false): EditCheck => ({
    allowed: false,
    reason,
    requiresAdminPermission,
    requiresResync,
  });
  const allow = (requiresAdminPermission = false, requiresResync = false): EditCheck => ({
    allowed: true,
    reason: '',
    requiresAdminPermission,
    requiresResync,
  });

  // ── الحالات المنتهية: لا تعديل إطلاقًا، يُنشأ أمر جديد بدلاً منه.
  if (state === 'Completed') return deny('الطلبية مكتملة ومغلقة — لا يمكن تعديلها؛ سجّل أمراً جديداً عند الحاجة.');
  if (state === 'Rejected') return deny('الطلبية مرفوضة ولا تُعاد للتعديل — سجّل أمراً جديداً.');
  if (state === 'Cancelled') return deny('الطلبية ملغاة — لا يمكن تعديلها؛ سجّل أمراً جديداً.');

  // ── الإدارة دائمًا فوق السياسة (مع إذن موجود).
  const isTop = r === 'admin' || r === 'developer';

  // ── قبل الاعتماد النهائي (مسودة/إرسال/مراجعة المشرف)
  if (state === 'Draft' || state === 'Submitted' || state === 'PendingSupervisorApproval') {
    if (isTop) return allow(false, false);
    if (!STAGE1_EDIT_ROLES.includes(r as UserRole)) {
      return deny('دورك لا يسمح بتعديل هذه الطلبية.');
    }
    if (r === 'sales_rep') {
      if (opts.isOwner === false) return deny('لا يمكنك تعديل طلبية تابعة لمندوب آخر.');
      if (opts.branchMatch === false) return deny('لا يمكنك تعديل طلبية تابعة لفرع آخر.');
    }
    return allow(false, false);
  }

  // ── انتظار الإدارة: المشرف/مدير الفرع ما زال مسموح له، المندوب لا.
  if (state === 'PendingManagementApproval') {
    if (isTop) return allow(false, false);
    if (r === 'supervisor' || r === 'branch_manager') return allow(false, false);
    if (r === 'sales_rep') return deny('الطلبية اجتازت مرحلة المشرف — التعديل يتطلب إعادة فتح من المشرف أو الإدارة.');
    return deny('دورك لا يسمح بتعديل الطلبية في مرحلة انتظار الإدارة.');
  }

  // ── بعد الاعتماد النهائي وقبل إنشاء أمر البيع:
  //    الحجز قد يكون قيد التنفيذ → أي تعديل يبطل التحقق من المخزون.
  if (
    state === 'ManagementApproved' ||
    state === 'CheckingInventory' ||
    state === 'StockReserved' ||
    state === 'WaitingForStock' ||
    state === 'PartiallyAvailable' ||
    state === 'SyncFailed'
  ) {
    const needsResync = state === 'StockReserved';
    if (isTop) {
      if (opts.canEditFinalApproved) return allow(false, needsResync);
      return deny('تم الاعتماد النهائي — فعّل إذن «تعديل بعد الاعتماد النهائي» من الصلاحيات أولاً.', true, needsResync);
    }
    if (r === 'supervisor' || r === 'branch_manager') {
      return deny('تم الاعتماد النهائي — التعديل بعد هذه النقطة للإدارة فقط.', true, needsResync);
    }
    return deny('تم الاعتماد النهائي — لا يمكن للمندوب تعديل الطلبية بعد اعتماد الإدارة.', true, needsResync);
  }

  // ── أمر البيع منشأ في Dynamics:
  //    • قبل إصدار الفاتورة → ممكن بـ«تعديل بعد التنفيذ» + إعادة مزامنة.
  //    • الفاتورة قيد الإصدار أو صادرة → مستند مالي، لا تعديل مباشر إطلاقاً.
  if (state === 'InvoicePending' || state === 'Invoiced') {
    if (isTop) {
      return deny(
        `الفاتورة ${label} في Dynamics — مستند مالي؛ التعديل يتم بأمر تعديل (Change Order) من النظام المالي فقط.`,
        true,
        true,
      );
    }
    return deny(`الطلبية منفذة والفاتورة ${label} — لا تُعدّل من الواجهة. راجع الإدارة.`, true, true);
  }

  if (state === 'D365OrderCreated') {
    if (isTop && opts.canEditExecutedOrders) return allow(false, true);
    if (isTop) return deny('أمر البيع منشأ في Dynamics — فعّل إذن «تعديل بعد التنفيذ» من الصلاحيات أولاً.', true, true);
    return deny('أمر البيع منشأ في Dynamics — لا يُعدّل من الواجهة. راجع الإدارة.', true, true);
  }

  return deny('حالة غير معروفة — لا يُسمح بالتعديل.');
}

/* ══════════════════════════════════════════════════════════════════════
   5) الإرسال إلى Dynamics + إصدار الفاتورة (بوابات إلزامية)
   ══════════════════════════════════════════════════════════════════════ */

export interface GateCheck {
  allowed: boolean;
  reason: string;
}

/**
 * بوابة الإرسال إلى Dynamics: **لا إرسال قبل الاعتماد النهائي**.
 * تُستدعى قبل أي fetch إلى Power Automate.
 */
export function canDispatchToDynamics(state: OrderLifecycleState, approval: { stage2ApprovedBy?: string | null; stage2ApprovedAt?: string | null }): GateCheck {
  if (state === 'Rejected' || state === 'Cancelled' || state === 'Completed') {
    return { allowed: false, reason: `الطلبية ${ORDER_LIFECYCLE[state].label} — لا تُرسل إلى Dynamics.` };
  }
  const reach = canReachManagementApproved(state === 'ManagementApproved' ? 'PendingManagementApproval' : state, approval);
  if (state === 'ManagementApproved') {
    if (!approval.stage2ApprovedBy || !approval.stage2ApprovedAt) {
      return { allowed: false, reason: 'اعتماد الإدارة غير مسجّل — لا يُنشأ أمر بيع في Dynamics قبل الاعتماد النهائي.' };
    }
    return { allowed: true, reason: '' };
  }
  if (ORDER_LIFECYCLE[state].finalApproved) return { allowed: true, reason: '' };
  if (!reach.ok && state !== 'PendingManagementApproval' && state !== 'Submitted' && state !== 'PendingSupervisorApproval' && state !== 'Draft') {
    return { allowed: false, reason: reach.reason };
  }
  return { allowed: false, reason: 'لا يُرسل الطلب إلى Dynamics قبل الاعتماد النهائي من الإدارة.' };
}

/**
 * بوابة الفاتورة: **لا فاتورة قبل الاعتماد النهائي + نجاح الحجز**.
 * (تأكيد الطلب / Proforma مسموح — الفاتورة المالية لا.)
 */
export function canIssueInvoice(state: OrderLifecycleState, reservation: { status?: string | null } = {}): GateCheck {
  if (!ORDER_LIFECYCLE[state].finalApproved) {
    return { allowed: false, reason: 'لا تُصدر فاتورة قبل الاعتماد النهائي من الإدارة.' };
  }
  const res = String(reservation.status || '').toLowerCase();
  if (res === 'failed') return { allowed: false, reason: 'تعذر حجز المخزون — لا تُصدر فاتورة لطلبية لم يُحجز مخزونها.' };
  if (res === 'released') return { allowed: false, reason: 'حُرّر الحجز — لا تُصدر فاتورة.' };
  if (state === 'WaitingForStock' || state === 'PartiallyAvailable') {
    return { allowed: false, reason: 'التوفر غير مكتمل — لا تُصدر فاتورة قبل اكتمال الحجز.' };
  }
  if (state === 'CheckingInventory' || state === 'ManagementApproved') {
    return { allowed: false, reason: 'لم يكتمل حجز المخزون بعد — لا تُصدر فاتورة.' };
  }
  if (state === 'SyncFailed') return { allowed: false, reason: 'تعذر تنفيذ الطلب — لا تُصدر فاتورة قبل معالجة الخطأ.' };
  if (state === 'Rejected' || state === 'Cancelled' || state === 'Completed') {
    return { allowed: false, reason: `الطلبية ${ORDER_LIFECYCLE[state].label} — لا تُصدر فاتورة.` };
  }
  return { allowed: true, reason: '' };
}

/* ══════════════════════════════════════════════════════════════════════
   6) الجسر مع الحالات العربية القديمة (لا نكسر أي واجهة موجودة)
   ══════════════════════════════════════════════════════════════════════ */

const SUPERVISOR_STATUSES = ['مسودة', 'قيد مراجعة المشرف', 'معلقة بانتظار اعتماد الفرع', 'قيد المراجعة'];
const CLOSED_STATUSES = ['تم التسليم', 'إغلاق الطلبية'];
const PREP_STATUSES = ['جاري التجهيز', 'جاري تحضير المنتجات', 'تم وصول المنتجات', 'معتمدة', 'معتمدة ومصروفة من المخزن'];

export interface LifecycleInput {
  status?: OrderStatus | string | null;
  /** الحالة الصريحة لو متسجّلة (مصدر الحقيقة الأول). */
  lifecycleState?: OrderLifecycleState | string | null;
  dynamicsOrderNo?: string | null;
  dynamicsStatus?: string | null;
  dynamicsError?: string | null;
  dynamicsInvoiceNo?: string | null;
  reservationStatus?: string | null;
  stockCheckStatus?: string | null;
  supervisorApprovedAt?: string | null;
  managementApprovedAt?: string | null;
  cancelledAt?: string | null;
}

/**
 * اشتقاق الحالة الحالية. الأولوية:
 *  1) حالات الرفض/الإلغاء/الإغلاق من الحالة العربية (حالات نهائية مطلقة)
 *  2) الحالة الصريحة `lifecycleState` لو مسجّلة وصالحة
 *  3) اشتقاق من الأعلام (Dynamics / الحجز / المخزون)
 *  4) الحالة العربية
 */
export function deriveLifecycle(input: LifecycleInput): OrderLifecycleState {
  const s = String(input?.status || '').trim();

  // 1) terminal statuses
  if (s === 'ملغاة') return 'Cancelled';
  if (s === 'مرفوضة / ملغاة') return 'Rejected';
  if (CLOSED_STATUSES.includes(s)) return 'Completed';
  if (s === 'مرتجع' || s === 'مرتجع جزئي') return 'Completed';

  // 2) explicit
  if (isLifecycleState(input.lifecycleState)) return input.lifecycleState;

  const dynErr = String(input.dynamicsError || '').trim();
  const dynStatus = String(input.dynamicsStatus || '').toLowerCase().trim();
  const resv = String(input.reservationStatus || '').toLowerCase().trim();
  const stock = String(input.stockCheckStatus || '').toLowerCase().trim();

  // 3) flags — الخطأ في التكامل بيوقف الطلبية في SyncFailed قبل إنشاء أمر البيع
  if (input.dynamicsOrderNo && input.dynamicsInvoiceNo) return 'Invoiced';
  if (dynStatus === 'failed' && dynErr && !input.dynamicsOrderNo) return 'SyncFailed';
  if (input.dynamicsOrderNo) return 'D365OrderCreated';
  if (resv === 'reserved') return 'StockReserved';
  if (resv === 'failed') return 'SyncFailed';
  if (stock === 'waiting') return 'WaitingForStock';
  if (stock === 'partial') return 'PartiallyAvailable';
  if (stock === 'checking') return 'CheckingInventory';
  if (input.managementApprovedAt) return 'ManagementApproved';
  if (input.supervisorApprovedAt && !input.managementApprovedAt) return 'PendingManagementApproval';

  // 4) arabic status
  if (s === 'مسودة') return 'Draft';
  if (SUPERVISOR_STATUSES.includes(s)) return 'PendingSupervisorApproval';
  if (s === 'في انتظار اعتماد الإدارة') return 'PendingManagementApproval';
  if (s === 'معتمدة' || s === 'معتمدة ومصروفة من المخزن') return 'ManagementApproved';
  if (PREP_STATUSES.includes(s)) return 'CheckingInventory';
  if (s === 'قيد التوصيل') return input.dynamicsInvoiceNo ? 'Invoiced' : 'D365OrderCreated';
  return 'PendingSupervisorApproval';
}

/** الحالة العربية المقابلة — للواجهات القديمة ولحفظ الصف. */
export function statusForLifecycle(state: OrderLifecycleState): OrderStatus {
  switch (state) {
    case 'Draft':
      return 'مسودة';
    case 'Submitted':
    case 'PendingSupervisorApproval':
      return 'قيد مراجعة المشرف';
    case 'PendingManagementApproval':
      return 'في انتظار اعتماد الإدارة';
    case 'ManagementApproved':
      return 'معتمدة';
    case 'CheckingInventory':
    case 'D365OrderCreated':
    case 'InvoicePending':
      return 'جاري التجهيز';
    case 'StockReserved':
      return 'معتمدة ومصروفة من المخزن';
    case 'WaitingForStock':
    case 'PartiallyAvailable':
      return 'جاري تحضير المنتجات';
    case 'Invoiced':
      return 'قيد التوصيل';
    case 'Completed':
      return 'إغلاق الطلبية';
    case 'Rejected':
      return 'مرفوضة / ملغاة';
    case 'Cancelled':
      return 'ملغاة';
    case 'SyncFailed':
      return 'قيد المراجعة';
    default:
      return 'قيد مراجعة المشرف';
  }
}

/**
 * الحالة الصريحة المقابلة لحالة عربية معيّنة.
 * بتُستخدم لما `status` يتغيّر يدوياً عشان `lifecycleState` ما يفضلش قديم
 * (مثلاً طلبية ملغاة ولسه مسجّلة ManagementApproved).
 * بترجّع `undefined` لو الحالة مش معروفة — ساعتها بنسيب الحالة زي ما هي.
 */
export function lifecycleForStatus(
  status: OrderStatus | string | null | undefined,
  input: { dynamicsInvoiceNo?: string | null } = {},
): OrderLifecycleState | undefined {
  const s = String(status || '').trim();
  switch (s) {
    case 'مسودة':
      return 'Draft';
    case 'قيد مراجعة المشرف':
    case 'معلقة بانتظار اعتماد الفرع':
    case 'قيد المراجعة':
      return 'PendingSupervisorApproval';
    case 'في انتظار اعتماد الإدارة':
      return 'PendingManagementApproval';
    case 'معتمدة':
    case 'معتمدة ومصروفة من المخزن':
      return 'ManagementApproved';
    case 'جاري تحضير المنتجات':
      return 'PartiallyAvailable';
    case 'تم وصول المنتجات':
      return 'StockReserved';
    case 'جاري التجهيز':
      return 'CheckingInventory';
    case 'قيد التوصيل':
      return input.dynamicsInvoiceNo ? 'Invoiced' : 'D365OrderCreated';
    case 'تم التسليم':
    case 'إغلاق الطلبية':
    case 'مرتجع':
    case 'مرتجع جزئي':
      return 'Completed';
    case 'مرفوضة / ملغاة':
      return 'Rejected';
    case 'ملغاة':
      return 'Cancelled';
    default:
      return undefined;
  }
}

/** مفتاح المرحلة في شاشة الأوامر الحالية (نفس قيم `StageKey`). */
export function stageKeyFor(state: OrderLifecycleState): 'supervisor' | 'admin' | 'prep' | 'delivery' | 'closed' | 'cancelled' {
  switch (state) {
    case 'Draft':
    case 'Submitted':
    case 'PendingSupervisorApproval':
      return 'supervisor';
    case 'PendingManagementApproval':
      return 'admin';
    case 'ManagementApproved':
    case 'CheckingInventory':
    case 'StockReserved':
    case 'WaitingForStock':
    case 'PartiallyAvailable':
    case 'SyncFailed':
    case 'D365OrderCreated':
    case 'InvoicePending':
      return 'prep';
    case 'Invoiced':
      return 'delivery';
    case 'Completed':
      return 'closed';
    case 'Rejected':
    case 'Cancelled':
      return 'cancelled';
    default:
      return 'supervisor';
  }
}

/** هل الحالة العربية دي تعني أن الإدارة اعتمدت فعلاً؟ */
export function isFinalApprovedStatus(status: OrderStatus | string | null | undefined): boolean {
  const s = String(status || '');
  return ['معتمدة', 'معتمدة ومصروفة من المخزن', 'تم التسليم', 'إغلاق الطلبية'].includes(s);
}

/* ══════════════════════════════════════════════════════════════════════
   7) سجل الاعتماد (Approval Trail)
   ══════════════════════════════════════════════════════════════════════ */

export interface ApprovalEvent {
  stage: ApprovalStage;
  decision: 'approved' | 'rejected' | 'sent_back';
  byId: string;
  byName: string;
  role: string;
  /** تاريخ ووقت الموافقة بالضبط (ISO). */
  at: string;
  note?: string;
  /** الحالة قبل وبعد — لتوثيق أن الانتقال كان من الحالة الصحيحة. */
  fromState?: OrderLifecycleState;
  toState?: OrderLifecycleState;
}

export function appendApprovalEvent(
  trail: ApprovalEvent[] | null | undefined,
  event: ApprovalEvent,
): ApprovalEvent[] {
  const list = Array.isArray(trail) ? [...trail] : [];
  // منع التكرار بالضغط المزدوج على زر الاعتماد
  const dup = list.some(
    (e) => e.stage === event.stage && e.at === event.at && e.byId === event.byId && e.decision === event.decision,
  );
  if (dup) return list;
  list.push(event);
  list.sort((a, b) => String(a.at).localeCompare(String(b.at)));
  return list;
}

/**
 * آخر قرار لإدارة الطلبية — ويتُرجَع فقط لو كان **موافقة**.
 * (لو آخر قرار رفض، فالموافقة السابقة تعتبر ملغاة ولا تُعتمد.)
 */
export function hasManagementApproval(trail: ApprovalEvent[] | null | undefined): ApprovalEvent | null {
  return lastApprovedEvent(trail, 'management');
}

export function hasSupervisorApproval(trail: ApprovalEvent[] | null | undefined): ApprovalEvent | null {
  return lastApprovedEvent(trail, 'supervisor');
}

function lastApprovedEvent(
  trail: ApprovalEvent[] | null | undefined,
  stage: ApprovalStage,
): ApprovalEvent | null {
  if (!Array.isArray(trail) || trail.length === 0) return null;
  const events = trail
    .filter((e) => e && e.stage === stage)
    .slice()
    .sort((a, b) => String(a.at).localeCompare(String(b.at)));
  const last = events[events.length - 1];
  return last && last.decision === 'approved' ? last : null;
}

/* ══════════════════════════════════════════════════════════════════════
   8) ملخص للعرض في واجهة المندوب / لوحة الإدارة
   ══════════════════════════════════════════════════════════════════════ */

export interface RepOrderSummary {
  lifecycle: OrderLifecycleState;
  label: string;
  /** حالة موافقة المشرف (عربية). */
  supervisorApproval: string;
  /** حالة موافقة الإدارة (عربية). */
  managementApproval: string;
  /** هل يمكن التعديل + السبب. */
  edit: EditCheck;
  /** هل تُعرض كطلبية نشطة. */
  open: boolean;
}

export function buildRepOrderSummary(
  input: LifecycleInput & { role?: UserRole | string | null; editOptions?: EditOptions },
): RepOrderSummary {
  const lifecycle = deriveLifecycle(input);
  const supervisorDone = Boolean(input.supervisorApprovedAt);
  const managementDone = Boolean(input.managementApprovedAt) || ORDER_LIFECYCLE[lifecycle].finalApproved;

  let supervisorApproval: string;
  let managementApproval: string;

  if (lifecycle === 'Rejected' || lifecycle === 'Cancelled') {
    supervisorApproval = '—';
    managementApproval = '—';
  } else if (supervisorDone) {
    supervisorApproval = 'معتمدة ✅';
    managementApproval = managementDone ? 'معتمدة ✅' : 'في الانتظار';
  } else {
    supervisorApproval = lifecycle === 'Draft' ? 'لم تُرسل' : 'في الانتظار';
    managementApproval = 'في الانتظار';
  }

  return {
    lifecycle,
    label: ORDER_LIFECYCLE[lifecycle].label,
    supervisorApproval,
    managementApproval,
    edit: canEditOrder(lifecycle, input.role, input.editOptions),
    open: ORDER_LIFECYCLE[lifecycle].open,
  };
}

/* ══════════════════════════════════════════════════════════════════════
   9) Idempotency — منع تكرار الطلب في Dynamics
   ══════════════════════════════════════════════════════════════════════ */

/** معرّف طلب فريد لكل طلبية (Request ID) — يُعاد استخدامه في كل محاولة. */
export function buildRequestId(orderId: string): string {
  const base = String(orderId || '').trim().replace(/[^A-Za-z0-9_-]/g, '');
  return `DRMRQ-${base || 'UNKNOWN'}`;
}

/** مرجع فريد لكل سطر داخل الطلبية — يمنع تكرار السطر عند إعادة المحاولة. */
export function buildLineReference(requestId: string, lineIndex: number, itemNumber: string): string {
  const item = String(itemNumber || '').trim().replace(/[^A-Za-z0-9_-]/g, '');
  return `${requestId}-L${String(lineIndex + 1).padStart(3, '0')}-${item}`;
}
