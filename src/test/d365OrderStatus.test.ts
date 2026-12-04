import { describe, expect, it } from 'vitest';
import {
  describeD365OrderStatus,
  formatDynamicsUploadLine,
  isD365StatusRegression,
  isUploadedToDynamics,
  normalizeD365OrderStatus,
} from '../services/d365OrderStatus';

describe('تتبّع أمر البيع في Dynamics بعد الرفع', () => {
  it('يترجم قيم D365 لحالة موحّدة', () => {
    expect(normalizeD365OrderStatus('Open order')).toBe('open');
    expect(normalizeD365OrderStatus('Backorder')).toBe('open');
    expect(normalizeD365OrderStatus('Delivered')).toBe('delivered');
    expect(normalizeD365OrderStatus('Invoiced')).toBe('invoiced');
    expect(normalizeD365OrderStatus('Canceled')).toBe('canceled');
    expect(normalizeD365OrderStatus('Cancelled')).toBe('canceled');
    expect(normalizeD365OrderStatus('')).toBeNull();
    expect(normalizeD365OrderStatus('weird')).toBeNull();
  });

  it('يعرض النص العربي المطلوب لكل حالة', () => {
    expect(describeD365OrderStatus('open')?.label).toBe('تم الرفع · قيد التجهيز');
    expect(describeD365OrderStatus('delivered')?.label).toBe('تم التسليم');
    expect(describeD365OrderStatus('invoiced')?.label).toBe('تمت الفوترة');
    expect(describeD365OrderStatus('canceled')?.label).toBe('ملغاة في Dynamics');
    expect(describeD365OrderStatus(null)).toBeNull();
  });

  it('يمنع الرجوع للخلف ولا يحرّك الملغاة', () => {
    expect(isD365StatusRegression('delivered', 'open')).toBe(true);
    expect(isD365StatusRegression('open', 'delivered')).toBe(false);
    expect(isD365StatusRegression('canceled', 'invoiced')).toBe(true);
    expect(isD365StatusRegression(null, 'open')).toBe(false);
  });

  it('سطر الرفع الدائم على الفاتورة', () => {
    expect(formatDynamicsUploadLine('SO022801')).toBe('تم الرفع على Dynamics · SO022801');
    expect(formatDynamicsUploadLine(null)).toBe('تم الرفع على Dynamics');
  });

  it('أمر مرفوع = ممنوع إلغاء من التطبيق', () => {
    expect(isUploadedToDynamics({ dynamicsOrderNo: 'SO022801' })).toBe(true);
    expect(isUploadedToDynamics({ d365Status: 'open' })).toBe(true);
    expect(isUploadedToDynamics({ dynamicsOrderNo: null, d365Status: null })).toBe(false);
  });
});
