/**
 * تخطيط صفحات كتالوج العميل (PDF) — دوال نقية بتطلّع HTML بس (من غير أي مكتبة).
 * الغلاف + صفحات شبكة الصور. مفيش أرصدة ولا أرقام مخزون أبداً في الـ PDF،
 * والأسعار اختيارية.
 */

export type CatalogSector = 'home' | 'electrical' | 'all';

export interface CatalogLayoutItem {
  name: string;
  code?: string;
  unifiedCode?: string;
  brand?: string;
  /** اسم القسم/الصنف اللي البند تحته — بيتكتب في هيدر الصفحة لو الصفحة كلها قسم واحد */
  group?: string;
  /** صورة جاهزة (data URL) — الأصناف بدون صورة بتتشال قبل ما توصل هنا */
  dataUrl: string;
  /** نص السعر الجاهز للعرض (اختياري) */
  priceText?: string;
}

export const PAGE_W = 794;
export const PAGE_H = 1123;

// علامات تنصيص مفردة: الـ style attribute بيتحط بين علامات مزدوجة
const FONT = `Cairo,Tajawal,'Segoe UI',Tahoma,Arial,sans-serif`;

const THEMES: Record<
  CatalogSector,
  { main: string; deep: string; tint: string; label: string; onMain: string }
> = {
  home: { main: '#2563eb', deep: '#1d4ed8', tint: '#dbeafe', label: 'القطاع المنزلي', onMain: '#ffffff' },
  // النص الأبيض فوق الذهبي تباينه ضعيف (~2.2:1) — بنستخدم بني غامق بدلًا منه.
  electrical: { main: '#f59e0b', deep: '#b45309', tint: '#fef3c7', label: 'قطاع الكهرباء', onMain: '#3b2703' },
  all: { main: '#14b8a6', deep: '#0f766e', tint: '#ccfbf1', label: 'كل القطاعات', onMain: '#ffffff' },
};

export function sectorLabel(sector: CatalogSector): string {
  return THEMES[sector].label;
}

export function esc(value: string | undefined | null): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export interface CoverOptions {
  sector: CatalogSector;
  itemCount: number;
  dateLabel: string;
  /** سطر تحت العنوان، مثلاً: الأصناف المتاحة حالياً */
  subtitle: string;
  /** صور الموزاييك (حتى 6) */
  mosaic: string[];
  partLabel?: string;
  contactLine?: string;
  logoSrc?: string;
}

export function buildCoverHtml(o: CoverOptions): string {
  const t = THEMES[o.sector];
  const tiles = o.mosaic.slice(0, 6);
  const tilesHtml = tiles
    .map(
      (src) => `
      <div style="width:216px;height:176px;border-radius:20px;background:#ffffff;display:flex;align-items:center;justify-content:center;overflow:hidden;box-sizing:border-box;padding:12px;">
        <img src="${src}" alt="" style="max-width:100%;max-height:100%;object-fit:contain;display:block;" />
      </div>`
    )
    .join('');

  return `
  <div style="position:relative;width:${PAGE_W}px;height:${PAGE_H}px;overflow:hidden;box-sizing:border-box;direction:rtl;font-family:${FONT};color:#ffffff;background:linear-gradient(165deg,#0a1630 0%,#0f2a55 52%,#0b3b63 100%);">
    <div style="position:absolute;top:-170px;left:-150px;width:480px;height:480px;border-radius:50%;background:#ffffff;opacity:0.07;"></div>
    <div style="position:absolute;bottom:-210px;right:-170px;width:520px;height:520px;border-radius:50%;background:#14b8a6;opacity:0.14;"></div>
    <div style="position:absolute;top:210px;right:-90px;width:200px;height:200px;border-radius:50%;border:2px solid rgba(255,255,255,0.10);"></div>

    <div style="position:absolute;top:56px;right:56px;left:56px;display:flex;justify-content:space-between;align-items:center;">
      <div style="display:flex;align-items:center;gap:14px;">
        <img src="${esc(o.logoSrc || '/tantawy-brand-logo.svg')}" alt="" style="width:62px;height:62px;border-radius:16px;object-fit:contain;background:rgba(255,255,255,0.10);padding:6px;box-sizing:border-box;display:block;" />
        <div>
          <div style="font-size:26px;font-weight:900;line-height:1.2;">مجموعة الطنطاوي</div>
          <div style="font-size:13px;font-weight:700;color:#fbbf24;margin-top:3px;">دريم للتجارة والتوزيع</div>
        </div>
      </div>
      <div style="font-size:13px;font-weight:800;color:#cbd5e1;border:1px solid rgba(255,255,255,0.25);border-radius:999px;padding:7px 16px;">${esc(o.dateLabel)}</div>
    </div>

    <div style="position:absolute;top:238px;right:56px;left:56px;">
      <div style="display:inline-block;background:${t.main};color:${t.onMain};font-size:16px;font-weight:900;padding:8px 22px;border-radius:999px;">${esc(t.label)}</div>
      <div style="font-size:58px;font-weight:900;line-height:1.15;margin-top:22px;">كتالوج الأصناف</div>
      <div style="font-size:24px;font-weight:700;color:#e2e8f0;margin-top:10px;">${esc(o.subtitle)}</div>
      <div style="display:flex;gap:12px;margin-top:30px;">
        <div style="background:rgba(255,255,255,0.10);border:1px solid rgba(255,255,255,0.18);border-radius:16px;padding:12px 22px;">
          <div style="font-size:30px;font-weight:900;color:#fbbf24;line-height:1.1;">${o.itemCount.toLocaleString('en-US')}</div>
          <div style="font-size:13px;font-weight:700;color:#cbd5e1;margin-top:2px;">صنف بالصور</div>
        </div>
        ${o.partLabel ? `<div style="background:rgba(255,255,255,0.10);border:1px solid rgba(255,255,255,0.18);border-radius:16px;padding:12px 22px;display:flex;align-items:center;"><div style="font-size:16px;font-weight:900;">${esc(o.partLabel)}</div></div>` : ''}
      </div>
    </div>

    <div style="position:absolute;bottom:138px;right:56px;left:56px;display:flex;flex-wrap:wrap;gap:14px;justify-content:center;">
      ${tilesHtml}
    </div>

    <div style="position:absolute;bottom:44px;right:56px;left:56px;border-top:1px solid rgba(255,255,255,0.20);padding-top:14px;display:flex;justify-content:space-between;align-items:center;">
      <div style="font-size:13px;font-weight:800;color:#cbd5e1;">دريم طنطاوي — شركة دريم للتجارة والتوزيع</div>
      <div style="font-size:13px;font-weight:800;color:#fbbf24;">${esc(o.contactLine || '')}</div>
    </div>
  </div>`;
}

