import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

export interface VirtualRangeInfo {
  start: number;
  end: number;
  total: number;
}

const DEFAULT_BREAKPOINT_COLS = (): number => {
  if (typeof window === 'undefined') return 1;
  const w = window.innerWidth;
  if (w >= 1280) return 4; // xl
  if (w >= 1024) return 3; // lg
  if (w >= 640) return 2;  // sm
  return 1;
};

/* ============================================================================
   1. VirtualTableBody — Windowing للجداول الكبيرة مع الحفاظ على أعمدة <table>
      وSticky <thead> و<tfoot> وتوافق كامل مع RTL
   ============================================================================ */

interface VirtualTableBodyProps<T> {
  items: T[];
  scrollContainerRef: React.RefObject<HTMLDivElement | null>;
  colSpan: number;
  estimateRowHeight?: number;
  getRowEstimate?: (item: T, index: number) => number;
  overscan?: number;
  getRowKey: (item: T, index: number) => string | number;
  renderRow: (item: T, index: number) => React.ReactNode;
  onRangeChange?: (range: VirtualRangeInfo) => void;
  className?: string;
}

export function VirtualTableBody<T>({
  items,
  scrollContainerRef,
  colSpan,
  estimateRowHeight = 52,
  getRowEstimate,
  overscan = 8,
  getRowKey,
  renderRow,
  onRangeChange,
  className,
}: VirtualTableBodyProps<T>) {
  const [viewport, setViewport] = useState<{ scrollTop: number; height: number }>({
    scrollTop: 0,
    height: 560,
  });

  const measure = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const nextTop = el.scrollTop;
    const nextHeight = el.clientHeight || 560;
    setViewport((prev) =>
      Math.abs(prev.scrollTop - nextTop) < 4 && Math.abs(prev.height - nextHeight) < 4
        ? prev
        : { scrollTop: nextTop, height: nextHeight }
    );
  }, [scrollContainerRef]);

  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    measure();

    let rafId: number | null = null;
    const onScroll = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        measure();
      });
    };

    el.addEventListener('scroll', onScroll, { passive: true });
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    ro?.observe(el);

    return () => {
      el.removeEventListener('scroll', onScroll);
      ro?.disconnect();
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [scrollContainerRef, measure, items.length]);

  const { startIndex, endIndex, topSpacerHeight, bottomSpacerHeight } = useMemo(() => {
    const total = items.length;
    if (total === 0) {
      return { startIndex: 0, endIndex: -1, topSpacerHeight: 0, bottomSpacerHeight: 0 };
    }

    if (!getRowEstimate) {
      const rowH = Math.max(24, estimateRowHeight);
      const rawStart = Math.floor(viewport.scrollTop / rowH);
      const visibleCount = Math.ceil(viewport.height / rowH);
      const start = Math.max(0, rawStart - overscan);
      const end = Math.min(total - 1, rawStart + visibleCount + overscan);
      return {
        startIndex: start,
        endIndex: end,
        topSpacerHeight: start * rowH,
        bottomSpacerHeight: Math.max(0, total - 1 - end) * rowH,
      };
    }

    // حساب دقيق عند اختلاف ارتفاع بعض الصفوف (مثل صف تفصيلي مُوسَّع)
    const offsets = new Float64Array(total + 1);
    for (let i = 0; i < total; i++) {
      offsets[i + 1] = offsets[i] + Math.max(24, getRowEstimate(items[i], i));
    }
    const minY = Math.max(0, viewport.scrollTop);
    const maxY = viewport.scrollTop + viewport.height;

    let lo = 0;
    let hi = total - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (offsets[mid + 1] <= minY) lo = mid + 1;
      else hi = mid;
    }
    const start = Math.max(0, lo - overscan);

    let endCursor = lo;
    while (endCursor < total - 1 && offsets[endCursor + 1] < maxY) {
      endCursor++;
    }
    const end = Math.min(total - 1, endCursor + overscan);

    return {
      startIndex: start,
      endIndex: end,
      topSpacerHeight: offsets[start],
      bottomSpacerHeight: Math.max(0, offsets[total] - offsets[end + 1]),
    };
  }, [items, viewport.scrollTop, viewport.height, estimateRowHeight, getRowEstimate, overscan]);

  useEffect(() => {
    if (!onRangeChange) return;
    onRangeChange({
      start: items.length === 0 ? 0 : startIndex + 1,
      end: items.length === 0 ? 0 : endIndex + 1,
      total: items.length,
    });
  }, [startIndex, endIndex, items.length, onRangeChange]);

  const visibleSlice = useMemo(() => {
    if (endIndex < startIndex || items.length === 0) return [];
    const slice: Array<{ item: T; index: number }> = [];
    for (let i = startIndex; i <= endIndex; i++) {
      slice.push({ item: items[i], index: i });
    }
    return slice;
  }, [items, startIndex, endIndex]);

  return (
    <tbody className={className}>
      {topSpacerHeight > 0 && (
        <tr aria-hidden="true" className="pointer-events-none">
          <td
            colSpan={colSpan}
            style={{ height: `${topSpacerHeight}px`, padding: 0, border: 0 }}
          />
        </tr>
      )}
      {visibleSlice.map(({ item, index }) => (
        <React.Fragment key={getRowKey(item, index)}>
          {renderRow(item, index)}
        </React.Fragment>
      ))}
      {bottomSpacerHeight > 0 && (
        <tr aria-hidden="true" className="pointer-events-none">
          <td
            colSpan={colSpan}
            style={{ height: `${bottomSpacerHeight}px`, padding: 0, border: 0 }}
          />
        </tr>
      )}
    </tbody>
  );
}

