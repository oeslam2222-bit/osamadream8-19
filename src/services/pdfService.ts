import type jsPDFType from 'jspdf';

/**
 * jsPDF + html2canvas بيتحمّلوا عند الطلب فقط (ديناميكيًا).
 * الاستيراد الثابت كان بيدفع ~680KB لمستخدم مش هيفتح فاتورة أصلًا.
 */
type PdfDeps = {
  JsPDF: typeof import('jspdf').default;
  html2canvas: typeof import('html2canvas-pro').default;
};
let pdfDepsPromise: Promise<PdfDeps> | null = null;
function loadPdfDeps(): Promise<PdfDeps> {
  if (!pdfDepsPromise) {
    pdfDepsPromise = Promise.all([import('jspdf'), import('html2canvas-pro')]).then(
      ([pdfModule, canvasModule]) => ({ JsPDF: pdfModule.default, html2canvas: canvasModule.default })
    );
  }
  return pdfDepsPromise;
}
import { Invoice } from '../types';
import { COMPANY_INFO } from '../data/mockData';
import { resolveCustomerFinancials } from './arabicMatchingService';
import { resolveSafeCustomerCode } from './excelService';
import { optimizeImageUrl } from './cloudinaryService';
import { formatDecimalAmount } from './invoiceService';
import { invoiceIssueGate } from './invoiceIssueGate';
import { buildInvoiceHtml, type InvoicePdfData } from './invoicePdfLayout';

/** مبلغ منسّق بنفس تنسيق التطبيق: أرقام لاتينية + فواصل آلاف + منزلتين عند الكسر. */
function money(amount: number | string | undefined | null): string {
  return `${formatDecimalAmount(Number(amount ?? 0))} ج.م`;
}

/** كمية صحيحة بلا أي تنسيق محلي (تمنع اختلاف الأرقام بين المتصفحات). */
function qty(value: unknown): string {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? String(n) : '0';
}

/**
 * Render and construct pixel-perfect jsPDF Document for Dream Distribution
 */
