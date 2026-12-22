// Ordine delle categorie: deriva dalle posizioni delle fonti (colonna Fonti della Lista),
// così Lista, Rivista e Panoramica mostrano le categorie nello stesso ordine, su ogni dispositivo.

/**
 * Nuovo ordine delle categorie. `current` è l'ordine attuale di tutte le categorie dell'utente;
 * `wanted` quello scelto per le categorie che l'utente vede (le sezioni nascoste ancora bloccate
 * non ci sono). Le categorie elencate prendono, nell'ordine scelto, i posti che occupavano;
 * quelle non elencate restano dove sono. Nomi sconosciuti o ripetuti si ignorano.
 */
export function mergeCategoryOrder<K>(current: K[], wanted: K[]): K[] {
  const known = new Set(current);
  const seen = new Set<K>();
  const listed = wanted.filter((k) => known.has(k) && !seen.has(k) && (seen.add(k), true));
  const queue = [...listed];
  return current.map((k) => (seen.has(k) ? queue.shift()! : k));
}

/**
 * Posizioni delle fonti per un ordine di categorie: le fonti seguono la loro categoria e,
 * dentro la categoria, mantengono l'ordine che avevano. "Senza categoria" (null) resta in fondo.
 */
export function positionsFor<S extends { id: string }>(
  sources: S[], // nell'ordine attuale (position, createdAt)
  categoryOf: (s: S) => string | null,
  order: (string | null)[],
): string[] {
  const rank = new Map(order.map((c, i) => [c, i] as const));
  const rankOf = (c: string | null) => (c === null ? Number.MAX_SAFE_INTEGER : rank.get(c) ?? Number.MAX_SAFE_INTEGER - 1);
  return sources
    .map((s, i) => ({ id: s.id, i, r: rankOf(categoryOf(s)) }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.id);
}
