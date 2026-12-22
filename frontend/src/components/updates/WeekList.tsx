'use client';

import { useEffect, useState } from 'react';
import { watchApi } from '@/lib/api';
import { translateTexts } from '@/lib/translate';
import { asPaper, authorsLabel, sourceLabel } from '@/lib/paper';
import type { WatchItem } from '@/types/api';

const when = new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

function formatStamp(iso: string): string {
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return '';
  return when.format(t);
}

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
  // Titoli tradotti in italiano (solo quelli senza traduzione già salvata)
  const [titles, setTitles] = useState<Map<string, string>>(new Map());

  useEffect(() => {
    let cancel = false;
    setRows(null);
    setError('');
    setTitles(new Map());
    watchApi.sourceWeek(sourceId)
      .then((res) => {
        if (cancel) return;
        setRows(res.data);
        const todo = res.data.filter((r) => !r.titleIt);
        if (todo.length > 0) {
          translateTexts(todo.map((r) => r.title), 'it')
            .then(({ texts }) => {
              if (cancel) return;
              setTitles((prev) => {
                const next = new Map(prev);
                todo.forEach((r, i) => { if (texts[i]) next.set(r.id, texts[i]); });
                return next;
              });
            })
            .catch(() => { /* traduzione non disponibile: resta il titolo originale */ });
        }
      })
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
            const label = formatStamp(stamp) || formatStamp(item.listedAt);
            return (
              <li key={item.id}>
                <button type="button" className={`week-row ${item.isRead ? 'is-read' : ''}`} onClick={() => open(item)}>
                  <span className="week-kicker">
                    <time dateTime={stamp}>{label}</time>
                    {paper && <span>{sourceLabel(paper.source)}{paper.id ? ` · ${paper.id}` : ''}</span>}
                    {paper && paper.categories.length > 0 && <span>{paper.categories.slice(0, 3).join(' · ')}</span>}
                  </span>
                  <span className="week-title">{item.titleIt || titles.get(item.id) || item.title}</span>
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
