import { Prisma } from '@prisma/client';

/**
 * Ricerca negli aggiornamenti con frasi in linguaggio naturale ("come si addestra un llm"):
 * le parole vuote si ignorano, le altre si cercano come radice a inizio parola (addestra →
 * addestrato, addestramento; train → training) nel titolo, nella sua traduzione italiana e
 * nell'indirizzo. La frase arriva anche tradotta in inglese (dal browser): vale la migliore
 * delle due. Se nessun titolo contiene tutte le parole, si mostrano quelli che ne hanno di più.
 * Con i concetti di search-expand.ts una parola vale anche per i suoi sinonimi (ef2000 → eurofighter).
 * Tra virgolette si cerca la sequenza esatta di parole, senza radici né sinonimi.
 */

const STOPWORDS = new Set([
  // italiano
  'a', 'ad', 'al', 'allo', 'alla', 'ai', 'agli', 'alle', 'anche', 'c', 'che', 'chi', 'ci', 'come', 'con', 'cosa', 'cos',
  'da', 'dal', 'dallo', 'dalla', 'dai', 'dagli', 'dalle', 'del', 'dello', 'della', 'dei', 'degli', 'delle', 'di', 'dove',
  'e', 'ed', 'è', 'fa', 'fare', 'gli', 'ha', 'hanno', 'ho', 'i', 'il', 'in', 'io', 'l', 'la', 'le', 'lo', 'ma', 'mi',
  'ne', 'nel', 'nello', 'nella', 'nei', 'negli', 'nelle', 'no', 'non', 'o', 'per', 'perché', 'più', 'può', 'quale',
  'quali', 'quando', 'quanto', 'quello', 'quella', 'questo', 'questa', 'se', 'si', 'sia', 'su', 'sul', 'sullo', 'sulla',
  'sui', 'sugli', 'sulle', 'sono', 'tra', 'fra', 'tu', 'un', 'uno', 'una', 'un\'', 'vi',
  // articolate elise (dell'aeronautica)
  'all', 'dall', 'dell', 'nell', 'quell', 'quest', 'sull',
  // il modo di chiedere, non l'argomento
  'articoli', 'articolo', 'aggiornamenti', 'cerca', 'cercare', 'cerco', 'info', 'informazioni', 'news', 'notizia',
  'notizie', 'novità', 'ricerca', 'ricercare', 'trova', 'trovami', 'tutte', 'tutti', 'tutto', 'voglio', 'vorrei',
  // inglese
  'about', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'can', 'do', 'does', 'for', 'from', 'how', 'i', 'if', 'into',
  'is', 'it', 'its', 'of', 'on', 'or', 'over', 'the', 'their', 'this', 'that', 'to', 'up', 'was', 'what', 'when',
  'where', 'which', 'who', 'why', 'will', 'with', 'you', 'your', 's', 't',
]);

// Desinenze tolte per arrivare alla radice (italiano e inglese), dalla più lunga
const SUFFIXES = [
  'amenti', 'amento', 'imenti', 'imento', 'azioni', 'azione', 'mente', 'ando', 'endo',
  'are', 'ere', 'ire', 'ato', 'ata', 'ati', 'ate', 'ito', 'ita', 'iti', 'ite', 'uto', 'uta', 'uti', 'ute', 'ano', 'ono',
  'ing', 'ed', 'es', 's', 'a', 'e', 'i', 'o',
];
const MIN_STEM = 4;
const MAX_TERMS = 10;
const QUOTED = /"([^"]+)"/g;
const SEP = '[ _-]';

/** Sigle col trattino scritte come una parola sola: EF-2000 → ef2000 (termPattern accetta tutte le forme). */
export function joinCode(text: string): string {
  return text.replace(/(?<![\p{L}\p{N}])(\p{L}{1,4})-(\p{N}+)/gu, '$1$2');
}

/** Virgolette tipografiche e caporali come quelle dritte. */
function plainQuotes(q: string): string {
  return q.replace(/[“”«»]/g, '"');
}

export function hasQuotes(q: string): boolean {
  return /"[^"]+"/.test(plainQuotes(q));
}

export function stem(word: string): string {
  for (const s of SUFFIXES) {
    if (word.endsWith(s) && word.length - s.length >= MIN_STEM) return word.slice(0, -s.length);
  }
  return word;
}

