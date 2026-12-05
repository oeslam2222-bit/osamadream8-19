import { describe, it, expect } from 'vitest';
import {
  PAGE_H,
  PAGE_W,
  buildCoverHtml,
  buildGridPageHtml,
  esc,
  gridMetrics,
  sectorLabel,
  type CatalogLayoutItem,
} from '../services/catalogPdfLayout';

const item = (over: Partial<CatalogLayoutItem> = {}): CatalogLayoutItem => ({
  name: 'لمبة ليد 9 وات أبيض',
  code: '1000067',
  unifiedCode: 'U-1000067',
  brand: 'فيلوبس',
  group: 'إضاءة',
  dataUrl: 'data:image/png;base64,AAA',
  ...over,
});

const GAP = 14;
const PAD = 18;
const HEAD_H = 62;
const FOOT_H = 34;

describe('كتالوج PDF — حسابات التخطيط', () => {
  it('6 أصناف: عمودان و3 صفوف والكروت جوه حدود الصفحة', () => {
    const m = gridMetrics(6);
    expect(m.cols).toBe(2);
    expect(m.rows).toBe(3);
    // العرض: الكروت + الفواصل جوه هامش الصفحة
    expect(m.cardW * m.cols + GAP * (m.cols - 1)).toBeLessThanOrEqual(PAGE_W - PAD * 2);
    // الارتفاع: آخر صف ما يتعداش الفوتر
    const gridBottom = m.top + m.cardH * m.rows + GAP * (m.rows - 1);
    expect(gridBottom).toBeLessThanOrEqual(PAGE_H - PAD - FOOT_H - 8);
    expect(m.imgH).toBeGreaterThan(120);
  });

  it('9 أصناف: 3 أعمدة والكروت برضه جوه الصفحة', () => {
    const m = gridMetrics(9);
    expect(m.cols).toBe(3);
    expect(m.cardW * m.cols + GAP * (m.cols - 1)).toBeLessThanOrEqual(PAGE_W - PAD * 2);
    const gridBottom = m.top + m.cardH * m.rows + GAP * (m.rows - 1);
    expect(gridBottom).toBeLessThanOrEqual(PAGE_H - PAD - FOOT_H - 8);
    expect(m.imgH).toBeGreaterThan(120);
    // الهيدر + مسافة الشبكة فوق أول كارت
    expect(m.top).toBe(PAD + HEAD_H + 14);
  });

  it('مساحة الصورة أصغر في وضع 9 أصناف (عمود زيادة)', () => {
    expect(gridMetrics(9).cardW).toBeLessThan(gridMetrics(6).cardW);
    expect(gridMetrics(9).imgH).toBeGreaterThan(0);
  });
});

describe('كتالوج PDF — الغلاف', () => {
  it('الموزايك 6 صور كحد أقصى', () => {
    const html = buildCoverHtml({
      sector: 'home',
      itemCount: 1260,
      dateLabel: '5 ديسمبر 2026',
      subtitle: 'الأصناف المتاحة حالياً',
      mosaic: Array.from({ length: 10 }, () => 'data:image/png;base64,AAA'),
    });
    expect((html.match(/<img /g) || []).length).toBe(6 + 1); // 6 صور + اللوجو
    expect(html).toContain('1,260'); // رقم عربي بلاتيني بفواصل
  });

  it('كل قطاع له لونه واسمه: المنزلي أزرق والكهرباء ذهبي', () => {
    const home = buildCoverHtml({ sector: 'home', itemCount: 1, dateLabel: 'x', subtitle: 's', mosaic: [] });
    const elec = buildCoverHtml({ sector: 'electrical', itemCount: 1, dateLabel: 'x', subtitle: 's', mosaic: [] });
    expect(home).toContain('القطاع المنزلي');
    expect(home).toContain('#2563eb');
    expect(elec).toContain('قطاع الكهرباء');
    expect(elec).toContain('#f59e0b');
    expect(sectorLabel('all')).toBe('كل القطاعات');
  });

  it('لو الكتالوج مقسّم أجزاء يظهر رقم الجزء', () => {
    const html = buildCoverHtml({
      sector: 'electrical',
      itemCount: 240,
      dateLabel: 'x',
      subtitle: 's',
      mosaic: [],
      partLabel: 'الجزء 2 من 3',
    });
    expect(html).toContain('الجزء 2 من 3');
  });
});

describe('كتالوج PDF — صفحة الشبكة', () => {
  it('الترقيم المسلسل بيكمّل بين الصفحات', () => {
    const html = buildGridPageHtml({
      sector: 'home',
      items: [item(), item(), item()],
      perPage: 6,
      pageNumber: 4,
      totalPages: 9,
      startIndex: 6,
    });
    expect(html).toContain('>07<');
    expect(html).toContain('>09<');
    expect(html).toContain('صفحة 4 من 9');
  });

  it('يستخدم لون القطاع في الشريط والشارات', () => {
    const html = buildGridPageHtml({
      sector: 'electrical',
      items: [item()],
      perPage: 6,
      pageNumber: 2,
      totalPages: 3,
    });
    expect(html).toContain('#f59e0b');
    expect(html).toContain('قطاع الكهرباء');
  });

  it('اسم القسم يظهر في الهيدر لو الصفحة كلها قسم واحد', () => {
    const html = buildGridPageHtml({
      sector: 'home',
      items: [item({ group: 'إضاءة' })],
      perPage: 6,
      pageNumber: 2,
      totalPages: 2,
      groupLabel: 'إضاءة',
    });
    expect(html).toContain('>إضاءة<');
  });

  it('السعر ما يظهرش خالص لو مفيش priceText (الافتراضي للعميل)', () => {
    const noPrice = buildGridPageHtml({ sector: 'home', items: [item()], perPage: 6, pageNumber: 2, totalPages: 2 });
    expect(noPrice).not.toContain('ج.م');
    const withPrice = buildGridPageHtml({
      sector: 'home',
      items: [item({ priceText: '1,300 ج.م / طقم' })],
      perPage: 6,
      pageNumber: 2,
      totalPages: 2,
    });
    expect(withPrice).toContain('1,300 ج.م / طقم');
  });

  it('اسم فيه رموز HTML بيتعمله escape (مفيش HTML injection)', () => {
    const html = buildGridPageHtml({
      sector: 'home',
      items: [item({ name: '<script>alert(1)</script>' })],
      perPage: 6,
      pageNumber: 2,
      totalPages: 2,
    });
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
    expect(esc('a&b"c')).toBe('a&amp;b&quot;c');
  });

  it('الاسم الطويل بينزل بخط أصغر بدل ما يتقطع', () => {
    const short = buildGridPageHtml({ sector: 'home', items: [item({ name: 'لمبة' })], perPage: 6, pageNumber: 2, totalPages: 2 });
    const long = buildGridPageHtml({
      sector: 'home',
      items: [item({ name: 'طقم أدوات كهربائية منزلي متكامل '.repeat(3) })],
      perPage: 6,
      pageNumber: 2,
      totalPages: 2,
    });
    expect(short).toContain('font-size:14.5px');
    expect(long).toContain('font-size:12px');
  });
});
