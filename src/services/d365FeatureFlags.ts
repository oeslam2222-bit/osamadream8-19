/**
 * فلاجات مؤقتة لميزات Dynamics — مخفية لحد ما نختبر دورة أمر بيع حقيقية على طلبية فعلية:
 * إنشاء من التطبيق ← تأكيد برقم SO من Dynamics ← تعديل/حذف/إضافة سطر واحد على الأقل.
 *
 * المطور بيشوف الميزات دايمًا (للاختبار)، وباقي الأدوار بيشوفوها لما الفلاج يتقلب لـ true
 * بعد التأكد إن الدورة شغالة. الإرسال والتأكيد والحكم المبسط في الفاتورة مش متأثرين.
 */
export const D365_EDIT_UI_ENABLED = false;
export const D365_OPEN_SYNC_UI_ENABLED = false;

/** واجهات تعديل/حذف/تحديث أمر البيع في Dynamics. */
export const canSeeD365EditUI = (role?: string | null): boolean =>
  D365_EDIT_UI_ENABLED || role === 'developer';

/**
 * تاب متابعة طلبيات Dynamics المفتوحة (المزامنة).
 * مقفول مؤقتًا للكل — **حتى المطور** — لحد ما فلو السطور المفتوحة يتربط بالتطبيق.
 * لإرجاعه: خلّي `D365_OPEN_SYNC_UI_ENABLED = true` (للكل)، أو رجّع `|| role === 'developer'`.
 */
export const canSeeD365OpenSyncUI = (_role?: string | null): boolean => D365_OPEN_SYNC_UI_ENABLED;
