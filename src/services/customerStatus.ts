import type { CustomerCommentKind, CustomerCommentRecord } from '../types';

/**
 * حالة العميل في التحصيل.
 *
 * الحالة بتتخزن في نفس سجل ملاحظة العميل (customer_comments.kind) اللي
 * الصفحة بتستخدمه بالفعل، فمفيش جدول جديد. القيم القديمة (defaulted / return /
 * note) فاضلة شغالة زي ما هي:
 *   defaulted → متعثر
 *   return    → مرتجع، في انتظار رفع الأمر
 *   note      → ملاحظة عامة (مش حالة)
 *
 * المؤكد والمحتمل بيدخلوا في المتوقع. باقي الحالات بتتعد وتتتابع بس.
 */
export type StatusFamily =
  | 'confirmed'
  | 'probable'
  | 'defaulted'
  | 'settlement'
  | 'board'
  | 'legal'
  | 'return';

export interface StatusDef {
  kind: string;
  family: StatusFamily;
  label: string;
  /** نص صغير تحت الحالة في الجدول (الحالة الفرعية). */
  sub?: string;
  includedInForecast: boolean;
  /** اللون من نظام كروت أسامة. */
  color: string;
  colorDark: string;
  /** مين يقدر يختارها: all = أي مستخدم، approver = مشرف/مدير فرع/إدارة، admin = إدارة بس. */
  who: 'all' | 'approver' | 'admin';
}

export const STATUS_DEFS: StatusDef[] = [
  { kind: 'confirmed', family: 'confirmed', label: 'مؤكد', includedInForecast: true, color: 'var(--kpi-collection, #0f9d6b)', colorDark: 'var(--kpi-collection-a, #047857)', who: 'all' },
  { kind: 'probable', family: 'probable', label: 'محتمل', includedInForecast: true, color: 'var(--kpi-warn, #d97706)', colorDark: 'var(--kpi-warn-a, #b45309)', who: 'all' },
  { kind: 'defaulted', family: 'defaulted', label: 'متعثر', includedInForecast: false, color: 'var(--kpi-debt, #e11d48)', colorDark: 'var(--kpi-debt-a, #be123c)', who: 'all' },
  { kind: 'settlement', family: 'settlement', label: 'تسوية', includedInForecast: false, color: 'var(--kpi-due, #0d9488)', colorDark: 'var(--kpi-due-a, #0f766e)', who: 'approver' },
  { kind: 'board', family: 'board', label: 'مجلس إدارة', includedInForecast: false, color: 'var(--kpi-promo, #7c3aed)', colorDark: 'var(--kpi-promo-a, #6d28d9)', who: 'admin' },
  { kind: 'legal_pending', family: 'legal', label: 'شؤون قانونية', sub: 'في انتظار التحويل', includedInForecast: false, color: '#b91c1c', colorDark: '#7f1d1d', who: 'approver' },
  { kind: 'legal_done', family: 'legal', label: 'شؤون قانونية', sub: 'تم التحويل', includedInForecast: false, color: '#991b1b', colorDark: '#450a0a', who: 'admin' },
  { kind: 'return', family: 'return', label: 'مرتجع', sub: 'في انتظار رفع أمر المرتجع', includedInForecast: false, color: '#64748b', colorDark: '#475569', who: 'approver' },
  { kind: 'return_issued', family: 'return', label: 'مرتجع', sub: 'صدر أمر المرتجع', includedInForecast: false, color: '#475569', colorDark: '#334155', who: 'approver' },
];

export const FAMILY_ORDER: StatusFamily[] = ['confirmed', 'probable', 'defaulted', 'settlement', 'board', 'legal', 'return'];

export const FAMILY_LABEL: Record<StatusFamily, string> = {
  confirmed: 'مؤكد',
  probable: 'محتمل',
  defaulted: 'متعثر',
  settlement: 'تسوية',
  board: 'مجلس إدارة',
  legal: 'شؤون قانونية',
  return: 'مرتجع',
};

const BY_KIND = new Map(STATUS_DEFS.map((d) => [d.kind, d]));

export function statusDefOf(comment?: Pick<CustomerCommentRecord, 'kind' | 'isArchived'> | null): StatusDef | null {
  if (!comment || comment.isArchived) return null;
  return BY_KIND.get(String(comment.kind)) || null;
}

export function familyColor(family: StatusFamily): { color: string; colorDark: string } {
  const def = STATUS_DEFS.find((d) => d.family === family)!;
  return { color: def.color, colorDark: def.colorDark };
}

export function canPickStatus(def: StatusDef, isAdmin: boolean, canApprove: boolean): boolean {
  if (def.who === 'all') return true;
  if (def.who === 'approver') return canApprove || isAdmin;
  return isAdmin;
}

/** الـ kind في الـ type القديم محدود بـ 3 قيم؛ الحالات الجديدة بتتخزن كنص عادي. */
export function asCommentKind(kind: string): CustomerCommentKind {
  return kind as CustomerCommentKind;
}

/** بدون حالة (أو ملاحظة عامة) = بيدخل في المتوقع زي ما هو. */
export function isIncludedInForecast(comment?: Pick<CustomerCommentRecord, 'kind' | 'isArchived'> | null): boolean {
  const def = statusDefOf(comment);
  return def ? def.includedInForecast : true;
}

export function statusGradient(def: Pick<StatusDef, 'color' | 'colorDark'>): string {
  return `linear-gradient(135deg, ${def.colorDark}, ${def.color})`;
}
