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
