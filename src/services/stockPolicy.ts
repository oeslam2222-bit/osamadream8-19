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

/** هل تُخصم/تُحجز/تُسترجع كميات الأصناف تلقائياً مع الطلبات والمرتجعات؟ */
export function shouldMutateStockOnOrders(): boolean {
  return !AUTO_STOCK_SYNC_DISABLED;
}

/** هل تُعلّم الطلبية بنواقص مخزن أكتوبر بناءً على الرصيد الصفري؟ */
export function shouldFlagZeroStockShortage(): boolean {
  return !AUTO_STOCK_SYNC_DISABLED;
}

/**
 * سحب نواقص أكتوبر الفعلي (نقل رصيد من أكتوبر إلى الفرع) موقوف مؤقتًا:
 * النظام في وضع «تتبع فقط» — الشارة والتقارير وإكسل النواقص للمعرفة
 * والمتابعة، والرصيد الفعلي يأتي من رفع الإدارة من السيستم (نفس سياسة
 * `AUTO_STOCK_SYNC_DISABLED` أعلاه). التشغيل الفعلي للسحب محتاج رفع
 * رصيد يومي موثوق من Dynamics الأول.
 */
export const OCTOBER_SUPPLY_PULL_DISABLED = true;

/** هل يُنفَّذ سحب فعلي لنواقص أكتوبر (نقل رصيد بين المخازن)؟ */
export function shouldPullOctoberSupply(): boolean {
  return !OCTOBER_SUPPLY_PULL_DISABLED;
}

/**
 * هل يُمنع طلب كمية أكبر من المتاح بعد خصم حجوزات الطلبيات المعلقة؟
 *
 * نعم (قرار الإدارة): الحجز الناعم (`stockReservation`) بيخصم من متاح الفرع
 * وأكتوبر لكل المستخدمين من لحظة إنشاء الطلبية، فمندوبين ما يقدروش يحجزوا
 * نفس الكمية مرتين. الحجز بيتفك برفض/إلغاء الطلبية أو عند رفع الإدارة رصيدًا
 * جديدًا من السيستم (بداية فترة حجز جديدة). الخصم الفعلي من الرصيد نفسه
 * لسه يدوي من الإدارة — `AUTO_STOCK_SYNC_DISABLED` زي ما هو للخصم التلقائي.
 */
export function shouldEnforceReservations(): boolean {
  return true;
}
