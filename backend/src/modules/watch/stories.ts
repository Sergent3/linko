// Rivista "In evidenza": lo stesso fatto ripreso da più fonti diventa una storia sola, e le storie
// si ordinano per importanza. Tutto in locale (parole dei titoli), nessun modello esterno.

const STOP = new Set(`
a ad al alla alle allo agli ai anche ancora che chi ci col come con contro cosa da dal dalla dalle dai dagli dei del della delle dello degli di dopo e ecco era essere fa fra gli ha hanno ho il in la le lo loro ma mai ne nei nel nella nelle negli noi non nuovo nuova o oggi ora per perche piu poi quale quali quando quello questa questo se senza si sono su sua sue suo suoi sul sulla sulle sui tra tutti tutto un una uno va video foto ecco ieri domani anni anno
show hn ask built launch launches introducing open source free tool tools app apps released release how guide
about after against all also am an and any are as at be been before being but by can could did do does down during for from had has have he her here his how i if into is it its just like may more most new no not now of off on one only or other our out over says said she should so some such than that the their them then there these they this those through to too under up us very was we were what when where which while who why will with would you your vs via amid report reports update live news watch top latest week today year years first two three
`.trim().split(/\s+/));

/** Toglie la testata in coda ("Titolo - Il Sole 24 Ore", "Titolo | BBC"): Google News la aggiunge sempre. */
export function splitOutlet(title: string): { text: string; outlet: string | null } {
  const m = title.match(/^(.{20,}?)\s+[-–—|]\s+([^-–—|]{2,60})$/);
  if (!m) return { text: title, outlet: null };
  const outlet = m[2].trim();
  // Una coda lunga è parte del titolo, non una testata
  return outlet.split(/\s+/).length <= 6 ? { text: m[1], outlet } : { text: title, outlet: null };
}

/** Parole significative di un titolo: minuscole, senza accenti né parole vuote, troncate a 6 lettere (radice). */
export function titleTokens(title: string): string[] {
  const words = splitOutlet(title).text
    .normalize('NFKD').replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/['’`]/g, ' ')
    .split(/[^\p{L}\p{N}]+/u);
  const out = new Set<string>();
  for (const w of words) {
    if (!w || STOP.has(w)) continue;
    if (/^\d+$/.test(w) ? w.length < 2 : w.length < 3) continue;
    out.add(w.length > 6 ? w.slice(0, 6) : w);
  }
  return [...out];
}

export interface StoryInput {
  id: string;
  sourceId: string;
  title: string;
  titleIt?: string | null;
  listedAt: Date;
  /** Testata: dalla coda del titolo (Google News) o dal sito dell'articolo. */
  outlet: string;
}

export interface Story<T extends StoryInput> {
  lead: T;
  members: T[];
  outlets: number;
  sources: number;
  newest: Date;
}

/**
 * Raggruppa per somiglianza dei titoli. A capo di ogni storia c'è il primo articolo arrivato
 * (chi ha dato la notizia); un articolo entra in una storia se condivide con il suo capo almeno
 * 3 parole e almeno metà delle parole del titolo più corto. Il confronto è sempre col capo,
 * così le storie non si allungano a catena.
 */
export function clusterStories<T extends StoryInput>(rows: T[]): Story<T>[] {
  const sorted = [...rows].sort((a, b) => a.listedAt.getTime() - b.listedAt.getTime() || a.id.localeCompare(b.id));
  const clusters: { tokens: Set<string>; members: T[] }[] = [];
  const index = new Map<string, number[]>();
  for (const row of sorted) {
    const tokens = new Set([...titleTokens(row.title), ...(row.titleIt ? titleTokens(row.titleIt) : [])]);
    let best = -1;
    let bestSim = 0;
    if (tokens.size >= 3) {
      const shared = new Map<number, number>();
      for (const t of tokens) for (const c of index.get(t) ?? []) shared.set(c, (shared.get(c) ?? 0) + 1);
      for (const [c, n] of shared) {
        if (n < 3) continue;
        const sim = n / Math.min(tokens.size, clusters[c].tokens.size);
        if (sim >= 0.5 && sim > bestSim) { best = c; bestSim = sim; }
      }
    }
    if (best >= 0) { clusters[best].members.push(row); continue; }
    const at = clusters.push({ tokens, members: [row] }) - 1;
    for (const t of tokens) {
      const list = index.get(t);
      if (list) list.push(at); else index.set(t, [at]);
    }
  }
  return clusters.map(({ members }) => ({
    lead: members[0],
    members,
    outlets: new Set(members.map((m) => m.outlet.toLowerCase())).size,
    sources: new Set(members.map((m) => m.sourceId)).size,
    newest: members.reduce((d, m) => (m.listedAt > d ? m.listedAt : d), members[0].listedAt),
  }));
}

export interface StorySignals {
  /** Ore di dimezzamento della freschezza. */
  halfLifeH: number;
  now: number;
  /** Quanto conta per te la fonte (salvati, tag messi a mano), per id. */
  affinity: (sourceId: string) => number;
  /** Fonte che pubblica poco (≤ 3 in 7 giorni). */
  rare: (sourceId: string) => boolean;
  /** Fonte aggiunta da poco. */
  isNew: (sourceId: string) => boolean;
}

export type StoryReason = { kind: 'coverage'; outlets: number } | { kind: 'affinity' } | { kind: 'rare' } | { kind: 'new' };

/** Importanza: quante testate la riprendono, quanto ti interessano le fonti, rarità; poi la freschezza. */
export function scoreStory<T extends StoryInput>(story: Story<T>, s: StorySignals): { score: number; reasons: StoryReason[] } {
  const ids = [...new Set(story.members.map((m) => m.sourceId))];
  const aff = Math.max(0, ...ids.map(s.affinity));
  const rare = ids.some(s.rare);
  const fresh = ids.some(s.isNew);
  const ageH = Math.max(0, (s.now - story.newest.getTime()) / 3_600_000);
  const base = 1 + 1.6 * Math.log2(story.outlets) + Math.log2(1 + aff) + (rare ? 0.7 : 0) + (fresh ? 0.5 : 0);
  const reasons: StoryReason[] = [];
  if (story.outlets >= 2) reasons.push({ kind: 'coverage', outlets: story.outlets });
  if (aff > 0) reasons.push({ kind: 'affinity' });
  if (rare) reasons.push({ kind: 'rare' });
  if (fresh) reasons.push({ kind: 'new' });
  return { score: base * 2 ** (-ageH / s.halfLifeH), reasons };
}