export interface GridPageOptions {
  sector: CatalogSector;
  items: CatalogLayoutItem[];
  perPage: 6 | 9;
  pageNumber: number;
  totalPages: number;
  /** رقم أول صنف في الصفحة (يكمّل الترقيم بين الصفحات) */
  startIndex?: number;
  /** قسم/صنف موحّد للصفحة — بيتكتب كشارة في الهيدر */
  groupLabel?: string;
  logoSrc?: string;
}

const PAD = 18;
const HEAD_H = 62;
const FOOT_H = 34;
const GAP = 14;

export function gridMetrics(perPage: 6 | 9) {
  const cols = perPage === 9 ? 3 : 2;
  const rows = 3;
  const top = PAD + HEAD_H + 14;
  const bottom = PAGE_H - PAD - FOOT_H - 8;
  const gridH = bottom - top;
  const cardH = Math.floor((gridH - GAP * (rows - 1)) / rows);
  const cardW = Math.floor((PAGE_W - PAD * 2 - GAP * (cols - 1)) / cols);
  // أبعاد كارت الصورة الجديد: 4px شريط لون + 8 هامش + صورة + 7 + اسم 46 + أكسنت + شرائح.
  const imgH = cardH - 4 - 8 - 7 - 46 - 8 - 56 - 8;
  return { cols, rows, top, cardW, cardH, imgH };
}