export async function createInvoicePDFDocument(
  invoice: Invoice,
  customCompanyInfo?: Record<string, any>,
  quality = 0.96,
): Promise<jsPDFType> {
  const { JsPDF, html2canvas } = await loadPdfDeps();
  const comp = {
    nameArabic: customCompanyInfo?.nameArabic || COMPANY_INFO.nameArabic,
    nameEnglish: customCompanyInfo?.nameEnglish || COMPANY_INFO.nameEnglish,
    taxNumber: customCompanyInfo?.taxNumber || COMPANY_INFO.taxNumber,
    commercialRegister: customCompanyInfo?.commercialRegister || COMPANY_INFO.commercialRegister,
    customerService: customCompanyInfo?.customerService || COMPANY_INFO.customerService,
    activity: customCompanyInfo?.activity || COMPANY_INFO.activity,
    headquarters: customCompanyInfo?.headquarters || COMPANY_INFO.headquarters,
  };

  const container = document.createElement('div');
  container.id = 'temp-pdf-export-container';
  container.style.position = 'fixed';
  container.style.left = '0px';
  container.style.top = '0px';
  container.style.width = '794px';
  container.style.minWidth = '794px';
  container.style.maxWidth = '794px';
  container.style.backgroundColor = '#ffffff';
  container.style.color = '#0f172a';
  container.style.fontFamily = 'Cairo, Tajawal, "Segoe UI", Tahoma, Arial, sans-serif';
  container.style.direction = 'rtl';
  container.style.textAlign = 'right';
  container.style.padding = '20px 24px';
  container.style.boxSizing = 'border-box';
  container.style.zIndex = '9999999';
  container.style.opacity = '1';
  container.style.pointerEvents = 'none';

  const { debtBefore, debtAfter, creditLimit, isExceeded, requiredDown } =
    resolveCustomerFinancials(invoice);
  const displayCustomerCode = resolveSafeCustomerCode(invoice);

  container.innerHTML = buildInvoiceHtml(
    invoice as unknown as InvoicePdfData,
    comp,
    { debtBefore, debtAfter, creditLimit, isExceeded, requiredDown },
    {
      customerCode: displayCustomerCode,
      invoiceAllowed: invoiceIssueGate(invoice).allowed,
    },
  );

  document.body.appendChild(container);

  try {
    if (document.fonts?.ready) {
      try {
        await document.fonts.ready;
      } catch {
        // ignore font loading error
      }
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 150));

    const totalHeight = container.scrollHeight || container.offsetHeight || 1000;

    const canvas = await html2canvas(container, {
      scale: 1.5,
      useCORS: true,
      allowTaint: false,
      logging: false,
      backgroundColor: '#ffffff',
      scrollX: 0,
      scrollY: 0,
      x: 0,
      y: 0,
      width: 794,
      height: totalHeight,
      windowWidth: 794,
      windowHeight: totalHeight + 50,
    });

    const imgData = canvas.toDataURL('image/jpeg', quality);
    const pdf = new JsPDF({
      orientation: 'portrait',
      unit: 'mm',
      format: 'a4',
      compress: true,
    });

    const pageWidth = pdf.internal.pageSize.getWidth();
    const pageHeight = pdf.internal.pageSize.getHeight();
    const margin = 6;
    const imgWidth = pageWidth - margin * 2;
    const imgHeight = (canvas.height * imgWidth) / canvas.width;
    const printableHeight = pageHeight - margin * 2;

    if (imgHeight <= printableHeight) {
      pdf.addImage(imgData, 'JPEG', margin, margin, imgWidth, imgHeight);
    } else {
      let heightLeft = imgHeight;
      let position = margin;

      pdf.addImage(imgData, 'JPEG', margin, position, imgWidth, imgHeight);
      heightLeft -= printableHeight;

      while (heightLeft > 0) {
        position = margin - (imgHeight - heightLeft);
        pdf.addPage();
        pdf.addImage(imgData, 'JPEG', margin, position, imgWidth, imgHeight);
        heightLeft -= printableHeight;
      }
    }

    return pdf;
  } catch (err) {
    console.error('Failed to generate high-res canvas PDF, falling back to direct PDF file generation:', err);
    try {
      const fallbackPdf = new JsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
      fallbackPdf.setFontSize(16);
      fallbackPdf.text(`DREAM TRADING - INVOICE ${invoice.invoiceNumber}`, 14, 20);
      fallbackPdf.setFontSize(11);
      fallbackPdf.text(`Customer: ${invoice.customerName || '---'}`, 14, 28);
      fallbackPdf.text(`Date: ${invoice.date} ${invoice.time || ''}`, 14, 35);
      fallbackPdf.text(`Branch: ${invoice.branchName}`, 14, 42);
      fallbackPdf.text(`Sales Rep: ${invoice.repName}`, 14, 49);
      fallbackPdf.text(`Payment: ${invoice.paymentMethod}`, 14, 56);
      fallbackPdf.text(`Cartons: ${invoice.totalCartons} | Pieces: ${invoice.totalPieces}`, 14, 63);
      fallbackPdf.text(`Total: ${invoice.estimatedGrandTotal.toLocaleString()} EGP`, 14, 70);
      fallbackPdf.text(`Status: ${invoice.status}`, 14, 77);

      let y = 88;
      fallbackPdf.setFontSize(9);
      fallbackPdf.text('--- INVOICE ITEMS ---', 14, y);
      y += 6;
      invoice.items.forEach((item, idx) => {
        const itemLine = `${idx + 1}. [${item.productCode}] ${item.productName} | ${item.cartonCount} Ctn / ${item.totalUnits} Pcs = ${(item.netTotal || 0).toLocaleString()} EGP`;
        fallbackPdf.text(itemLine.slice(0, 95), 14, y);
        y += 5.5;
        if (y > 275) {
          fallbackPdf.addPage();
          y = 20;
        }
      });

      return fallbackPdf;
    } catch (fallbackError) {
      console.error('All PDF generation mechanisms failed:', fallbackError);
      throw fallbackError;
    }
  } finally {
    if (document.body.contains(container)) {
      document.body.removeChild(container);
    }
  }
}

