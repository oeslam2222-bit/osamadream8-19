/**
 * سياسة المخزون التلقائي — تعطيل خصم وتحديث كميات الأصناف تلقائياً.
 *
 * السبب التشغيلي: لا تتوفر حالياً صلاحية سحب رصيد الأصناف اليومي من Dynamics 365،
 * لذلك تبقى الكميات الظاهرة مرجعية فقط (أو صفرية) ولا يجوز أن توقف إضافة
 * الأصناف للسلة، أو تمنع اعتماد الطلبات، أو تُخصم/تُعاد تلقائياً عند الإنشاء
 * أو الاعتماد أو الرفض أو المرتجعات.
 */
export const AUTO_STOCK_SYNC_DISABLED = true;

/** هل يُسمح بمنع إضافة صنف أو اعتماد طلبية بسبب رصيد المخزون؟ */
export function shouldBlockByStock(): boolean {
  return !AUTO_STOCK_SYNC_DISABLED;
}

/**
 * فرض توفر المخزون عند الطلب — مستقل عن تعطيل تحديث الأرصدة تلقائياً.
 *
 * السبب: المستخدم يحدّث رصيد الشيت يومياً مانويل، لذا الرصيد مرجع موثوق.
 * نريد منع إنشاء طلبية (أو إضافة صنف) لو الرصيد صفر (كرتونة/قطعة/طقم)
 * أو لو الكمية المطلوبة تتجاوز الرصيد المتاح — بدون تفعيل خصم/حجز تلقائي.
 */
export const STOCK_AVAILABILITY_ENFORCEMENT_ENABLED = true;

/** هل نفرض توفر المخزون (منع الطلب عند 0 أو تجاوز الرصيد)؟ */
export function shouldEnforceStockAvailability(): boolean {
  return STOCK_AVAILABILITY_ENFORCEMENT_ENABLED;
}

/** هل تُخصم/تُحجز/تُسترجع كميات الأصناف تلقائياً مع الطلبات والمرتجعات؟ */
export function shouldMutateStockOnOrders(): boolean {
  return !AUTO_STOCK_SYNC_DISABLED;
}

/** هل تُعلّم الطلبية بنواقص مخزن أكتوبر بناءً على الرصيد الصفري؟ */
export function shouldFlagZeroStockShortage(): boolean {
  return !AUTO_STOCK_SYNC_DISABLED;
}
