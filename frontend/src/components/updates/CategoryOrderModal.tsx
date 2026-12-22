'use client';

import { useRef, useState } from 'react';
import { ArrowDown, ArrowUp, ChevronsUp, Eye, EyeOff, GripVertical } from 'lucide-react';
import Modal from '@/components/ui/Modal';
import { useUI } from '@/components/ui/UIProvider';
import { watchApi } from '@/lib/api';

export interface OrderTopic {
  /** Nome della categoria (null = senza categoria, sempre in fondo e non spostabile). */
  category: string | null;
  /** Da leggere nel periodo (solo informativo). */
  total?: number;
  hiddenFromAll: boolean;
  /** Schede in «Tutti» (null = predefinito). */
  allLimit?: number | null;
}

interface Props {
  topics: OrderTopic[];
  onClose: () => void;
  /** Dopo il salvataggio: la pagina ricarica con il nuovo ordine. */
  onSaved: () => void;
}

/**
 * Ordine degli argomenti, salvato sul server: vale per Rivista, Panoramica e Lista, su ogni
 * dispositivo. Si trascina dalla maniglia (mouse o dito) oppure si usano le frecce.
 * Dall'occhio si decide anche se l'argomento compare nella rivista intera («Tutti»).
 */
const LIMITS = [3, 6, 9, 12, 20, 30];

