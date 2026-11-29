import type { CustomerVisit } from '../types';

export interface VisitFlags { collection: boolean; order: boolean; ret: boolean }

/** نتيجة الزيارة: تحصيل / أمر بيع / مرتجع (ممكن أكتر من واحدة في نفس الزيارة) */
export const visitFlags = (v: CustomerVisit): VisitFlags => {
  const t = String(v.type || '');
  const o = String((v as any).outcome || '');
  return {
    ret: !!v.isReturn || t.includes('مرتجع') || o.includes('مرتجع'),
    collection: (Number(v.collectedAmount) || 0) > 0 || t.includes('تحصيل') || o === 'تم التحصيل',
    order: (Number((v as any).orderAmount) || 0) > 0 || t.includes('بيع') || t.includes('طلبية') || o === 'تم عمل طلبية',
  };
};

export const isSuccessful = (f: VisitFlags) => f.collection || f.order || f.ret;

export const isCountedVisit = (v: CustomerVisit) =>
  !v.isArchived && v.status !== 'ملغاة' && v.status !== 'مجدولة';
