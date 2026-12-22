/**
 * Scansia dei paper. Il testo mostrato è l'abstract già nel feed.
 * Autori e temi dei paper salvati fanno salire in cima i successivi, senza modelli esterni.
 */

export interface ShelfPaper {
  authors: string[];
  categories: string[];
}

export interface StoredTaste {
  authors: string[];
  categories: string[];
}

export type PaperBoost = 'both' | 'author' | 'topic' | null;

interface Person {
  full: string;
  surname: string;
  initial: string;
}

const STOP = new Set(['and', 'et', 'al']);

/** Toglie gli accenti TeX degli feed (`\'o`, `\``a`) e i segni diacritici. */
export function plainName(raw: string): string {
  return raw
    .replace(/\\[`'^"~=.]\{?([A-Za-z])\}?/g, '$1')
    .replace(/\\c\{?([A-Za-z])\}?/g, '$1')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z\s'-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Un campo può contenere tutta la lista separata da virgole. */
export function personNames(authors: string[]): string[] {
  const out: string[] = [];
  for (const raw of authors) {
    const parts = raw.replace(/\s+and\s+/gi, ', ').split(/\s*;\s*|\s*,\s*/);
    for (const part of parts) {
      const name = part.replace(/\s+/g, ' ').trim();
      if (name.length > 1 && name.length < 80 && !/announce|abstract|comments/i.test(name)) out.push(name);
    }
  }
  return out;
}

function personOf(name: string): Person | null {
  const tokens = plainName(name).split(' ').filter((token) => token.length > 0 && !STOP.has(token));
  const words = tokens.filter((token) => token.length > 1);
  if (words.length === 0) return null;
  const surname = words[words.length - 1];
  if (surname.length < 2) return null;
  const initial = (tokens.find((token) => token.length === 1) ?? words[0])[0];
  return { full: words.join(' '), surname, initial };
}

export function parseStoredTaste(value: unknown): StoredTaste {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { authors: [], categories: [] };
  const raw = value as { authors?: unknown; categories?: unknown };
  const authors = Array.isArray(raw.authors)
    ? raw.authors.filter((a): a is string => typeof a === 'string' && a.trim().length > 1).slice(0, 300)
    : [];
  const categories = Array.isArray(raw.categories)
    ? raw.categories.filter((c): c is string => typeof c === 'string' && c.trim().length > 0).slice(0, 80)
    : [];
  return { authors, categories };
}

export function mergeTaste(prev: StoredTaste, paper: ShelfPaper): StoredTaste {
  const authors = [...personNames(paper.authors), ...prev.authors]
    .map((name) => name.replace(/\s+/g, ' ').trim())
    .filter((name) => name.length > 1);
  const categories = [...paper.categories, ...prev.categories]
    .map((cat) => cat.trim())
    .filter((cat) => cat.length > 0 && cat.length < 40);
  return {
    authors: [...new Set(authors)].slice(0, 300),
    categories: [...new Set(categories)].slice(0, 80),
  };
}

interface TasteIndex {
  full: Set<string>;
  surnameInitial: Set<string>;
  categories: Set<string>;
}

export function tasteFrom(stored: StoredTaste): TasteIndex {
  const full = new Set<string>();
  const surnameInitial = new Set<string>();
  for (const name of personNames(stored.authors)) {
    const person = personOf(name);
    if (!person) continue;
    full.add(person.full);
    surnameInitial.add(`${person.surname}|${person.initial}`);
  }
  return {
    full,
    surnameInitial,
    categories: new Set(stored.categories.map((cat) => cat.trim().toLowerCase()).filter(Boolean)),
  };
}

export function paperBoost(paper: ShelfPaper, taste: TasteIndex): PaperBoost {
  let author = false;
  for (const name of personNames(paper.authors)) {
    const person = personOf(name);
    if (!person) continue;
    if (taste.full.has(person.full) || taste.surnameInitial.has(`${person.surname}|${person.initial}`)) {
      author = true;
      break;
    }
  }
  const topic = paper.categories.some((cat) => taste.categories.has(cat.trim().toLowerCase()));
  if (author && topic) return 'both';
  if (author) return 'author';
  if (topic) return 'topic';
  return null;
}

const BOOST_RANK: Record<Exclude<PaperBoost, null>, number> = { both: 3, author: 2, topic: 1 };

export function compareShelf<T extends { boost: PaperBoost; listedAt: Date | string }>(a: T, b: T): number {
  const rb = b.boost ? BOOST_RANK[b.boost] : 0;
  const ra = a.boost ? BOOST_RANK[a.boost] : 0;
  if (rb !== ra) return rb - ra;
  return +new Date(b.listedAt) - +new Date(a.listedAt);
}
