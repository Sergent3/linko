'use client';

import { useEffect, useRef, useState } from 'react';
import { ChevronRight, ChevronsDownUp, ChevronsUpDown, FolderPlus, Inbox, Layers, MousePointer2, Trash2 } from 'lucide-react';
import type { Folder } from '@/types/api';

export const TRASH_VIEW = 'trash';
export const TOOLS_VIEW = 'tools';
export const NO_FOLDER_VIEW = 'uncategorized';

interface Props {
  /** Tutte le cartelle, già nell'ordine scelto dall'utente */
  folders: Folder[];
  /** Segnalibri per cartella, sottocartelle comprese */
  counts: Map<string, number>;
  total: number;
  uncategorized: number;
  trash: number;
  active: string | null;
  open: boolean;
  onClose: () => void;
  onSelect: (id: string | null) => void;
  onDropBookmark: (bookmarkId: string, folderId: string | null) => void;
  onReorder: (draggedId: string, targetId: string, position: 'before' | 'after') => void;
  onCreateFolder: () => void;
}

// Si ricordano le cartelle chiuse: di base tutte le cartelle sono in vista
const CLOSED_KEY = 'linko_folder_tree_closed';
const EXPAND_DELAY = 500;

type Drop = { id: string; kind: 'into' | 'before' | 'after' };

