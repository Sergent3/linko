'use client';

import { useEffect, useMemo, useRef } from 'react';
import { SlidersHorizontal, Star } from 'lucide-react';
import { PillScroller } from '@/components/updates/PillScroller';

export interface IndexTopic { category: string | null; total: number; hiddenFromAll: boolean }

const keyOf = (category: string | null) => category ?? '-';

/* ── Indice degli argomenti ─────────────────────────────────────────────────
 * Una riga sola che scorre in orizzontale (rotella, frecce, dito), fissa in cima con la barra.
 * Nell'ordine scelto dall'utente (salvato sul server); quello scelto resta in vista.
 * In fondo, "Ordina" apre la finestra per cambiare l'ordine. */
export default function TopicIndex({ topics, topic, onChoose, searching, onReorder, current, unit = 'da leggere', star }: { topics: IndexTopic[]; topic: string | null | undefined; onChoose: (key: string | null) => void; searching: boolean; onReorder: () => void; current: string | null; unit?: string; /** Filtro stella: solo le fonti da non perdere (assente = niente pillola). */ star?: { on: boolean; sources: number; onToggle: () => void } }) {
  // Escluse da «Tutti» (Configura «Tutti»): restano tutte, ma in fondo e più chiare
  const ordered = useMemo(() => [...topics.filter((t) => !t.hiddenFromAll), ...topics.filter((t) => t.hiddenFromAll)], [topics]);
  // Scorrendo «Tutti»: la pillola della sezione in vista resta visibile nella riga (solo in orizzontale)
  const allRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (current === null) return;
    const nav = allRef.current?.parentElement;
    const pill = nav?.querySelector<HTMLElement>('.pill.is-current');
    if (!nav || !pill) return;
    const n = nav.getBoundingClientRect();
    const r = pill.getBoundingClientRect();
    if (r.left >= n.left + 32 && r.right <= n.right - 32) return;
    nav.scrollBy({ left: r.left - n.left - (n.width - r.width) / 2, behavior: 'smooth' });
  }, [current]);
  const allTotal = useMemo(() => topics.reduce((n, t) => n + (t.hiddenFromAll ? 0 : t.total), 0), [topics]);

  return (
    <PillScroller label="Argomenti" prevLabel="Argomenti precedenti" nextLabel="Altri argomenti" watch={`${topic ?? ''}:${ordered.length}`}>
      <button ref={allRef} type="button" className="pill" aria-pressed={topic === null} onClick={() => onChoose(null)}>
        Tutti
        <span className="mag-pill-count">{allTotal}</span>
      </button>
      {star && (
        <button
          type="button"
          className={`pill mag-pill-star ${star.on ? 'is-on' : ''}`}
          aria-pressed={star.on}
          onClick={star.onToggle}
          title={star.on
            ? 'Filtro attivo: solo le fonti da non perdere. Clic per vedere tutto'
            : star.sources > 0
              ? `Solo le ${star.sources} ${star.sources === 1 ? 'fonte' : 'fonti'} da non perdere`
              : 'Solo le fonti da non perdere: segnale con ☆ sulle schede'}
        >
          <Star size={13} aria-hidden="true" fill={star.on ? 'currentColor' : 'none'} />
          Da non perdere
          {star.sources > 0 && <span className="mag-pill-count">{star.sources}</span>}
        </button>
      )}
      {ordered.map((t) => (
        <button
          key={keyOf(t.category)}
          type="button"
          className={`pill ${t.total === 0 ? 'is-quiet' : ''} ${t.hiddenFromAll ? 'is-excluded' : ''} ${current === keyOf(t.category) ? 'is-current' : ''}`}
          aria-pressed={topic === keyOf(t.category)}
          aria-current={current === keyOf(t.category) ? 'location' : undefined}
          onClick={() => onChoose(keyOf(t.category))}
          title={t.total === 0 ? (searching ? 'Nessun risultato in questo argomento' : 'Niente da leggere nel periodo scelto') : `${t.total} ${searching ? (t.total === 1 ? 'risultato' : 'risultati') : unit}${t.hiddenFromAll ? ' · escluso da «Tutti»' : ''}`}
        >
          {t.category ?? 'Senza categoria'}
          {t.total > 0 && <span className="mag-pill-count">{t.total}</span>}
        </button>
      ))}
      <button type="button" className="pill mag-pill-order" onClick={onReorder} title="Quali argomenti compaiono in «Tutti», in che ordine e con quante schede">
        <SlidersHorizontal size={13} aria-hidden="true" />
        Configura «Tutti»
      </button>
    </PillScroller>
  );
}

