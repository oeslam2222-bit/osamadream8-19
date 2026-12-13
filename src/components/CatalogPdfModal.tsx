import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FileText, Loader2, X, Share2, Download, Search } from 'lucide-react';
import type { Product } from '../types';
import type { CatalogPdfFile, CatalogPdfProgress } from '../services/catalogPdfService';
import { resolveSellingUnit } from '../services/productPricing';
import { normalizeArabicText } from '../services/arabicMatchingService';
import '../styles/catalog-pdf.css';

type Sector = 'home' | 'electrical' | 'all';

interface CatalogPdfModalProps {
  open: boolean;
  onClose: () => void;
  /** الأصناف المسموح للمستخدم يشوفها بعد قاعدة القطاع (من غير فلاتر البحث) */
  products: Product[];
  sector: Sector;
  branchName: string;
  getBranchStock: (p: Product) => number;
  /** متاح أكتوبر بعد خصم الحجوزات — اختياري (الافتراضي الرصيد الخام). */
  getOctoberStock?: (p: Product) => number;
  getImageUrl: (p: Product) => string | undefined;
  normalize: (s: string) => string;
  contactLine?: string;
}

interface ReadyFile {
  file: CatalogPdfFile;
  blob: Blob;
  url: string;
}

const ALL = 'الكل';