/**
 * Generate and download ultra-high-resolution PDF invoice to device
 */
export async function downloadInvoicePDF(invoice: Invoice, customCompanyInfo?: Record<string, any>): Promise<void> {
  const pdf = await createInvoicePDFDocument(invoice, customCompanyInfo);
  const safeCustomer = (invoice.customerName || 'عميل').replace(/[^\w\u0621-\u064A]/g, '_');
  const fileName = `فاتورة_دريم_${invoice.invoiceNumber}_${safeCustomer}.pdf`;

  const pdfBlob = pdf.output('blob');
  const blobUrl = URL.createObjectURL(pdfBlob);
  const downloadLink = document.createElement('a');
  downloadLink.href = blobUrl;
  downloadLink.download = fileName;
  downloadLink.style.display = 'none';
  document.body.appendChild(downloadLink);
  downloadLink.click();
  setTimeout(() => {
    if (document.body.contains(downloadLink)) {
      document.body.removeChild(downloadLink);
    }
    URL.revokeObjectURL(blobUrl);
  }, 2500);
}

/**
 * Generate Base64 string of the PDF invoice for Microsoft Power Automate / Webhook sync
 */
export async function generateInvoicePDFBase64(
  invoice: Invoice,
  customCompanyInfo?: Record<string, any>,
): Promise<string> {
  const pdf = await createInvoicePDFDocument(invoice, customCompanyInfo, 0.85);
  const dataUri = pdf.output('datauristring');
  return dataUri.includes(',') ? dataUri.split(',')[1] : dataUri;
}

/* ============================================================
   كتالوج العميل — صورة + اسم الصنف فقط، بهوية مجموعة الطنطاوي
   ============================================================ */

export interface ClientCatalogProduct {
  id: string;
  name: string;
  code?: string;
  unifiedCode?: string;
  imageUrl?: string;
}

export interface ClientCatalogExportResult {
  pdf: jsPDFType;
  exportedCount: number;
  failedImageCount: number;
  filename: string;
}

export interface CatalogExportProgress {
  phase: 'images' | 'pages';
  current: number;
  total: number;
  loadedImages: number;
  totalImages: number;
  failedImages: number;
  percent: number;
}

/**
 * تحميل صورة الصنف وتحويلها لـ dataURL مضغوط.
 * روابط Google Drive/Cloudinary بتتحول لروابط مضغوطة
 * بتدعم CORS عشان الـ canvas متتلوثش. الصور اللي
 * سيرفرها مش بيدعم CORS مبتنفعش للـ PDF (بيترجع null).
 */
/**
 * تحميل وتحويل صورة الصنف إلى dataUrl (base64) للـ PDF.
 * تفحص أولاً ذاكرة التخزين المحلية (CacheStorage) لتعمل أوفلاين 100%
 * بدون الحاجة لإنترنت أو استهلاك أي باقة.
 */
const preloadCatalogImage = async (rawSrc: string, timeoutMs = 6000): Promise<string | null> => {
  if (!rawSrc) return null;
  const src = optimizeImageUrl(rawSrc, 550);
  if (!src) return null;

  // 1. فحص كاش الأوفلاين بالجهاز أولاً (CacheStorage)
  if (typeof window !== 'undefined' && 'caches' in window) {
    try {
      const cacheNames = ['tantawy-group-images-v5', 'dream-tantawy-images-v1'];
      for (const cName of cacheNames) {
        const cache = await caches.open(cName);
        const match = (await cache.match(src)) || (await cache.match(rawSrc));
        if (match) {
          const blob = await match.blob();
          if (blob && blob.size > 0) {
            return await new Promise<string | null>((resolve) => {
              const reader = new FileReader();
              reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : null);
              reader.onerror = () => resolve(null);
              reader.readAsDataURL(blob);
            });
          }
        }
      }
    } catch {
      // استمرار للمحاولات الأخرى
    }
  }

  // 2. محاولة fetch كـ Blob مع CORS
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const res = await fetch(src, { mode: 'cors', signal: controller.signal }).catch(() => null);
    clearTimeout(timer);
    if (res && res.ok) {
      const blob = await res.blob();
      if (blob && blob.size > 0) {
        return await new Promise<string | null>((resolve) => {
          const reader = new FileReader();
          reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : null);
          reader.onerror = () => resolve(null);
          reader.readAsDataURL(blob);
        });
      }
    }
  } catch {
    // استمرار
  }

  // 3. المحاولة عبر Image Element و Canvas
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
        const maxW = 420;
        const maxH = 420;
        const naturalW = img.naturalWidth || 300;
        const naturalH = img.naturalHeight || 300;
        const ratio = Math.min(maxW / naturalW, maxH / naturalH, 1);
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(naturalW * ratio));
        canvas.height = Math.max(1, Math.round(naturalH * ratio));
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', 0.82));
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
};

