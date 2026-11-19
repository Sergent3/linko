'use client';

import { useCallback, useEffect, useState } from 'react';
import { Tag as TagIcon, X } from 'lucide-react';
import { useUI } from '@/components/ui/UIProvider';
import { watchApi } from '@/lib/api';
import type { ItemTag, SearchChip } from '@/types/api';
import { ITEM_TAGGED_EVENT, ITEM_UNTAGGED_EVENT, type ItemUntaggedDetail } from './SelectionTagger';

interface Props {
  /** Chip aperta (id del tag), o null. */
  active: string | null;
  onPick: (chip: ItemTag | null) => void;
}

/**
 * Chip di ricerca: le parole taggate. Una chip cerca la sua parola in tutti gli aggiornamenti
 * (anche quelli che arriveranno) più gli articoli taggati a mano.
 */
export default function SearchChips({ active, onPick }: Props) {
  const ui = useUI();
  const [chips, setChips] = useState<SearchChip[]>([]);

  const load = useCallback(() => { watchApi.searchChips().then(setChips).catch(() => {}); }, []);
  useEffect(() => {
    load();
    window.addEventListener(ITEM_TAGGED_EVENT, load);
    return () => window.removeEventListener(ITEM_TAGGED_EVENT, load);
  }, [load]);

  async function remove(chip: SearchChip) {
    const ok = await ui.confirm({
      title: `Togliere la chip #${chip.name}?`,
      message: chip.tagged > 0 ? `Il tag resta sui ${chip.tagged === 1 ? 'l’articolo' : `${chip.tagged} articoli`} a cui l’hai messo.` : undefined,
      confirmLabel: 'Togli',
    });
    if (!ok) return;
    try {
      await watchApi.removeSearchChip(chip.id);
      setChips((prev) => prev.filter((c) => c.id !== chip.id));
      if (active === chip.id) onPick(null);
    } catch (err) {
      ui.toast(`Non riuscito: ${(err as Error).message}`, { kind: 'error' });
    }
  }

  if (chips.length === 0) return null;
  return (
    <div className="search-chips" role="group" aria-label="Ricerche dai tag">
      <TagIcon size={13} className="text-fg-faint shrink-0" aria-hidden="true" />
      {chips.map((c) => {
        const on = active === c.id;
        return (
          <span key={c.id} className={`search-chip${on ? ' is-active' : ''}`}>
            <button
              type="button"
              className="search-chip-name"
              aria-pressed={on}
              title={on ? 'Chiudi la ricerca' : `Cerca «${c.name}» in tutti gli aggiornamenti${c.tagged ? ` (+ ${c.tagged} taggati a mano)` : ''}`}
              onClick={() => onPick(on ? null : { id: c.id, name: c.name })}
            >
              #{c.name}
            </button>
            <button type="button" className="search-chip-x" onClick={() => remove(c)} aria-label={`Togli la chip ${c.name}`} title="Togli la chip">
              <X size={11} aria-hidden="true" />
            </button>
          </span>
        );
      })}
    </div>
  );
}

/** Tag messi a mano su un articolo: clic = cerca, × = toglie il tag dall'articolo. */
export function ItemTags({ itemId, tags, onOpen, onRemoved }: {
  itemId: string;
  tags: ItemTag[] | undefined;
  onOpen: (tag: ItemTag) => void;
  onRemoved: (tagId: string) => void;
}) {
  const ui = useUI();
  if (!tags || tags.length === 0) return null;
  return (
    <>
      {tags.map((t) => (
        <span key={t.id} className="item-tag">
          <button type="button" onClick={(e) => { e.stopPropagation(); onOpen(t); }} title={`Cerca #${t.name}`}>#{t.name}</button>
          <button
            type="button"
            className="item-tag-x"
            aria-label={`Togli il tag ${t.name}`}
            title="Togli il tag da questo articolo"
            onClick={async (e) => {
              e.stopPropagation();
              try {
                await watchApi.removeItemTag(itemId, t.id);
                onRemoved(t.id);
                window.dispatchEvent(new CustomEvent<ItemUntaggedDetail>(ITEM_UNTAGGED_EVENT, { detail: { itemId, tagId: t.id } }));
              }
              catch (err) { ui.toast(`Non riuscito: ${(err as Error).message}`, { kind: 'error' }); }
            }}
          >
            <X size={10} aria-hidden="true" />
          </button>
        </span>
      ))}
    </>
  );
}
