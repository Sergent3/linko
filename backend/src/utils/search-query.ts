// ─────────────────────────────────────────────────────────────────────────────
// Sintassi della ricerca segnalibri, condivisa con il frontend
// (frontend/src/lib/bookmark-search.ts): parole libere + #tag.
// Il frontend la usa per evidenziare, il backend per filtrare in SQL.
// ─────────────────────────────────────────────────────────────────────────────

export interface ParsedSearch {
  /** Parole da trovare in titolo, URL, descrizione o tag */
  terms: string[];
  /** Parole scritte con # davanti: valgono solo sui tag */
  tags: string[];
}

const MAX_WORDS = 8;
const MAX_WORD_LEN = 80;

export function parseSearchQuery(raw: string): ParsedSearch {
  const query: ParsedSearch = { terms: [], tags: [] };
  for (const word of raw.trim().split(/\s+/)) {
    if (!word) continue;
    if (word.startsWith('#')) {
      const tag = word.slice(1);
      if (tag && query.tags.length < MAX_WORDS) query.tags.push(tag.slice(0, MAX_WORD_LEN));
    } else if (query.terms.length < MAX_WORDS) {
      query.terms.push(word.slice(0, MAX_WORD_LEN));
    }
  }
  return query;
}

/** In un pattern ILIKE % e _ sono jolly: vanno resi letterali (usare con ESCAPE '\'). */
export function escapeIlike(s: string): string {
  return s.replace(/[\\%_]/g, (m) => `\\${m}`);
}