export default function CategoryOrderModal({ topics, onClose, onSaved }: Props) {
  const ui = useUI();
  const fixed = topics.filter((t) => t.category === null);
  const [rows, setRows] = useState(() => topics.filter((t): t is OrderTopic & { category: string } => t.category !== null));
  const [saving, setSaving] = useState(false);
  const [dragging, setDragging] = useState<string | null>(null);
  const listRef = useRef<HTMLOListElement>(null);
  const sig = (list: typeof rows) => list.map((r) => `${r.category}:${r.hiddenFromAll}:${r.allLimit ?? ''}`).join('\n');
  const initial = useRef(sig(rows));
  const dirty = sig(rows) !== initial.current;

  function move(from: number, to: number) {
    if (to < 0 || to >= rows.length || from === to) return;
    setRows((prev) => {
      const next = [...prev];
      const [it] = next.splice(from, 1);
      next.splice(to, 0, it);
      return next;
    });
  }

  // Trascinamento con i pointer event: funziona anche col dito, dove il drag&drop HTML no
  function startDrag(e: React.PointerEvent, name: string) {
    if (e.button !== 0) return;
    e.preventDefault();
    const handle = e.currentTarget as HTMLElement;
    handle.setPointerCapture(e.pointerId);
    setDragging(name);
    const onMove = (ev: PointerEvent) => {
      const list = listRef.current;
      if (!list) return;
      const items = [...list.querySelectorAll<HTMLElement>('[data-cat]')];
      const over = items.find((el) => { const r = el.getBoundingClientRect(); return ev.clientY >= r.top && ev.clientY < r.bottom; });
      // Vicino ai bordi della finestra la lista scorre da sola
      const box = list.closest('.modal-body') ?? list.parentElement;
      if (box) {
        const r = box.getBoundingClientRect();
        if (ev.clientY < r.top + 40) box.scrollTop -= 12;
        else if (ev.clientY > r.bottom - 40) box.scrollTop += 12;
      }
      if (!over || over.dataset.cat === name) return;
      setRows((prev) => {
        const from = prev.findIndex((r) => r.category === name);
        const to = prev.findIndex((r) => r.category === over.dataset.cat);
        if (from < 0 || to < 0) return prev;
        const next = [...prev];
        const [it] = next.splice(from, 1);
        next.splice(to, 0, it);
        return next;
      });
    };
    const onUp = () => {
      setDragging(null);
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', onUp);
      handle.removeEventListener('pointercancel', onUp);
    };
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onUp);
    handle.addEventListener('pointercancel', onUp);
  }

  async function save() {
    setSaving(true);
    try {
      const before = new Map(topics.map((t) => [t.category, t.hiddenFromAll]));
      const toggled = rows.filter((r) => before.get(r.category) !== r.hiddenFromAll);
      await Promise.all(toggled.map((r) => watchApi.setCategoryHidden(r.category, r.hiddenFromAll)));
      const limits = new Map(topics.map((t) => [t.category, t.allLimit ?? null]));
      await Promise.all(rows.filter((r) => (limits.get(r.category) ?? null) !== (r.allLimit ?? null)).map((r) => watchApi.setCategoryAllLimit(r.category, r.allLimit ?? null)));
      await watchApi.reorderCategories(rows.map((r) => r.category));
      ui.toast('«Tutti» configurato');
      onSaved();
      onClose();
    } catch (err) {
      ui.toast(`Ordine non salvato: ${(err as Error).message}`, { kind: 'error' });
      setSaving(false);
    }
  }

  return (
    <Modal
      title="Configura «Tutti»"
      // Chiudere con la ✕ o con Esc salva le modifiche: si perdevano senza avviso. Le scarta solo «Annulla»
      onClose={() => { if (saving) return; if (dirty) void save(); else onClose(); }}
      width={520}
      dismissOnBackdrop={!dirty}
      footer={
        <>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} disabled={saving}>Annulla</button>
          <button type="button" className="btn btn-primary btn-sm" onClick={save} disabled={saving || !dirty}>{saving ? 'Salvo…' : 'Salva'}</button>
        </>
      }
    >
      <p className="cat-order-hint">
        Trascina dalla maniglia o usa le frecce: l’ordine vale per Rivista, Panoramica e Lista, su tutti i dispositivi.
        L’occhio sceglie se l’argomento compare in «Tutti»; il numero, quante schede mostra lì.
        Le notizie simili sono raccolte tra tutti gli argomenti: ognuna compare una volta, dove ha più articoli.
      </p>
      <ol className="cat-order" ref={listRef}>
        {rows.map((r, i) => (
          <li key={r.category} data-cat={r.category} className={`cat-order-row ${dragging === r.category ? 'is-dragging' : ''} ${r.hiddenFromAll ? 'is-muted' : ''}`}>
            <span className="cat-order-grip" onPointerDown={(e) => startDrag(e, r.category)} aria-hidden="true" title="Trascina">
              <GripVertical size={16} />
            </span>
            <span className="cat-order-n">{i + 1}</span>
            <span className="cat-order-name truncate">{r.category}</span>
            {r.total !== undefined && r.total > 0 && <span className="mag-pill-count">{r.total}</span>}
            <label className="sr-only" htmlFor={`lim-${i}`}>Schede di {r.category} in Tutti</label>
            <select
              id={`lim-${i}`}
              className="cat-order-limit"
              value={r.allLimit ?? ''}
              disabled={r.hiddenFromAll}
              title="Quante schede in «Tutti»"
              onChange={(e) => { const v = e.target.value ? Number(e.target.value) : null; setRows((prev) => prev.map((x) => (x.category === r.category ? { ...x, allLimit: v } : x))); }}
            >
              <option value="">auto</option>
              {LIMITS.map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
            <span className="cat-order-actions">
              <button
                type="button"
                className="icon-btn icon-btn-sm"
                onClick={() => setRows((prev) => prev.map((x) => (x.category === r.category ? { ...x, hiddenFromAll: !x.hiddenFromAll } : x)))}
                aria-pressed={!r.hiddenFromAll}
                aria-label={r.hiddenFromAll ? `Mostra ${r.category} in Tutti` : `Escludi ${r.category} da Tutti`}
                title={r.hiddenFromAll ? 'Escluso da «Tutti»: clic per includerlo' : 'In «Tutti»: clic per escluderlo'}
              >
                {r.hiddenFromAll ? <EyeOff size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />}
              </button>
              <button type="button" className="icon-btn icon-btn-sm" onClick={() => move(i, 0)} disabled={i === 0} aria-label={`Porta ${r.category} in cima`} title="In cima"><ChevronsUp size={14} aria-hidden="true" /></button>
              <button type="button" className="icon-btn icon-btn-sm" onClick={() => move(i, i - 1)} disabled={i === 0} aria-label={`Sposta ${r.category} su`} title="Su"><ArrowUp size={14} aria-hidden="true" /></button>
              <button type="button" className="icon-btn icon-btn-sm" onClick={() => move(i, i + 1)} disabled={i === rows.length - 1} aria-label={`Sposta ${r.category} giù`} title="Giù"><ArrowDown size={14} aria-hidden="true" /></button>
            </span>
          </li>
        ))}
        {fixed.length > 0 && (
          <li className="cat-order-row is-fixed">
            <span className="cat-order-grip" aria-hidden="true" />
            <span className="cat-order-n">·</span>
            <span className="cat-order-name">Senza categoria</span>
            <span className="cat-order-actions text-fg-muted">sempre in fondo</span>
          </li>
        )}
      </ol>
    </Modal>
  );
}
