import { describe, expect, it } from 'vitest';
import { describeDispatchStatus, formatPriceDifference } from '../services/d365DispatchStatus';

/** الحالات المعروضة للمندوب: بانتظار الاعتماد / جاري الإرسال / تم SOxxxx / فشل / غير متوفر. */

describe('describeDispatchStatus', () => {
  it('مفيش صف ولسه ما اعتمدتش → بانتظار الاعتماد', () => {
    const view = describeDispatchStatus({ invoiceApproved: false });
    expect(view.key).toBe('awaiting_approval');
    expect(view.label).toBe('بانتظار الاعتماد');
  });

  it('معتمدة ومفيش صف → لم يُرسل بعد', () => {
    expect(describeDispatchStatus({ invoiceApproved: true }).key).toBe('not_sent');
  });

  it('RTL states: جاري الإرسال / تم SO / فشل / مراجعة', () => {
    expect(describeDispatchStatus({ queueStatus: 'sending' }).label).toBe('جاري الإرسال');
    expect(describeDispatchStatus({ queueStatus: 'pending' }).label).toBe('في طابور الإرسال');
    expect(describeDispatchStatus({ queueStatus: 'sent', salesOrder: 'SO000123' }).label).toBe('تم SO000123');
    expect(describeDispatchStatus({ queueStatus: 'failed' }).label).toBe('فشل');
    expect(describeDispatchStatus({ queueStatus: 'needs_review' }).key).toBe('needs_review');
  });

  it('needs_review بياخد الأولوية على "غير متوفر"', () => {
    const view = describeDispatchStatus({
      queueStatus: 'needs_review',
      stockUnavailable: true,
      errorMessage: 'انتهت المهلة',
    });
    expect(view.key).toBe('needs_review');
    expect(view.detail).toBe('انتهت المهلة');
  });

  it('الرصيد غير متوفر → غير متوفر', () => {
    const view = describeDispatchStatus({ invoiceApproved: true, stockUnavailable: true });
    expect(view.key).toBe('out_of_stock');
    expect(view.label).toBe('غير متوفر');
  });

  it('تم الإرسال مع إجمالي مختلف → يحسب فرق السعر', () => {
    const view = describeDispatchStatus({
      queueStatus: 'sent',
      salesOrder: 'SO1',
      orderTotal: 1250,
      estimatedTotal: 1300,
    });
    expect(view.priceDifference).toBe(-50);
    expect(formatPriceDifference(view.priceDifference)).toBe('-50.00 ج.م');
    expect(formatPriceDifference(30)).toBe('+30.00 ج.م');
    expect(formatPriceDifference(0)).toBe('');
  });
});
