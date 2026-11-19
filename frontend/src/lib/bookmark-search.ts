import type { Bookmark } from '@/types/api';

export interface SearchQuery {
  /** Parole da trovare in titolo, URL, descrizione o tag */
  terms: string[];
  /** Parole scritte con # davanti: valgono solo sui tag */
  tags: string[];
}

/** Minuscolo e senza accenti, così "perche" trova anche "perché" */
function normalize(s: string): string {
  return s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

export function parseQuery(raw: string): SearchQuery {
  const query: SearchQuery = { terms: [], tags: [] };
  for (const word of normalize(raw).split(/\s+/)) {
    if (word.startsWith('#')) {
      if (word.length > 1) query.tags.push(word.slice(1));
    } else if (word) {
      query.terms.push(word);
    }
  }
  return query;
}

export const isEmptyQuery = (q: SearchQuery) => q.terms.length === 0 && q.tags.length === 0;

export function hostnameOf(url: string): string {
  try { return new URL(url).hostname.replace(/^www\./, ''); }
  catch { return ''; }
}

/**
 * Punteggio del segnalibro per la ricerca, null se non corrisponde.
 * Tutte le parole devono comparire; contano di più quelle nel titolo.
 */
export function scoreBookmark(b: Bookmark, query: SearchQuery): number | null {
  const title = normalize(b.title ?? '');
  const host = normalize(hostnameOf(b.url));
  const url = normalize(b.url);
  const description = normalize(b.description ?? '');
  const tags = (b.tags ?? []).map((t) => normalize(t.tag.name));

  let score = 0;
  for (const tag of query.tags) {
    if (tags.includes(tag)) score += 8;
    else if (tags.some((t) => t.includes(tag))) score += 4;
    else return null;
  }
  for (const term of query.terms) {
    if (title.startsWith(term)) score += 10;
    else if (title.includes(term)) score += 8;
    else if (tags.includes(term)) score += 6;
    else if (host.includes(term)) score += 5;
    else if (tags.some((t) => t.includes(term))) score += 4;
    else if (description.includes(term)) score += 3;
    else if (url.includes(term)) score += 1;
    else return null;
  }
  return score;
}

export function searchBookmarks(bookmarks: Bookmark[], query: SearchQuery): Bookmark[] {
  return bookmarks
    .flatMap((b) => {
      const score = scoreBookmark(b, query);
      return score === null ? [] : [{ b, score }];
    })
    .sort((x, y) => y.score - x.score || (x.b.title ?? '').localeCompare(y.b.title ?? '', 'it'))
    .map(({ b }) => b);
}

/** Tratti di `text` da evidenziare: intervalli [inizio, fine) ordinati e senza sovrapposizioni */
export function matchRanges(text: string, terms: string[]): [number, number][] {
  // normalize può cambiare la lunghezza: per ogni carattere normalizzato ricorda quello originale
  let normalized = '';
  const origin: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const n = normalize(text[i]);
    normalized += n;
    for (let j = 0; j < n.length; j++) origin.push(i);
  }

  const ranges: [number, number][] = [];
  for (const term of terms) {
    for (let at = normalized.indexOf(term); at !== -1; at = normalized.indexOf(term, at + term.length)) {
      ranges.push([origin[at], origin[at + term.length - 1] + 1]);
    }
  }
  ranges.sort((a, b) => a[0] - b[0]);

  const merged: [number, number][] = [];
  for (const [start, end] of ranges) {
    const last = merged[merged.length - 1];
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged;
}
