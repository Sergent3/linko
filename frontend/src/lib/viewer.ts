'use client';

import { useEffect, useState } from 'react';

const HTTPS_VIEWER_ORIGIN = 'https://linko.51-38-82-241.sslip.io';

/**
 * Il viewer remoto (/viewer, servito da Caddy) è sempre disponibile:
 * su HTTPS usa i percorsi relativi (/viewer/...), su HTTP punta alla versione HTTPS.
 */
export function useViewerAvailable(): boolean {
  const [available, setAvailable] = useState(false);
  useEffect(() => { setAvailable(true); }, []);
  return available;
}

function viewerBase(): string {
  if (typeof window !== 'undefined' && window.location.protocol !== 'https:') {
    return HTTPS_VIEWER_ORIGIN;
  }
  return '';
}

/** Indirizzo della home del viewer o dei suoi sottopercorsi (es. /viewer/ o /viewer/files). */
export function viewerPath(path = '/viewer/'): string {
  return `${viewerBase()}${path}`;
}

/** Segnalibro aperto nel viewer remoto. */
export function viewerBookmarkHref(bookmarkId: string, back = '/bookmarks'): string {
  return `${viewerBase()}/viewer/view?id=${encodeURIComponent(bookmarkId)}&back=${encodeURIComponent(back)}`;
}

/**
 * Pagina seguita in Aggiornamenti aperta nel viewer remoto.
 * back = pagina di Linko a cui torna la ✕ del viewer.
 */
export function viewerSourceHref(sourceId: string, back = '/updates'): string {
  return `${viewerBase()}/viewer/view?source=${encodeURIComponent(sourceId)}&back=${encodeURIComponent(back)}`;
}

/** Elemento di Aggiornamenti (il link aggiornato) aperto nel viewer remoto. */
export function viewerItemHref(itemId: string, back = '/updates'): string {
  return `${viewerBase()}/viewer/view?item=${encodeURIComponent(itemId)}&back=${encodeURIComponent(back)}`;
}

/**
 * Indirizzo arbitrario (es. un risultato della Cerca) aperto nel viewer remoto.
 * Usa il profilo del viewer con i login reali; il server blocca gli indirizzi interni.
 */
export function viewerUrlHref(url: string, back = '/updates/cerca'): string {
  return `${viewerBase()}/viewer/view?url=${encodeURIComponent(url)}&back=${encodeURIComponent(back)}`;
}