/**
 * بناء PDF كتالوج العميل: صفحة A4 فيها 6 أصناف (عمودان × 3 صفوف)،
 * كل صنف = صورته + اسمه فقط. الهيدر "مجموعة الطنطاوي" والفوتر
 * "دريم طنطاوي". النص العربي بيترسم بالـ html2canvas عشان jsPDF
 * لوحده مش بيدعم الخطوط العربية.
 */
export async function buildClientCatalogPDF(
  products: ClientCatalogProduct[],
  options?: { categoryName?: string; onProgress?: (progress: CatalogExportProgress) => void }
): Promise<ClientCatalogExportResult> {
  const { JsPDF, html2canvas } = await loadPdfDeps();
  const reportProgress = (
    phase: 'images' | 'pages',
    current: number,
    total: number,
    loadedImages: number,
    totalImages: number,
    failedImages: number
  ) => {
    if (!options?.onProgress) return;
    const basePct = phase === 'images' ? 0 : 50;
    const weight = phase === 'images' ? 50 : 50;
    const stepPct = total > 0 ? (current / total) * weight : 0;
    const percent = Math.min(100, Math.round(basePct + stepPct));

    options.onProgress({
      phase,
      current,
      total,
      loadedImages,
      totalImages,
      failedImages,
      percent,
    });
  };

  if (!products || products.length === 0) {
    throw new Error('no-items');
  }

  // تحميل الصور على دفعات (8 معاً لضمان خفة الموبايل وسرعة التحديث)
  const ready: Array<{ product: ClientCatalogProduct; dataUrl: string | null }> = [];
  let loadedImageCount = 0;
  let failedImageCount = 0;
  const totalImages = products.length;

  for (let i = 0; i < products.length; i += 8) {
    const batch = products.slice(i, i + 8);
    const results = await Promise.all(
      batch.map(async (p) => ({
        product: p,
        dataUrl: p.imageUrl ? await preloadCatalogImage(p.imageUrl) : null,
      }))
    );

    results.forEach((r) => {
      if (r.dataUrl) {
        loadedImageCount += 1;
      } else {
        failedImageCount += 1;
      }
      ready.push({ product: r.product, dataUrl: r.dataUrl });
    });

    reportProgress('images', Math.min(i + batch.length, products.length), totalImages, loadedImageCount, totalImages, failedImageCount);
    // إعطاء فرصة لـ React لتحديث شريط التقدم على الموبايل
    await new Promise((resolve) => setTimeout(resolve, 30));
  }

  const PAGE_W_PX = 794;
  const PAGE_H_PX = 1123;
  const PER_PAGE = 6;
  const CARD_W_PX = 370;
  const CARD_H_PX = 300;
  const totalPages = Math.ceil(ready.length / PER_PAGE);
  const categoryName = (options?.categoryName || '').trim() || 'كل الأصناف';
  const safeCategory = categoryName
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  const filename = `كتالوج_الطنطاوي_${new Date().toISOString().slice(0, 10)}.pdf`;

  const pdf = new JsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true });

  for (let page = 0; page < totalPages; page++) {
    const pageItems = ready.slice(page * PER_PAGE, (page + 1) * PER_PAGE);

    const cardsHtml = pageItems
      .map(({ product, dataUrl }) => {
        const safeName = (product.name || 'صنف')
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;');
        const safeCode = (product.code || '')
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;');
        const safeUnified = (product.unifiedCode || '')
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;');

        const imgBlock = dataUrl
          ? `<img src="${dataUrl}" alt="${safeName}" style="max-width:100%;max-height:100%;object-fit:contain;" />`
          : `<div style="display:flex;flex-direction:column;align-items:center;justify-content:center;height:100%;color:#64748b;text-align:center;"><span style="font-size:36px;margin-bottom:6px;">📦</span><span style="font-size:12px;font-weight:800;color:#94a3b8;">${safeCode || 'صنف'}</span></div>`;

        return `
          <div style="width:${CARD_W_PX}px;height:${CARD_H_PX}px;border:1px solid #e2e8f0;border-radius:14px;background:#ffffff;padding:10px;display:flex;flex-direction:column;align-items:center;box-sizing:border-box;">
            <div style="width:100%;height:216px;display:flex;align-items:center;justify-content:center;background:#f8fafc;border-radius:10px;overflow:hidden;">
              ${imgBlock}
            </div>
            <div style="margin-top:8px;width:100%;font-size:14px;font-weight:800;color:#0f172a;text-align:center;line-height:1.4;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;height:38px;">${safeName}</div>
            <div style="margin-top:4px;width:100%;display:flex;align-items:center;justify-content:center;gap:6px;">
              ${safeCode ? `<span style="font-size:11px;font-weight:700;background:#f1f5f9;color:#334155;padding:2px 7px;border-radius:5px;border:1px solid #e2e8f0;">كود: <b style="color:#0f172a;">${safeCode}</b></span>` : ''}
              ${safeUnified ? `<span style="font-size:11px;font-weight:800;background:#eef2ff;color:#4338ca;padding:2px 7px;border-radius:5px;border:1px solid #c7d2fe;">#${safeUnified.replace('#', '')}</span>` : ''}
            </div>
          </div>`;
      })
      .join('');

    const container = document.createElement('div');
    container.style.cssText = `position:fixed;left:0;top:0;width:${PAGE_W_PX}px;min-width:${PAGE_W_PX}px;height:${PAGE_H_PX}px;background:#ffffff;direction:rtl;font-family:Cairo,Tajawal,"Segoe UI",Tahoma,Arial,sans-serif;z-index:9999999;pointer-events:none;opacity:1;box-sizing:border-box;padding:18px 20px;`;
    container.innerHTML = `
      <div style="background:#0f172a;border-radius:14px;padding:14px 20px;display:flex;justify-content:space-between;align-items:center;">
        <div style="text-align:right;">
          <div style="font-size:24px;font-weight:900;color:#ffffff;">مجموعة الطنطاوي</div>
          <div style="font-size:12px;font-weight:700;color:#fbbf24;margin-top:3px;">كتالوج المنتجات${categoryName !== 'كل الأصناف' ? ` • ${safeCategory}` : ''}</div>
        </div>
        <img src="/tantawy-brand-logo.svg" alt="مجموعة الطنطاوي" style="width:44px;height:44px;border-radius:12px;object-fit:contain;display:block;" />
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:14px;margin-top:16px;">
        ${cardsHtml}
      </div>
      <div style="position:absolute;bottom:14px;left:20px;right:20px;border-top:1px dashed #cbd5e1;padding-top:8px;display:flex;justify-content:space-between;align-items:center;">
        <div style="font-size:12px;font-weight:800;color:#64748b;">دريم طنطاوي — شركة دريم للتجارة والتوزيع</div>
        <div style="font-size:11px;font-weight:700;color:#94a3b8;">صفحة ${page + 1} من ${totalPages}</div>
      </div>`;
    document.body.appendChild(container);

    let imgData: string;
    try {
      if (document.fonts?.ready) {
        try {
          await document.fonts.ready;
        } catch {
          // ignore font loading error
        }
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 120));
      const canvas = await html2canvas(container, {
        scale: 2,
        useCORS: true,
        allowTaint: false,
        logging: false,
        backgroundColor: '#ffffff',
        width: PAGE_W_PX,
        height: PAGE_H_PX,
        windowWidth: PAGE_W_PX,
        windowHeight: PAGE_H_PX,
      });
      imgData = canvas.toDataURL('image/jpeg', 0.85);
    } finally {
      if (document.body.contains(container)) {
        document.body.removeChild(container);
      }
    }

    const pageWidth = pdf.internal.pageSize.getWidth();
    const pageHeight = pdf.internal.pageSize.getHeight();
    if (page > 0) {
      pdf.addPage();
    }
    pdf.addImage(imgData, 'JPEG', 0, 0, pageWidth, pageHeight);
    reportProgress('pages', page + 1, totalPages, ready.length, totalImages, failedImageCount);
  }

  return { pdf, exportedCount: ready.length, failedImageCount, filename };
}

