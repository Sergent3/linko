/**
 * Punteggio degli "Articoli simili" di Linko, senza modelli.
 *
 * Ogni concetto dell'articolo pesa quanto è raro (log N/df: "dating app" o "open source" contano
 * poco, un nome proprio molto). Nel titolo vale intero, solo in URL/abstract/autori metà.
 * Un aggiornamento è simile se:
 *  - copre almeno metà del peso dei concetti che compaiono altrove;
 *  - ha almeno due concetti in comune (se l'articolo ne ha almeno due presenti altrove);
 *  - almeno uno è nel titolo (non basta un abstract che cita le stesse parole).
 */
export interface SimilarHit { id: string; hits: number[] }

export function scoreSimilar(rows: SimilarHit[], concepts: number, total: number): { id: string; shared: number; score: number }[] {
  const df = Array.from({ length: concepts }, (_, k) => rows.reduce((n, r) => n + (r.hits[k] > 0 ? 1 : 0), 0));
  const weight = df.map((d) => (d > 0 ? Math.log(Math.max(total, d + 1) / d) : 0));
  const present = df.filter((d) => d > 0).length;
  const full = weight.reduce((a, b) => a + b, 0);
  if (full <= 0) return [];
  const minShared = Math.min(2, present);
  const out: { id: string; shared: number; score: number }[] = [];
  for (const r of rows) {
    let score = 0;
    let shared = 0;
    let inTitle = false;
    r.hits.forEach((h, k) => {
      if (h <= 0) return;
      shared += 1;
      if (h >= 2) inTitle = true;
      score += weight[k] * (h >= 2 ? 1 : 0.5);
    });
    if (!inTitle || shared < minShared || score < full * 0.5) continue;
    out.push({ id: r.id, shared, score: Math.round((score / full) * 100) / 100 });
  }
  // Sort stabile: a parità di punteggio resta l'ordine di arrivo (i più recenti prima)
  return out.sort((a, b) => b.score - a.score);
}
