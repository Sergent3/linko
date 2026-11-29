'use client';

import { useEffect, useRef, useState } from 'react';
import { Tag as TagIcon } from 'lucide-react';
import { useUI } from '@/components/ui/UIProvider';
import { watchApi } from '@/lib/api';
import type { ItemTag } from '@/types/api';

/** Evento mandato dopo un tag: le pagine aggiornano l'articolo e le chip di ricerca. */
export const ITEM_TAGGED_EVENT = 'linko:item-tagged';
export interface ItemTaggedDetail { itemId: string; tag: ItemTag }

/** Evento mandato dopo aver tolto un tag da un articolo (da una riga, una scheda o l'anteprima). */
export const ITEM_UNTAGGED_EVENT = 'linko:item-untagged';
export interface ItemUntaggedDetail { itemId: string; tagId: string }

/** Evento per aprire la ricerca di una chip (dal toast o da un tag sull'articolo). */
export const OPEN_CHIP_EVENT = 'linko:open-chip';

const MIN = 2;
const MAX = 60;

interface Pick { itemId: string; word: string; x: number; y: number }

/** C'è del testo selezionato? Serve alle righe e ai link per non aprire l'anteprima dopo una selezione. */
export function hasTextSelection(): boolean {
  const s = typeof window !== 'undefined' ? window.getSelection() : null;
  return !!s && !s.isCollapsed && s.toString().trim().length > 0;
}

function currentPick(): Pick | null {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
  const word = sel.toString().replace(/\s+/g, ' ').trim();
  if (word.length < MIN || word.length > MAX) return null;
  const range = sel.getRangeAt(0);
  const node = range.commonAncestorContainer;
  const el = (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement) as HTMLElement | null;
  const host = el?.closest<HTMLElement>('[data-tag-item]');
  const itemId = host?.dataset.tagItem;
  if (!itemId) return null;
  const rect = range.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return null;
  return { itemId, word, x: rect.left + rect.width / 2, y: rect.top };
}

/**
 * Selezionando una parola dentro un elemento con data-tag-item="<id>" (titolo, card, testo
 * dell'anteprima) compare un pulsante: tagga l'articolo con quella parola, che diventa anche
 * una chip di ricerca negli aggiornamenti.
 */
export default function SelectionTagger() {
  const ui = useUI();
  const [pick, setPick] = useState<Pick | null>(null);
  const [busy, setBusy] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const raf = useRef<number | undefined>(undefined);

  useEffect(() => {
    // Dopo una breve pausa: durante il trascinamento la selezione cambia di continuo
    const update = () => {
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setPick(currentPick()), 180);
    };
    // Scorrendo o ridimensionando NON nascondiamo il pulsante: lo riposizioniamo sulla selezione.
    // (Su telefono la comparsa della selezione fa spesso scrollare di poco la pagina: nasconderlo
    //  lo rendeva di fatto inutilizzabile.) Se la selezione sparisce davvero, currentPick dà null.
    const reposition = () => {
      if (raf.current) return;
      raf.current = requestAnimationFrame(() => { raf.current = undefined; setPick(currentPick()); });
    };
    document.addEventListener('selectionchange', update);
    window.addEventListener('scroll', reposition, true);
    window.addEventListener('resize', reposition);
    return () => {
      clearTimeout(timer.current);
      if (raf.current) cancelAnimationFrame(raf.current);
      document.removeEventListener('selectionchange', update);
      window.removeEventListener('scroll', reposition, true);
      window.removeEventListener('resize', reposition);
    };
  }, []);

  if (!pick) return null;

  async function addTag() {
    if (!pick || busy) return;
    setBusy(true);
    try {
      const tag = await watchApi.addItemTag(pick.itemId, pick.word);
      window.dispatchEvent(new CustomEvent<ItemTaggedDetail>(ITEM_TAGGED_EVENT, { detail: { itemId: pick.itemId, tag } }));
      window.getSelection()?.removeAllRanges();
      setPick(null);
      ui.toast(`Tag #${tag.name} aggiunto`, {
        action: { label: 'Cerca', onClick: () => window.dispatchEvent(new CustomEvent<ItemTag>(OPEN_CHIP_EVENT, { detail: tag })) },
      });
    } catch (err) {
      ui.toast(`Tag non aggiunto: ${(err as Error).message}`, { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }

  // Sopra la selezione; se è troppo in alto, sotto (su telefono il menu del sistema sta sopra)
  const above = pick.y > 60;
  const left = Math.min(Math.max(pick.x, 90), window.innerWidth - 90);
  return (
    <button
      type="button"
      className="selection-tagger"
      style={{ left, top: above ? pick.y - 8 : pick.y + 36, transform: above ? 'translate(-50%, -100%)' : 'translate(-50%, 0)' }}
      // pointerdown non deve togliere la selezione prima del clic
      onPointerDown={(e) => e.preventDefault()}
      onClick={addTag}
      disabled={busy}
    >
      <TagIcon size={13} aria-hidden="true" />
      <span className="truncate">Tagga «{pick.word}»</span>
    </button>
  );
}
