'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Command } from 'cmdk';
import { BookmarkPlus, Folder as FolderIcon, LayoutGrid, Link2, List, MonitorSmartphone, Newspaper, Tag as TagIcon } from 'lucide-react';
import { OPEN_PALETTE_EVENT } from '@/components/layout/AppHeader';
import { useUI } from '@/components/ui/UIProvider';
import { bookmarks as bookmarksApi, watchApi } from '@/lib/api';
import { useViewerAvailable, viewerBookmarkHref } from '@/lib/viewer';
import { rememberViewerReturn } from '@/lib/viewer-return';
import type { Bookmark, Folder, WatchItem } from '@/types/api';

interface Props {
  /** Pagina Segnalibri: segnalibri e cartelle già caricati (filtro immediato nel browser).
   *  Altrove si omettono e i segnalibri si cercano sul server. */
  bookmarks?: Bookmark[];
  folders?: Folder[];
  onSelectFolder?: (id: string) => void;
  onSelectTag?: (id: string) => void;
}

// Sotto questa lunghezza la ricerca sul server non parte (troppi risultati, poco utili)
const MIN_REMOTE = 3;
const DEBOUNCE_MS = 250;
const UPDATES_LIMIT = 8;
const BOOKMARKS_LIMIT = 20;

const fmtDay = new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'short' });
const fmtHour = new Intl.DateTimeFormat('it-IT', { hour: '2-digit', minute: '2-digit' });
function shortWhen(iso: string): string {
  const d = new Date(iso);
  return d.toDateString() === new Date().toDateString() ? fmtHour.format(d) : fmtDay.format(d);
}