export const CatalogPdfModal: React.FC<CatalogPdfModalProps> = ({
  open,
  onClose,
  products,
  sector,
  branchName,
  getBranchStock,
  getOctoberStock = (p) => p.mainWarehouseActual || 0,
  getImageUrl,
  normalize,
  contactLine,
}) => {
  const [scope, setScope] = useState<'branch' | 'both'>('both');
  const [perPage, setPerPage] = useState<6 | 9>(6);
  const [showPrice, setShowPrice] = useState(false);
  const [dept, setDept] = useState(ALL);
  const [brand, setBrand] = useState(ALL);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<CatalogPdfProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<ReadyFile[] | null>(null);
  const [skipped, setSkipped] = useState(0);
  const cancelRef = useRef(false);

  const deptOf = useCallback(
    (p: Product) => normalize(p.itemGroup || p.department || p.category || '').trim(),
    [normalize]
  );
  const brandOf = useCallback(
    (p: Product) => normalize(p.familyName || p.classification || '').trim(),
    [normalize]
  );

  // الأصناف المتاحة (حسب الرصيد) واللي ليها صورة
  // النطاق: المتاح بفرعي، أو بفرعي + المخزن الرئيسي (الأرقام مش بتظهر في الملف)
  const inScope = useCallback(
    (p: Product) => {
      const branchStock = getBranchStock(p);
      if (scope === 'branch') return branchStock > 0;
      return branchStock > 0 || getOctoberStock(p) > 0;
    },
    [scope, getBranchStock, getOctoberStock]
  );

  const scoped = useMemo(
    () => (open ? products.filter(inScope) : ([] as Product[])),
    [open, products, inScope]
  );

  // الكتالوج صور فقط: أي صنف مالوش صورة (أو صورته مرفوضة) مش بيتصدّر خالص
  const available = useMemo(
    () =>
      scoped.filter((p) => Boolean(getImageUrl(p) || p.imageUrl) && p.photoStatus !== 'rejected'),
    [scoped, getImageUrl]
  );

  const withoutImageCount = scoped.length - available.length;

  const deptOptions = useMemo(
    () => Array.from(new Set(available.map(deptOf).filter(Boolean))).sort((a, b) => a.localeCompare(b, 'ar')),
    [available, deptOf]
  );
  const brandOptions = useMemo(() => {
    const base = dept === ALL ? available : available.filter((p) => deptOf(p) === dept);
    return Array.from(new Set(base.map(brandOf).filter(Boolean))).sort((a, b) => a.localeCompare(b, 'ar'));
  }, [available, dept, deptOf, brandOf]);

  // لو الاختيار القديم اختفى بعد تغيير النطاق، نرجّعه "الكل"
  useEffect(() => {
    if (dept !== ALL && !deptOptions.includes(dept)) setDept(ALL);
  }, [deptOptions, dept]);
  useEffect(() => {
    if (brand !== ALL && !brandOptions.includes(brand)) setBrand(ALL);
  }, [brandOptions, brand]);

  const selected = useMemo(() => {
    const collator = new Intl.Collator('ar');
    const q = query.trim().toLowerCase();
    // البحث لازم يتطابق مع اختلافات العربي: أ/ا، ة/ه، ى/ي، والتشكيل والكسيدة.
    const qNorm = q ? normalizeArabicText(q) : '';
    const matchesQuery = (p: Product) => {
      if (!q) return true;
      return [p.name, p.code, p.unifiedCode].some((v) => {
        const raw = String(v || '').toLowerCase();
        if (!raw) return false;
        return raw.includes(q) || (qNorm ? normalizeArabicText(raw).includes(qNorm) : false);
      });
    };
    return available
      .filter(
        (p) =>
          (dept === ALL || deptOf(p) === dept) &&
          (brand === ALL || brandOf(p) === brand) &&
          matchesQuery(p)
      )
      .sort(
        (a, b) =>
          collator.compare(deptOf(a), deptOf(b)) ||
          collator.compare(brandOf(a), brandOf(b)) ||
          collator.compare(a.name || '', b.name || '')
      );
  }, [available, dept, brand, query, deptOf, brandOf]);

  const PREVIEW_LIMIT = 12;
  const previewItems = useMemo(() => selected.slice(0, PREVIEW_LIMIT), [selected]);

  // الخدمة بتقسّم الملف الكبير لأجزاء (perPage * 40 صنف لكل ملف)، فنحسب
  // صفحات الجزء الواحد + عدد الملفات عشان الرقم المعروض ما يبقاش أقل من الحقيقة.
  const PER_FILE = perPage * 40;
  const fileCount = selected.length ? Math.ceil(selected.length / PER_FILE) : 0;
  const pages = selected.length ? Math.ceil(Math.min(selected.length, PER_FILE) / perPage) + 1 : 0;
  const estMb = Math.max(0.4, fileCount * pages * 0.4);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, busy, onClose]);

  // تحرير روابط الملفات (ممكن توصل لعشرات الميجا) لما النتيجة تتغيّر أو النافذة تتقفل.
  useEffect(() => {
    return () => {
      if (results) results.forEach((r) => URL.revokeObjectURL(r.url));
    };
  }, [results]);

  useEffect(() => {
    if (!open) {
      setResults(null);
      setError(null);
      setProgress(null);
      setBusy(false);
      setQuery('');
      cancelRef.current = false;
    }
  }, [open]);

  const generate = async () => {
    if (selected.length === 0 || busy) return;
    setBusy(true);
    setError(null);
    setResults(null);
    cancelRef.current = false;
    try {
      const { buildCatalogPdf } = await import('../services/catalogPdfService');
      const items = selected.map((p) => {
        // سعر الوحدة اللي بتتباع (طقم/قطعة/كرتونة) — نفس قاعدة السلة والفاتورة.
        const selling = resolveSellingUnit({
          saleUnit: p.saleUnit,
          piecePrice: p.piecePrice,
          cartonPrice: p.cartonPrice,
          factor: p.cartonQuantity,
        });
        return {
          id: p.id,
          name: p.name,
          code: p.code,
          unifiedCode: p.unifiedCode,
          brand: brandOf(p) || undefined,
          group: deptOf(p) || undefined,
          imageUrl: getImageUrl(p) || p.imageUrl || '',
          price: selling.unitPrice,
          unitLabel: selling.unitLabel,
        };
      });
      const res = await buildCatalogPdf(items, {
        sector,
        perPage,
        showPrice,
        contactLine,
        onProgress: setProgress,
        isCancelled: () => cancelRef.current,
      });
      const ready: ReadyFile[] = res.files.map((f) => {
        const blob = f.pdf.output('blob') as Blob;
        return { file: f, blob, url: URL.createObjectURL(blob) };
      });
      setResults(ready);
      setSkipped(res.skippedNoImage);
      if (ready.length === 1) triggerDownload(ready[0]);
    } catch (e: any) {
      if (e?.message === 'cancelled') {
        setError(null);
      } else if (e?.message === 'no-images') {
        setError('مفيش ولا صورة اتحمّلت. اتأكد من الاتصال بالإنترنت وجرّب تاني.');
      } else {
        console.error(e);
        setError('حصل خطأ أثناء تجهيز الملف. جرّب تاني أو قلّل عدد الأصناف.');
      }
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  const triggerDownload = (r: ReadyFile) => {
    const a = document.createElement('a');
    a.href = r.url;
    a.download = r.file.filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  const canShareFiles = (r: ReadyFile): boolean => {
    try {
      const f = new File([r.blob], r.file.filename, { type: 'application/pdf' });
      return typeof navigator !== 'undefined' && !!navigator.canShare && navigator.canShare({ files: [f] });
    } catch {
      return false;
    }
  };

  const shareFile = async (r: ReadyFile) => {
    try {
      const f = new File([r.blob], r.file.filename, { type: 'application/pdf' });
      await navigator.share({ files: [f], title: 'كتالوج الأصناف — مجموعة الطنطاوي' });
    } catch {
      /* المستخدم قفل نافذة المشاركة */
    }
  };

  if (!open) return null;

  const sectorText = sector === 'electrical' ? 'قطاع الكهرباء' : sector === 'home' ? 'القطاع المنزلي' : 'كل القطاعات';

  return (
    <div className="cp-ov" role="dialog" aria-modal="true" aria-label="تصدير كتالوج PDF" dir="rtl">
      <div className="cp-box">
        <div className="cp-head">
          <div className="cp-head__ic">
            <FileText className="w-5 h-5" aria-hidden="true" />
          </div>
          <div>
            <div className="cp-head__t">تصدير كتالوج PDF للعميل</div>
            <div className="cp-head__s">
              {sectorText} • صور الأصناف فقط، من غير أرصدة
            </div>
          </div>
          <button type="button" className="cp-x" onClick={onClose} disabled={busy} aria-label="إغلاق">
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        <div className="cp-body">
          {busy && progress ? (
            <div className="cp-prog">
              <Loader2 className="w-8 h-8 animate-spin mx-auto text-rose-600" aria-hidden="true" />
              <div className="cp-prog__t">
                {progress.phase === 'images'
                  ? `تحميل صور الأصناف (${progress.current} من ${progress.total})`
                  : `رسم صفحات الكتالوج (${progress.current} من ${progress.total})`}
              </div>
              <div className="cp-prog__bar">
                <div className="cp-prog__fill" style={{ width: `${progress.percent}%` }} />
              </div>
              <div className="cp-prog__s">
                {progress.percent}%
                {progress.failedImages > 0 ? ` • ${progress.failedImages} صنف صورته ماتحمّلتش وهيتشال` : ''}
              </div>
            </div>
          ) : results ? (
            <>
              <div className="cp-note" style={{ background: 'rgba(16,185,129,0.12)', borderColor: 'rgba(16,185,129,0.35)' }}>
                الكتالوج جاهز ✅
                {skipped > 0 ? ` — اتشال ${skipped} صنف لأن صورته ماتحمّلتش.` : ''}
                {results.length > 1 ? ' الملف كبير فاتقسّم لأجزاء، حمّل كل جزء.' : ''}
              </div>
              {results.map((r) => (
                <div className="cp-file" key={r.file.filename}>
                  <div className="cp-file__i">
                    <div className="cp-file__n">{r.file.filename}</div>
                    <div className="cp-file__m">
                      {r.file.itemCount} صنف • {r.file.pageCount} صفحة • {(r.blob.size / 1048576).toFixed(1)} ميجا
                    </div>
                  </div>
                  <button type="button" className="cp-file__b" onClick={() => triggerDownload(r)}>
                    <Download className="w-3.5 h-3.5 inline-block ml-1" aria-hidden="true" />
                    تحميل
                  </button>
                  {canShareFiles(r) && (
                    <button type="button" className="cp-file__b cp-file__b--p" onClick={() => shareFile(r)}>
                      <Share2 className="w-3.5 h-3.5 inline-block ml-1" aria-hidden="true" />
                      مشاركة
                    </button>
                  )}
                </div>
              ))}
            </>
          ) : (
            <>
              <div>
                <div className="cp-lbl">الأصناف اللي هتتصدّر</div>
                <div className="cp-seg" role="group" aria-label="نطاق المخزون">
                  <button type="button" className={`cp-seg__b${scope === 'both' ? ' is-on' : ''}`} onClick={() => setScope('both')}>
                    المتاح بفرعي + المخزن الرئيسي
                  </button>
                  <button type="button" className={`cp-seg__b${scope === 'branch' ? ' is-on' : ''}`} onClick={() => setScope('branch')}>
                    المتاح بفرعي فقط
                  </button>
                </div>
                <div className="cp-hint">
                  فرعك: {branchName}. المتاح بيتحدد من الرصيد من غير ما يظهر في الملف.
                  الأصناف اللي مالهاش صورة مش بتتصدّر خالص.
                  {withoutImageCount > 0
                    ? ` (${withoutImageCount.toLocaleString('en-US')} صنف مستبعد لعدم وجود صورة)`
                    : ''}
                </div>
              </div>

              <div className="cp-row2">
                <div>
                  <div className="cp-lbl">الصنف</div>
                  <select className="cp-sel" value={dept} onChange={(e) => setDept(e.target.value)} aria-label="الصنف">
                    <option value={ALL}>الكل</option>
                    {deptOptions.map((d) => (
                      <option key={d} value={d}>{d}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <div className="cp-lbl">العائلة / الماركة</div>
                  <select className="cp-sel" value={brand} onChange={(e) => setBrand(e.target.value)} aria-label="العائلة">
                    <option value={ALL}>الكل</option>
                    {brandOptions.map((b) => (
                      <option key={b} value={b}>{b}</option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <div className="cp-lbl">بحث بالاسم أو الكود</div>
                <div className="cp-search">
                  <Search className="w-4 h-4" aria-hidden="true" />
                  <input
                    type="search"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="اكتب اسم الصنف أو الكود…"
                    aria-label="بحث في أصناف الكتالوج"
                  />
                  {query && (
                    <button type="button" className="cp-search__x" onClick={() => setQuery('')} aria-label="مسح البحث">
                      <X className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  )}
                </div>
              </div>

              <div>
                <div className="cp-lbl">
                  معاينة الصور بعد الفلترة
                  <span className="cp-lbl__n">{selected.length.toLocaleString('en-US')} صنف</span>
                </div>
                {previewItems.length === 0 ? (
                  <div className="cp-pv__empty">مفيش أصناف مطابقة للفلتر الحالي.</div>
                ) : (
                  <div className="cp-pv">
                    {previewItems.map((p, idx) => {
                      const img = getImageUrl(p) || p.imageUrl || '';
                      const brandName = brandOf(p);
                      return (
                        <div className="cp-pv__c" key={p.id}>
                          <div className="cp-pv__im">
                            <span className="cp-pv__i">{String(idx + 1).padStart(2, '0')}</span>
                            {img ? (
                              <img
                                src={img}
                                alt={p.name}
                                loading="lazy"
                                onError={(e) => {
                                  e.currentTarget.style.visibility = 'hidden';
                                }}
                              />
                            ) : null}
                          </div>
                          <div className="cp-pv__n" title={p.name}>{p.name}</div>
                          <div className="cp-pv__m">
                            {brandName ? <span className="cp-pv__b">{brandName}</span> : null}
                            {p.code ? <span className="cp-pv__k">{p.code}</span> : null}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
                <div className="cp-hint">
                  دي نفس الصور والأسماء اللي هتطلع في الـ PDF بنفس الترتيب (بالفلترة الحالية).
                  {selected.length > PREVIEW_LIMIT
                    ? ` المعاينة بتعرض أول ${PREVIEW_LIMIT} صنف بس من ${selected.length.toLocaleString('en-US')}.`
                    : ''}
                </div>
              </div>

              <div>
                <div className="cp-lbl">عدد الأصناف في الصفحة</div>
                <div className="cp-seg" role="group" aria-label="التخطيط">
                  <button type="button" className={`cp-seg__b${perPage === 6 ? ' is-on' : ''}`} onClick={() => setPerPage(6)}>
                    6 أصناف (صور أكبر)
                  </button>
                  <button type="button" className={`cp-seg__b${perPage === 9 ? ' is-on' : ''}`} onClick={() => setPerPage(9)}>
                    9 أصناف (صفحات أقل)
                  </button>
                </div>
              </div>

              <label className="cp-opt">
                <input type="checkbox" checked={showPrice} onChange={(e) => setShowPrice(e.target.checked)} />
                <div>
                  <b>إظهار سعر الوحدة (طقم / قطعة / كرتونة)</b>
                  <span>مقفول افتراضياً: الكتالوج بيتبعت للعميل من غير أي أسعار أو أرصدة.</span>
                </div>
              </label>

              <div className="cp-sum">
                <div className="cp-sum__c cp-sum__c--a">
                  <div className="cp-sum__n">{selected.length.toLocaleString('en-US')}</div>
                  <div className="cp-sum__l">صنف هيتصدّر</div>
                </div>
                <div className="cp-sum__c cp-sum__c--b">
                  <div className="cp-sum__n">{selected.length ? pages : 0}</div>
                  <div className="cp-sum__l">{fileCount > 1 ? `صفحة × ${fileCount} ملف` : 'صفحة بالغلاف'}</div>
                </div>
                <div className="cp-sum__c cp-sum__c--c">
                  <div className="cp-sum__n">~{selected.length ? estMb.toFixed(0) : 0}</div>
                  <div className="cp-sum__l">ميجا تقريباً</div>
                </div>
              </div>

              {selected.length > PER_FILE && (
                <div className="cp-note">
                  العدد كبير: الملف هيتقسّم لأجزاء (كل جزء حوالي {PER_FILE.toLocaleString('en-US')} صنف) عشان يتبعت بسهولة على الواتساب.
                </div>
              )}
              {selected.length === 0 && (
                <div className="cp-note">مفيش أصناف متاحة ليها صور بالاختيارات دي. جرّب تغيّر النطاق أو الفلتر.</div>
              )}
              {error && (
                <div className="cp-note" style={{ background: 'rgba(225,29,72,0.10)', borderColor: 'rgba(225,29,72,0.35)' }}>
                  {error}
                </div>
              )}
            </>
          )}
        </div>

        <div className="cp-foot">
          {busy ? (
            <button type="button" className="cp-cancel" onClick={() => { cancelRef.current = true; }}>
              إلغاء التجهيز
            </button>
          ) : results ? (
            <>
              <button type="button" className="cp-go" onClick={() => setResults(null)}>
                تصدير بإعدادات تانية
              </button>
              <button type="button" className="cp-cancel" onClick={onClose}>
                تم
              </button>
            </>
          ) : (
            <>
              <button type="button" className="cp-go" onClick={generate} disabled={selected.length === 0}>
                <FileText className="w-4 h-4" aria-hidden="true" />
                إنشاء الـ PDF
              </button>
              <button type="button" className="cp-cancel" onClick={onClose}>
                إلغاء
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};

export default CatalogPdfModal;