/* ============================================================================
   2. VirtualList — Windowing للبطاقات الرأسية بارتفاع متغير (قوائم الموبايل وملفات العملاء)
      يقيس ارتفاع كل كارت فعلياً عبر ResizeObserver لضمان عدم تداخل الكروت
   ============================================================================ */

interface VirtualListProps<T> {
  items: T[];
  estimateItemHeight?: number;
  overscan?: number;
  gap?: number;
  useWindowScroll?: boolean;
  scrollContainerRef?: React.RefObject<HTMLDivElement | null>;
  className?: string;
  getItemKey: (item: T, index: number) => string | number;
  renderItem: (item: T, index: number) => React.ReactNode;
  onRangeChange?: (range: VirtualRangeInfo) => void;
}

export function VirtualList<T>({
  items,
  estimateItemHeight = 220,
  overscan = 4,
  gap = 12,
  useWindowScroll = true,
  scrollContainerRef,
  className = 'flex flex-col gap-3',
  getItemKey,
  renderItem,
  onRangeChange,
}: VirtualListProps<T>) {
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const heightsRef = useRef<Map<number, number>>(new Map());
  const [measureVersion, setMeasureVersion] = useState(0);
  const [windowMetrics, setWindowMetrics] = useState<{ relTop: number; relBottom: number }>({
    relTop: 0,
    relBottom: 900,
  });

  // إعادة ضبط قياسات الارتفاع لما طول أو محتوى المصفوفة يتغيّر جذرياً
  useEffect(() => {
    heightsRef.current.clear();
    setMeasureVersion((v) => v + 1);
  }, [items]);

  const updateMetrics = useCallback(() => {
    if (useWindowScroll) {
      const el = wrapperRef.current;
      if (!el || typeof window === 'undefined') return;
      const rect = el.getBoundingClientRect();
      const relTop = Math.max(0, -rect.top);
      const relBottom = Math.max(0, window.innerHeight - rect.top);
      setWindowMetrics((prev) =>
        Math.abs(prev.relTop - relTop) < 8 && Math.abs(prev.relBottom - relBottom) < 8
          ? prev
          : { relTop, relBottom }
      );
    } else {
      const el = scrollContainerRef?.current;
      if (!el) return;
      const relTop = el.scrollTop;
      const relBottom = el.scrollTop + (el.clientHeight || 600);
      setWindowMetrics((prev) =>
        Math.abs(prev.relTop - relTop) < 8 && Math.abs(prev.relBottom - relBottom) < 8
          ? prev
          : { relTop, relBottom }
      );
    }
  }, [useWindowScroll, scrollContainerRef]);

  useEffect(() => {
    updateMetrics();
    let rafId: number | null = null;
    const onScrollOrResize = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        updateMetrics();
      });
    };

    const target: EventTarget | null = useWindowScroll ? window : scrollContainerRef?.current ?? null;
    target?.addEventListener('scroll', onScrollOrResize, { passive: true });
    window.addEventListener('resize', onScrollOrResize, { passive: true });

    return () => {
      target?.removeEventListener('scroll', onScrollOrResize);
      window.removeEventListener('resize', onScrollOrResize);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [useWindowScroll, scrollContainerRef, updateMetrics, items.length]);

  const { startIndex, endIndex, paddingTop, paddingBottom } = useMemo(() => {
    const total = items.length;
    if (total === 0) {
      return { startIndex: 0, endIndex: -1, paddingTop: 0, paddingBottom: 0 };
    }

    const offsets = new Float64Array(total + 1);
    for (let i = 0; i < total; i++) {
      const h = heightsRef.current.get(i) ?? estimateItemHeight;
      offsets[i + 1] = offsets[i] + h + (i < total - 1 ? gap : 0);
    }

    const overscanPx = overscan * (estimateItemHeight + gap);
    const minY = Math.max(0, windowMetrics.relTop - overscanPx);
    const maxY = windowMetrics.relBottom + overscanPx;

    let start = 0;
    while (start < total - 1 && offsets[start + 1] < minY) {
      start++;
    }
    let end = start;
    while (end < total - 1 && offsets[end + 1] < maxY) {
      end++;
    }

    return {
      startIndex: start,
      endIndex: end,
      paddingTop: offsets[start],
      paddingBottom: Math.max(0, offsets[total] - offsets[end + 1]),
    };
  }, [items, estimateItemHeight, gap, overscan, windowMetrics.relTop, windowMetrics.relBottom, measureVersion]);

  useEffect(() => {
    if (!onRangeChange) return;
    onRangeChange({
      start: items.length === 0 ? 0 : startIndex + 1,
      end: items.length === 0 ? 0 : endIndex + 1,
      total: items.length,
    });
  }, [startIndex, endIndex, items.length, onRangeChange]);

  const itemRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  useLayoutEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      let changed = false;
      for (const entry of entries) {
        const idxAttr = (entry.target as HTMLElement).dataset.vindex;
        if (idxAttr === undefined) continue;
        const idx = Number(idxAttr);
        const h = Math.round(entry.borderBoxSize?.[0]?.blockSize ?? (entry.target as HTMLElement).offsetHeight);
        if (h > 0 && Math.abs((heightsRef.current.get(idx) ?? 0) - h) >= 2) {
          heightsRef.current.set(idx, h);
          changed = true;
        }
      }
      if (changed) setMeasureVersion((v) => v + 1);
    });
    itemRefs.current.forEach((node) => ro.observe(node));
    return () => ro.disconnect();
  }, [startIndex, endIndex, items]);

  const visibleSlice = useMemo(() => {
    if (endIndex < startIndex || items.length === 0) return [];
    const slice: Array<{ item: T; index: number }> = [];
    for (let i = startIndex; i <= endIndex; i++) {
      slice.push({ item: items[i], index: i });
    }
    return slice;
  }, [items, startIndex, endIndex]);

  return (
    <div
      ref={wrapperRef}
      className={className}
      style={{
        paddingTop: paddingTop > 0 ? `${paddingTop}px` : undefined,
        paddingBottom: paddingBottom > 0 ? `${paddingBottom}px` : undefined,
      }}
    >
      {visibleSlice.map(({ item, index }) => (
        <div
          key={getItemKey(item, index)}
          data-vindex={index}
          ref={(node) => {
            if (node) itemRefs.current.set(index, node);
            else itemRefs.current.delete(index);
          }}
        >
          {renderItem(item, index)}
        </div>
      ))}
    </div>
  );
}

