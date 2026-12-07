import type { UserRole } from '../types';

/**
 * الإدارة العليا — التعريف الوحيد في التطبيق.
 *
 * دي الأدوار اللي بتشوف أرصدة كل الفروع والمخازن، وبتتنقل بين القطاعات،
 * وبتدير إعدادات النظام. أي دور تاني (مندوب / مشرف / مدير فرع / أمين مخزن /
 * مستشار قانوني) بيتحصر على فرعه وقطاعه.
 */
export const ADMIN_LEVEL_ROLES: ReadonlySet<string> = new Set<UserRole>([
  'admin',
  'developer',
  'technical_support',
]);

/** هل الدور من الإدارة العليا؟ (admin | developer | technical_support) */
export function isAdminLevelRole(role?: string | null): boolean {
  return Boolean(role) && ADMIN_LEVEL_ROLES.has(String(role));
}
