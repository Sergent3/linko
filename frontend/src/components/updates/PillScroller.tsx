'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

/** Una riga di pillole. Il resto si raggiunge con le frecce o con la rotella. */
export function PillScroller({
  label,
  prevLabel,
  nextLabel,
  watch,
  navClass,
  follow,
  children,
}: {
  label: string;
  prevLabel: string;
  nextLabel: string;
  /** Quando cambia, la pillola scelta torna in vista. */
  watch?: unknown;
  navClass?: string;
  /** Seconda riga: resta staccata da quella sopra. */
  follow?: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLElement>(null);
  const [edges, setEdges] = useState({ start: false, end: false });

  const update = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const start = el.scrollLeft > 4;
    const end = el.scrollLeft + el.clientWidth < el.scrollWidth - 4;
    setEdges((prev) => (prev.start === start && prev.end === end ? prev : { start, end }));
  }, []);

  const reveal = useCallback((pill: HTMLElement, smooth: boolean) => {
    const el = ref.current;
    if (!el) return;
    const left = pill.offsetLeft - el.offsetLeft;
    if (left < el.scrollLeft + 40 || left + pill.offsetWidth > el.scrollLeft + el.clientWidth - 40) {
      el.scrollTo({ left: Math.max(0, left - (el.clientWidth - pill.offsetWidth) / 2), behavior: smooth ? 'smooth' : 'auto' });
    }
  }, []);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || Math.abs(e.deltaY) <= Math.abs(e.deltaX) || el.scrollWidth <= el.clientWidth) return;
      e.preventDefault();
      el.scrollLeft += e.deltaY;
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    const mo = new MutationObserver(update);
    mo.observe(el, { childList: true, subtree: true, characterData: true });
    return () => { ro.disconnect(); mo.disconnect(); el.removeEventListener('wheel', onWheel); };
  }, [update]);

  useEffect(() => {
    const pill = ref.current?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (pill) reveal(pill, true);
  }, [watch, reveal]);

  const page = (dir: 1 | -1) => ref.current?.scrollBy({ left: dir * Math.max(160, ref.current.clientWidth * 0.75), behavior: 'smooth' });

  return (
    <div className={follow ? 'mag-index-wrap is-follow' : 'mag-index-wrap'}>
      {edges.start && (
        <button type="button" className="mag-index-arrow is-start" onClick={() => page(-1)} aria-label={prevLabel} tabIndex={-1}>
          <ChevronLeft size={16} aria-hidden="true" />
        </button>
      )}
      <nav
        ref={ref}
        className={navClass ? `mag-index ${navClass}` : 'mag-index'}
        aria-label={label}
        onScroll={update}
        onFocus={(e) => {
          const pill = (e.target as HTMLElement).closest('button');
          if (!pill || !ref.current?.contains(pill)) return;
          // Il click del mouse dà il focus prima del rilascio: scorrere ora sposta la pillola e il click non parte.
          if (!pill.matches(':focus-visible')) return;
          reveal(pill, false);
        }}
      >
        {children}
      </nav>
      {edges.end && (
        <button type="button" className="mag-index-arrow is-end" onClick={() => page(1)} aria-label={nextLabel} tabIndex={-1}>
          <ChevronRight size={16} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