export function buildGridPageHtml(o: GridPageOptions): string {
  const t = THEMES[o.sector];
  const m = gridMetrics(o.perPage);
  const nameSize = o.perPage === 9 ? 12.5 : 14.5;
  const start = o.startIndex ?? 0;

  const cards = o.items
    .map((it, idx) => {
      const unified = (it.unifiedCode || '').replace('#', '').trim();
      // اسم طويل: نصغّر الخط شوية بدل ما يتقطع في المنتصف.
      const len = (it.name || '').length;
      const cardNameSize = len > 78 ? nameSize - 2.5 : len > 54 ? nameSize - 1.5 : nameSize;
      // رقم مسلسل بيكمّل بين الصفحات — بيدّي إحساس كتالوج مرقّم.
      const serial = String(start + idx + 1).padStart(2, '0');
      return `
      <div style="width:${m.cardW}px;height:${m.cardH}px;border:1px solid #e6ebf3;border-radius:20px;background:#ffffff;box-sizing:border-box;display:flex;flex-direction:column;position:relative;overflow:hidden;box-shadow:0 6px 16px rgba(15,23,42,0.06);">
        <div style="height:4px;flex:none;background:linear-gradient(90deg,${t.main} 0%,${t.deep} 100%);"></div>

        <div style="position:relative;margin:8px 8px 0;height:${m.imgH}px;border-radius:14px;background:linear-gradient(180deg,${t.tint} 0%,#ffffff 82%);border:1px solid #eef2f8;display:flex;align-items:center;justify-content:center;overflow:hidden;box-sizing:border-box;padding:10px;">
          <img src="${it.dataUrl}" alt="" style="max-width:100%;max-height:100%;object-fit:contain;display:block;" />
          <div style="position:absolute;top:7px;left:7px;min-width:26px;height:22px;padding:0 6px;border-radius:8px;background:${t.main};color:${t.onMain};font-size:11px;font-weight:900;display:flex;align-items:center;justify-content:center;box-sizing:border-box;letter-spacing:0.5px;">${serial}</div>
          ${
            it.brand
              ? `<div style="position:absolute;top:7px;right:7px;max-width:72%;background:#ffffff;color:${t.deep};font-size:10.5px;font-weight:900;padding:3px 9px;border-radius:999px;border:1px solid ${t.tint};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;box-sizing:border-box;">${esc(it.brand)}</div>`
              : ''
          }
        </div>

        <div style="padding:0 10px;margin-top:7px;flex:none;">
          <div style="height:46px;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;font-size:${cardNameSize}px;font-weight:900;color:#0b1220;text-align:center;line-height:1.4;">${esc(it.name)}</div>
          <div style="width:38px;height:3px;border-radius:999px;background:${t.main};opacity:0.85;margin:3px auto 0;"></div>
        </div>

        <div style="height:56px;display:flex;align-items:center;justify-content:center;align-content:center;gap:5px;flex-wrap:wrap;overflow:hidden;padding:0 8px 8px;box-sizing:border-box;">
          ${it.code ? `<span style="font-size:11px;font-weight:800;background:#f8fafc;color:#334155;padding:2px 8px;border-radius:7px;border:1px solid #e2e8f0;white-space:nowrap;">كود <b style="color:#0f172a;">${esc(it.code)}</b></span>` : ''}
          ${unified ? `<span style="font-size:11px;font-weight:900;background:#eef2ff;color:#4338ca;padding:2px 8px;border-radius:7px;border:1px solid #c7d2fe;white-space:nowrap;">#${esc(unified)}</span>` : ''}
          ${it.priceText ? `<span style="font-size:11.5px;font-weight:900;background:#ecfdf5;color:#047857;padding:2px 8px;border-radius:7px;border:1px solid #a7f3d0;white-space:nowrap;max-width:100%;overflow:hidden;text-overflow:ellipsis;box-sizing:border-box;">${esc(it.priceText)}</span>` : ''}
        </div>
      </div>`;
    })
    .join('');

  return `
  <div style="position:relative;width:${PAGE_W}px;height:${PAGE_H}px;overflow:hidden;box-sizing:border-box;direction:rtl;font-family:${FONT};background:#ffffff;padding:${PAD}px ${PAD}px;">
    <div style="height:${HEAD_H}px;box-sizing:border-box;border-radius:16px;background:linear-gradient(90deg,#0a1630 0%,#12305d 100%);padding:0 20px;display:flex;justify-content:space-between;align-items:center;">
      <div style="display:flex;align-items:center;gap:12px;">
        <img src="${esc(o.logoSrc || '/tantawy-brand-logo.svg')}" alt="" style="width:38px;height:38px;border-radius:10px;object-fit:contain;display:block;" />
        <div>
          <div style="font-size:19px;font-weight:900;color:#ffffff;line-height:1.2;">مجموعة الطنطاوي</div>
          <div style="font-size:11px;font-weight:700;color:#fbbf24;margin-top:2px;">كتالوج الأصناف</div>
        </div>
      </div>
      <div style="display:flex;align-items:center;gap:8px;">
        ${
          o.groupLabel
            ? `<div style="max-width:220px;background:rgba(255,255,255,0.12);border:1px solid rgba(255,255,255,0.22);color:#e2e8f0;font-size:12px;font-weight:900;padding:6px 14px;border-radius:999px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;box-sizing:border-box;">${esc(o.groupLabel)}</div>`
            : ''
        }
        <div style="background:${t.main};color:${t.onMain};font-size:13px;font-weight:900;padding:6px 16px;border-radius:999px;white-space:nowrap;">${esc(t.label)}</div>
      </div>
    </div>

    <div style="margin-top:14px;display:flex;flex-wrap:wrap;gap:${GAP}px;align-content:flex-start;height:${m.cardH * m.rows + GAP * (m.rows - 1)}px;">
      ${cards}
    </div>

    <div style="position:absolute;bottom:${PAD}px;left:${PAD + 2}px;right:${PAD + 2}px;height:${FOOT_H}px;border-top:1px dashed #cbd5e1;display:flex;justify-content:space-between;align-items:center;">
      <div style="font-size:11.5px;font-weight:800;color:#64748b;">دريم طنطاوي — شركة دريم للتجارة والتوزيع</div>
      <div style="font-size:11.5px;font-weight:800;color:#94a3b8;">صفحة ${o.pageNumber} من ${o.totalPages}</div>
    </div>
  </div>`;
}
