'use client';

import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle, AlignJustify, Archive, CheckSquare, FolderInput, FolderTree, Inbox, Layers, LayoutGrid, List,
  Pencil, Plus, Search, Tag as TagIcon, Trash2, X,
} from 'lucide-react';
import BookmarkListItem, { type BookmarkView, type ItemActions } from '@/components/bookmarks/BookmarkListItem';
import BookmarkSection, { type BookmarkSort } from '@/components/bookmarks/BookmarkSection';
import FolderPicker from '@/components/bookmarks/FolderPicker';
import FolderSidebar, { NO_FOLDER_VIEW, TOOLS_VIEW, TRASH_VIEW } from '@/components/bookmarks/FolderSidebar';
import CommandPalette from '@/components/CommandPalette';
import AddBookmarkModal from '@/components/bookmarks/AddBookmarkModal';
import BookmarkPreview from '@/components/bookmarks/BookmarkPreview';
import BookmarkletTools from '@/components/bookmarks/BookmarkletTools';
import TrashWidget from '@/components/bookmarks/TrashWidget';
import { bookmarks as bookmarksApi, folders as foldersApi } from '@/lib/api';
import { useSearch } from '@/contexts/SearchContext';
import { useUI } from '@/components/ui/UIProvider';
import { isEmptyQuery, parseQuery, searchBookmarks } from '@/lib/bookmark-search';
import type { Bookmark, Folder } from '@/types/api';

const STORAGE_KEY = 'linko_folder_order';
const VIEW_KEY = 'linko_bm_view';
const SORT_KEY = 'linko_bm_sort';
const RESULTS_STEP = 100;
// Vista d'insieme: pochi segnalibri per cartella, il resto si apre dalla cartella
const PREVIEW_ITEMS = 6;
const FOLDER_STEP = 60;
const BULK_CHUNK = 500;

const SORT_LABELS: Record<BookmarkSort, string> = {
  manual: 'Ordine personale',
  recent: 'Più recenti',
  title: 'Titolo A-Z',
  site: 'Sito',
};
const VIEWS: { id: BookmarkView; label: string; icon: typeof List }[] = [
  { id: 'card', label: 'Schede', icon: LayoutGrid },
  { id: 'list', label: 'Lista', icon: List },
  { id: 'compact', label: 'Compatta', icon: AlignJustify },
];

function chunks<T>(list: T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += BULK_CHUNK) out.push(list.slice(i, i + BULK_CHUNK));
  return out;
}

function loadOrder(): string[] {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]') ?? []; }
  catch { return []; }
}

function saveOrder(ids: string[]) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(ids)); } catch { /* storage non disponibile */ }
}

const searchActive = (q: string) => q.trim().length > 0;

/* Scheletri di caricamento: sagome nella vista scelta, al posto dello spinner */
function BookmarkSkeletons({ view }: { view: BookmarkView }) {
  if (view === 'card') {
    return (
      <div className="bm-grid">
        {Array.from({ length: 8 }).map((_, i) => (
          <div key={i} className="bm-card skel-card">
            <div className="skel skel-cover" />
            <div className="bm-card-body">
              <div className="skel skel-line" style={{ width: '52%' }} />
              <div className="skel skel-line" style={{ width: '86%' }} />
              <div className="skel skel-line" style={{ width: '68%' }} />
            </div>
          </div>
        ))}
      </div>
    );
  }
  return (
    <div className="bm-rows">
      {Array.from({ length: 10 }).map((_, i) => (
        <div key={i} className="bookmark-item">
          <div className="skel skel-favicon" />
          <div className="skel skel-line" style={{ width: `${42 + ((i * 17) % 40)}%` }} />
        </div>
      ))}
    </div>
  );
}

/**
 * Un segnalibro è "rotto" solo se la risorsa è davvero sparita: HTTP 404 (non
 * trovato) o 410 (rimosso). Tutto il resto NON è rotto: i blocchi anti-bot (403),
 * gli accessi richiesti (401), i limiti di frequenza (429), i blocchi legali (451),
 * gli errori temporanei del server (5xx) e gli "irraggiungibili" (status 0) sono
 * siti vivi che l'IP del server non raggiunge o che chiedono un browser vero — li
 * apri dal tuo. Prima qualunque status ≥ 400 o 0 era segnato come rotto, gonfiando
 * il conteggio a 330 con falsi allarmi (medium, stackoverflow, udemy…).
 */
function isBrokenLink(b: { httpStatus: number | null }): boolean {
  return b.httpStatus === 404 || b.httpStatus === 410;
}