const words = (text: string) => text.split(/[^\p{L}\p{N}+#]+/u).filter(Boolean);

/** Parole utili della frase, ridotte a radice (senza doppioni); le parti tra virgolette restano intere. */
export function searchTerms(q: string): string[] {
  const text = joinCode(plainQuotes(q).toLowerCase());
  const phrases = [...text.matchAll(QUOTED)].map((m) => words(m[1]).join(' ')).filter(Boolean);
  const rest = words(text.replace(QUOTED, ' '));
  const useful = rest.filter((w) => !STOPWORDS.has(w));
  // Frase fatta solo di parole vuote: meglio cercarle che non cercare niente
  const picked = useful.length > 0 || phrases.length > 0 ? useful : rest;
  return [...new Set([...phrases, ...picked.map(stem)])].slice(0, MAX_TERMS);
}

/**
 * Parole chiave di un testo (non vuote, senza doppioni), dalla più lunga: usate per cercare il
 * tema di un articolo quando i concetti del modello non sono disponibili. Niente radici: restano
 * le parole intere, così la ricerca successiva può riespanderle.
 */
export function keywords(text: string, max = 2): string[] {
  const seen = new Set<string>();
  return words(joinCode(plainQuotes(text).toLowerCase()))
    .filter((w) => w.length >= 2 && !STOPWORDS.has(w) && !seen.has(w) && !!seen.add(w))
    .sort((a, b) => b.length - a.length)
    .slice(0, max);
}

const escapeRegex = (s: string) => s.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');

/**
 * Espressione regolare Postgres: parola intera se corta (llm, ai), altrimenti radice a inizio parola.
 * Più parole in sequenza con spazio, trattino, trattino basso o attaccate (#AeronauticaMilitare);
 * sigle con o senza separatore (f35, F-35, F 35).
 */
export function termPattern(term: string): string {
  const t = escapeRegex(joinCode(term))
    .split(new RegExp(`${SEP}+`))
    .join(`${SEP}*`)
    .replace(/(\p{L})(\p{N})/gu, `$1${SEP}?$2`);
  return term.length <= 3 ? `\\m${t}\\M` : `\\m${t}`;
}

/** Quota di parole trovate (0–1) per ciascuna delle due frasi: vale la migliore. */
export function matchScore(found: number[], sizes: number[]): number {
  return Math.max(0, ...found.map((f, i) => (sizes[i] ? f / sizes[i] : 0)));
}

// Sotto metà delle parole il risultato non c'entra più con la domanda
const MIN_SCORE = 0.5;
// Candidati esaminati al massimo (i più recenti)
const MAX_CANDIDATES = 5000;

export interface SearchMatch {
  ids: Map<string, number>; // id → punteggio
  terms: string[][];
}

/** Un concetto si trova con una qualunque delle sue forme. */
export const anyOf = (forms: string[]) => `(?:${forms.map(termPattern).join('|')})`;

/** Elementi dell'utente che corrispondono ad almeno metà delle parole di una delle frasi. */
export async function findMatches(
  db: { $queryRaw: <T>(q: Prisma.Sql) => Promise<T> },
  userId: string,
  q: string,
  qAlt?: string,
  concepts?: string[][],
): Promise<SearchMatch> {
  const terms = [searchTerms(q)];
  if (qAlt) {
    const alt = searchTerms(qAlt);
    if (alt.length > 0 && alt.join(' ') !== terms[0].join(' ')) terms.push(alt);
  }
  // Ogni frase è un elenco di condizioni da soddisfare
  const sets = terms.map((t) => t.map(termPattern)).filter((s) => s.length > 0);
  if (concepts?.length) sets.push(concepts.map(anyOf));
  if (sets.length === 0) return { ids: new Map(), terms }; // solo punteggiatura: niente da cercare
  // Identica all'indice WatchItem_search_trgm_idx (migrazione watch_item_paper).
  const hay = Prisma.sql`(i.title || ' ' || coalesce(i."titleIt", '') || ' ' || i.url || ' ' || coalesce(i.paper->>'abstract', '') || ' ' || coalesce(i.paper->>'authorsLine', ''))`;
  const all = [...new Set(sets.flat())];
  const hits = (patterns: string[]) =>
    Prisma.join(patterns.map((p) => Prisma.sql`(CASE WHEN ${hay} ~* ${p} THEN 1 ELSE 0 END)`), ' + ');
  const cols = sets.map((terms, i) => Prisma.sql`${hits(terms)} AS ${Prisma.raw(`s${i}`)}`);
  const rows = await db.$queryRaw<Array<Record<string, unknown>>>(Prisma.sql`
    SELECT i.id, ${Prisma.join(cols, ', ')}
    FROM "WatchItem" i
    WHERE i."userId" = ${userId} AND i."isHidden" = false
      AND ${hay} ~* ${all.join('|')}
    ORDER BY i."firstSeenAt" DESC
    LIMIT ${MAX_CANDIDATES}`);
  const sizes = sets.map((s) => s.length);
  const ids = new Map<string, number>();
  for (const r of rows) {
    const score = matchScore(sets.map((_, i) => Number(r[`s${i}`])), sizes);
    if (score >= MIN_SCORE) ids.set(String(r.id), score);
  }
  return { ids, terms };
}

/** Se qualche elemento ha tutte le parole si tengono solo quelli, altrimenti tutti i candidati. */
export function bestTier(scores: Map<string, number>, inScope: string[]): { ids: string[]; complete: boolean } {
  const full = inScope.filter((id) => (scores.get(id) ?? 0) >= 1);
  return full.length > 0 ? { ids: full, complete: true } : { ids: inScope, complete: inScope.length === 0 };
}
