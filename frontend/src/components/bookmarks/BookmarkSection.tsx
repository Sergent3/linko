'use client';

import { useEffect, useMemo, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import BookmarkListItem, { type BookmarkView, type ItemActions } from './BookmarkListItem';
import { hostnameOf } from '@/lib/bookmark-search';
import type { Bookmark } from '@/types/api';

export type BookmarkSort = 'manual' | 'recent' | 'title' | 'site';

interface Props {
  title: string;
  folderId?: string;
  bookmarks: Bookmark[];
  view: BookmarkView;
  sort: BookmarkSort;
  /** Quanti mostrarne; il resto si apre dalla cartella */
  limit: number;
  actions: ItemActions;
  selected: Set<string>;
  selecting: boolean;
  /** Vista d'insieme: intestazione col link alla cartella */
  onOpen?: () => void;
  familyOf?: (bookmark: Bookmark) => { parent?: Bookmark; childCount: number };
  onDropBookmark: (bookmarkId: string, folderId: string | null) => void;
}

const BM_ORDER_PREFIX = 'linko_bm_order_';

function readOrder(key: string): string[] {
  try { return JSON.parse(localStorage.getItem(BM_ORDER_PREFIX + key) ?? '[]') ?? []; }
  catch { return []; }
}

export default function BookmarkSection({
  title, folderId, bookmarks, view, sort, limit, actions, selected, selecting, onOpen, familyOf, onDropBookmark,
}: Props) {
  const key = folderId ?? 'null';
  const [order, setOrder] = useState<string[]>([]);
  const [dropInto, setDropInto] = useState(false);
  const [itemTarget, setItemTarget] = useState<{ id: string; pos: 'before' | 'after' } | null>(null);

  useEffect(() => { setOrder(readOrder(key)); }, [key]);

  const sorted = useMemo(() => {
    const list = [...bookmarks];
    if (sort === 'title') return list.sort((a, b) => (a.title || a.url).localeCompare(b.title || b.url, 'it'));
    if (sort === 'site') return list.sort((a, b) => hostnameOf(a.url).localeCompare(hostnameOf(b.url), 'it'));
    if (sort === 'recent') return list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const rank = new Map(order.map((id, i) => [id, i]));
    return list.sort((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity));
  }, [bookmarks, sort, order]);

  function reorder(draggedId: string, targetId: string, pos: 'before' | 'after') {
    const ids = sorted.map((b) => b.id).filter((id) => id !== draggedId);
    const at = ids.indexOf(targetId);
    ids.splice(pos === 'before' ? at : at + 1, 0, draggedId);
    setOrder(ids);
    try { localStorage.setItem(BM_ORDER_PREFIX + key, JSON.stringify(ids)); } catch { /* storage non disponibile */ }
  }

  function onDragOver(e: React.DragEvent) {
    if (!e.dataTransfer.types.includes('bookmarkid')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setDropInto(true);
  }

  function onDrop(e: React.DragEvent) {
    e.preventDefault();
    setDropInto(false);
    const id = e.dataTransfer.getData('bookmarkid');
    if (id && !bookmarks.some((b) => b.id === id)) onDropBookmark(id, folderId ?? null);
  }

  function onItemDrop(e: React.DragEvent, targetId: string) {
    e.preventDefault();
    e.stopPropagation();
    const target = itemTarget;
    setItemTarget(null);
    setDropInto(false);
    const id = e.dataTransfer.getData('bookmarkid');
    if (!id || id === targetId) return;
    if (!bookmarks.some((b) => b.id === id)) onDropBookmark(id, folderId ?? null);
    else if (sort === 'manual') reorder(id, targetId, target?.pos ?? 'after');
  }

  const wrapClass = view === 'card' ? 'bm-grid' : view === 'list' ? 'bm-rows' : 'bm-rows bm-rows-compact';

  return (
    <section
      className={dropInto ? 'bm-section is-drop' : 'bm-section'}
      aria-label={title}
      onDragOver={onDragOver}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropInto(false); }}
      onDrop={onDrop}
    >
      {onOpen && (
        <div className="bm-section-head">
          <button type="button" className="bm-section-title" onClick={onOpen}>
            <span className="truncate">{title}</span>
            <span className="badge badge-soft">{bookmarks.length}</span>
          </button>
          {bookmarks.length > limit && (
            <button type="button" className="btn btn-sm btn-ghost" onClick={onOpen}>
              Tutti <ArrowRight size={13} aria-hidden="true" />
            </button>
          )}
        </div>
      )}
      {sorted.length === 0 ? (
        <p className="empty-state">Nessun segnalibro in questa cartella.</p>
      ) : (
        <div className={wrapClass}>
          {sorted.slice(0, limit).map((b) => (
            <div
              key={b.id}
              className="bm-slot"
              onDragOver={(e) => {
                if (!e.dataTransfer.types.includes('bookmarkid')) return;
                e.preventDefault();
                e.stopPropagation();
                if (sort !== 'manual') return;
                const r = e.currentTarget.getBoundingClientRect();
                const before = view === 'card' ? e.clientX < r.left + r.width / 2 : e.clientY < r.top + r.height / 2;
                setItemTarget({ id: b.id, pos: before ? 'before' : 'after' });
              }}
              onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setItemTarget(null); }}
              onDrop={(e) => onItemDrop(e, b.id)}
              data-drop={itemTarget?.id === b.id ? `${view === 'card' ? 'h-' : ''}${itemTarget.pos}` : undefined}
            >
              <BookmarkListItem
                bookmark={b}
                view={view}
                {...actions}
                selected={selected.has(b.id)}
                selecting={selecting}
                family={familyOf?.(b)}
              />
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