export default function BookmarksDashboardPage() {
  const [allBookmarks, setAllBookmarks] = useState<Bookmark[]>([]);
  const [folderList, setFolderList] = useState<Folder[]>([]);
  const [folderOrder, setFolderOrder] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [showAdd, setShowAdd] = useState(false);
  const [addFolderId, setAddFolderId] = useState('');
  const [activeFolder, setActiveFolder] = useState<string | null>(null);
  const [activeTag, setActiveTag] = useState<string | null>(null);
  // Solo un segnalibro padre e quelli salvati dai suoi aggiornamenti
  const [family, setFamily] = useState<string | null>(null);
  const [onlyBroken, setOnlyBroken] = useState(false);
  const [previewBookmark, setPreviewBookmark] = useState<Bookmark | null>(null);
  const [viewMode, setViewMode] = useState<'inbox' | 'archive'>('inbox');
  const [trashedBookmarks, setTrashedBookmarks] = useState<Bookmark[]>([]);

  // Valori pre-compilati dal bookmarklet (intercettati dai query params)
  const [bookmarkletUrl, setBookmarkletUrl] = useState('');
  const [bookmarkletTitle, setBookmarkletTitle] = useState('');

  const { search, setSearch } = useSearch();
  const [resultLimit, setResultLimit] = useState(RESULTS_STEP);
  const [folderLimit, setFolderLimit] = useState(FOLDER_STEP);
  const [view, setView] = useState<BookmarkView>('card');
  const [sort, setSort] = useState<BookmarkSort>('manual');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [selectMode, setSelectMode] = useState(false);
  // Segnalibri in attesa di scegliere la cartella di destinazione
  const [moveIds, setMoveIds] = useState<string[] | null>(null);
  const ui = useUI();
  const selecting = selectMode || selected.size > 0;


  /* ── Intercetta parametri bookmarklet ───────────────────────────────────────
   * Il bookmarklet apre /bookmarks?add_url=...&add_title=...
   * Leggiamo i params, apriamo il modal pre-compilato e puliamo l'URL
   * senza causare un re-render della pagina (history.replaceState).
   * Non usiamo useSearchParams per evitare il requisito di Suspense boundary.
   * ────────────────────────────────────────────────────────────────────────── */
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const addUrl = params.get('add_url');
    const addTitle = params.get('add_title');

    if (addUrl) {
      setBookmarkletUrl(addUrl);
      setBookmarkletTitle(addTitle ?? '');
      setShowAdd(true);
      // Rimuovi i parametri dall'URL senza ricaricare la pagina
      window.history.replaceState({}, '', '/bookmarks');
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /* ── Data loading ────────────────────────────────────────────────────────── */
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [bList, fList, trashData] = await Promise.all([
        bookmarksApi.listAll(),
        foldersApi.list(),
        bookmarksApi.trash(),
      ]);
      setAllBookmarks(bList);
      setFolderList(fList ?? []);
      setTrashedBookmarks(trashData ?? []);
      // Inizializza l'ordine: saved order prima, poi eventuali nuove cartelle in coda
      const saved = loadOrder();
      const allIds = (fList ?? []).map((f: Folder) => f.id);
      const merged = [...saved.filter((id) => allIds.includes(id)), ...allIds.filter((id) => !saved.includes(id))];
      setFolderOrder(merged);
    } catch {
      ui.toast('Impossibile caricare i segnalibri. Ricarica la pagina.', { kind: 'error' });
    } finally {
      setLoading(false);
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { load(); }, [load]);
  useEffect(() => { setResultLimit(RESULTS_STEP); }, [search]);
  useEffect(() => { setFolderLimit(FOLDER_STEP); }, [activeFolder, activeTag, viewMode, onlyBroken, family]);

  // La selezione vale per ciò che si ha davanti
  useEffect(() => { setSelected(new Set()); setSelectMode(false); }, [activeFolder, viewMode, searchActive(search)]);

  useEffect(() => {
    const savedView = localStorage.getItem(VIEW_KEY);
    if (savedView === 'card' || savedView === 'list' || savedView === 'compact') setView(savedView);
    const savedSort = localStorage.getItem(SORT_KEY);
    if (savedSort && savedSort in SORT_LABELS) setSort(savedSort as BookmarkSort);
  }, []);

  useEffect(() => {
    if (!selecting) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('.modal-backdrop')) { setSelected(new Set()); setSelectMode(false); }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [selecting]);

  // Vista e cartella attive restano nell'URL (?view=archive&folder=…&tag=…)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('view') === 'archive') setViewMode('archive');
    const f = params.get('folder');
    if (f) setActiveFolder(f);
    const t = params.get('tag');
    if (t) setActiveTag(t);
    if (params.get('broken') === '1') setOnlyBroken(true);
  }, []);

  useEffect(() => {
    const params = new URLSearchParams();
    if (viewMode === 'archive') params.set('view', 'archive');
    if (activeFolder) params.set('folder', activeFolder);
    if (activeTag) params.set('tag', activeTag);
    if (onlyBroken) params.set('broken', '1');
    const qs = params.toString();
    window.history.replaceState({}, '', qs ? `/bookmarks?${qs}` : '/bookmarks');
  }, [viewMode, activeFolder, activeTag, onlyBroken]);

  /* ── Auto-scroll durante drag ────────────────────────────────────────────
   * L'API HTML5 drag non scrolla la finestra automaticamente.
   * Aggiungiamo un listener su dragover che scrolla se il cursore è vicino
   * ai bordi superiore/inferiore della viewport.
   * ────────────────────────────────────────────────────────────────────────── */
  useEffect(() => {
    const ZONE = 80;   // px dal bordo che attiva lo scroll
    const SPEED = 12;  // px per frame
    let rafId: number | null = null;
    let clientY = 0;

    const onDragOver = (e: DragEvent) => { clientY = e.clientY; };

    const scroll = () => {
      const h = window.innerHeight;
      if (clientY < ZONE) {
        window.scrollBy(0, -SPEED * (1 - clientY / ZONE));
      } else if (clientY > h - ZONE) {
        window.scrollBy(0, SPEED * (1 - (h - clientY) / ZONE));
      }
      rafId = requestAnimationFrame(scroll);
    };

    const onDragStart = () => { rafId = requestAnimationFrame(scroll); };
    const onDragEnd   = () => { if (rafId !== null) { cancelAnimationFrame(rafId); rafId = null; } };

    window.addEventListener('dragover',  onDragOver);
    window.addEventListener('dragstart', onDragStart);
    window.addEventListener('dragend',   onDragEnd);
    window.addEventListener('drop',      onDragEnd);

    return () => {
      window.removeEventListener('dragover',  onDragOver);
      window.removeEventListener('dragstart', onDragStart);
      window.removeEventListener('dragend',   onDragEnd);
      window.removeEventListener('drop',      onDragEnd);
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, []);


  /* ── Handlers ────────────────────────────────────────────────────────────── */
  // Eliminazione immediata nel cestino, con "Annulla" nella notifica
  const handleDelete = useCallback(async (id: string) => {
    const bm = allBookmarks.find((b) => b.id === id);
    try {
      await bookmarksApi.delete(id);
      setAllBookmarks((prev) => prev.filter((b) => b.id !== id));
      if (bm) setTrashedBookmarks((prev) => [bm, ...prev]);
      ui.toast('Spostato nel cestino', {
        action: {
          label: 'Annulla',
          onClick: async () => {
            try {
              const restored = await bookmarksApi.restore(id);
              setTrashedBookmarks((prev) => prev.filter((b) => b.id !== id));
              setAllBookmarks((prev) => [restored, ...prev]);
            } catch {
              ui.toast('Ripristino non riuscito: recuperalo dal cestino.', { kind: 'error' });
            }
          },
        },
      });
    } catch {
      ui.toast('Eliminazione non riuscita. Riprova.', { kind: 'error' });
    }
  }, [allBookmarks, ui]);

  const handleRenameBookmark = useCallback(async (id: string, newTitle: string) => {
    try {
      await bookmarksApi.update(id, { title: newTitle });
      setAllBookmarks((prev) => prev.map((b) => b.id === id ? { ...b, title: newTitle } : b));
    } catch {
      ui.toast('Rinomina non riuscita. Riprova.', { kind: 'error' });
    }
  }, [ui]);

  const handleToggleRead = useCallback(async (id: string, isRead: boolean) => {
    try {
      await bookmarksApi.update(id, { isRead });
      setAllBookmarks((prev) => prev.map((b) => (b.id === id ? { ...b, isRead } : b)));
      setPreviewBookmark((prev) => (prev?.id === id ? { ...prev, isRead } : prev));
      ui.toast(isRead ? 'Spostato in Archivio' : 'Spostato in Da leggere', {
        action: {
          label: 'Annulla',
          onClick: async () => {
            try {
              await bookmarksApi.update(id, { isRead: !isRead });
              setAllBookmarks((prev) => prev.map((b) => (b.id === id ? { ...b, isRead: !isRead } : b)));
            } catch {
              ui.toast('Ripristino non riuscito.', { kind: 'error' });
            }
          },
        },
      });
    } catch {
      ui.toast('Operazione non riuscita. Riprova.', { kind: 'error' });
    }
  }, [ui]);

  const handleEditTags = useCallback(async (bookmark: Bookmark) => {
    const currentManual = (bookmark.tags ?? [])
      .filter((t) => t.source === 'MANUAL')
      .map((t) => t.tag.name)
      .join(', ');
    const allCurrent = (bookmark.tags ?? []).map((t) => t.tag.name).join(', ');
    const raw = await ui.prompt({
      title: 'Modifica tag',
      label: 'Tag (separati da virgola)',
      initialValue: currentManual || allCurrent,
      placeholder: 'es. lavoro, guide, sicurezza',
      confirmLabel: 'Salva tag',
    });
    if (raw === null) return;
    const tags = raw
      .split(',')
      .map((t) => t.trim().replace(/^#/, '').toLowerCase())
      .filter(Boolean);
    try {
      const updated = await bookmarksApi.update(bookmark.id, { tags });
      setAllBookmarks((prev) => prev.map((b) => (b.id === bookmark.id ? { ...b, ...updated } : b)));
      ui.toast('Tag aggiornati');
    } catch {
      ui.toast('Impossibile aggiornare i tag. Riprova.', { kind: 'error' });
    }
  }, [ui]);


  const handleWidgetReorder = useCallback((draggedId: string, targetId: string, position: 'before' | 'after') => {
    setFolderOrder((prev) => {
      const order = prev.filter((id) => id !== draggedId);
      const idx = order.indexOf(targetId);
      const insertAt = position === 'before' ? idx : idx + 1;
      order.splice(insertAt < 0 ? order.length : insertAt, 0, draggedId);
      saveOrder(order);
      return [...order];
    });
  }, []);

  const handleRename = useCallback(async (folderId: string, newName: string) => {
    try {
      await foldersApi.update(folderId, newName);
      setFolderList((prev) => prev.map((f) => f.id === folderId ? { ...f, name: newName } : f));
    } catch {
      ui.toast('Rinomina della cartella non riuscita. Riprova.', { kind: 'error' });
    }
  }, [ui]);

  const handleCreateFolder = useCallback(async () => {
    const name = await ui.prompt({ title: 'Nuova cartella', label: 'Nome della cartella', placeholder: 'Es. Lavoro…', confirmLabel: 'Crea cartella' });
    if (!name) return;
    try {
      const folder = await foldersApi.create(name);
      setFolderList((prev) => [...prev, folder]);
      setFolderOrder((prev) => { const o = [...prev, folder.id]; saveOrder(o); return o; });
    } catch {
      ui.toast('Creazione della cartella non riuscita. Riprova.', { kind: 'error' });
    }
  }, [ui]);

  const moveBookmarks = useCallback(async (ids: string[], target: string | null, targetName?: string) => {
    const wanted = new Set(ids);
    const moving = allBookmarks.filter((b) => wanted.has(b.id) && (b.folderId ?? null) !== target);
    if (moving.length === 0) return;
    const place = (where: Map<string, string | null>) =>
      setAllBookmarks((prev) => prev.map((b) => (where.has(b.id) ? { ...b, folderId: where.get(b.id) ?? null } : b)));
    const before = new Map(moving.map((b) => [b.id, b.folderId ?? null]));
    const name = target ? (targetName ?? folderList.find((f) => f.id === target)?.name ?? 'cartella') : 'Senza categoria';
    try {
      for (const part of chunks(moving.map((b) => b.id))) await bookmarksApi.bulkUpdate(part, { folderId: target });
      place(new Map(moving.map((b) => [b.id, target])));
      setSelected(new Set());
      setSelectMode(false);
      ui.toast(moving.length === 1 ? `Spostato in “${name}”` : `${moving.length} segnalibri spostati in “${name}”`, {
        action: {
          label: 'Annulla',
          onClick: async () => {
            try {
              // Tornano ciascuno nella propria cartella
              const byOrigin = new Map<string | null, string[]>();
              before.forEach((origin, id) => byOrigin.set(origin, [...(byOrigin.get(origin) ?? []), id]));
              for (const [origin, list] of byOrigin) {
                for (const part of chunks(list)) await bookmarksApi.bulkUpdate(part, { folderId: origin });
              }
              place(before);
            } catch {
              ui.toast('Ripristino non riuscito. Ricarica la pagina.', { kind: 'error' });
            }
          },
        },
      });
    } catch {
      ui.toast('Spostamento non riuscito. Riprova.', { kind: 'error' });
    }
  }, [allBookmarks, folderList, ui]);

  const addFolder = useCallback((folder: Folder) => {
    setFolderList((prev) => (prev.some((f) => f.id === folder.id) ? prev : [...prev, folder]));
    setFolderOrder((prev) => {
      if (prev.includes(folder.id)) return prev;
      const o = [...prev, folder.id];
      saveOrder(o);
      return o;
    });
  }, []);

  const handlePickFolder = useCallback((target: string | null) => {
    if (moveIds) moveBookmarks(moveIds, target);
    setMoveIds(null);
  }, [moveIds, moveBookmarks]);

  const handleCreateAndMove = useCallback(async (name: string) => {
    const ids = moveIds;
    setMoveIds(null);
    if (!ids) return;
    try {
      const folder = await foldersApi.create(name);
      addFolder(folder);
      await moveBookmarks(ids, folder.id, folder.name);
    } catch {
      ui.toast('Creazione della cartella non riuscita. Riprova.', { kind: 'error' });
    }
  }, [moveIds, moveBookmarks, addFolder, ui]);

  // Trascinando un segnalibro selezionato si sposta tutta la selezione
  const handleDropBookmark = useCallback((id: string, target: string | null) => {
    moveBookmarks(selected.has(id) ? [...selected] : [id], target);
  }, [moveBookmarks, selected]);

  const handleToggleSelect = useCallback((id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }, []);

  const handleRequestMove = useCallback((bookmark: Bookmark) => setMoveIds([bookmark.id]), []);

  const handleBulkRead = useCallback(async (isRead: boolean) => {
    const ids = [...selected];
    try {
      for (const part of chunks(ids)) await bookmarksApi.bulkUpdate(part, { isRead });
      const set = new Set(ids);
      setAllBookmarks((prev) => prev.map((b) => (set.has(b.id) ? { ...b, isRead } : b)));
      setSelected(new Set());
      setSelectMode(false);
      ui.toast(`${ids.length} segnalibri spostati in ${isRead ? 'Archivio' : 'Da leggere'}`);
    } catch {
      ui.toast('Operazione non riuscita. Riprova.', { kind: 'error' });
    }
  }, [selected, ui]);

  const handleBulkDelete = useCallback(async () => {
    const items = allBookmarks.filter((b) => selected.has(b.id));
    const ok = await ui.confirm({
      title: 'Spostare nel cestino?',
      message: <>I <strong>{items.length} segnalibri</strong> selezionati saranno spostati nel cestino.</>,
      confirmLabel: 'Sposta nel cestino',
      danger: true,
    });
    if (!ok) return;
    try {
      await Promise.all(items.map((b) => bookmarksApi.delete(b.id)));
      const set = new Set(items.map((b) => b.id));
      setAllBookmarks((prev) => prev.filter((b) => !set.has(b.id)));
      setTrashedBookmarks((prev) => [...items, ...prev]);
      setSelected(new Set());
      setSelectMode(false);
      ui.toast(`${items.length} segnalibri spostati nel cestino`);
    } catch {
      ui.toast('Eliminazione non riuscita. Riprova.', { kind: 'error' });
      load();
    }
  }, [allBookmarks, selected, ui, load]);

  function changeView(next: BookmarkView) {
    setView(next);
    try { localStorage.setItem(VIEW_KEY, next); } catch { /* storage non disponibile */ }
  }

  function changeSort(next: BookmarkSort) {
    setSort(next);
    try { localStorage.setItem(SORT_KEY, next); } catch { /* storage non disponibile */ }
  }

  async function renameActiveFolder(folder: Folder) {
    const name = await ui.prompt({
      title: 'Rinomina cartella',
      label: 'Nome della cartella',
      initialValue: folder.name,
      confirmLabel: 'Rinomina',
    });
    if (name && name !== folder.name) handleRename(folder.id, name);
  }

  const handleClearUncategorized = useCallback(async () => {
    const items = allBookmarks.filter((b) => !b.folderId);
    const ok = await ui.confirm({
      title: 'Svuotare “Senza categoria”?',
      message: <>I <strong>{items.length} segnalibri</strong> senza cartella saranno spostati nel cestino.</>,
      confirmLabel: 'Sposta nel cestino',
      danger: true,
    });
    if (!ok) return;
    try {
      await Promise.all(items.map((b) => bookmarksApi.delete(b.id)));
      setAllBookmarks((prev) => prev.filter((b) => !!b.folderId));
      setTrashedBookmarks((prev) => [...items, ...prev]);
      ui.toast(`${items.length} segnalibri spostati nel cestino`);
    } catch {
      ui.toast('Eliminazione non riuscita. Riprova.', { kind: 'error' });
      load();
    }
  }, [allBookmarks, ui, load]);

  const handleFolderDelete = useCallback(async (folderId: string, folderName: string) => {
    // Cartella e sotto-cartelle
    const collectIds = (id: string, list: Folder[]): Set<string> => {
      const set = new Set<string>([id]);
      list.filter((f) => f.parentId === id).forEach((f) => collectIds(f.id, list).forEach((x) => set.add(x)));
      return set;
    };
    const deleted = collectIds(folderId, folderList);
    const count = allBookmarks.filter((b) => deleted.has(b.folderId ?? '')).length;

    const ok = await ui.confirm({
      title: 'Eliminare la cartella?',
      message: count > 0
        ? <>Stai per eliminare <strong>{folderName}</strong>. I <strong>{count} segnalibri</strong> al suo interno saranno spostati nel cestino.</>
        : <>Stai per eliminare <strong>{folderName}</strong>. La cartella è vuota.</>,
      confirmLabel: 'Elimina cartella',
      danger: true,
    });
    if (!ok) return;

    try {
      await foldersApi.delete(folderId);
      setFolderList((prev) => prev.filter((f) => !deleted.has(f.id)));
      setAllBookmarks((bms) => bms.filter((b) => !deleted.has(b.folderId ?? '')));
      bookmarksApi.trash().then(setTrashedBookmarks).catch(() => {});
      if (deleted.has(activeFolder ?? '')) setActiveFolder(null);
      setFolderOrder((o) => { const no = o.filter((id) => !deleted.has(id)); saveOrder(no); return no; });
      ui.toast(`Cartella “${folderName}” eliminata`);
    } catch {
      ui.toast('Impossibile eliminare la cartella. Riprova.', { kind: 'error' });
    }
  }, [folderList, allBookmarks, activeFolder, ui]);

  const handleCreated = useCallback((bm: Bookmark) => {
    setAllBookmarks((prev) => [bm, ...prev]);
    setActiveFolder(null); // mostra "Tutti" così il nuovo segnalibro è sempre visibile
  }, []);

  const handleTrashRestore = useCallback(async (id: string) => {
    try {
      const bm = await bookmarksApi.restore(id);
      setTrashedBookmarks((prev) => prev.filter((b) => b.id !== id));
      setAllBookmarks((prev) => [bm, ...prev]);
      ui.toast('Segnalibro ripristinato');
    } catch {
      ui.toast('Ripristino non riuscito. Riprova.', { kind: 'error' });
    }
  }, [ui]);

  const handleTrashHardDelete = useCallback(async (id: string) => {
    const ok = await ui.confirm({
      title: 'Eliminare definitivamente?',
      message: 'Il segnalibro verrà cancellato e non potrà essere recuperato.',
      confirmLabel: 'Elimina definitivamente',
      danger: true,
    });
    if (!ok) return;
    try {
      const access = (await import('@/lib/api')).tokens.access;
      await fetch(`/api/v1/bookmarks/${id}/permanent`, {
        method: 'DELETE',
        headers: access ? { Authorization: `Bearer ${access}` } : {},
      });
      setTrashedBookmarks((prev) => prev.filter((b) => b.id !== id));
    } catch {
      ui.toast('Eliminazione non riuscita. Riprova.', { kind: 'error' });
    }
  }, [ui]);

  const handleEmptyTrash = useCallback(async () => {
    const ok = await ui.confirm({
      title: 'Svuotare il cestino?',
      message: <>I <strong>{trashedBookmarks.length} segnalibri</strong> nel cestino saranno cancellati definitivamente.</>,
      confirmLabel: 'Svuota cestino',
      danger: true,
    });
    if (!ok) return;
    try {
      await bookmarksApi.emptyTrash();
      setTrashedBookmarks([]);
      ui.toast('Cestino svuotato');
    } catch {
      ui.toast('Svuotamento non riuscito. Riprova.', { kind: 'error' });
    }
  }, [trashedBookmarks.length, ui]);

  function openAddModal(folderId?: string) {
    // Reset dei valori bookmarklet quando il modal viene aperto manualmente
    setBookmarkletUrl('');
    setBookmarkletTitle('');
    setAddFolderId(folderId ?? (activeFolder && folderList.some((f) => f.id === activeFolder) ? activeFolder : ''));
    setShowAdd(true);
  }

  function closeModal() {
    setShowAdd(false);
    // Pulisci i valori bookmarklet dopo la chiusura così il prossimo
    // apertura manuale non pre-compila i campi
    setBookmarkletUrl('');
    setBookmarkletTitle('');
    setAddFolderId('');
  }

  /* ── Filtering & grouping ────────────────────────────────────────────────── */
  const availableTags = useMemo(() => {
    const map = new Map<string, { id: string; name: string; count: number }>();
    for (const b of allBookmarks) {
      if ((viewMode === 'inbox' ? !b.isRead : b.isRead) === false) continue;
      for (const { tag } of b.tags ?? []) {
        const cur = map.get(tag.id);
        if (cur) cur.count++;
        else map.set(tag.id, { id: tag.id, name: tag.name, count: 1 });
      }
    }
    return [...map.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'it'));
  }, [allBookmarks, viewMode]);

  const brokenCount = useMemo(
    () =>
      allBookmarks.filter(
        (b) => (viewMode === 'inbox' ? !b.isRead : b.isRead) && isBrokenLink(b),
      ).length,
    [allBookmarks, viewMode],
  );

  const inboxCount = useMemo(() => allBookmarks.filter((b) => !b.isRead).length, [allBookmarks]);
  const archiveCount = useMemo(() => allBookmarks.filter((b) => b.isRead).length, [allBookmarks]);

  // Padre e numero di figli di ciascun segnalibro (i figli sono salvati dagli aggiornamenti)
  const byId = useMemo(() => new Map(allBookmarks.map((b) => [b.id, b])), [allBookmarks]);
  const childCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const b of allBookmarks) if (b.parentId) m.set(b.parentId, (m.get(b.parentId) ?? 0) + 1);
    return m;
  }, [allBookmarks]);
  const familyOf = useCallback((b: Bookmark) => ({
    parent: b.parentId ? byId.get(b.parentId) : undefined,
    childCount: childCounts.get(b.id) ?? 0,
  }), [byId, childCounts]);
  const selectFamily = useCallback((parentId: string) => {
    setFamily((cur) => (cur === parentId ? null : parentId));
    setActiveFolder(null);
  }, []);
  const familyRoot = family ? byId.get(family) : undefined;

  const filtered = allBookmarks.filter((b) => {
    if (family && b.id !== family && b.parentId !== family) return false;
    if (activeTag && !(b.tags ?? []).some((t) => t.tag.id === activeTag)) return false;
    if (onlyBroken && !isBrokenLink(b)) return false;
    return true;
  });

  // La ricerca guarda tutta la raccolta (cartelle, Da leggere e Archivio) e mostra una lista piatta:
  // nella griglia i risultati resterebbero nascosti nelle cartelle chiuse
  const query = useMemo(() => parseQuery(search), [search]);
  const searching = !isEmptyQuery(query);

  // Ricerca server-side: il DB filtra tutto l'archivio (senza il tetto dei
  // segnalibri caricati in memoria), con una pausa di 250 ms dopo l'ultimo
  // tasto. In attesa della risposta o in caso di errore: filtro locale.
  const [serverResults, setServerResults] = useState<Bookmark[] | null>(null);
  useEffect(() => {
    if (!searching) { setServerResults(null); return; }
    let alive = true;
    const t = setTimeout(() => {
      bookmarksApi.search(search)
        .then((list) => { if (alive) setServerResults(list); })
        .catch(() => { if (alive) setServerResults(null); });
    }, 250);
    return () => { alive = false; clearTimeout(t); };
  }, [search, searching]);

  const results = useMemo(() => {
    if (!searching) return [];
    if (serverResults === null) return searchBookmarks(filtered, query);
    // Gli altri filtri (famiglia, tag attivo, link rotti) restano applicati
    const found = serverResults.filter((b) => {
      if (family && b.id !== family && b.parentId !== family) return false;
      if (activeTag && !(b.tags ?? []).some((t) => t.tag.id === activeTag)) return false;
      if (onlyBroken && !isBrokenLink(b)) return false;
      return true;
    });
    // Rilevanza ed evidenziazione con lo stesso punteggio di sempre
    return searchBookmarks(found, query);
  }, [searching, serverResults, filtered, query, family, activeTag, onlyBroken]);
  const highlight = [...query.terms, ...query.tags];
  const hasOtherFilters = !!family || !!activeTag || onlyBroken;

  // Ordina le cartelle secondo folderOrder (drag&drop), le nuove vanno in coda
  const orderedFolders = [
    ...folderOrder.map((id) => folderList.find((f) => f.id === id)).filter(Boolean) as Folder[],
    ...folderList.filter((f) => !folderOrder.includes(f.id)),
  ];

  // Sottocartelle: le cartelle madri raggruppano, i segnalibri stanno nelle figlie
  const folderById = new Map(folderList.map((f) => [f.id, f]));
  const parentIds = new Set(folderList.flatMap((f) => (f.parentId ? [f.parentId] : [])));
  const topOf = (f: Folder): Folder => {
    let cur = f;
    for (let i = 0; cur.parentId && folderById.has(cur.parentId) && i < 10; i++) cur = folderById.get(cur.parentId)!;
    return cur;
  };
  const subtreeIds = (id: string): Set<string> => {
    const set = new Set([id]);
    folderList.filter((f) => f.parentId === id).forEach((f) => subtreeIds(f.id).forEach((x) => set.add(x)));
    return set;
  };
  const folderPath = (f: Folder): string => {
    const parent = f.parentId ? folderById.get(f.parentId) : undefined;
    return parent ? `${folderPath(parent)} › ${f.name}` : f.name;
  };
  const topFolders = orderedFolders.filter((f) => !f.parentId || !folderById.has(f.parentId));
  // Prima le cartelle senza sottocartelle, poi le sezioni con le loro figlie
  const topRank = new Map(topFolders.map((f, i) => [f.id, (parentIds.has(f.id) ? topFolders.length : 0) + i]));
  // Figlie raggruppate sotto la propria cartella madre, nell'ordine scelto
  const groupedFolders = orderedFolders
    .map((f, i) => ({ f, i }))
    .sort((a, b) => (topRank.get(topOf(a.f).id)! - topRank.get(topOf(b.f).id)!) || a.i - b.i)
    .map(({ f }) => f);
  // Cartelle in cui si possono mettere segnalibri, col percorso completo nei menu
  const pickableFolders = groupedFolders
    .filter((f) => !parentIds.has(f.id))
    .map((f) => ({ ...f, name: folderPath(f) }));

  // Filtro Inbox vs Archive
  // La famiglia di un segnalibro si vede intera, letti e da leggere
  const readFiltered = family ? filtered : filtered.filter((b) => viewMode === 'inbox' ? !b.isRead : b.isRead);
  const noFolder = readFiltered.filter((b) => !b.folderId);

  // Conteggi dell'albero: ogni segnalibro conta anche per le cartelle madri
  const folderCounts = new Map<string, number>();
  for (const b of readFiltered) {
    let cur = b.folderId ? folderById.get(b.folderId) : undefined;
    for (let i = 0; cur && i < 10; i++) {
      folderCounts.set(cur.id, (folderCounts.get(cur.id) ?? 0) + 1);
      cur = cur.parentId ? folderById.get(cur.parentId) : undefined;
    }
  }

  const specialView = activeFolder === TRASH_VIEW || activeFolder === TOOLS_VIEW;
  const activeFolderObj = activeFolder ? folderById.get(activeFolder) : undefined;
  const activeIds = activeFolderObj ? subtreeIds(activeFolderObj.id) : null;
  // Una cartella foglia si apre per intero; "Tutti" e le cartelle madri sono una panoramica
  const overview = activeFolder === null || (!!activeFolderObj && parentIds.has(activeFolderObj.id));

  const sections: { folder: Folder | null; items: Bookmark[] }[] = [];
  if ((activeFolder === null && noFolder.length > 0) || activeFolder === NO_FOLDER_VIEW) {
    sections.push({ folder: null, items: noFolder });
  }
  if (!specialView && activeFolder !== NO_FOLDER_VIEW) {
    groupedFolders.forEach((f) => {
      if (activeIds && !activeIds.has(f.id)) return;
      const items = readFiltered.filter((b) => b.folderId === f.id);
      if (items.length > 0 || (!overview && f.id === activeFolder)) sections.push({ folder: f, items });
    });
  }

  const visibleIds = sections.flatMap((sec) => sec.items.map((b) => b.id));
  const shownCount = visibleIds.length;
  const pickerCurrent = moveIds?.length === 1
    ? byId.get(moveIds[0])?.folderId ?? null
    : undefined;

  const itemActions: ItemActions = {
    onDelete: handleDelete,
    onRename: handleRenameBookmark,
    onToggleRead: handleToggleRead,
    onRequestMove: handleRequestMove,
    onEditTags: handleEditTags,
    onPreview: setPreviewBookmark,
    onSelectTag: (tagId) => setActiveTag((cur) => (cur === tagId ? null : tagId)),
    onSelectFamily: selectFamily,
    onToggleSelect: handleToggleSelect,
  };

  const headingTitle = activeFolder === TRASH_VIEW ? 'Cestino'
    : activeFolder === TOOLS_VIEW ? 'Bookmarklet'
    : activeFolder === NO_FOLDER_VIEW ? 'Senza categoria'
    : activeFolderObj?.name ?? 'Tutti i segnalibri';
  const headingParent = activeFolderObj?.parentId ? folderById.get(activeFolderObj.parentId)?.name : undefined;

  /* ── Render ──────────────────────────────────────────────────────────────── */
  return (
    <div className={previewBookmark ? 'has-preview' : undefined}>
      <h1 className="sr-only">Segnalibri</h1>

      <div className="bm-layout">
      <FolderSidebar
        folders={groupedFolders}
        counts={folderCounts}
        total={readFiltered.length}
        uncategorized={noFolder.length}
        trash={trashedBookmarks.length}
        active={activeFolder}
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        onSelect={setActiveFolder}
        onDropBookmark={handleDropBookmark}
        onReorder={handleWidgetReorder}
        onCreateFolder={handleCreateFolder}
      />

      <div className={selecting ? 'bm-main bm-selecting' : 'bm-main'}>
      {/* ── Barra strumenti ────────────────────────────────────────────────── */}
      <div className="toolbar">
        <button type="button" className="btn btn-secondary bm-drawer-btn" onClick={() => setDrawerOpen(true)}>
          <FolderTree size={15} aria-hidden="true" /> Cartelle
        </button>
        <div className="tabs" role="tablist" aria-label="Vista">
          <button type="button" role="tab" className="tab" aria-selected={viewMode === 'inbox'} onClick={() => setViewMode('inbox')}>
            <Inbox size={14} aria-hidden="true" /> Da leggere
            <span className="badge badge-soft">{inboxCount}</span>
          </button>
          <button type="button" role="tab" className="tab" aria-selected={viewMode === 'archive'} onClick={() => setViewMode('archive')}>
            <Archive size={14} aria-hidden="true" /> Archivio
            {archiveCount > 0 && <span className="badge badge-soft">{archiveCount}</span>}
          </button>
        </div>

        <div className="relative flex-1 min-w-[180px] max-w-[320px]">
          <Search size={14} aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 text-fg-faint pointer-events-none" />
          <input
            type="search"
            name="search"
            className="input"
            style={{ paddingLeft: 32, paddingRight: search ? 32 : 12 }}
            placeholder="Cerca titolo, URL o #tag…"
            aria-label="Cerca nei segnalibri"
            autoComplete="off"
            spellCheck={false}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {search && (
            <button
              type="button"
              className="icon-btn icon-btn-sm absolute right-1.5 top-1/2 -translate-y-1/2"
              aria-label="Cancella ricerca"
              onClick={() => setSearch('')}
            >
              <X size={14} aria-hidden="true" />
            </button>
          )}
        </div>

        {brokenCount > 0 && (
          <button
            type="button"
            className="pill"
            aria-pressed={onlyBroken}
            onClick={() => setOnlyBroken((v) => !v)}
            style={onlyBroken ? { background: 'var(--danger-strong)', color: '#fff' } : { color: 'var(--danger)' }}
            title="Mostra solo i segnalibri che non rispondono (HTTP 4xx/5xx o offline)"
          >
            <AlertTriangle size={13} aria-hidden="true" className="mr-1" />
            Link rotti ({brokenCount})
          </button>
        )}

        <div className="flex-1" />

        {!searching && !specialView && (
          <>
            <select
              className="input bm-sort"
              name="sort"
              aria-label="Ordina segnalibri"
              value={sort}
              onChange={(e) => changeSort(e.target.value as BookmarkSort)}
            >
              {(Object.keys(SORT_LABELS) as BookmarkSort[]).map((k) => <option key={k} value={k}>{SORT_LABELS[k]}</option>)}
            </select>
            <div className="bm-view-switch" role="radiogroup" aria-label="Aspetto dei segnalibri">
              {VIEWS.map(({ id, label, icon: Icon }) => (
                <button key={id} type="button" role="radio" aria-checked={view === id} aria-label={label} title={label} onClick={() => changeView(id)}>
                  <Icon size={15} aria-hidden="true" />
                </button>
              ))}
            </div>
            <button
              type="button"
              className="btn btn-secondary"
              aria-pressed={selecting}
              onClick={() => { if (selecting) { setSelected(new Set()); setSelectMode(false); } else setSelectMode(true); }}
            >
              <CheckSquare size={15} aria-hidden="true" />
              <span className="hidden sm:inline">Seleziona</span>
            </button>
          </>
        )}
        <button type="button" className="btn btn-primary" onClick={() => openAddModal()}>
          <Plus size={15} aria-hidden="true" /> Aggiungi
        </button>
      </div>

      {!searching && (
        <div className="bm-heading">
          <h2>
            {headingParent && <span className="bm-heading-parent">{headingParent} › </span>}
            {headingTitle}
          </h2>
          {!specialView && <span className="badge badge-soft">{shownCount}</span>}
          {activeFolderObj && (
            <>
              <button type="button" className="icon-btn icon-btn-sm" onClick={() => renameActiveFolder(activeFolderObj)} aria-label={`Rinomina cartella ${activeFolderObj.name}`} title="Rinomina cartella">
                <Pencil size={13} aria-hidden="true" />
              </button>
              <button type="button" className="icon-btn icon-btn-sm icon-btn-danger" onClick={() => handleFolderDelete(activeFolderObj.id, activeFolderObj.name)} aria-label={`Elimina cartella ${activeFolderObj.name}`} title="Elimina cartella">
                <Trash2 size={13} aria-hidden="true" />
              </button>
            </>
          )}
          {activeFolder === NO_FOLDER_VIEW && noFolder.length > 0 && (
            <button type="button" className="btn btn-sm btn-ghost" onClick={handleClearUncategorized}>Sposta tutti nel cestino</button>
          )}
        </div>
      )}

      {familyRoot && (
        <div className="flex items-center gap-2 px-4 pb-3 mx-auto text-sm" style={{ maxWidth: 1600 }}>
          <Layers size={14} aria-hidden="true" className="text-fg-faint shrink-0" />
          <span className="text-fg-muted min-w-0 truncate">
            <strong className="text-fg-strong">{familyRoot.title}</strong> e i {childCounts.get(familyRoot.id) ?? 0} segnalibri salvati dai suoi aggiornamenti
          </span>
          <button
            type="button"
            className="chip"
            style={{ background: 'var(--surface-hover)', color: 'var(--text-strong)', cursor: 'pointer', border: 'none', padding: '2px 8px' }}
            onClick={() => setFamily(null)}
          >
            Mostra tutti ✕
          </button>
        </div>
      )}

      {/* ── Filtro tag ─────────────────────────────────────────────────────── */}
      {availableTags.length > 0 && !specialView && (
        <div
          className="flex items-center gap-1.5 overflow-x-auto px-4 pb-3 mx-auto"
          style={{ maxWidth: 1600, scrollbarWidth: 'thin' }}
          role="group"
          aria-label="Filtra per tag"
        >
          <TagIcon size={13} aria-hidden="true" className="text-fg-faint shrink-0 mr-0.5" />
          {activeTag && (
            <button
              type="button"
              className="chip"
              style={{ background: 'var(--surface-hover)', color: 'var(--text-strong)', cursor: 'pointer', border: 'none', padding: '2px 8px' }}
              onClick={() => setActiveTag(null)}
            >
              Tutti i tag ✕
            </button>
          )}
          {availableTags.slice(0, 24).map((t) => {
            const pressed = activeTag === t.id;
            return (
              <button
                key={t.id}
                type="button"
                className="chip"
                aria-pressed={pressed}
                onClick={() => setActiveTag((cur) => (cur === t.id ? null : t.id))}
                style={{
                  cursor: 'pointer',
                  border: 'none',
                  padding: '2px 8px',
                  ...(pressed ? { background: 'var(--accent)', color: '#fff' } : {}),
                }}
              >
                #{t.name} <span className="opacity-60 ml-1">{t.count}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* ── Griglia segnalibri ─────────────────────────────────────────────── */}
      {loading ? (
        <div className="bm-section" aria-busy="true" aria-label="Caricamento dei segnalibri…">
          <BookmarkSkeletons view={view} />
        </div>
      ) : searching ? (
        <section className="search-results" aria-label="Risultati della ricerca">
          <div className="search-results-summary" role="status">
            <span>
              {results.length === 0
                ? `Nessun segnalibro per “${search.trim()}”`
                : `${results.length} ${results.length === 1 ? 'risultato' : 'risultati'} per “${search.trim()}”`}
              {!hasOtherFilters && ' in tutte le cartelle'}
            </span>
            {hasOtherFilters && (
              <button
                type="button"
                className="chip"
                style={{ background: 'var(--surface-hover)', color: 'var(--text-strong)', cursor: 'pointer', border: 'none', padding: '2px 8px' }}
                onClick={() => { setFamily(null); setActiveTag(null); setOnlyBroken(false); }}
              >
                Cerca senza filtri ✕
              </button>
            )}
          </div>
          {results.length > 0 && (
            <div className="widget-card">
              {results.slice(0, resultLimit).map((b) => {
                const folder = b.folderId ? folderById.get(b.folderId) : undefined;
                return (
                  <BookmarkListItem
                    key={b.id}
                    bookmark={b}
                    {...itemActions}
                    onToggleSelect={undefined}
                    result={{ folderPath: folder ? folderPath(folder) : 'Senza categoria', highlight }}
                  />
                );
              })}
            </div>
          )}
          {results.length > resultLimit && (
            <button type="button" className="btn btn-secondary" onClick={() => setResultLimit((n) => n + RESULTS_STEP)}>
              Mostra altri {Math.min(RESULTS_STEP, results.length - resultLimit)}
            </button>
          )}
        </section>
      ) : (
        <div className="bookmarks-grid">
          {activeFolder === TRASH_VIEW ? (
            <div className="bm-section">
              {trashedBookmarks.length === 0
                ? <p className="empty-state">Il cestino è vuoto.</p>
                : <TrashWidget bookmarks={trashedBookmarks} onRestore={handleTrashRestore} onHardDelete={handleTrashHardDelete} onEmptyTrash={handleEmptyTrash} />}
            </div>
          ) : activeFolder === TOOLS_VIEW ? (
            <div className="bm-section" style={{ maxWidth: 680 }}><BookmarkletTools /></div>
          ) : (
            <>
              {sections.map(({ folder, items }, i) => {
                // Panoramica: intestazione della cartella madre prima delle sue sottocartelle
                const top = folder ? topOf(folder) : null;
                const prev = i > 0 ? sections[i - 1].folder : null;
                const showHeader = activeFolder === null && !!folder && top!.id !== folder.id && (!prev || topOf(prev).id !== top!.id);
                return (
                  <Fragment key={folder?.id ?? 'uncategorized'}>
                    {showHeader && (
                      <button type="button" className="folder-section-title" onClick={() => setActiveFolder(top!.id)} title={`Mostra solo ${top!.name}`}>
                        {top!.name}
                      </button>
                    )}
                    <BookmarkSection
                      title={folder?.name ?? 'Senza categoria'}
                      folderId={folder?.id}
                      bookmarks={items}
                      view={view}
                      sort={sort}
                      limit={overview ? PREVIEW_ITEMS : folderLimit}
                      actions={itemActions}
                      selected={selected}
                      selecting={selecting}
                      onOpen={overview ? () => setActiveFolder(folder?.id ?? NO_FOLDER_VIEW) : undefined}
                      familyOf={familyOf}
                      onDropBookmark={handleDropBookmark}
                    />
                  </Fragment>
                );
              })}
              {!overview && shownCount > folderLimit && (
                <div className="bm-more">
                  <button type="button" className="btn btn-secondary" onClick={() => setFolderLimit((n) => n + FOLDER_STEP)}>
                    Mostra altri {Math.min(FOLDER_STEP, shownCount - folderLimit)}
                  </button>
                </div>
              )}
              {sections.length === 0 && (
                <div className="empty-state">Nessun segnalibro. Aggiungine uno con “Aggiungi”.</div>
              )}
            </>
          )}
        </div>
      )}
      </div>
      </div>

      {selecting && !searching && !specialView && (
        <div className="bm-bulkbar" role="region" aria-label="Azioni sui segnalibri selezionati">
          <strong>{selected.size} {selected.size === 1 ? 'selezionato' : 'selezionati'}</strong>
          {selected.size < shownCount && (
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => setSelected(new Set(visibleIds))}>Tutti ({shownCount})</button>
          )}
          <button type="button" className="btn btn-sm btn-primary" disabled={selected.size === 0} onClick={() => setMoveIds([...selected])}>
            <FolderInput size={14} aria-hidden="true" /> Sposta
          </button>
          <button type="button" className="btn btn-sm btn-secondary" disabled={selected.size === 0} onClick={() => handleBulkRead(viewMode === 'inbox')}>
            {viewMode === 'inbox' ? <Archive size={14} aria-hidden="true" /> : <Inbox size={14} aria-hidden="true" />}
            {viewMode === 'inbox' ? 'Archivia' : 'Da leggere'}
          </button>
          <button type="button" className="icon-btn icon-btn-sm icon-btn-danger" disabled={selected.size === 0} onClick={handleBulkDelete} aria-label="Sposta nel cestino i selezionati" title="Sposta nel cestino">
            <Trash2 size={14} aria-hidden="true" />
          </button>
          <button type="button" className="icon-btn icon-btn-sm" onClick={() => { setSelected(new Set()); setSelectMode(false); }} aria-label="Annulla selezione" title="Annulla selezione (Esc)">
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      )}

      {moveIds && (
        <FolderPicker
          title={moveIds.length === 1 ? 'Sposta in cartella' : `Sposta ${moveIds.length} segnalibri`}
          folders={pickableFolders}
          currentFolderId={pickerCurrent}
          onPick={handlePickFolder}
          onCreate={handleCreateAndMove}
          onClose={() => setMoveIds(null)}
        />
      )}

      {showAdd && (
        <AddBookmarkModal
          folders={pickableFolders}
          onClose={closeModal}
          onCreated={handleCreated}
          onFolderCreated={addFolder}
          initialUrl={bookmarkletUrl}
          initialTitle={bookmarkletTitle}
          initialFolderId={addFolderId}
        />
      )}

      {previewBookmark && (
        <BookmarkPreview
          bookmark={previewBookmark}
          onClose={() => setPreviewBookmark(null)}
          onToggleRead={handleToggleRead}
        />
      )}

      <CommandPalette
        bookmarks={allBookmarks}
        folders={groupedFolders.map((f) => ({ ...f, name: folderPath(f) }))}
        onSelectFolder={setActiveFolder}
        onSelectTag={(id) => setActiveTag((cur) => (cur === id ? null : id))}
      />
    </div>
  );
}
