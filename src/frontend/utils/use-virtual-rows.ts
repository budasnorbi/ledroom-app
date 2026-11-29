import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

/** Rows rendered when the viewport has no height yet (first paint, test DOM). */
const FALLBACK_VIEWPORT_ROWS = 30;

export interface VirtualWindow {
  /** First and one-past-last index of the rows to render. */
  start: number;
  end: number;
  /** Empty space above / below the rendered rows (px), so the scrollbar stays true. */
  padTop: number;
  padBottom: number;
}

/**
 * Which rows of a long, fixed-height list are on screen (plus `overscan` either
 * side). Only those get rendered, so a list of thousands of tracks costs as much
 * as a screenful. The scroll position is read once per animation frame.
 */
export function visibleWindow(
  count: number,
  rowHeight: number,
  scrollTop: number,
  viewportHeight: number,
  overscan: number
): VirtualWindow {
  const viewRows =
    viewportHeight > 0 ? Math.ceil(viewportHeight / rowHeight) : FALLBACK_VIEWPORT_ROWS;
  const first = Math.max(0, Math.floor(scrollTop / rowHeight));
  const start = Math.max(0, Math.min(first, count) - overscan);
  const end = Math.min(count, first + viewRows + overscan);
  return {
    start,
    end: Math.max(start, end),
    padTop: start * rowHeight,
    padBottom: Math.max(0, (count - Math.max(start, end)) * rowHeight)
  };
}

export function useVirtualRows(
  scrollRef: RefObject<HTMLElement | null>,
  count: number,
  rowHeight: number,
  overscan = 8
): VirtualWindow & { scrollToTop: () => void; scrollTop: number } {
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(0);
  const frame = useRef<number | null>(null);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onScroll = () => {
      if (frame.current !== null) return;
      frame.current = requestAnimationFrame(() => {
        frame.current = null;
        setScrollTop(el.scrollTop);
      });
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    setViewportHeight(el.clientHeight);
    const ro =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => setViewportHeight(el.clientHeight))
        : null;
    ro?.observe(el);
    return () => {
      el.removeEventListener("scroll", onScroll);
      ro?.disconnect();
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = null;
    };
  }, [scrollRef]);

  const scrollToTop = useCallback(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = 0;
    setScrollTop(0);
  }, [scrollRef]);

  return {
    ...visibleWindow(count, rowHeight, scrollTop, viewportHeight, overscan),
    scrollToTop,
    scrollTop
  };
}