/** Albero delle cartelle: naviga, riceve i segnalibri trascinati e riordina le cartelle. */
export default function FolderSidebar({
  folders, counts, total, uncategorized, trash, active, open, onClose,
  onSelect, onDropBookmark, onReorder, onCreateFolder,
}: Props) {
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const [drop, setDrop] = useState<Drop | null>(null);
  const dragFolder = useRef<string | null>(null);
  const expandTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const byParent = new Map<string | null, Folder[]>();
  const known = new Set(folders.map((f) => f.id));
  for (const f of folders) {
    const parent = f.parentId && known.has(f.parentId) ? f.parentId : null;
    byParent.set(parent, [...(byParent.get(parent) ?? []), f]);
  }

  useEffect(() => {
    try { setClosed(new Set(JSON.parse(localStorage.getItem(CLOSED_KEY) ?? '[]'))); } catch { /* storage non disponibile */ }
  }, []);

  // La cartella scelta (anche da URL o palette) resta visibile nell'albero
  useEffect(() => {
    const parents: string[] = [];
    let cur = folders.find((f) => f.id === active);
    for (let i = 0; cur?.parentId && i < 10; i++) {
      parents.push(cur.parentId);
      const parentId: string = cur.parentId;
      cur = folders.find((f) => f.id === parentId);
    }
    if (parents.length) setClosed((prev) => (parents.some((id) => prev.has(id)) ? new Set([...prev].filter((id) => !parents.includes(id))) : prev));
  }, [active, folders]);

  function saveClosed(next: Set<string>) {
    setClosed(next);
    try { localStorage.setItem(CLOSED_KEY, JSON.stringify([...next])); } catch { /* storage non disponibile */ }
  }

  function setOpen(id: string, value: boolean) {
    const next = new Set(closed);
    if (value) next.delete(id); else next.add(id);
    saveClosed(next);
  }

  function clearExpandTimer() {
    if (expandTimer.current) clearTimeout(expandTimer.current);
    expandTimer.current = null;
  }

  function endDrag() {
    clearExpandTimer();
    dragFolder.current = null;
    setDrop(null);
  }

  const parents = folders.filter((f) => byParent.has(f.id));
  const allOpen = parents.every((f) => !closed.has(f.id));

  function select(id: string | null) {
    onSelect(id);
    onClose();
  }

  /** Riga fissa (Tutti, Senza categoria): accetta segnalibri solo se ha una destinazione. */
  function fixedRow(id: string | null, label: string, count: number | null, icon: React.ReactNode, dropTarget?: boolean) {
    const key = id ?? 'all';
    return (
      <div
        className={`bm-tree-row${drop?.id === key ? ' drop-into' : ''}`}
        onDragOver={dropTarget ? (e) => {
          if (!e.dataTransfer.types.includes('bookmarkid')) return;
          e.preventDefault();
          setDrop({ id: key, kind: 'into' });
        } : undefined}
        onDragLeave={() => setDrop(null)}
        onDrop={dropTarget ? (e) => {
          e.preventDefault();
          const bookmarkId = e.dataTransfer.getData('bookmarkid');
          if (bookmarkId) onDropBookmark(bookmarkId, null);
          endDrag();
        } : undefined}
      >
        <button type="button" className="bm-tree-label" aria-current={active === id ? 'true' : undefined} onClick={() => select(id)}>
          {icon}
          <span className="truncate">{label}</span>
          {count !== null && <span className="bm-tree-count">{count}</span>}
        </button>
      </div>
    );
  }

  function folderRow(f: Folder, depth: number): React.ReactNode {
    const children = byParent.get(f.id) ?? [];
    const isParent = children.length > 0;
    const isOpen = !closed.has(f.id);
    const count = counts.get(f.id) ?? 0;
    const dropClass = drop?.id === f.id
      ? drop.kind === 'into' ? ' drop-into' : drop.kind === 'before' ? ' drop-before' : ' drop-after'
      : '';

    return (
      <li key={f.id}>
        <div
          className={`bm-tree-row${dropClass}`}
          style={{ paddingLeft: depth * 16 }}
          draggable
          onDragStart={(e) => {
            dragFolder.current = f.id;
            e.dataTransfer.setData('widgetid', f.id);
            e.dataTransfer.effectAllowed = 'move';
          }}
          onDragEnd={endDrag}
          onDragOver={(e) => {
            const types = e.dataTransfer.types;
            if (types.includes('bookmarkid')) {
              // Le cartelle madri raggruppano soltanto: al passaggio si aprono
              if (isParent) {
                if (!isOpen && !expandTimer.current) {
                  expandTimer.current = setTimeout(() => { expandTimer.current = null; setOpen(f.id, true); }, EXPAND_DELAY);
                }
                return;
              }
              e.preventDefault();
              e.dataTransfer.dropEffect = 'move';
              setDrop({ id: f.id, kind: 'into' });
            } else if (types.includes('widgetid')) {
              const dragged = folders.find((x) => x.id === dragFolder.current);
              if (!dragged || dragged.id === f.id || dragged.parentId !== f.parentId) return;
              e.preventDefault();
              const rect = e.currentTarget.getBoundingClientRect();
              setDrop({ id: f.id, kind: e.clientY < rect.top + rect.height / 2 ? 'before' : 'after' });
            }
          }}
          onDragLeave={(e) => {
            if (e.currentTarget.contains(e.relatedTarget as Node)) return;
            clearExpandTimer();
            setDrop(null);
          }}
          onDrop={(e) => {
            e.preventDefault();
            const bookmarkId = e.dataTransfer.getData('bookmarkid');
            const widgetId = e.dataTransfer.getData('widgetid');
            if (bookmarkId) onDropBookmark(bookmarkId, f.id);
            else if (widgetId && drop && drop.kind !== 'into') onReorder(widgetId, f.id, drop.kind);
            endDrag();
          }}
        >
          {isParent ? (
            <button
              type="button"
              className="bm-tree-toggle"
              aria-expanded={isOpen}
              aria-label={`${isOpen ? 'Chiudi' : 'Apri'} ${f.name}`}
              onClick={() => setOpen(f.id, !isOpen)}
            >
              <ChevronRight size={14} aria-hidden="true" style={{ transform: isOpen ? 'rotate(90deg)' : 'none' }} />
            </button>
          ) : (
            <span className="bm-tree-toggle" aria-hidden="true" />
          )}
          <button
            type="button"
            className="bm-tree-label"
            aria-current={active === f.id ? 'true' : undefined}
            onClick={() => { if (isParent) setOpen(f.id, true); select(f.id); }}
          >
            <span className="truncate">{f.name}</span>
            <span className="bm-tree-count">{count}</span>
          </button>
        </div>
        {isParent && isOpen && <ul>{children.map((c) => folderRow(c, depth + 1))}</ul>}
      </li>
    );
  }

  return (
    <>
      {open && <div className="bm-sidebar-backdrop" onClick={onClose} aria-hidden="true" />}
      <aside className={open ? 'bm-sidebar is-open' : 'bm-sidebar'} aria-label="Cartelle">
        <nav aria-label="Filtra per cartella">
          {fixedRow(null, 'Tutti', total, <Layers size={14} aria-hidden="true" className="shrink-0" />)}
          {uncategorized > 0 && fixedRow(NO_FOLDER_VIEW, 'Senza categoria', uncategorized, <Inbox size={14} aria-hidden="true" className="shrink-0" />, true)}

          <div className="bm-tree-heading">
            <span>Cartelle</span>
            <span className="flex items-center">
              {parents.length > 0 && (
                <button
                  type="button"
                  className="icon-btn icon-btn-sm"
                  onClick={() => saveClosed(allOpen ? new Set(parents.map((f) => f.id)) : new Set())}
                  aria-label={allOpen ? 'Chiudi tutte le cartelle' : 'Apri tutte le cartelle'}
                  title={allOpen ? 'Chiudi tutte' : 'Apri tutte'}
                >
                  {allOpen ? <ChevronsDownUp size={14} aria-hidden="true" /> : <ChevronsUpDown size={14} aria-hidden="true" />}
                </button>
              )}
              <button type="button" className="icon-btn icon-btn-sm" onClick={onCreateFolder} aria-label="Nuova cartella" title="Nuova cartella">
                <FolderPlus size={14} aria-hidden="true" />
              </button>
            </span>
          </div>
          <ul>{(byParent.get(null) ?? []).map((f) => folderRow(f, 0))}</ul>

          <div className="bm-tree-sep" />
          {fixedRow(TRASH_VIEW, 'Cestino', trash, <Trash2 size={14} aria-hidden="true" className="shrink-0" />)}
          {fixedRow(TOOLS_VIEW, 'Bookmarklet', null, <MousePointer2 size={14} aria-hidden="true" className="shrink-0" />)}
        </nav>
      </aside>
    </>
  );
}
