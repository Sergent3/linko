/** Scheda di un paper, come arriva dal backend. Senza abstract non si mostra. */

export interface PaperMeta {
  source: 'arxiv' | 'biorxiv' | 'medrxiv' | 'openreview' | 'hal' | 'feed';
  id?: string;
  authors: string[];
  categories: string[];
  abstract: string;
  pdfUrl?: string;
}

const SOURCES = new Set<PaperMeta['source']>(['arxiv', 'biorxiv', 'medrxiv', 'openreview', 'hal', 'feed']);

export function asPaper(value: unknown): PaperMeta | null {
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
  const source = typeof raw.source === 'string' && SOURCES.has(raw.source as PaperMeta['source'])
    ? raw.source as PaperMeta['source']
    : 'feed';
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : undefined;
  const pdfUrl = typeof raw.pdfUrl === 'string' && raw.pdfUrl.startsWith('https://') ? raw.pdfUrl : undefined;
  return { source, ...(id ? { id } : {}), authors, categories, abstract, ...(pdfUrl ? { pdfUrl } : {}) };
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function sourceLabel(source: string): string {
  switch (source) {
    case 'arxiv': return 'arXiv';
    case 'biorxiv': return 'bioRxiv';
    case 'medrxiv': return 'medRxiv';
    case 'openreview': return 'OpenReview';
    case 'hal': return 'HAL';
    default: return 'Paper';
  }
}

/** Fino a tre autori, poi «et al.». */
export function authorsLabel(authors: string[]): string {
  if (authors.length <= 3) return authors.join(', ');
  return `${authors.slice(0, 3).join(', ')} et al.`;
}
