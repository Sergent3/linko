/**
 * Paper accademico ricavato da una voce di feed: autori, abstract e, se c'è, il PDF.
 * Vale per arXiv, bioRxiv, medRxiv, OpenReview, HAL e per qualunque voce che porti
 * già un abstract e un collegamento a un PDF. Senza abstract non è un paper.
 */

export type PaperSource = 'arxiv' | 'biorxiv' | 'medrxiv' | 'openreview' | 'hal' | 'feed';

export interface Paper {
  source: PaperSource;
  id?: string;
  authors: string[];
  categories: string[];
  abstract: string;
  pdfUrl?: string;
  authorsLine: string;
}

export interface PaperInput {
  url: string;
  tags?: string[];
  /** Testo della description/summary, già senza tag. */
  description?: string;
  authors?: string[];
  pdfUrls?: string[];
}

const MIN_ABSTRACT = 80;

function hostOf(url: string): string {
  try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ''); } catch { return ''; }
}

function splitAuthors(raw: string): string[] {
  return raw
    .replace(/\s+and\s+/gi, ', ')
    .split(/\s*;\s*|\s*,\s*/)
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter((s) => s.length > 1 && s.length < 120 && !/announce|abstract|comments/i.test(s));
}

function fromDescription(text: string): { authors: string[]; abstract: string } {
  const t = text.replace(/\s+/g, ' ').trim();
  const abs = t.match(/\bAbstract:\s*([\s\S]+)/i);
  const aut = t.match(/\bAuthors?:\s*(.+?)(?=\s+Abstract:|$)/i);
  const abstract = (abs?.[1] ?? '').trim();
  const authors = aut ? splitAuthors(aut[1]) : [];
  // Senza etichetta "Abstract:", il testo intero è l'abstract (bioRxiv e simili).
  // Un array vuoto è truthy: si guarda la lunghezza, non l'array.
  if (!abstract && authors.length === 0 && t.length >= MIN_ABSTRACT && !/^authors?:/i.test(t)) {
    return { authors: [], abstract: t };
  }
  return { authors, abstract };
}

function arxivId(url: string): string | undefined {
  const m = url.match(/arxiv\.org\/(?:abs|pdf|html)\/([a-z-]+\/\d{7}|\d{4}\.\d{4,5})(v\d+)?/i);
  return m ? `${m[1]}${m[2] ?? ''}` : undefined;
}

function biorxivPdf(url: string, host: 'biorxiv.org' | 'medrxiv.org'): { id?: string; pdfUrl?: string } {
  const m = url.match(/\/content\/(10\.\d{4,}\/[^?#\s]+?)(?:\.full)?(?:\.pdf)?(?:[?#]|$)/i);
  if (!m) return {};
  const id = m[1].replace(/\.full$/, '');
  return { id, pdfUrl: `https://www.${host}/content/${id}.full.pdf` };
}

function halPdf(url: string): { id?: string; pdfUrl?: string } {
  const m = url.match(/\/([a-z][a-z0-9]*-\d{5,})(v\d+)?(?:[/?#]|$)/i);
  if (!m) return {};
  const id = `${m[1]}${m[2] ?? ''}`.toLowerCase();
  return { id, pdfUrl: `https://hal.science/${id}/document` };
}

function openreviewId(url: string): string | undefined {
  try { return new URL(url).searchParams.get('id') ?? undefined; } catch { return undefined; }
}

function finish(source: PaperSource, partial: Omit<Paper, 'source' | 'authorsLine'>): Paper | null {
  const authors = [...new Set(partial.authors.map((a) => a.trim()).filter(Boolean))].slice(0, 40);
  const abstract = partial.abstract.replace(/\s+/g, ' ').trim().slice(0, 4000);
  if (abstract.length < MIN_ABSTRACT) return null;
  const categories = [...new Set(partial.categories.map((c) => c.trim()).filter(Boolean))].slice(0, 12);
  return {
    source,
    ...(partial.id ? { id: partial.id.slice(0, 80) } : {}),
    authors,
    categories,
    abstract,
    ...(partial.pdfUrl ? { pdfUrl: partial.pdfUrl } : {}),
    authorsLine: authors.join(' '),
  };
}

/** Riconosce un paper. Null se la voce non ha un abstract utilizzabile. */
export function paperOf(input: PaperInput): Paper | null {
  const url = input.url;
  const host = hostOf(url);
  const described = fromDescription(input.description ?? '');
  const authors = [...(input.authors ?? []), ...described.authors];
  const tags = (input.tags ?? []).filter(Boolean);
  const pdf = (input.pdfUrls ?? []).find((u) => /^https:\/\//i.test(u));

  if (host === 'arxiv.org' || host.endsWith('.arxiv.org')) {
    const id = arxivId(url) ?? arxivId(pdf ?? '');
    return finish('arxiv', {
      ...(id ? { id } : {}),
      authors,
      categories: tags,
      abstract: described.abstract,
      pdfUrl: pdf ?? (id ? `https://arxiv.org/pdf/${id}` : undefined),
    });
  }

  if (host === 'biorxiv.org' || host === 'medrxiv.org') {
    const derived = biorxivPdf(url, host);
    return finish(host === 'biorxiv.org' ? 'biorxiv' : 'medrxiv', {
      ...(derived.id ? { id: derived.id } : {}),
      authors,
      categories: tags,
      abstract: described.abstract,
      pdfUrl: pdf ?? derived.pdfUrl,
    });
  }

  if (host === 'openreview.net') {
    const id = openreviewId(url) ?? openreviewId(pdf ?? '');
    return finish('openreview', {
      ...(id ? { id } : {}),
      authors,
      categories: tags,
      abstract: described.abstract,
      pdfUrl: pdf ?? (id ? `https://openreview.net/pdf?id=${encodeURIComponent(id)}` : undefined),
    });
  }

  if (host === 'hal.science' || host.endsWith('.archives-ouvertes.fr')) {
    const derived = halPdf(url);
    return finish('hal', {
      ...(derived.id ? { id: derived.id } : {}),
      authors,
      categories: tags,
      abstract: described.abstract,
      pdfUrl: pdf ?? derived.pdfUrl,
    });
  }

  if (!pdf) return null;
  return finish('feed', { authors, categories: tags, abstract: described.abstract, pdfUrl: pdf });
}
