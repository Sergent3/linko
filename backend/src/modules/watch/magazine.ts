// Rivista degli aggiornamenti: scelta delle schede e copertine (funzioni pure)

export type MagazineOrder = 'rare' | 'busy' | 'recent';

/**
 * Scelta delle schede di una sezione: un elemento per fonte a giro, così una fonte da mille
 * articoli occupa quanto una da tre. L'ordine dice quali fonti passano per prime:
 *  - rare: quelle che pubblicano meno (a parità, la più recente); busy: al contrario;
 *  - recent: quelle con la novità più recente, e il risultato va dal più nuovo al più vecchio.
 */
export function pickForMagazine<T extends { sourceId: string; listedAt: Date; vol: number }>(
  rows: T[],
  limit: number,
  // Chiavi che dicono "è lo stesso articolo" (indirizzo, titolo): i doppioni tra fonti diverse si saltano
  sameAs: (row: T) => string[] = () => [],
  order: MagazineOrder = 'rare',
): T[] {
  const bySource = new Map<string, T[]>();
  for (const r of rows) {
    const list = bySource.get(r.sourceId);
    if (list) list.push(r); else bySource.set(r.sourceId, [r]);
  }
  const queues = [...bySource.values()].map((list) => list.sort((a, b) => b.listedAt.getTime() - a.listedAt.getTime()));
  const newest = (a: T[], b: T[]) => b[0].listedAt.getTime() - a[0].listedAt.getTime();
  queues.sort((a, b) => (order === 'recent' ? 0 : order === 'busy' ? b[0].vol - a[0].vol : a[0].vol - b[0].vol) || newest(a, b));
  const picked: T[] = [];
  const seen = new Set<string>();
  for (let progressed = true; progressed && picked.length < limit;) {
    progressed = false;
    for (const q of queues) {
      if (picked.length >= limit) break;
      let next = q.shift();
      while (next && sameAs(next).some((k) => seen.has(k))) next = q.shift();
      if (!next) continue;
      for (const k of sameAs(next)) seen.add(k);
      picked.push(next);
      progressed = true;
    }
  }
  if (order === 'recent') picked.sort((a, b) => b.listedAt.getTime() - a.listedAt.getTime());
  return picked;
}

/** Chiavi di confronto di un elemento: la sua chiave (indirizzo) e il titolo, se abbastanza lungo da non essere generico. */
export function duplicateKeys(row: { key: string; title: string }): string[] {
  const title = row.title.toLowerCase().replace(/\s+/g, ' ').trim();
  return title.length >= 16 ? [`k:${row.key}`, `t:${title}`] : [`k:${row.key}`];
}

/** Copertina ricavabile dall'indirizzo, senza scaricare la pagina (video di YouTube). */
export function knownImage(url: string): string | null {
  const m = url.match(/^https?:\/\/(?:www\.|m\.)?(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/)|youtu\.be\/)([\w-]{11})/);
  return m ? `https://i.ytimg.com/vi/${m[1]}/hqdefault.jpg` : null;
}

/** Indirizzo assoluto http(s) di una copertina, o null. */
export function cleanImageUrl(raw: string | undefined, base: string): string | null {
  if (!raw?.trim()) return null;
  try {
    const u = new URL(raw.trim(), base);
    return /^https?:$/.test(u.protocol) && u.href.length <= 2000 ? u.href : null;
  } catch { return null; }
}
