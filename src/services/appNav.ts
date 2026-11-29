/**
 * تنقل موحد بين صفحات التطبيق من أي مكان (إشعار، بوب أوب، كارت...)
 * App.tsx بيسمع الحدث dream:navigate ويفتح الصفحة / بروفايل العميل.
 */
export const openCustomerProfile = (customerId: string) => {
  if (!customerId || typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent('dream:navigate', { detail: { tab: 'customers', customerId } }));
};

/** فتح صفحة (ومعاها صفحة فرعية لو موجودة، زي توقع التحصيل جوه التحصيل) */
export const openAppTab = (tab: string, sub?: string) => {
  if (typeof window === 'undefined') return;
  if (sub) {
    try { sessionStorage.setItem(`dream:sub:${tab}`, sub); } catch { /* ignore */ }
  }
  window.dispatchEvent(new CustomEvent('dream:navigate', { detail: { tab, sub } }));
};
