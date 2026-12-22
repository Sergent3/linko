'use client';

import { useEffect } from 'react';

/**
 * Sezione (categoria) che si sta leggendo: l'ultima, tra gli elementi [data-cat] dentro root,
 * il cui titolo è passato sotto la barra fissa. Usata da Rivista e Paper per evidenziare
 * l'argomento nella riga in cima.
 */
export function useCurrentSection(
  root: React.RefObject<HTMLElement | null>,
  active: boolean,
  watch: unknown,
  onChange: (key: string | null) => void,
) {
  useEffect(() => {
    if (!active) { onChange(null); return; }
    let frame = 0;
    const measure = () => {
      frame = 0;
      const css = getComputedStyle(document.documentElement);
      const line = (parseFloat(css.getPropertyValue('--header-h')) || 56) + (parseFloat(css.getPropertyValue('--bar-h')) || 0) + 60;
      let at: string | null = null;
      for (const el of root.current?.querySelectorAll<HTMLElement>('[data-cat]') ?? []) {
        if (el.getBoundingClientRect().top <= line) at = el.dataset.cat ?? null;
        else break;
      }
      onChange(at);
    };
    const onScroll = () => { if (!frame) frame = requestAnimationFrame(measure); };
    measure();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => { window.removeEventListener('scroll', onScroll); window.removeEventListener('resize', onScroll); if (frame) cancelAnimationFrame(frame); };
  }, [root, active, watch, onChange]);
}
