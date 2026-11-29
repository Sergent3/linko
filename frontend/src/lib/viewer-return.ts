'use client';

import { useEffect } from 'react';
import type { WatchItem } from '@/types/api';

// Ritorno dal viewer remoto: il viewer apre con navigazione piena e la ✕ fa location.replace(back),
// quindi la pagina Linko si ricarica da capo e lo scroll va perso. Qui memorizziamo la posizione
// prima di aprire e la ripristiniamo quando si torna su quella stessa pagina (una volta sola).

const KEY = 'linko:viewer-return';
const PREVIEW_KEY = 'linko:viewer-preview';
const MAX_AGE_MS = 30 * 60_000; // oltre mezz'ora il ritorno non è più sensato

/**
 * Prima di aprire il viewer da un articolo: ricorda l'articolo, per riaprirne l'anteprima al
 * ritorno. `back` = stesso path passato al viewer (quello su cui la ✕ fa tornare).
 */
export function rememberViewerPreview(item: WatchItem, back: string): void {
  if (!back || !back.startsWith('/')) return;
  try {
    sessionStorage.setItem(PREVIEW_KEY, JSON.stringify({ back, item, t: Date.now() }));
  } catch {
    /* storage non disponibile: niente riapertura */
  }
}

/** Al ritorno sulla pagina: l'articolo di cui riaprire l'anteprima (una volta sola), se il back combacia. */
export function takeViewerPreview(): WatchItem | null {
  try {
    const raw = sessionStorage.getItem(PREVIEW_KEY);
    if (!raw) return null;
    const saved = JSON.parse(raw) as { back?: string; item?: WatchItem; t?: number };
    if (!saved?.item || typeof saved.back !== 'string') return null;
    const stale = saved.t ? Date.now() - saved.t > MAX_AGE_MS : false;
    const here = window.location.pathname + window.location.search;
    const matches = saved.back === here || saved.back === window.location.pathname;
    if (stale || !matches) {
      if (stale) sessionStorage.removeItem(PREVIEW_KEY);
      return null;
    }
    sessionStorage.removeItem(PREVIEW_KEY);
    return saved.item;
  } catch {
    return null;
  }
}

/** Prima di aprire il viewer: memorizza dove tornare. `back` = stesso path passato al viewer. */
export function rememberViewerReturn(back: string): void {
  if (!back || !back.startsWith('/')) return;
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ back, y: window.scrollY, t: Date.now() }));
  } catch {
    /* storage non disponibile: niente ritorno preciso */
  }
}

/**
 * Al ritorno dal viewer ripristina la posizione di scroll della pagina (una volta sola).
 * Va chiamato una volta per il layout dell'area app: la ✕ del viewer ricarica la pagina, quindi
 * l'effetto parte sul montaggio e trova l'eventuale marcatore lasciato da rememberViewerReturn.
 */
export function useViewerReturn(): void {
  useEffect(() => {
    let saved: { back?: string; y?: number; t?: number } | null = null;
    try {
      const raw = sessionStorage.getItem(KEY);
      if (!raw) return;
      saved = JSON.parse(raw);
    } catch {
      return;
    }
    if (!saved || typeof saved.y !== 'number' || typeof saved.back !== 'string') return;
    if (saved.t && Date.now() - saved.t > MAX_AGE_MS) {
      try { sessionStorage.removeItem(KEY); } catch { /* ignora */ }
      return;
    }
    const here = window.location.pathname + window.location.search;
    // Il viewer può tornare al path con o senza query (es. /bookmarks vs /bookmarks?...): basta il path.
    if (saved.back !== here && saved.back !== window.location.pathname) return;

    const y = saved.y;
    try { sessionStorage.removeItem(KEY); } catch { /* ignora */ }
    if (y <= 0) return;

    let stop = false;
    const abort = () => { stop = true; cleanup(); };
    const cleanup = () => {
      window.removeEventListener('wheel', abort);
      window.removeEventListener('touchmove', abort);
      window.removeEventListener('keydown', abort);
    };
    // Se l'utente scorre di suo durante il caricamento, non combattiamo: lasciamo stare.
    window.addEventListener('wheel', abort, { passive: true });
    window.addEventListener('touchmove', abort, { passive: true });
    window.addEventListener('keydown', abort);

    // Il contenuto arriva in modo asincrono: aspettiamo che la pagina sia abbastanza alta da
    // raggiungere y, poi scrolliamo una volta sola. Timeout di sicurezza ~6s.
    const started = Date.now();
    const tick = () => {
      if (stop) return;
      const maxY = document.documentElement.scrollHeight - window.innerHeight;
      if (maxY >= y) {
        window.scrollTo(0, y);
        stop = true;
        cleanup();
        return;
      }
      if (Date.now() - started > 6000) {
        // La pagina non è tornata alta quanto prima: andiamo il più vicino possibile.
        if (maxY > 0) window.scrollTo(0, Math.max(0, maxY));
        stop = true;
        cleanup();
        return;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);

    return () => { stop = true; cleanup(); };
  }, []);
}