/** Frase digitata, dopo una breve pausa nella scrittura. */
function useDebounced(value: string, ms: number): string {
  const [out, setOut] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setOut(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return out;
}

/**
 * Ricerca rapida (Ctrl/⌘ K), da ogni pagina: segnalibri, cartelle e tag, e gli aggiornamenti
 * delle fonti (ricerca rapida sul server, senza sinonimi). Da qui si passa anche alla ricerca
 * completa nella lista degli aggiornamenti o nella Rivista.
 */
export default function CommandPalette({ bookmarks, folders, onSelectFolder, onSelectTag }: Props) {
  const router = useRouter();
  const ui = useUI();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const viewerAvailable = useViewerAvailable();
  const q = useDebounced(search.trim(), DEBOUNCE_MS);
  const remote = open && q.length >= MIN_REMOTE;

  // Aggiornamenti trovati (null = in corso)
  const [updates, setUpdates] = useState<WatchItem[] | null>([]);
  // Segnalibri cercati sul server, solo fuori dalla pagina Segnalibri
  const [found, setFound] = useState<Bookmark[] | null>([]);

  useEffect(() => {
    if (!remote) { setUpdates([]); return; }
    let live = true;
    setUpdates(null);
    watchApi.items({ q, limit: UPDATES_LIMIT, expand: false })
      .then((r) => { if (live) setUpdates(r.data); })
      .catch(() => { if (live) setUpdates([]); });
    return () => { live = false; };
  }, [q, remote]);

  useEffect(() => {
    if (bookmarks || !remote) { setFound([]); return; }
    let live = true;
    setFound(null);
    bookmarksApi.search(q, BOOKMARKS_LIMIT)
      .then((r) => { if (live) setFound(r); })
      .catch(() => { if (live) setFound([]); });
    return () => { live = false; };
  }, [q, remote, bookmarks]);

  const tags = useMemo(() => {
    const map = new Map<string, { id: string; name: string; count: number }>();
    for (const b of bookmarks ?? []) {
      for (const { tag } of b.tags ?? []) {
        const cur = map.get(tag.id);
        if (cur) cur.count++;
        else map.set(tag.id, { id: tag.id, name: tag.name, count: 1 });
      }
    }
    return [...map.values()].sort((a, b) => b.count - a.count);
  }, [bookmarks]);

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.key === 'k' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    const openEvt = () => setOpen(true);
    document.addEventListener('keydown', down);
    window.addEventListener(OPEN_PALETTE_EVENT, openEvt);
    return () => {
      document.removeEventListener('keydown', down);
      window.removeEventListener(OPEN_PALETTE_EVENT, openEvt);
    };
  }, []);

  function close() {
    setOpen(false);
    setSearch('');
  }

  function go(href: string) {
    close();
    router.push(href);
  }

  function openUpdate(item: WatchItem) {
    window.open(item.url, '_blank', 'noopener,noreferrer');
    if (!item.isRead) watchApi.updateItem(item.id, { isRead: true }).catch(() => {});
    close();
  }

  async function saveUpdate(item: WatchItem) {
    try {
      const { savedFolder } = await watchApi.saveItem(item.id);
      setUpdates((prev) => prev && prev.map((i) => (i.id === item.id ? { ...i, savedBookmarkId: 'saved' } : i)));
      ui.toast(savedFolder ? `Salvato in “${savedFolder.name}”` : 'Salvato tra i segnalibri');
    } catch (err) {
      ui.toast(`Salvataggio non riuscito: ${(err as Error).message}`, { kind: 'error' });
    }
  }

  const typed = search.trim();
  const shownBookmarks = bookmarks ?? found ?? [];

  return (
    <Command.Dialog
      open={open}
      onOpenChange={(o) => (o ? setOpen(true) : close())}
      label="Ricerca rapida"
      overlayClassName="modal-backdrop"
      contentClassName="cmdk-content"
    >
      <Command.Input
        className="cmdk-input"
        placeholder={bookmarks ? 'Cerca segnalibri, cartelle o aggiornamenti…' : 'Cerca segnalibri o aggiornamenti…'}
        value={search}
        onValueChange={setSearch}
      />
      <Command.List className="cmdk-list">
        <Command.Empty className="empty-state" style={{ padding: 24 }}>
          {typed.length > 0 && typed.length < MIN_REMOTE ? 'Scrivi almeno 3 caratteri per cercare anche negli aggiornamenti.' : 'Nessun risultato.'}
        </Command.Empty>

        {/* Ricerca completa: sempre in cima mentre si scrive (forceMount: non le filtra cmdk) */}
        {typed.length >= MIN_REMOTE && (
          <Command.Group heading="Cerca ovunque" forceMount>
            <Command.Item forceMount value={`__updates ${typed}`} onSelect={() => go(`/updates?q=${encodeURIComponent(typed)}`)}>
              <List size={14} aria-hidden="true" />
              <span className="truncate flex-1">Cerca «{typed}» negli aggiornamenti</span>
              <span className="text-xs text-fg-faint">con sinonimi</span>
            </Command.Item>
            <Command.Item forceMount value={`__magazine ${typed}`} onSelect={() => go(`/updates/magazine?q=${encodeURIComponent(typed)}`)}>
              <LayoutGrid size={14} aria-hidden="true" />
              <span className="truncate flex-1">Cerca «{typed}» nella Rivista</span>
            </Command.Item>
          </Command.Group>
        )}

        {remote && (
          <Command.Group heading={updates === null ? 'Aggiornamenti · cerco…' : 'Aggiornamenti'} forceMount>
            {(updates ?? []).map((item) => (
              <Command.Item key={`u-${item.id}`} forceMount value={`__u ${item.id}`} onSelect={() => openUpdate(item)}>
                <Newspaper size={14} aria-hidden="true" />
                <span className="cmdk-update">
                  <span className={`truncate ${item.isRead ? 'text-fg-muted' : ''}`}>{item.titleIt || item.title}</span>
                  <span className="cmdk-update-meta truncate">{item.source.name} · {shortWhen(item.listedAt)}</span>
                </span>
                <button
                  type="button"
                  className="icon-btn icon-btn-sm"
                  title={item.savedBookmarkId ? 'Già salvato' : 'Salva tra i segnalibri'}
                  aria-label="Salva tra i segnalibri"
                  disabled={!!item.savedBookmarkId}
                  onClick={(e) => { e.stopPropagation(); saveUpdate(item); }}
                >
                  <BookmarkPlus size={13} aria-hidden="true" />
                </button>
              </Command.Item>
            ))}
            {updates !== null && updates.length === 0 && (
              <Command.Item forceMount disabled value="__u-none">
                <span className="text-fg-muted">Nessun titolo trovato: prova la ricerca negli aggiornamenti, con sinonimi</span>
              </Command.Item>
            )}
          </Command.Group>
        )}

        {folders && folders.length > 0 && (
          <Command.Group heading="Cartelle">
            {folders.map((f) => (
              <Command.Item
                key={`f-${f.id}`}
                value={`cartella ${f.name} ${f.id}`}
                onSelect={() => { onSelectFolder?.(f.id); close(); }}
              >
                <FolderIcon size={14} aria-hidden="true" />
                <span className="truncate">{f.name}</span>
              </Command.Item>
            ))}
          </Command.Group>
        )}

        {tags.length > 0 && onSelectTag && (
          <Command.Group heading="Tag">
            {tags.map((t) => (
              <Command.Item
                key={`t-${t.id}`}
                value={`tag #${t.name} ${t.id}`}
                onSelect={() => { onSelectTag(t.id); close(); }}
              >
                <TagIcon size={14} aria-hidden="true" />
                <span className="truncate">#{t.name}</span>
                <span className="ml-auto text-xs text-fg-faint">{t.count}</span>
              </Command.Item>
            ))}
          </Command.Group>
        )}

        {(bookmarks || remote) && (
          <Command.Group heading={!bookmarks && found === null ? 'Segnalibri · cerco…' : 'Segnalibri'} forceMount={!bookmarks}>
            {shownBookmarks.map((b) => {
              const tagStr = (b.tags ?? []).map((t) => t.tag.name).join(' ');
              return (
                <Command.Item
                  key={`b-${b.id}`}
                  // Trovati dal server: già filtrati, cmdk non deve nasconderli
                  forceMount={!bookmarks}
                  value={`${b.title ?? ''} ${b.url} ${tagStr} ${b.id}`}
                  onSelect={() => { window.open(b.url, '_blank', 'noopener,noreferrer'); close(); }}
                >
                  <Link2 size={14} aria-hidden="true" />
                  <span className="truncate flex-1">{b.title || b.url}</span>
                  {viewerAvailable && (
                    <button
                      type="button"
                      className="icon-btn icon-btn-sm"
                      title="Apri nel viewer remoto"
                      aria-label="Apri nel viewer remoto"
                      onClick={(e) => {
                        e.stopPropagation();
                        close();
                        rememberViewerReturn('/bookmarks');
                        window.location.href = viewerBookmarkHref(b.id);
                      }}
                    >
                      <MonitorSmartphone size={13} aria-hidden="true" />
                    </button>
                  )}
                </Command.Item>
              );
            })}
          </Command.Group>
        )}
      </Command.List>
    </Command.Dialog>
  );
}
