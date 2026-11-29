/**
 * Scheda paper salvata sull'elemento (autori, abstract, PDF).
 * La scrive il worker; qui si legge soltanto. Senza abstract non è un paper.
 */

const SOURCES = new Set(['arxiv', 'biorxiv', 'medrxiv', 'openreview', 'hal', 'feed']);

export interface StoredPaper {
  source: string;
  id?: string;
  authors: string[];
  categories: string[];
  abstract: string;
  pdfUrl?: string;
  authorsLine: string;
}

export function readPaper(value: unknown): StoredPaper | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.abstract !== 'string') return null;
  const abstract = raw.abstract.replace(/\s+/g, ' ').trim();
  if (abstract.length < 80) return null;
  const authors = Array.isArray(raw.authors)
    ? raw.authors.filter((a): a is string => typeof a === 'string' && a.trim().length > 1).slice(0, 40)
    : [];
  const categories = Array.isArray(raw.categories)
    ? raw.categories.filter((c): c is string => typeof c === 'string' && c.trim().length > 0).slice(0, 12)
    : [];
  const source = typeof raw.source === 'string' && SOURCES.has(raw.source) ? raw.source : 'feed';
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim().slice(0, 80) : undefined;
  const pdfUrl = typeof raw.pdfUrl === 'string' && raw.pdfUrl.startsWith('https://') ? raw.pdfUrl : undefined;
  return {
    source,
    ...(id ? { id } : {}),
    authors,
    categories,
    abstract,
    ...(pdfUrl ? { pdfUrl } : {}),
    authorsLine: authors.join(' '),
  };
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Abstract come HTML, per il riassunto su richiesta: non si riscarica la pagina. */
export function paperAsHtml(abstract: string): string {
  return `<p>${escapeHtml(abstract)}</p>`;
}
