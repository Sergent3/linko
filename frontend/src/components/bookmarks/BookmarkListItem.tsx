'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  AlertTriangle,
  Archive,
  CornerDownRight,
  Eye,
  FolderInput,
  Inbox,
  Layers,
  MonitorSmartphone,
  MoreHorizontal,
  Pencil,
  Rss,
  Tag as TagIcon,
  Trash2,
} from 'lucide-react';
import { hostnameOf, matchRanges } from '@/lib/bookmark-search';
import { useViewerAvailable, viewerBookmarkHref } from '@/lib/viewer';
import type { Bookmark } from '@/types/api';

export type BookmarkView = 'card' | 'list' | 'compact';

/** Azioni sul segnalibro, uguali in tutte le viste */
export interface ItemActions {
  onDelete: (id: string) => void;
  onRename?: (id: string, newTitle: string) => void;
  onToggleRead?: (id: string, isRead: boolean) => void;
  /** Apre la scelta della cartella di destinazione */
  onRequestMove?: (bookmark: Bookmark) => void;
  onEditTags?: (bookmark: Bookmark) => void;
  onPreview?: (bookmark: Bookmark) => void;
  onSelectTag?: (tagId: string) => void;
  /** Mostra solo il segnalibro padre e i suoi figli */
  onSelectFamily?: (parentId: string) => void;
  onToggleSelect?: (id: string) => void;
}

interface Props extends ItemActions {
  bookmark: Bookmark;
  view?: BookmarkView;
  selected?: boolean;
  /** Selezione in corso: il clic seleziona invece di aprire */
  selecting?: boolean;
  /** Segnalibro padre (quello da cui è stato salvato) e numero di figli salvati da questo */
  family?: { parent?: Bookmark; childCount: number };
  /** Riga di un risultato di ricerca: con la cartella e le parole cercate evidenziate */
  result?: { folderPath: string; highlight: string[] };
}

const MENU_WIDTH = 240;

/** Tinta stabile per sito: le schede senza immagine restano riconoscibili */
function hueOf(host: string): number {
  let h = 0;
  for (const c of host) h = (h * 31 + c.charCodeAt(0)) % 360;
  return h;
}

function Highlighted({ text, terms }: { text: string; terms: string[] }) {
  const parts: React.ReactNode[] = [];
  let at = 0;
  for (const [start, end] of matchRanges(text, terms)) {
    parts.push(text.slice(at, start), <mark key={start} className="search-hit">{text.slice(start, end)}</mark>);
    at = end;
  }
  parts.push(text.slice(at));
  return <>{parts}</>;
}

