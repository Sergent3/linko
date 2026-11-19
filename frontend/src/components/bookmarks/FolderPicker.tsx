'use client';

import { useMemo, useState } from 'react';
import { Check, FolderPlus, Inbox, Search } from 'lucide-react';
import Modal from '@/components/ui/Modal';

interface PickableFolder {
  id: string;
  /** Percorso completo: «Madre › Figlia» */
  name: string;
}

interface Props {
  title: string;
  folders: PickableFolder[];
  /** Cartella attuale (null = senza categoria); undefined con più segnalibri di cartelle diverse */
  currentFolderId?: string | null;
  onPick: (folderId: string | null) => void;
  onCreate: (name: string) => void;
  onClose: () => void;
}

const normalize = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Scelta della cartella di destinazione: con 30+ cartelle serve poter scrivere il nome. */
export default function FolderPicker({ title, folders, currentFolderId, onPick, onCreate, onClose }: Props) {
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState(0);
  const trimmed = query.trim();

  const options = useMemo(() => {
    const q = normalize(trimmed);
    const all: PickableFolder[] = [{ id: '', name: 'Senza categoria' }, ...folders];
    return q ? all.filter((f) => normalize(f.name).includes(q)) : all;
  }, [folders, trimmed]);

  const canCreate = !!trimmed && !folders.some((f) => {
    const leaf = f.name.split(' › ').pop() ?? f.name;
    return normalize(leaf) === normalize(trimmed);
  });
  const rows = options.length + (canCreate ? 1 : 0);
  const at = Math.min(cursor, Math.max(rows - 1, 0));

  function choose(index: number) {
    if (index < options.length) onPick(options[index].id || null);
    else if (canCreate) onCreate(trimmed);
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (rows === 0) return;
      const next = e.key === 'ArrowDown' ? (at + 1) % rows : (at - 1 + rows) % rows;
      setCursor(next);
      document.getElementById(`folder-option-${next}`)?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (rows > 0) choose(at);
    }
  }

  let lastParent: string | null = null;

  return (
    <Modal title={title} onClose={onClose} width={480}>
      <div className="relative mb-2">
        <Search size={14} aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 text-fg-faint pointer-events-none" />
        <input
          className="input"
          style={{ paddingLeft: 32 }}
          type="search"
          name="folder-search"
          placeholder="Cerca o crea una cartella…"
          aria-label="Cerca cartella"
          aria-controls="folder-options"
          aria-activedescendant={rows > 0 ? `folder-option-${at}` : undefined}
          autoComplete="off"
          spellCheck={false}
          data-autofocus
          value={query}
          onChange={(e) => { setQuery(e.target.value); setCursor(0); }}
          onKeyDown={onKeyDown}
        />
      </div>

      <div id="folder-options" role="listbox" aria-label="Cartelle" className="folder-options">
        {options.map((f, i) => {
          const parts = f.name.split(' › ');
          const leaf = parts.pop() ?? f.name;
          const parent = parts.join(' › ') || null;
          const header = parent && parent !== lastParent ? parent : null;
          lastParent = parent;
          const current = (f.id || null) === currentFolderId;
          return (
            <div key={f.id || 'none'}>
              {header && <div className="folder-option-group" aria-hidden="true">{header}</div>}
              <button
                type="button"
                id={`folder-option-${i}`}
                role="option"
                aria-selected={i === at}
                className={i === at ? 'folder-option is-active' : 'folder-option'}
                style={parent ? { paddingLeft: 20 } : undefined}
                aria-label={f.name}
                onMouseEnter={() => setCursor(i)}
                onClick={() => choose(i)}
              >
                {!f.id && <Inbox size={14} aria-hidden="true" className="shrink-0" />}
                <span className="truncate">{leaf}</span>
                {current && <Check size={14} aria-label="cartella attuale" className="ml-auto shrink-0" />}
              </button>
            </div>
          );
        })}
        {canCreate && (
          <button
            type="button"
            id={`folder-option-${options.length}`}
            role="option"
            aria-selected={at === options.length}
            className={at === options.length ? 'folder-option is-active' : 'folder-option'}
            onMouseEnter={() => setCursor(options.length)}
            onClick={() => choose(options.length)}
          >
            <FolderPlus size={14} aria-hidden="true" className="shrink-0" />
            <span className="truncate">Crea la cartella «{trimmed}»</span>
          </button>
        )}
      </div>
    </Modal>
  );
}