/* ══════════════════════════════════════════════════════════════════════
 * نسخة العميل المبدئية / النهائية — **ليست فاتورة ضريبية**
 * ══════════════════════════════════════════════════════════════════════
 * طباعة/PDF منفصلة بتسمية صريحة غير-فاتورة. **لا تستخدم تنسيق الفاتورة
 * الرسمية ولا اسم «فاتورة».** المصدر النهائي يبقى `OrderCopy` (preliminaryOrderCopy.ts).
 * لا يُطبع الباركود على نسخة العميل إلا إذا `copy.showBarcode === true`.
 */

function escHtml(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtMoney(n: number, currency = 'EGP'): string {
  const v = Number(n || 0).toLocaleString('ar-EG-u-nu-latn', { maximumFractionDigits: 2 });
  return `${v} ${currency === 'EGP' ? 'ج.م' : currency}`;
}

/** يبني jsPDF لنسخة العميل (مبدئية/نهائية) بلا أي تسمية فاتورة رسمية. */
export async function createOrderCopyPdfDocument(
  copy: import('./preliminaryOrderCopy').OrderCopy,
  customCompanyInfo?: Record<string, any>,
): Promise<jsPDFType> {
  const { JsPDF, html2canvas } = await loadPdfDeps();
  const companyName = customCompanyInfo?.nameArabic || COMPANY_INFO.nameArabic || 'طنطاوي جروب';

  const container = document.createElement('div');
  container.id = 'temp-order-copy-pdf-container';
  Object.assign(container.style, {
    position: 'fixed', left: '0px', top: '0px', width: '794px', minWidth: '794px', maxWidth: '794px',
    backgroundColor: '#ffffff', color: '#0f172a', fontFamily: 'Cairo, Tajawal, "Segoe UI", Tahoma, Arial, sans-serif',
    direction: 'rtl', textAlign: 'right', padding: '24px 28px', boxSizing: 'border-box', zIndex: '9999999', opacity: '1', pointerEvents: 'none',
  });

  const showBarcode = copy.showBarcode === true;
  const th = 'border:1px solid #cbd5e1;padding:6px 8px;font-size:11px;background:#f1f5f9';
  const td = 'border:1px solid #e2e8f0;padding:6px 8px;font-size:11px';

  const showColorSize = copy.lines.some((l) => l.color || l.size);
  const rows = copy.lines.map((l, i) => `
    <tr>
      <td style="${td};text-align:center">${i + 1}</td>
      <td style="${td};font-family:monospace">${escHtml(l.itemNumber)}</td>
      <td style="${td}">${escHtml(l.productName)}</td>
      ${showColorSize ? `<td style="${td};text-align:center">${escHtml(l.color || '—')}</td><td style="${td};text-align:center">${escHtml(l.size || '—')}</td>` : ''}
      <td style="${td};text-align:center">${escHtml(l.unit)}</td>
      <td style="${td};text-align:center">${escHtml(String(l.quantity))}</td>
      <td style="${td};text-align:left">${fmtMoney(l.unitPrice, l.currencyCode || copy.currencyCode)}</td>
      <td style="${td};text-align:left;font-weight:800">${fmtMoney(l.lineTotal, l.currencyCode || copy.currencyCode)}</td>
      ${showBarcode ? `<td style="${td};font-family:monospace;font-size:10px">${escHtml(l.barcode || '')}</td>` : ''}
    </tr>`).join('');

  const notInvoiceBanner = `
    <div style="margin:10px 0;padding:8px 12px;border:1px solid #f59e0b;background:#fffbeb;color:#92400e;font-size:12px;font-weight:800;text-align:center;border-radius:8px">
      ${copy.stage === 'final_approved'
        ? 'فاتورة معتمدة ومسجلة للعميل (Dynamics) — فاتورة الحجز الرسمية تُصدر من النظام عند الترحيل'
        : 'نسخة مبدئية للعميل — ليست فاتورة ضريبية ولا سعرًا نهائيًا ملزمًا؛ ستُصدر فاتورة الحجز من النظام بعد الاعتماد'}
    </div>`;

  container.innerHTML = `
    <div style="direction:rtl;font-family:inherit">
      <div style="text-align:center;border-bottom:2px solid #0f2b38;padding-bottom:10px">
        <div style="font-weight:900;font-size:20px;color:#0f2b38">${escHtml(companyName)}</div>
        <div style="font-size:22px;font-weight:900;margin-top:8px;color:#0f2b38">${escHtml(copy.title)}</div>
        <div style="font-size:13px;color:#475569;margin-top:2px">${escHtml(copy.subtitle || '')}</div>
        <div style="margin-top:6px"><span style="display:inline-block;padding:2px 10px;border-radius:999px;background:#fef3c7;color:#92400e;border:1px solid #f59e0b;font-size:11px;font-weight:800">${escHtml(copy.badge)}</span></div>
        ${copy.isIllustrativeExample ? '<div style="color:#b45309;font-size:11px;margin-top:4px">مثال توضيحي — مش مستند صادر من النظام</div>' : ''}
      </div>

      <div style="display:flex;justify-content:space-between;margin:12px 0;font-size:12px;gap:12px">
        <div><b>العميل:</b> ${escHtml(copy.customerName || '—')}${copy.customerCode ? ` <span style="color:#64748b">(${escHtml(copy.customerCode)})</span>` : ''}</div>
        <div><b>رقم الطلب:</b> <span style="font-family:monospace">${escHtml(copy.orderNumber || '—')}</span></div>
        <div><b>التاريخ:</b> ${escHtml(copy.date)}</div>
        ${copy.salesOrderNumber ? `<div><b>رقم أمر البيع:</b> <span style="font-family:monospace">${escHtml(copy.salesOrderNumber)}</span></div>` : ''}
      </div>

      ${notInvoiceBanner}

      <table style="width:100%;border-collapse:collapse;margin-top:8px">
        <thead><tr>
          <th style="${th}">#</th><th style="${th}">كود الصنف</th><th style="${th}">الصنف</th>
          ${showColorSize ? `<th style="${th}">اللون</th><th style="${th}">الحجم</th>` : ''}
          <th style="${th}">الوحدة</th><th style="${th}">الكمية</th><th style="${th}">السعر</th><th style="${th}">الإجمالي</th>
          ${showBarcode ? `<th style="${th}">باركود</th>` : ''}
        </tr></thead>
        <tbody>${rows}</tbody>
      </table>

      <div style="margin-top:12px;padding:10px 14px;border:1px solid #0f2b38;border-radius:8px;display:flex;justify-content:space-between;align-items:center">
        <span style="font-size:13px;font-weight:800">${copy.stage === 'final_approved' ? 'الإجمالي المعتمد (من Dynamics)' : 'الإجمالي المبدئي'}</span>
        <span style="font-size:18px;font-weight:900">${fmtMoney(copy.total, copy.currencyCode)}</span>
      </div>

      <div style="margin-top:8px;font-size:10px;color:#475569"><b>مصدر الأسعار:</b> ${escHtml(copy.priceSourceLabel)}</div>
      <!-- مقارنة المبدئي مقابل Dynamics وأسباب الفروق للمطور فقط (مودال التطبيق) — مش في مستند العميل. -->

      <div style="margin-top:12px;padding:8px 10px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;font-size:10px;line-height:1.6;color:#475569">
        ${escHtml(copy.disclaimer)}
      </div>
    </div>`;

  document.body.appendChild(container);
  try {
    const canvas = await html2canvas(container, { scale: 2, backgroundColor: '#ffffff', useCORS: true, allowTaint: true, logging: false, imageTimeout: 8000 });
    const imgData = canvas.toDataURL('image/jpeg', 0.95);
    const pdf = new JsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    const pageW = pdf.internal.pageSize.getWidth();
    const pageH = pdf.internal.pageSize.getHeight();
    const imgW = pageW;
    const imgH = (canvas.height * imgW) / canvas.width;
    let heightLeft = imgH;
    let position = 0;
    pdf.addImage(imgData, 'JPEG', 0, position, imgW, imgH);
    heightLeft -= pageH;
    while (heightLeft > 0) { position = heightLeft - imgH; pdf.addPage(); pdf.addImage(imgData, 'JPEG', 0, position, imgW, imgH); heightLeft -= pageH; }
    return pdf;
  } catch (err) {
    console.error('Order copy PDF render failed, using plain fallback:', err);
    const pdf = new JsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    pdf.setFontSize(16); pdf.text(copy.title, 14, 18);
    pdf.setFontSize(10); pdf.text('ليست فاتورة ضريبية ولا سعرًا نهائيًا ملزمًا', 14, 26);
    pdf.setFontSize(11);
    pdf.text(`Customer: ${copy.customerName || '-'}`, 14, 34);
    pdf.text(`Order: ${copy.orderNumber || '-'}${copy.salesOrderNumber ? ' | SO: ' + copy.salesOrderNumber : ''}`, 14, 41);
    pdf.text(`Date: ${copy.date}`, 14, 48);
    let y = 60;
    pdf.setFontSize(9);
    copy.lines.forEach((l, i) => {
      pdf.text(`${i + 1}. ${l.itemNumber} ${l.productName}`.slice(0, 60), 14, y); y += 5;
      pdf.text(`   ${l.quantity} ${l.unit} x ${l.unitPrice} = ${l.lineTotal}`.slice(0, 80), 14, y); y += 6;
      if (y > 270) { pdf.addPage(); y = 20; }
    });
    pdf.setFontSize(12); pdf.text(`TOTAL: ${fmtMoney(copy.total, copy.currencyCode)}`, 14, y + 4);
    return pdf;
  } finally {
    if (document.body.contains(container)) document.body.removeChild(container);
  }
}

/** توليد وتنزيل PDF نسخة العميل (مبدئية/نهائية) — اسم ملف غير-فاتورة. */
export async function downloadOrderCopyPDF(
  copy: import('./preliminaryOrderCopy').OrderCopy,
  customCompanyInfo?: Record<string, any>,
): Promise<void> {
  const pdf = await createOrderCopyPdfDocument(copy, customCompanyInfo);
  const safeOrder = (copy.orderNumber || 'order').replace(/[^\w\u0621-\u064A]/g, '_');
  const prefix = copy.stage === 'final_approved' ? 'نسخة_معتمدة' : copy.stage === 'official_invoice' ? 'فاتورة_رسمية' : 'تأكيد_طلب_مبدئي';
  const blobUrl = URL.createObjectURL(pdf.output('blob'));
  const a = document.createElement('a');
  a.href = blobUrl; a.download = `${prefix}_${safeOrder}.pdf`; a.style.display = 'none';
  document.body.appendChild(a); a.click();
  setTimeout(() => { if (document.body.contains(a)) document.body.removeChild(a); URL.revokeObjectURL(blobUrl); }, 2500);
}
