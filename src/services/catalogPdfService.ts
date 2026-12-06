import type jsPDFType from 'jspdf';
import { optimizeImageUrl } from './cloudinaryService';
import {
  PAGE_W,
  PAGE_H,
  buildCoverHtml,
  buildGridPageHtml,
  sectorLabel,
  type CatalogLayoutItem,
  type CatalogSector,
} from './catalogPdfLayout';

/**
 * مولّد PDF كتالوج العميل (النسخة الجديدة):
 *  - غلاف + شبكة صور (6 أو 9 في الصفحة)
 *  - مفيش أرصدة ولا أرقام مخزون في الملف أبداً، والأسعار اختيارية
 *  - الأصناف اللي صورتها مش بتتحمّل بتتشال (الكتالوج صور فقط)
 *  - الملفات الكبيرة بتتقسّم لأجزاء عشان الحجم يفضل مناسب للواتساب
 */

export interface CatalogPdfItem {
  id: string;
  name: string;
  code?: string;
  unifiedCode?: string;
  brand?: string;
  /** القسم/الصنف اللي البند تحته — بيظهر في هيدر صفحة الكتالوج */
  group?: string;
  imageUrl: string;
  /** سعر الوحدة اللي بتتباع (طقم/قطعة/كرتونة) — بيتعرض بس لو showPrice مفعّل */
  price?: number;
  /** اسم الوحدة جنب السعر: طقم / قطعة / كرتونة */
  unitLabel?: string;
}

export interface CatalogPdfProgress {
  phase: 'images' | 'pages';
  current: number;
  total: number;
  percent: number;
  failedImages: number;
}

export interface CatalogPdfOptions {
  sector: CatalogSector;
  perPage: 6 | 9;
  showPrice: boolean;
  subtitle?: string;
  contactLine?: string;
  /** أقصى عدد أصناف في الملف الواحد (الافتراضي حسب عدد الصفحات المناسب) */
  maxPerFile?: number;
  onProgress?: (p: CatalogPdfProgress) => void;
  isCancelled?: () => boolean;
}

export interface CatalogPdfFile {
  pdf: jsPDFType;
  filename: string;
  itemCount: number;
  pageCount: number;
  part: number;
  parts: number;
}

export interface CatalogPdfResult {
  files: CatalogPdfFile[];
  usedCount: number;
  skippedNoImage: number;
}

const IMAGE_MAX_SIDE = 640;

const blobToDataUrl = (blob: Blob): Promise<string | null> =>
  new Promise((resolve) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : null);
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(blob);
  });

/** تصغير الصورة لـ 640px وتحويلها JPEG على خلفية بيضاء (بيقلل حجم الـ PDF جداً) */
async function downscaleBlob(blob: Blob): Promise<string | null> {
  try {
    const bmp = await createImageBitmap(blob);
    const ratio = Math.min(IMAGE_MAX_SIDE / bmp.width, IMAGE_MAX_SIDE / bmp.height, 1);
    const w = Math.max(1, Math.round(bmp.width * ratio));
    const h = Math.max(1, Math.round(bmp.height * ratio));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return await blobToDataUrl(blob);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmp, 0, 0, w, h);
    if (typeof bmp.close === 'function') bmp.close();
    return canvas.toDataURL('image/jpeg', 0.88);
  } catch {
    return await blobToDataUrl(blob);
  }
}

function loadViaImageElement(src: string, timeoutMs: number): Promise<string | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    const timer = window.setTimeout(() => {
      img.onload = img.onerror = null;
      resolve(null);
    }, timeoutMs);
    img.onload = () => {
      window.clearTimeout(timer);
      try {
        const ratio = Math.min(
          IMAGE_MAX_SIDE / (img.naturalWidth || IMAGE_MAX_SIDE),
          IMAGE_MAX_SIDE / (img.naturalHeight || IMAGE_MAX_SIDE),
          1
        );
        const w = Math.max(1, Math.round((img.naturalWidth || IMAGE_MAX_SIDE) * ratio));
        const h = Math.max(1, Math.round((img.naturalHeight || IMAGE_MAX_SIDE) * ratio));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) return resolve(null);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, w, h);
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/jpeg', 0.88));
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => {
      window.clearTimeout(timer);
      resolve(null);
    };
    img.src = src;
  });
}