export default function BookmarkListItem({
  bookmark,
  view = 'compact',
  selected = false,
  selecting = false,
  onDelete,
  onRename,
  onToggleRead,
  onRequestMove,
  onEditTags,
  onPreview,
  onSelectTag,
  onSelectFamily,
  onToggleSelect,
  family,
  result,
}: Props) {
  const router = useRouter();
  const viewerAvailable = useViewerAvailable();
  const [imgFailed, setImgFailed] = useState(false);
  const [coverFailed, setCoverFailed] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editValue, setEditValue] = useState(bookmark.title || bookmark.url);
  // Posizione del menu: fixed, perché le card dei widget tagliano ciò che sborda
  const [menuPos, setMenuPos] = useState<{ top: number; left: number } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const menuBtnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const label = bookmark.title || bookmark.url;
  const broken = bookmark.httpStatus !== null && (bookmark.httpStatus === 0 || bookmark.httpStatus >= 400);
  const tagList = bookmark.tags ?? [];

  useEffect(() => { if (editing) inputRef.current?.select(); }, [editing]);

  // Menu: focus sulla prima voce, chiusura con click esterno, Esc, scroll o resize
  useEffect(() => {
    if (!menuPos) return;
    menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    const close = (e?: Event) => {
      // Lo scorrimento interno al menu non deve chiuderlo
      if (e?.target instanceof Node && menuRef.current?.contains(e.target)) return;
      setMenuPos(null);
    };
    const onDown = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node) && !menuBtnRef.current?.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { close(); menuBtnRef.current?.focus(); return; }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault();
      const items = Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
      const i = items.indexOf(document.activeElement as HTMLElement);
      const next = e.key === 'ArrowDown' ? (i + 1) % items.length : (i - 1 + items.length) % items.length;
      items[next]?.focus();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', close, true);
    const onResize = () => close();
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', onResize);
    };
  }, [!!menuPos]); // eslint-disable-line react-hooks/exhaustive-deps

  // Il menu resta dentro lo schermo: l'altezza si conosce solo dopo averlo disegnato
  useLayoutEffect(() => {
    if (!menuPos || !menuRef.current || !menuBtnRef.current) return;
    const h = menuRef.current.offsetHeight;
    const r = menuBtnRef.current.getBoundingClientRect();
    const below = r.bottom + 4;
    const top = below + h + 8 > window.innerHeight ? Math.max(8, r.top - 4 - h) : below;
    if (top !== menuPos.top) setMenuPos({ ...menuPos, top });
  }, [menuPos]);

  function toggleMenu() {
    if (menuPos) { setMenuPos(null); return; }
    const r = menuBtnRef.current?.getBoundingClientRect();
    if (!r) return;
    const left = Math.max(8, Math.min(r.right - MENU_WIDTH, window.innerWidth - MENU_WIDTH - 8));
    setMenuPos({ top: r.bottom + 4, left });
  }

  function startEdit() {
    if (!onRename) return;
    setMenuPos(null);
    setEditValue(label);
    setEditing(true);
  }

  function commitEdit() {
    const name = editValue.trim();
    if (name && name !== label && onRename) onRename(bookmark.id, name);
    setEditing(false);
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'Enter') commitEdit();
    if (e.key === 'Escape') setEditing(false);
  }

  function watchUpdates() {
    setMenuPos(null);
    const params = new URLSearchParams({ add_url: bookmark.url, add_title: bookmark.title ?? '', bookmark: bookmark.id });
    router.push(`/updates?${params}`);
  }

  const domain = (() => {
    try { return new URL(bookmark.url).hostname; }
    catch { return ''; }
  })();

  const faviconUrl = domain ? `https://www.google.com/s2/favicons?domain=${domain}&sz=32` : '';

  const favicon = !imgFailed && faviconUrl ? (
    <img src={faviconUrl} alt="" width={16} height={16} loading="lazy" className="favicon" onError={() => setImgFailed(true)} />
  ) : (
    <span className="favicon favicon-fallback" aria-hidden="true" />
  );

  const host = domain.replace(/^www\./, '');

  /** Durante la selezione il clic sul segnalibro lo seleziona, non lo apre. */
  function guardLink(e: React.MouseEvent) {
    if (!selecting || !onToggleSelect) return;
    e.preventDefault();
    onToggleSelect(bookmark.id);
  }

  function handleDragStart(e: React.DragEvent) {
    if (editing) { e.preventDefault(); return; }
    e.dataTransfer.setData('bookmarkid', bookmark.id);
    e.dataTransfer.effectAllowed = 'move';
  }

  if (editing) {
    return (
      <div className="bookmark-item" style={{ cursor: 'default' }}>
        {favicon}
        <input
          ref={inputRef}
          className="input"
          style={{ height: 26, fontSize: 'calc(13px * var(--fs, 1))', padding: '0 8px' }}
          aria-label="Nuovo titolo del segnalibro"
          name="title"
          autoComplete="off"
          value={editValue}
          onChange={(e) => setEditValue(e.target.value)}
          onBlur={commitEdit}
          onKeyDown={handleKeyDown}
        />
      </div>
    );
  }

  const terms = result?.highlight ?? [];

  const titleLink = (
    <a
      href={bookmark.url}
      target="_blank"
      rel="noopener noreferrer"
      className="bookmark-title"
      title={[label, bookmark.description, bookmark.url].filter(Boolean).join('\n')}
      onClick={guardLink}
      onDoubleClick={(e) => { if (onRename && !selecting) { e.preventDefault(); startEdit(); } }}
    >
      <Highlighted text={label} terms={terms} />
    </a>
  );

  const brokenIcon = broken && (
    <span
      title={bookmark.httpStatus === 0 ? 'Sito irraggiungibile' : `Link non funzionante (HTTP ${bookmark.httpStatus})`}
      aria-label={bookmark.httpStatus === 0 ? 'Sito irraggiungibile' : `Errore HTTP ${bookmark.httpStatus}`}
      style={{ color: 'var(--danger)', flexShrink: 0, display: 'inline-flex' }}
    >
      <AlertTriangle size={13} aria-hidden="true" />
    </span>
  );

  const tagChips = (max: number) => (
    <>
      {tagList.slice(0, max).map(({ tag }) => (
        <button
          key={tag.id}
          type="button"
          className="chip hover:opacity-80"
          style={{ fontSize: 'calc(10px * var(--fs, 1))', padding: '0 5px', cursor: onSelectTag ? 'pointer' : 'default', border: 'none' }}
          title={`Filtra per #${tag.name}`}
          onClick={(e) => {
            e.stopPropagation();
            onSelectTag?.(tag.id);
          }}
        >
          <Highlighted text={tag.name} terms={terms} />
        </button>
      ))}
      {tagList.length > max && (
        <span className="text-[length:calc(10px*var(--fs,1))] text-fg-faint">+{tagList.length - max}</span>
      )}
    </>
  );

  const familyChips = (
    <>
      {family?.parent && (
        <button
          type="button"
          className="chip hover:opacity-80 inline-flex items-center gap-0.5 min-w-0"
          style={{ fontSize: 'calc(10px * var(--fs, 1))', padding: '0 5px', border: 'none', cursor: onSelectFamily ? 'pointer' : 'default', maxWidth: 140 }}
          title={`Salvato da “${family.parent.title}”: mostra il segnalibro padre e quelli salvati da lì`}
          aria-label={`Salvato da ${family.parent.title}`}
          onClick={(e) => { e.stopPropagation(); onSelectFamily?.(family.parent!.id); }}
        >
          <CornerDownRight size={10} aria-hidden="true" className="shrink-0" />
          <span className="truncate">{family.parent.title}</span>
        </button>
      )}
      {!!family?.childCount && (
        <button
          type="button"
          className="chip hover:opacity-80 inline-flex items-center gap-0.5 shrink-0"
          style={{ fontSize: 'calc(10px * var(--fs, 1))', padding: '0 5px', border: 'none', cursor: onSelectFamily ? 'pointer' : 'default' }}
          title={`${family.childCount} ${family.childCount === 1 ? 'segnalibro salvato' : 'segnalibri salvati'} dagli aggiornamenti di questo: mostrali`}
          aria-label={`${family.childCount} segnalibri salvati da qui`}
          onClick={(e) => { e.stopPropagation(); onSelectFamily?.(bookmark.id); }}
        >
          <Layers size={10} aria-hidden="true" /> {family.childCount}
        </button>
      )}
    </>
  );

  const selectBox = onToggleSelect && (
    <label className="bm-check" onClick={(e) => e.stopPropagation()}>
      <input
        type="checkbox"
        checked={selected}
        onChange={() => onToggleSelect(bookmark.id)}
        aria-label={`Seleziona ${label}`}
      />
    </label>
  );

  const actions = (
      <span className={view === 'card' && !result ? 'row-actions bm-card-actions' : 'row-actions'} style={menuPos ? { opacity: 1 } : undefined}>
        {viewerAvailable && (
          <a
            href={viewerBookmarkHref(bookmark.id)}
            className="icon-btn icon-btn-sm"
            aria-label={`Apri ${label} nel viewer remoto`}
            title="Apri nel viewer remoto"
          >
            <MonitorSmartphone size={14} aria-hidden="true" />
          </a>
        )}
        {onToggleRead && (
          <button
            type="button"
            className="icon-btn icon-btn-sm"
            onClick={() => onToggleRead(bookmark.id, !bookmark.isRead)}
            aria-label={bookmark.isRead ? `Rimetti ${label} in Da leggere` : `Archivia ${label}`}
            title={bookmark.isRead ? 'Sposta in Da leggere' : 'Archivia'}
          >
            {bookmark.isRead ? <Inbox size={14} aria-hidden="true" /> : <Archive size={14} aria-hidden="true" />}
          </button>
        )}
        <button
          ref={menuBtnRef}
          type="button"
          className="icon-btn icon-btn-sm"
          onClick={toggleMenu}
          aria-label={`Azioni per ${label}`}
          aria-haspopup="menu"
          aria-expanded={!!menuPos}
          title="Altre azioni"
        >
          <MoreHorizontal size={15} aria-hidden="true" />
        </button>
      </span>
  );

  const menu = menuPos && (
        <div
          ref={menuRef}
          className="menu"
          role="menu"
          aria-label={`Azioni per ${label}`}
          style={{ position: 'fixed', top: menuPos.top, left: menuPos.left, width: MENU_WIDTH, maxHeight: 'calc(100dvh - 16px)', overflowY: 'auto' }}
        >
          {viewerAvailable && (
            <a
              href={viewerBookmarkHref(bookmark.id)}
              role="menuitem"
              className="menu-item"
              onClick={() => setMenuPos(null)}
            >
              <MonitorSmartphone size={15} aria-hidden="true" /> Apri nel viewer remoto
            </a>
          )}
          {onPreview && (
            <button
              type="button"
              role="menuitem"
              className="menu-item"
              onClick={() => { setMenuPos(null); onPreview(bookmark); }}
            >
              <Eye size={15} aria-hidden="true" /> Leggi copia salvata
            </button>
          )}
          {onToggleRead && (
            <button
              type="button"
              role="menuitem"
              className="menu-item"
              onClick={() => { setMenuPos(null); onToggleRead(bookmark.id, !bookmark.isRead); }}
            >
              {bookmark.isRead ? <Inbox size={15} aria-hidden="true" /> : <Archive size={15} aria-hidden="true" />}
              {bookmark.isRead ? 'Sposta in Da leggere' : 'Sposta in Archivio'}
            </button>
          )}
          <button type="button" role="menuitem" className="menu-item" onClick={watchUpdates}>
            <Rss size={15} aria-hidden="true" /> Monitora aggiornamenti
          </button>
          {onRequestMove && (
            <button
              type="button"
              role="menuitem"
              className="menu-item"
              onClick={() => { setMenuPos(null); onRequestMove(bookmark); }}
            >
              <FolderInput size={15} aria-hidden="true" /> Sposta in cartella…
            </button>
          )}
          {onEditTags && (
            <button
              type="button"
              role="menuitem"
              className="menu-item"
              onClick={() => { setMenuPos(null); onEditTags(bookmark); }}
            >
              <TagIcon size={15} aria-hidden="true" /> Modifica tag
            </button>
          )}
          {onRename && (
            <button type="button" role="menuitem" className="menu-item" onClick={startEdit}>
              <Pencil size={15} aria-hidden="true" /> Rinomina
            </button>
          )}
          <div className="menu-sep" />
          <button
            type="button"
            role="menuitem"
            className="menu-item menu-item-danger"
            onClick={() => { setMenuPos(null); onDelete(bookmark.id); }}
          >
            <Trash2 size={15} aria-hidden="true" /> Sposta nel cestino
          </button>
        </div>
  );

  if (view === 'card' && !result) {
    return (
      <article
        className={`bm-card${selected ? ' is-selected' : ''}${selecting ? ' is-selecting' : ''}${broken ? ' is-broken' : ''}`}
        draggable
        onDragStart={handleDragStart}
        data-menu-open={menuPos ? 'true' : undefined}
      >
        <a
          href={bookmark.url}
          target="_blank"
          rel="noopener noreferrer"
          className="bm-card-cover"
          tabIndex={-1}
          aria-hidden="true"
          onClick={guardLink}
        >
          {bookmark.imageUrl && !coverFailed ? (
            <img
              src={bookmark.imageUrl}
              alt=""
              loading="lazy"
              decoding="async"
              referrerPolicy="no-referrer"
              draggable={false}
              onError={() => setCoverFailed(true)}
            />
          ) : (
            <span className="bm-card-fallback" style={{ '--hue': hueOf(host) } as React.CSSProperties}>
              {!imgFailed && domain ? (
                <img
                  src={`https://www.google.com/s2/favicons?domain=${domain}&sz=64`}
                  alt=""
                  width={32}
                  height={32}
                  loading="lazy"
                  draggable={false}
                  onError={() => setImgFailed(true)}
                />
              ) : (
                <span>{(host[0] ?? '?').toUpperCase()}</span>
              )}
            </span>
          )}
        </a>
        {selectBox}
        {actions}
        <div className="bm-card-body">
          <div className="bm-card-host">
            {favicon}
            <span className="truncate">{host}</span>
            {brokenIcon}
          </div>
          {titleLink}
          {bookmark.description && <p className="bm-card-desc">{bookmark.description}</p>}
          {(tagList.length > 0 || family?.parent || !!family?.childCount) && (
            <div className="bm-card-tags">{familyChips}{tagChips(3)}</div>
          )}
        </div>
        {menu}
      </article>
    );
  }

  const twoLines = !!result || view === 'list';

  return (
    <div
      className={`bookmark-item${twoLines ? ' bookmark-item-result' : ''}${selected ? ' is-selected' : ''}`}
      draggable={!result}
      onDragStart={handleDragStart}
      style={menuPos ? { background: 'var(--surface-hover)' } : undefined}
    >
      {selectBox}
      {favicon}
      {twoLines ? (
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          {titleLink}
          {brokenIcon}
        </div>
        {bookmark.description && (
          <p className="result-description"><Highlighted text={bookmark.description} terms={terms} /></p>
        )}
        <div className="result-meta">
          <span className="result-host"><Highlighted text={hostnameOf(bookmark.url)} terms={terms} /></span>
          {result && <span className="result-folder" title={result.folderPath}>{result.folderPath}</span>}
          {result && bookmark.isRead && <span className="shrink-0">Archiviato</span>}
          {familyChips}
          <span className="hidden sm:inline-flex items-center gap-1 shrink-0">{tagChips(4)}</span>
        </div>
      </div>
      ) : (
      <div className="min-w-0 flex-1 flex items-center gap-1.5">
        {titleLink}
        {brokenIcon}
        {familyChips}
        {tagList.length > 0 && (
          <span className="hidden sm:inline-flex items-center gap-1 shrink-0">{tagChips(2)}</span>
        )}
      </div>
      )}
      {actions}
      {menu}
    </div>
  );
}