/* ============================================================================
   3. VirtualCardGrid — Windowing لشبكة البطاقات متعددة الأعمدة (1 / 2 / 3 / 4 أعمدة)
   ============================================================================ */

interface VirtualCardGridProps<T> {
  items: T[];
  estimateRowHeight?: number;
  gap?: number;
  overscanRows?: number;
  gridClassName?: string;
  getColumnCount?: () => number;
  getItemKey: (item: T, index: number) => string | number;
  renderItem: (item: T, index: number) => React.ReactNode;
  onRangeChange?: (range: VirtualRangeInfo) => void;
}

export function VirtualCardGrid<T>({
  items,
  estimateRowHeight = 350,
  gap = 16,
  overscanRows = 2,
  gridClassName = 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4',
  getColumnCount = DEFAULT_BREAKPOINT_COLS,
  getItemKey,
  renderItem,
  onRangeChange,
}: VirtualCardGridProps<T>) {
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const firstCardRef = useRef<HTMLDivElement | null>(null);
  const [cols, setCols] = useState<number>(() => getColumnCount());
  const [measuredRowHeight, setMeasuredRowHeight] = useState<number>(estimateRowHeight);
  const [windowMetrics, setWindowMetrics] = useState<{ relTop: number; relBottom: number }>({
    relTop: 0,
    relBottom: 950,
  });

  const updateMetrics = useCallback(() => {
    setCols((prev) => {
      const next = Math.max(1, getColumnCount());
      return prev === next ? prev : next;
    });
    const el = wrapperRef.current;
    if (!el || typeof window === 'undefined') return;
    const rect = el.getBoundingClientRect();
    const relTop = Math.max(0, -rect.top);
    const relBottom = Math.max(0, window.innerHeight - rect.top);
    setWindowMetrics((prev) =>
      Math.abs(prev.relTop - relTop) < 8 && Math.abs(prev.relBottom - relBottom) < 8
        ? prev
        : { relTop, relBottom }
    );
  }, [getColumnCount]);

  useEffect(() => {
    updateMetrics();
    let rafId: number | null = null;
    const onScrollOrResize = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        updateMetrics();
      });
    };
    window.addEventListener('scroll', onScrollOrResize, { passive: true });
    window.addEventListener('resize', onScrollOrResize, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScrollOrResize);
      window.removeEventListener('resize', onScrollOrResize);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [updateMetrics, items.length]);

  useLayoutEffect(() => {
    const node = firstCardRef.current;
    if (!node || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const h = Math.round(entries[0]?.borderBoxSize?.[0]?.blockSize ?? node.offsetHeight);
      if (h > 80 && Math.abs(h - measuredRowHeight) >= 4) {
        setMeasuredRowHeight(h);
      }
    });
    ro.observe(node);
    return () => ro.disconnect();
  }, [measuredRowHeight, cols, items.length]);

  const { startIndex, endIndex, paddingTop, paddingBottom } = useMemo(() => {
    const total = items.length;
    if (total === 0) {
      return { startIndex: 0, endIndex: -1, paddingTop: 0, paddingBottom: 0 };
    }
    const stride = Math.max(100, measuredRowHeight + gap);
    const totalRows = Math.ceil(total / cols);
    const rawStartRow = Math.floor(windowMetrics.relTop / stride);
    const rawEndRow = Math.floor(windowMetrics.relBottom / stride);

    const startRow = Math.max(0, rawStartRow - overscanRows);
    const endRow = Math.min(totalRows - 1, rawEndRow + overscanRows);

    return {
      startIndex: startRow * cols,
      endIndex: Math.min(total - 1, (endRow + 1) * cols - 1),
      paddingTop: startRow * stride,
      paddingBottom: Math.max(0, totalRows - 1 - endRow) * stride,
    };
  }, [items.length, cols, measuredRowHeight, gap, overscanRows, windowMetrics.relTop, windowMetrics.relBottom]);

  useEffect(() => {
    if (!onRangeChange) return;
    onRangeChange({
      start: items.length === 0 ? 0 : startIndex + 1,
      end: items.length === 0 ? 0 : endIndex + 1,
      total: items.length,
    });
  }, [startIndex, endIndex, items.length, onRangeChange]);

  const visibleSlice = useMemo(() => {
    if (endIndex < startIndex || items.length === 0) return [];
    const slice: Array<{ item: T; index: number }> = [];
    for (let i = startIndex; i <= endIndex; i++) {
      slice.push({ item: items[i], index: i });
    }
    return slice;
  }, [items, startIndex, endIndex]);

  return (
    <div
      ref={wrapperRef}
      style={{
        paddingTop: paddingTop > 0 ? `${paddingTop}px` : undefined,
        paddingBottom: paddingBottom > 0 ? `${paddingBottom}px` : undefined,
      }}
    >
      <div className={gridClassName}>
        {visibleSlice.map(({ item, index }, localIdx) => (
          <div
            key={getItemKey(item, index)}
            ref={localIdx === 0 ? firstCardRef : undefined}
            className="h-full"
          >
            {renderItem(item, index)}
          </div>
        ))}
      </div>
    </div>
  );
}
