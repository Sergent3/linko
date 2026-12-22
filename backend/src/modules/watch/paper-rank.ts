// Paper "Per te": somiglianza tra i paper del periodo e i tuoi interessi (chip di ricerca, paper
// salvati, articoli taggati, segnalibri), più i paper segnalati da altre fonti. Nessun modello.

const STOP = new Set(`
a an and are as at be been being but by can could do does for from has have how however in into is it its may more most new novel not of on or our over paper propose proposed proposes show shows such than that the their them then there these this those through to under use used using via was we were what when where which while with without within based approach approaches method methods results result study work task tasks model models framework data large across between both each also further first two three one existing different performance state art significant significantly achieve achieves achieved provide provides demonstrate demonstrates address addresses present presents introduce introduces https http www com org html github
il lo la le gli i un una di da del della dei delle in con per su tra fra che come non sono questo questa
arxiv url comments points article you your yours our web online free portal platform platforms site sites website websites home page pages official tool tools download downloads best list lists top guide guides tutorial tutorials pdf blog blogs news forum forums community digital internet world national public program programs course courses university universities research researchers professor open source sources github docs documentation reference search app apps service services software project projects system systems solution solutions tech technology technologies management analysis applications application review overview introduction comprehensive modern advanced real time high low key all-in-one everything get make need help learn learning library collection resources resource
`.trim().split(/\s+/));

/** arXiv cambia versione (v1, v2…): il paper è lo stesso. */
export function paperBaseId(id: string | undefined | null): string | null {
  if (!id) return null;
  const m = id.match(/(\d{4}\.\d{4,5})/);
  return m ? m[1] : id.toLowerCase().replace(/v\d+$/, '');
}

/** Radice semplice: minuscole, senza accenti, 7 lettere al massimo. */
export function rankTokens(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    if (raw.length < 3 || STOP.has(raw) || /^\d+$/.test(raw)) continue;
    out.push(raw.length > 7 ? raw.slice(0, 7) : raw);
  }
  return out;
}

export interface Interest {
  text: string;
  weight: number;
  /** Segnale di massa (segnalibri): una parola che ricorre conta di più, ma con un tetto. */
  bulk?: boolean;
}

/**
 * Profilo: radice → peso. I segnali espliciti (chip, salvati, tag) si sommano; i segnalibri
 * contano al massimo 2, così mille pagine con "security" non schiacciano una chip.
 */
export function buildProfile(interests: Interest[]): Map<string, number> {
  const explicit = new Map<string, number>();
  const bulk = new Map<string, number>();
  for (const { text, weight, bulk: isBulk } of interests) {
    const target = isBulk ? bulk : explicit;
    for (const t of new Set(rankTokens(text))) target.set(t, (target.get(t) ?? 0) + weight);
  }
  const out = new Map<string, number>();
  for (const [t, w] of bulk) out.set(t, Math.min(2, Math.log2(1 + w)));
  for (const [t, w] of explicit) out.set(t, (out.get(t) ?? 0) + Math.log2(1 + w) * 2);
  return out;
}

export interface RankPaper {
  id: string;
  baseId: string | null;
  title: string;
  abstract: string;
  listedAt: Date;
}

export interface RankedPaper<T extends RankPaper> {
  paper: T;
  score: number;
  /** Parole dei tuoi interessi trovate (come scritte nel titolo o nell'abstract). */
  terms: string[];
  refs: number;
}

/**
 * Punteggio: per ogni radice del paper presente nel profilo, peso del profilo × rarità della
 * radice tra i paper del periodo (idf); il titolo conta il doppio. Le segnalazioni da altre fonti
 * e gli autori/temi dei paper salvati (boost) aggiungono. Un paper per id arXiv.
 */
export function rankPapers<T extends RankPaper>(
  papers: T[],
  profile: Map<string, number>,
  refsOf: (p: T) => number,
  boostOf: (p: T) => number,
  limit: number,
): RankedPaper<T>[] {
  const seen = new Set<string>();
  const unique = [...papers].sort((a, b) => b.listedAt.getTime() - a.listedAt.getTime()).filter((p) => {
    const k = p.baseId ?? p.id;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const docs = unique.map((p) => {
    const title = rankTokens(p.title);
    return { p, title: new Set(title), all: new Set([...title, ...rankTokens(p.abstract)]) };
  });
  const df = new Map<string, number>();
  for (const d of docs) for (const t of d.all) df.set(t, (df.get(t) ?? 0) + 1);
  const n = Math.max(1, docs.length);
  const ranked = docs.map(({ p, title, all }) => {
    const hits: { t: string; w: number }[] = [];
    for (const t of all) {
      const w = profile.get(t);
      if (!w) continue;
      const idf = Math.log((n + 1) / ((df.get(t) ?? 0) + 0.5));
      if (idf <= 0.5) continue; // parola presente quasi ovunque: non distingue
      hits.push({ t, w: w * idf * (title.has(t) ? 2 : 1) });
    }
    hits.sort((a, b) => b.w - a.w);
    // Almeno tre parole dei tuoi interessi, e almeno una nel titolo: un abstract lungo non basta
    const inTitle = hits.some((h) => title.has(h.t));
    const text = hits.length >= 3 && inTitle ? hits.slice(0, 8).reduce((s, h) => s + h.w, 0) / Math.sqrt(all.size + 20) : 0;
    const refs = refsOf(p);
    const score = text + 3 * Math.log2(1 + refs) + 2 * boostOf(p);
    return { paper: p, score, terms: hits.slice(0, 4).map((h) => surface(h.t, `${p.title} ${p.abstract}`)), refs };
  });
  return ranked.filter((r) => r.score > 0).sort((a, b) => b.score - a.score).slice(0, limit);
}

/** La parola com'è scritta nel testo, a partire dalla radice. */
function surface(stem: string, text: string): string {
  const m = text.normalize('NFKD').replace(/\p{M}/gu, '').match(new RegExp(`\\b(${stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\p{L}\\p{N}]*)`, 'iu'));
  return m ? m[1] : stem;
}
