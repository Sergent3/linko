'use client';

import { useEffect, useState } from 'react';
import { watchApi } from '@/lib/api';
import { asPaper, authorsLabel, sourceLabel } from '@/lib/paper';
import type { WatchItem } from '@/types/api';

const when = new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

function excerpt(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > 220 ? `${flat.slice(0, 220).trimEnd()}…` : flat;
}

/**
 * Articoli che la fonte ha prodotto negli ultimi 7 giorni, letti compresi.
 * I paper mostrano autori, categorie e un pezzo di abstract; gli altri, titolo e ora.
 */
export default function WeekList({ sourceId, onOpen }: { sourceId: string; onOpen: (item: WatchItem) => void }) {
  const [rows, setRows] = useState<WatchItem[] | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancel = false;
    setRows(null);
    setError('');
    watchApi.sourceWeek(sourceId)
      .then((res) => { if (!cancel) setRows(res.data); })
      .catch((err: Error) => { if (!cancel) setError(err.message); });
    return () => { cancel = true; };
  }, [sourceId]);

  function open(item: WatchItem) {
    setRows((prev) => prev?.map((row) => (row.id === item.id ? { ...row, isRead: true } : row)) ?? prev);
    onOpen({ ...item, isRead: true });
  }

  return (
    <section className="week-list card" aria-label="Articoli di questa settimana">
      <header className="week-head">
        <h3>Questa settimana</h3>
        {rows && <span>{rows.length === 1 ? '1 articolo' : `${rows.length} articoli`}, letti compresi</span>}
      </header>
      {rows === null && !error && <p className="week-empty">Carico gli articoli della settimana…</p>}
      {error && <p className="week-empty" role="alert">{error}</p>}
      {rows && rows.length === 0 && <p className="week-empty">Nessun articolo in questa settimana.</p>}
      {rows && rows.length > 0 && (
        <ul>
          {rows.map((item) => {
            const paper = asPaper(item.paper);
            const stamp = item.publishedAt ?? item.listedAt;
            return (
              <li key={item.id}>
                <button type="button" className={`week-row ${item.isRead ? 'is-read' : ''}`} onClick={() => open(item)}>
                  <span className="week-kicker">
                    <time dateTime={stamp}>{when.format(new Date(stamp))}</time>
                    {paper && <span>{sourceLabel(paper.source)}{paper.id ? ` · ${paper.id}` : ''}</span>}
                    {paper && paper.categories.length > 0 && <span>{paper.categories.slice(0, 3).join(' · ')}</span>}
                  </span>
                  <span className="week-title">{item.title}</span>
                  {paper && paper.authors.length > 0 && <span className="week-authors">{authorsLabel(paper.authors)}</span>}
                  {paper && <span className="week-abstract">{excerpt(paper.abstract)}</span>}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