/** استخراج معرّف ملف Google Drive من أي شكل من أشكال الروابط */
const driveFileId = (url: string): string | null => {
  if (!url) return null;
  const m =
    url.match(/drive\.google\.com\/thumbnail\?[^#]*\bid=([\w-]{10,})/) ||
    url.match(/drive\.google\.com\/(?:file\/d|open\?id=|uc\?(?:[^#]*&)?id=)([\w-]{10,})/) ||
    url.match(/lh3\.googleusercontent\.com\/d\/([\w-]{10,})/);
  return m ? m[1] : null;
};

async function loadCatalogImageFromUrl(src: string, rawSrc: string, timeoutMs: number): Promise<string | null> {
  // 1) كاش الصور المحلي (بيشتغل أوفلاين)
  if (typeof window !== 'undefined' && 'caches' in window) {
    try {
      for (const name of ['tantawy-group-images-v5', 'dream-tantawy-images-v1']) {
        const cache = await caches.open(name);
        const hit = (await cache.match(src)) || (await cache.match(rawSrc));
        if (hit) {
          const blob = await hit.blob();
          if (blob && blob.size > 0) {
            const out = await downscaleBlob(blob);
            if (out) return out;
          }
        }
      }
    } catch {
      /* نكمّل للمحاولات التانية */
    }
  }

  // 2) fetch مع CORS
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const res = await fetch(src, { mode: 'cors', signal: controller.signal }).catch(() => null);
    clearTimeout(timer);
    if (res && res.ok) {
      const blob = await res.blob();
      if (blob && blob.size > 0) {
        const out = await downscaleBlob(blob);
        if (out) return out;
      }
    }
  } catch {
    /* نكمّل */
  }

  // 3) عنصر Image + canvas
  return loadViaImageElement(src, timeoutMs);
}

/**
 * تحميل صورة الصنف مع بدائل: روابط drive.google.com/thumbnail مش بترجّع
 * CORS (fetch بيفشل والـ canvas بيتلوّث) — فبنجرب lh3.googleusercontent.com/d/<id>
 * اللي بيدعم CORS قبل ما نعتبر الصورة مفقودة ونشيل الصنف من الكتالوج.
 */
async function loadCatalogImage(rawSrc: string, timeoutMs = 9000): Promise<string | null> {
  if (!rawSrc) return null;
  const optimized = optimizeImageUrl(rawSrc, IMAGE_MAX_SIDE);

  const candidates: string[] = [];
  const push = (u?: string | null) => {
    if (u && !candidates.includes(u)) candidates.push(u);
  };

  const id = driveFileId(rawSrc) || (optimized ? driveFileId(optimized) : null);
  if (id) {
    push(`https://lh3.googleusercontent.com/d/${id}=w${IMAGE_MAX_SIDE}`);
    push(`https://lh3.googleusercontent.com/d/${id}=s${IMAGE_MAX_SIDE}`);
  }
  push(optimized);
  push(rawSrc);

  for (const url of candidates) {
    const dataUrl = await loadCatalogImageFromUrl(url, rawSrc, timeoutMs);
    if (dataUrl) return dataUrl;
  }
  return null;
}

const formatPrice = (value: number): string => `${Math.round(value).toLocaleString('en-US')} ج.م`;

/**
 * تحميل خطوط الواجهة فعلياً قبل الرسم. `document.fonts.ready` لوحده مايضمنش
 * إن Cairo/Tajawal محمّلين لو لسه ما استُخدموش في الصفحة، وساعتها html2canvas
 * بيرسم بخط بديل — ده اللي كان بيخلي نص الـ PDF مختلف عن الشاشة.
 */
async function ensureCatalogFonts(): Promise<void> {
  if (typeof document === 'undefined' || !document.fonts) return;
  const specs = [
    '900 58px Cairo',
    '900 20px Cairo',
    '800 14px Cairo',
    '700 14px Cairo',
    '900 16px Tajawal',
    '700 14px Tajawal',
  ];
  try {
    await Promise.race([
      Promise.all(specs.map((s) => document.fonts.load(s).catch(() => null))),
      new Promise((resolve) => setTimeout(resolve, 2500)),
    ]);
    await document.fonts.ready;
  } catch {
    /* الخط البديل مقبول — مش هنوقف الكتالوج */
  }
}

const mount = (html: string): HTMLDivElement => {
  const el = document.createElement('div');
  el.style.cssText = `position:fixed;left:0;top:0;width:${PAGE_W}px;height:${PAGE_H}px;z-index:9999999;pointer-events:none;background:#ffffff;`;
  el.innerHTML = html;
  document.body.appendChild(el);
  return el;
};

export async function buildCatalogPdf(
  items: CatalogPdfItem[],
  options: CatalogPdfOptions
): Promise<CatalogPdfResult> {
  if (!items || items.length === 0) throw new Error('no-items');

  const [pdfModule, canvasModule] = await Promise.all([import('jspdf'), import('html2canvas-pro')]);
  const JsPDF = pdfModule.default;
  const html2canvas = canvasModule.default;

  const cancelled = () => Boolean(options.isCancelled?.());
  const report = (phase: 'images' | 'pages', current: number, total: number, failed: number) => {
    if (!options.onProgress) return;
    const base = phase === 'images' ? 0 : 55;
    const weight = phase === 'images' ? 55 : 45;
    options.onProgress({
      phase,
      current,
      total,
      failedImages: failed,
      percent: Math.min(100, Math.round(base + (total > 0 ? (current / total) * weight : 0))),
    });
  };

  // 1) تحميل الصور على دفعات (8 مع بعض)
  const ready: CatalogLayoutItem[] = [];
  let failed = 0;
  for (let i = 0; i < items.length; i += 8) {
    if (cancelled()) throw new Error('cancelled');
    const batch = items.slice(i, i + 8);
    // صنف من غير رابط صورة: ما بنحاولش نحمّله أصلاً — بيتشال زي اللي صورته فشلت
    const loaded = await Promise.all(
      batch.map((it) => (it.imageUrl ? loadCatalogImage(it.imageUrl) : Promise.resolve(null))),
    );
    loaded.forEach((dataUrl, idx) => {
      const it = batch[idx];
      if (!dataUrl) {
        failed += 1;
        return;
      }
      ready.push({
        name: it.name,
        code: it.code,
        unifiedCode: it.unifiedCode,
        brand: it.brand,
        group: it.group,
        dataUrl,
        priceText:
          options.showPrice && it.price && it.price > 0
            ? `${formatPrice(it.price)}${it.unitLabel ? ` / ${it.unitLabel}` : ''}`
            : undefined,
      });
    });
    report('images', Math.min(i + batch.length, items.length), items.length, failed);
    await new Promise((r) => setTimeout(r, 20));
  }
  if (ready.length === 0) throw new Error('no-images');

  // 2) تقسيم لأجزاء
  const perPage = options.perPage;
  const maxPerFile = Math.max(perPage, options.maxPerFile ?? perPage * 40);
  const chunks: CatalogLayoutItem[][] = [];
  for (let i = 0; i < ready.length; i += maxPerFile) chunks.push(ready.slice(i, i + maxPerFile));

  const totalPagesAll = chunks.reduce((sum, c) => sum + Math.ceil(c.length / perPage) + 1, 0);
  let donePages = 0;

  // مرة واحدة قبل أي صفحة: يضمن إن الخط العربي محمّل فعلاً.
  await ensureCatalogFonts();

  // أرقام لاتينية في التاريخ (ar-EG-*-latn) عشان يتوافق مع باقي الأرقام في الكتالوج.
  const dateLabel = new Date().toLocaleDateString('ar-EG-u-nu-latn', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
  const dateStamp = new Date().toISOString().slice(0, 10);
  const sectorName = sectorLabel(options.sector).replace(/\s+/g, '_');

  const renderPage = async (
    html: string,
    quality: { scale: number; jpeg: number } = { scale: 2, jpeg: 0.92 }
  ): Promise<string> => {
    const el = mount(html);
    try {
      if (document.fonts?.ready) {
        try {
          await document.fonts.ready;
        } catch {
          /* تجاهل */
        }
      }
      await new Promise((r) => setTimeout(r, 120));
      const canvas = await html2canvas(el, {
        // دقة أعلى + جودة JPEG أعلى = حواف نص عربي أنضف من غير تغيير أي لون/خلفية.
        scale: quality.scale,
        useCORS: true,
        allowTaint: false,
        logging: false,
        backgroundColor: '#ffffff',
        width: PAGE_W,
        height: PAGE_H,
        windowWidth: PAGE_W,
        windowHeight: PAGE_H,
      });
      return canvas.toDataURL('image/jpeg', quality.jpeg);
    } finally {
      if (document.body.contains(el)) document.body.removeChild(el);
    }
  };

  const files: CatalogPdfFile[] = [];
  for (let c = 0; c < chunks.length; c++) {
    const chunk = chunks[c];
    const pages = Math.ceil(chunk.length / perPage);
    const pdf = new JsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true });
    const pw = pdf.internal.pageSize.getWidth();
    const ph = pdf.internal.pageSize.getHeight();
    try {
      pdf.setProperties({
        title: `كتالوج الأصناف — ${sectorLabel(options.sector)}`,
        subject: options.subtitle || 'الأصناف المتاحة حالياً',
        author: 'مجموعة الطنطاوي — دريم للتجارة والتوزيع',
        creator: 'Dream Tantawy Catalog',
      });
    } catch {
      /* metadata مش حرجة */
    }

    // الغلاف
    if (cancelled()) throw new Error('cancelled');
    const cover = await renderPage(
      buildCoverHtml({
        sector: options.sector,
        itemCount: chunk.length,
        dateLabel,
        subtitle: options.subtitle || 'الأصناف المتاحة حالياً',
        mosaic: chunk.slice(0, 6).map((i) => i.dataUrl),
        partLabel: chunks.length > 1 ? `الجزء ${c + 1} من ${chunks.length}` : undefined,
        contactLine: options.contactLine,
      }),
      { scale: 1.9, jpeg: 0.92 }
    );
    pdf.addImage(cover, 'JPEG', 0, 0, pw, ph, undefined, 'FAST');
    donePages += 1;
    report('pages', donePages, totalPagesAll, failed);

    for (let p = 0; p < pages; p++) {
      if (cancelled()) throw new Error('cancelled');
      const pageItems = chunk.slice(p * perPage, (p + 1) * perPage);
      // لو الصفحة كلها قسم واحد، اسم القسم يظهر في الهيدر — بيدي شكل كتالوج منظم.
      const groups = Array.from(new Set(pageItems.map((it) => (it.group || '').trim()).filter(Boolean)));
      const img = await renderPage(
        buildGridPageHtml({
          sector: options.sector,
          items: pageItems,
          perPage,
          pageNumber: p + 2,
          totalPages: pages + 1,
          startIndex: p * perPage,
          groupLabel: groups.length === 1 ? groups[0] : undefined,
        })
      );
      pdf.addPage();
      pdf.addImage(img, 'JPEG', 0, 0, pw, ph, undefined, 'FAST');
      donePages += 1;
      report('pages', donePages, totalPagesAll, failed);
      await new Promise((r) => setTimeout(r, 10));
    }

    files.push({
      pdf,
      filename:
        chunks.length > 1
          ? `كتالوج_الطنطاوي_${sectorName}_${dateStamp}_جزء${c + 1}.pdf`
          : `كتالوج_الطنطاوي_${sectorName}_${dateStamp}.pdf`,
      itemCount: chunk.length,
      pageCount: pages + 1,
      part: c + 1,
      parts: chunks.length,
    });
  }

  return { files, usedCount: ready.length, skippedNoImage: failed };
}
