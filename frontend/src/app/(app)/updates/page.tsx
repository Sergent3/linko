'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  Plus, ExternalLink, BookmarkPlus, EyeOff, Check, CheckCheck, RefreshCw, Pause, Play, Trash2, AlertTriangle, Circle, Rss, LayoutList, KeyRound, MessagesSquare, Pencil,
  ChevronRight, ChevronDown, SlidersHorizontal, PanelLeftClose, PanelLeftOpen, Search, Keyboard, X,
  ArrowUpDown, Folder, FolderPlus, Eye, GripVertical, Bell, Newspaper, GraduationCap, Puzzle, ArrowRightLeft,
  MonitorSmartphone, FilterX, Youtube, Globe, Star,
} from 'lucide-react';
import AddSourceWizard from '@/components/updates/AddSourceWizard';
import Modal from '@/components/ui/Modal';
import ProxyOpenButton from '@/components/ui/ProxyOpenButton';
import ItemPreview from '@/components/updates/ItemPreview';
import WeekList from '@/components/updates/WeekList';
import NotificationsModal from '@/components/updates/NotificationsModal';
import SearchChips, { ItemTags } from '@/components/updates/SearchChips';
import { ITEM_TAGGED_EVENT, ITEM_UNTAGGED_EVENT, OPEN_CHIP_EVENT, hasTextSelection, type ItemTaggedDetail, type ItemUntaggedDetail } from '@/components/updates/SelectionTagger';
import { CREDENTIALS_CHANGED_EVENT, WATCH_UNREAD_EVENT } from '@/components/layout/AppHeader';
import { useUI } from '@/components/ui/UIProvider';
import { bookmarks as bookmarksApi, folders as foldersApi, watchApi } from '@/lib/api';
import { useViewerAvailable, viewerItemHref, viewerSourceHref } from '@/lib/viewer';
import { rememberViewerPreview, rememberViewerReturn, takeViewerPreview } from '@/lib/viewer-return';
import { groupItems, type ItemGroup } from '@/lib/group-items';
import { translateTexts, withEnglish } from '@/lib/translate';
import {
  clampHeight, clampWidth, LIST_MAX_HEIGHT, LIST_MIN_HEIGHT, SIDEBAR_DEFAULT, SIDEBAR_MAX, SIDEBAR_MIN, useUpdatesLayout, type SourceSort,
} from '@/lib/updates-layout';
import type { SourceType, DomainMove, Folder as BookmarkFolder, ItemTag, SiteCredential, WatchItem, WatchSource } from '@/types/api';

const PAGE_SIZE = 50;
// Righe per pagina dentro un giorno (es. "Oggi"): oltre, il giorno ha le sue pagine
const DAY_PAGE_SIZE = 20;
// All'apertura la lista non monta migliaia di siti: in panoramica solo i più pieni,
// nella colonna Fonti un tratto, il resto arriva scorrendo.
const OVERVIEW_SITES = 8;
const SIDE_PAGE = 40;

/* ── Posizione nella lista ──────────────────────────────────────────────────
 * Uscendo dalla pagina (viewer, altra pagina di Linko, sito aperto nella stessa
 * scheda, indietro del telefono) e tornando, la lista riparte dallo stesso punto.
 * Si ricordano le righe visibili dalla prima in alto (se quella non c'è più, ad
 * esempio letta in "Non letti", si usa la successiva) e la sua distanza dal bordo.
 */
/* Titoli tradotti in italiano in questa sessione (titolo originale → traduzione; null = già
 * in italiano, non traducibile o richiesta in corso). Quelli già salvati arrivano in titleIt. */
const titleTranslations = new Map<string, string | null>();

const POS_KEY = 'linko:updates:pos';
const POS_MAX_AGE_MS = 60 * 60_000;
const POS_IDS = 40;
// Pagine caricabili al massimo per ritrovare la riga
const POS_MAX_PAGES = 20;
interface SavedPos { href: string; ids: string[]; offset: number; pages: number; cursorId: string | null; t: number }
interface Restore { ids: string[]; at: string | null; offset: number; pages: number; cursorId: string | null }

function readPos(): SavedPos | null {
  try {
    const p = JSON.parse(sessionStorage.getItem(POS_KEY) ?? 'null') as SavedPos | null;
    return p && Date.now() - p.t < POS_MAX_AGE_MS ? p : null;
  } catch {
    return null;
  }
}

/** Colonna degli aggiornamenti quando scorre da sola (telefono, schermo diviso con le Fonti). */
function scrollingPane(): HTMLElement | null {
  const pane = document.querySelector<HTMLElement>('.timeline-pane');
  return pane && getComputedStyle(pane).overflowY === 'auto' ? pane : null;
}

/** Porta in vista una riga; su telefono scorre solo la colonna, non tutta la pagina. */
function revealRow(id: string, block: 'nearest' | 'center') {
  const row = document.querySelector<HTMLElement>(`[data-row="${CSS.escape(id)}"]`);
  if (!row) return;
  const pane = scrollingPane();
  if (!pane) { row.scrollIntoView({ block }); return; }
  const r = row.getBoundingClientRect();
  const p = pane.getBoundingClientRect();
  if (block === 'center') pane.scrollTop += r.top - p.top - (p.height - r.height) / 2;
  else if (r.top < p.top) pane.scrollTop += r.top - p.top;
  else if (r.bottom > p.bottom) pane.scrollTop += r.bottom - p.bottom;
}

const isYouTubeUrl = (url: string) => {
  try { return /(^|\.)(youtube\.com|youtu\.be)$/.test(new URL(url).hostname); } catch { return false; }
};

/** Icona davanti al titolo per riconoscere a colpo d'occhio video di YouTube e post dei forum. */
function KindIcon({ item }: { item: WatchItem }) {
  if (isYouTubeUrl(item.url)) {
    return (
      <span className="inline-flex mr-1.5 -mt-0.5 align-middle" title="Video YouTube">
        <Youtube size={14} style={{ color: '#ff0033' }} aria-hidden="true" />
        <span className="sr-only">Video YouTube: </span>
      </span>
    );
  }
  if (item.source.kind === 'FORUM') {
    return (
      <span className="inline-flex mr-1.5 -mt-0.5 align-middle" title="Forum">
        <MessagesSquare size={13} style={{ color: 'var(--accent)' }} aria-hidden="true" />
        <span className="sr-only">Forum: </span>
      </span>
    );
  }
  return null;
}

const isYouTubeSource = (s: Pick<WatchSource, 'url' | 'feedUrl'>) => isYouTubeUrl(s.url) || (!!s.feedUrl && isYouTubeUrl(s.feedUrl));

/** Simbolo nel menu a tendina delle fonti (le option non possono contenere icone). */
const sourceKindMark = (s: WatchSource) => (isYouTubeSource(s) ? '▶ ' : s.kind === 'FORUM' ? '💬 ' : '');

/** Icona accanto al nome della fonte: canale YouTube o forum. */
function SourceKindIcon({ source, size = 12 }: { source: WatchSource; size?: number }) {
  if (isYouTubeSource(source)) {
    return (
      <span className="inline-flex shrink-0" title="Canale YouTube">
        <Youtube size={size + 2} style={{ color: '#ff0033' }} aria-hidden="true" />
        <span className="sr-only">Canale YouTube</span>
      </span>
    );
  }
  if (source.kind === 'FORUM') {
    return (
      <span className="inline-flex shrink-0" title="Forum">
        <MessagesSquare size={size + 1} style={{ color: 'var(--accent)' }} aria-hidden="true" />
        <span className="sr-only">Forum</span>
      </span>
    );
  }
  return null;
}

/** Il riquadro degli aggiornamenti, se è lui a scorrere (telefono con le Fonti aperte); altrimenti la finestra. */
function listScroller(): HTMLElement | null {
  const pane = document.querySelector<HTMLElement>('.timeline-pane');
  return pane && getComputedStyle(pane).overflowY === 'auto' && pane.scrollHeight > pane.clientHeight ? pane : null;
}

/** Bordo superiore dell'area visibile della lista (sotto header, barra dei filtri e ricerca, sempre in vista). */
function listTop(pane: HTMLElement | null): number {
  const css = getComputedStyle(document.documentElement);
  const top = pane
    ? pane.getBoundingClientRect().top
    : (parseFloat(css.getPropertyValue('--header-h')) || 0) + (parseFloat(css.getPropertyValue('--bar-h')) || 0);
  const search = document.querySelector<HTMLElement>('.timeline-pane > .item-search');
  return Math.max(top, search ? search.getBoundingClientRect().bottom : 0);
}

/** Indirizzo della pagina con questi filtri; at = riga da ritrovare al ritorno. */
function updatesHref(f: { source: string | null; site: string | null; category: string | null; scope?: string | null; unread: boolean; q: string; tag?: ItemTag | null }, at?: string): string {
  const params = new URLSearchParams();
  if (f.source) params.set('source', f.source);
  else if (f.site) params.set('site', f.site);
  else if (f.category) params.set('category', f.category);
  // Fonte o sito scelti dentro una cartella: la colonna Fonti resta filtrata su quella
  if ((f.source || f.site) && f.scope) params.set('in', f.scope);
  if (f.unread) params.set('view', 'unread');
  if (f.tag) { params.set('tag', f.tag.id); params.set('tagName', f.tag.name); }
  else if (f.q) params.set('q', f.q);
  if (at) params.set('at', at);
  const qs = params.toString();
  return qs ? `/updates?${qs}` : '/updates';
}

const fmtDay = new Intl.DateTimeFormat('it-IT', { weekday: 'long', day: 'numeric', month: 'long' });
const fmtTime = new Intl.DateTimeFormat('it-IT', { hour: '2-digit', minute: '2-digit' });
const fmtRelative = new Intl.RelativeTimeFormat('it-IT', { numeric: 'auto' });

function dayLabel(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const yesterday = new Date(today.getTime() - 86_400_000);
  if (d.toDateString() === today.toDateString()) return 'Oggi';
  if (d.toDateString() === yesterday.toDateString()) return 'Ieri';
  const s = fmtDay.format(d);
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function relative(iso: string | null): string {
  if (!iso) return 'mai';
  const min = Math.round((new Date(iso).getTime() - Date.now()) / 60_000);
  if (Math.abs(min) < 1) return 'adesso';
  if (Math.abs(min) < 60) return fmtRelative.format(min, 'minute');
  if (Math.abs(min) < 1440) return fmtRelative.format(Math.round(min / 60), 'hour');
  return fmtRelative.format(Math.round(min / 1440), 'day');
}

/** Sito della fonte: host senza www, per raggruppare le fonti dello stesso dominio. */
function siteOf(url: string): string {
  try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ''); } catch { return url; }
}

/** Una fonte è "nuova" per una settimana dalla creazione. */
const NEW_SOURCE_MS = 7 * 24 * 60 * 60 * 1000;
function isNewSource(createdAt: string | undefined): boolean {
  if (!createdAt) return false;
  const t = new Date(createdAt).getTime();
  return Number.isFinite(t) && Date.now() - t < NEW_SOURCE_MS;
}

function modeLabel(mode: WatchSource['mode']): string {
  return mode === 'FEED' ? 'Feed RSS/Atom' : mode === 'THREAD' ? 'Discussione' : 'Area della pagina';
}

function SiteIcon({ site }: { site: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <span className="favicon favicon-fallback" aria-hidden="true" />;
  return (
    <img
      src={`https://www.google.com/s2/favicons?domain=${site}&sz=32`}
      alt=""
      width={16}
      height={16}
      loading="lazy"
      className="favicon"
      onError={() => setFailed(true)}
    />
  );
}

/** Testo confrontabile per la ricerca: minuscolo e senza accenti. */
function fold(s: string): string {
  return s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

const SHORTCUTS: { keys: string[]; label: string }[] = [
  { keys: ['j', 'k'], label: 'Aggiornamento successivo / precedente' },
  { keys: ['Invio'], label: 'Anteprima' },
  { keys: ['o'], label: 'Apri il link sul sito (e segna come letto)' },
  { keys: ['p'], label: 'Anteprima senza lasciare Linko' },
  { keys: ['v'], label: 'Apri nel viewer remoto' },
  { keys: ['t'], label: 'Traduci l\'anteprima / torna all\'originale' },
  { keys: ['r'], label: 'Riassunto a punti dell\'anteprima (AI)' },
  { keys: ['m'], label: 'Segna come letto / non letto' },
  { keys: ['s'], label: 'Salva tra i segnalibri' },
  { keys: ['h'], label: 'Nascondi' },
  { keys: ['x'], label: 'Apri o chiudi un gruppo accorpato' },
  { keys: ['u'], label: 'Passa tra Tutti e Non letti' },
  { keys: ['/'], label: 'Cerca tra le fonti' },
  { keys: ['f'], label: 'Cerca in tutti gli aggiornamenti' },
  { keys: ['Alt+↑', 'Alt+↓'], label: 'Sposta la fonte selezionata (ordine personalizzato)' },
  { keys: ['Esc'], label: 'Esci dalla ricerca o dalla selezione' },
  { keys: ['?'], label: 'Mostra questi tasti' },
];

const SORTS: { value: SourceSort; label: string }[] = [
  { value: 'custom', label: 'Personalizzato (trascina)' },
  { value: 'unread', label: 'Più non letti' },
  { value: 'name', label: 'Nome' },
  { value: 'recent', label: 'Aggiunte di recente' },
];

const NO_CATEGORY = '-';

function byPosition(a: WatchSource, b: WatchSource): number {
  return a.position - b.position || a.createdAt.localeCompare(b.createdAt);
}

/** Tipo spento ovunque o nella categoria della fonte. */
function isTypeOff(off: Set<string>, type: SourceType, category: string | null): boolean {
  return off.has(type) || (category !== null && off.has(`${type}|${category}`));
}

// Interruttori per tipo di fonte nella barra dei filtri
const KIND_TOGGLES: { kind: SourceType; label: string; Icon: typeof Globe }[] = [
  { kind: 'SITE', label: 'Siti', Icon: Globe },
  { kind: 'FORUM', label: 'Forum', Icon: MessagesSquare },
  { kind: 'YOUTUBE', label: 'YouTube', Icon: Youtube },
];

interface SiteGroup { site: string; sources: WatchSource[]; unread: number }
interface Section { category: string | null; groups: SiteGroup[]; unread: number; count: number }

function every(minutes: number): string {
  return minutes >= 60 ? `${Math.round(minutes / 60)} h` : `${minutes} min`;
}

/**
 * Maniglia di ridimensionamento: trascina (mouse o dito), frecce da tastiera,
 * doppio clic per tornare al valore predefinito.
 */
const SPLIT_MIN = 80;

function ResizeHandle({ vertical, value, min, max, label, onChange, onReset, className }: {
  vertical: boolean;
  value: number;
  min: number;
  max: number;
  label: string;
  onChange: (v: number) => void;
  onReset: () => void;
  className?: string;
}) {
  const start = useRef<{ pos: number; v: number } | null>(null);
  const pos = (e: React.PointerEvent) => (vertical ? e.clientX : e.clientY);
  return (
    <div
      role="separator"
      aria-orientation={vertical ? 'vertical' : 'horizontal'}
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      tabIndex={0}
      title={`${label}: trascina per cambiarla · doppio clic per ripristinare`}
      className={`resize-handle ${vertical ? 'resize-handle-x' : 'resize-handle-y'} ${className ?? ''}`}
      onPointerDown={(e) => {
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        start.current = { pos: pos(e), v: value };
      }}
      onPointerMove={(e) => {
        if (start.current) onChange(start.current.v + pos(e) - start.current.pos);
      }}
      onPointerUp={() => { start.current = null; }}
      onPointerCancel={() => { start.current = null; }}
      onDoubleClick={onReset}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 80 : 20;
        const less = vertical ? 'ArrowLeft' : 'ArrowUp';
        const more = vertical ? 'ArrowRight' : 'ArrowDown';
        if (e.key === less) { e.preventDefault(); onChange(value - step); }
        if (e.key === more) { e.preventDefault(); onChange(value + step); }
        if (e.key === 'Home') { e.preventDefault(); onReset(); }
      }}
    >
      <span className="resize-grip" aria-hidden="true" />
    </div>
  );
}

export default function UpdatesPage() {
  const ui = useUI();
  const viewerAvailable = useViewerAvailable();
  const [sources, setSources] = useState<WatchSource[] | null>(null);
  const [credentials, setCredentials] = useState<SiteCredential[]>([]);
  // Siti che sembrano aver cambiato dominio, e quello in corso di aggiornamento
  const [domainMoves, setDomainMoves] = useState<DomainMove[]>([]);
  const [movingId, setMovingId] = useState<string | null>(null);
  const [items, setItems] = useState<WatchItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  // Pagina scelta in ogni giorno con molte righe (giorno → indice da 0)
  const [dayPages, setDayPages] = useState<Record<string, number>>({});
  // Telefono: niente pagine per giorno, una sola lista che si carica da sola scorrendo
  const [continuous, setContinuous] = useState(false);
  const loadMoreRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 767.98px)');
    const sync = () => setContinuous(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);
  const [activeSource, setActiveSource] = useState<string | null>(null);
  // In alternativa a una fonte: tutte le fonti dello stesso sito
  const [activeSite, setActiveSite] = useState<string | null>(null);
  // In alternativa: tutte le fonti di una categoria ("-" = senza categoria)
  const [activeCategory, setActiveCategory] = useState<string | null>(null);
  // Categoria (cartella) scelta come filtro: la colonna Fonti mostra solo le sue fonti,
  // anche quando poi si sceglie una di quelle fonti o uno dei suoi siti
  const [scopeCategory, setScopeCategory] = useState<string | null>(null);
  const [onlyUnread, setOnlyUnread] = useState(false);
  // Filtro stella: solo le fonti "da non perdere" (colonna Fonti e aggiornamenti), ricordato nel browser
  const [onlyStarred, setOnlyStarred] = useState(false);
  useEffect(() => { try { setOnlyStarred(localStorage.getItem('linko_sources_starred') === '1'); } catch { /* storage non disponibile */ } }, []);
  const toggleOnlyStarred = () => setOnlyStarred((v) => {
    try { localStorage.setItem('linko_sources_starred', v ? '0' : '1'); } catch { /* ignora */ }
    return !v;
  });
  const [ready, setReady] = useState(false);
  const [loading, setLoading] = useState(true);
  const [showWizard, setShowWizard] = useState(false);
  const [wizardUrl, setWizardUrl] = useState('');
  const [wizardBookmarkId, setWizardBookmarkId] = useState<string | undefined>();
  const [wizardTitle, setWizardTitle] = useState('');
  const [editingSource, setEditingSource] = useState<WatchSource | null>(null);
  const [layout, updateLayout] = useUpdatesLayout();
  const [layoutMenuOpen, setLayoutMenuOpen] = useState(false);
  const layoutMenuRef = useRef<HTMLDivElement>(null);
  const sourceListRef = useRef<HTMLUListElement>(null);
  const sideSentinelRef = useRef<HTMLLIElement>(null);
  const sourceSearchRef = useRef<HTMLInputElement>(null);
  const [sourceQuery, setSourceQuery] = useState('');
  const [sideShown, setSideShown] = useState(SIDE_PAGE);
  // Ricerca negli aggiornamenti (della selezione attiva): itemQuery è il testo digitato, searchQ quello inviato (con ritardo)
  const itemSearchRef = useRef<HTMLInputElement>(null);
  const [itemQuery, setItemQuery] = useState('');
  const [searchQ, setSearchQ] = useState('');
  // Chip di ricerca aperta (tag): al posto della frase cerca la parola del tag + gli articoli taggati
  const [activeTag, setActiveTag] = useState<ItemTag | null>(null);
  // Panoramica dei siti con aggiornamenti (vista di salto rapido in cima alla timeline)
  const [overviewOpen, setOverviewOpen] = useState(true);
  // Nessun risultato con tutte le parole: si mostrano quelli con la maggior parte
  const [searchPartial, setSearchPartial] = useState(false);
  const [searchConcepts, setSearchConcepts] = useState<string[][]>([]);
  // Riga selezionata con la tastiera (id elemento, o giorno|chiave per un gruppo)
  const [cursorId, setCursorId] = useState<string | null>(null);
  // Posizione da ritrovare al ritorno (riga ?at=… del viewer o posizione salvata): si cerca dopo il caricamento
  const restoreRef = useRef<Restore | null>(null);
  // Correzione della posizione in corso: lo scorrimento non va salvato
  const restoringRef = useRef(false);
  // Scelta una fonte (o sito, categoria): la selezione va sul primo elemento appena la lista arriva
  const focusFirstRef = useRef(false);
  const [focusFirst, setFocusFirst] = useState(false);
  const [showShortcuts, setShowShortcuts] = useState(false);
  // Cambio di cartella subito dopo il salvataggio (dal pulsante "Cambia" dell'avviso)
  const [moveSaved, setMoveSaved] = useState<{ bookmarkId: string; folderId: string; folders: BookmarkFolder[] } | null>(null);
  const [showNotifications, setShowNotifications] = useState(false);
  const [sortMenuOpen, setSortMenuOpen] = useState(false);
  const sortMenuRef = useRef<HTMLDivElement>(null);
  // Categorie appena create, ancora senza fonti (esistono finché non ci si sposta qualcosa)
  const [pendingCategories, setPendingCategories] = useState<string[]>([]);
  // Trascinamento delle fonti: id trascinati e destinazione evidenziata
  const dragIds = useRef<string[] | null>(null);
  const splitRef = useRef<HTMLDivElement>(null);
  // Barra dei filtri sempre in vista: la sua altezza (cambia andando a capo) serve a ciò che sta sotto
  const barRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const bar = barRef.current;
    if (!bar) return;
    const root = document.documentElement;
    const ro = new ResizeObserver(() => root.style.setProperty('--bar-h', `${bar.offsetHeight}px`));
    ro.observe(bar);
    return () => { ro.disconnect(); root.style.removeProperty('--bar-h'); };
  }, []);
  const sourcesPaneRef = useRef<HTMLDivElement>(null);
  // Schermo diviso su telefono: agli aggiornamenti restano almeno 140 px
  const splitMax = () => Math.max(SPLIT_MIN, (splitRef.current?.clientHeight ?? 600) - 140);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  // Anteprima: id dell'elemento aperto (l'oggetto si rilegge dagli elementi caricati)
  const [previewId, setPreviewId] = useState<string | null>(null);
  // Categorie i cui aggiornamenti non compaiono in "Tutte le fonti"
  const [hiddenCats, setHiddenCats] = useState<Set<string>>(new Set());
  // Tipi di fonte spenti (siti, forum, YouTube), ovunque ("FORUM") o in una categoria ("FORUM|Militare"):
  // spariscono dalla lista e dagli aggiornamenti
  const [offKinds, setOffKinds] = useState<Set<string>>(new Set());
  const previewStash = useRef<WatchItem | null>(null);
  // Gruppi aperti, per giorno + chiave del gruppo
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  // Chiusura del menu Layout con click esterno o Esc
  useEffect(() => {
    if (!layoutMenuOpen) return;
    const onDown = (e: MouseEvent) => { if (!layoutMenuRef.current?.contains(e.target as Node)) setLayoutMenuOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setLayoutMenuOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [layoutMenuOpen]);

  // Stato iniziale dall'URL: ?source=…&view=unread, oppure apertura del wizard (?add_url=…&bookmark=…)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    setActiveSource(params.get('source'));
    setActiveSite(params.get('source') ? null : params.get('site'));
    setActiveCategory(params.get('source') || params.get('site') ? null : params.get('category'));
    const scope = params.get('source') || params.get('site') ? params.get('in') : params.get('category');
    setScopeCategory(scope);
    setOnlyUnread(params.get('view') === 'unread');
    setItemQuery(params.get('q') ?? '');
    setSearchQ(params.get('q')?.trim() ?? '');
    const tagId = params.get('tag');
    const initTag = tagId ? { id: tagId, name: params.get('tagName') ?? '' } : null;
    setActiveTag(initTag);
    const at = params.get('at');
    const source = params.get('source');
    const site = source ? null : params.get('site');
    const href = updatesHref({
      source, site, category: source || site ? null : params.get('category'), scope,
      unread: params.get('view') === 'unread', q: params.get('q')?.trim() ?? '', tag: initTag,
    });
    const saved = readPos();
    const pos = saved && saved.href === href ? saved : null;
    if (at || pos) {
      restoreRef.current = {
        ids: [...(at ? [at] : []), ...(pos?.ids ?? [])],
        at,
        offset: pos?.offset ?? 0,
        pages: pos?.pages ?? 1,
        cursorId: at ?? pos?.cursorId ?? null,
      };
    }
    const addUrl = params.get('add_url');
    if (addUrl) {
      setWizardUrl(addUrl);
      setWizardBookmarkId(params.get('bookmark') ?? undefined);
      setWizardTitle(params.get('add_title') ?? '');
      setShowWizard(true);
    }
    setReady(true);
  }, []);

  /** Indirizzo di questa pagina con i filtri attuali; at = riga da ritrovare al ritorno. */
  // Rivista sulla stessa sezione della lista: la categoria aperta, o quella della fonte o del sito
  // aperti (se tutte le sue fonti stanno nella stessa); con la ricerca in corso
  const magazineCategory = useMemo(() => {
    if (activeCategory) return activeCategory;
    if (scopeCategory) return scopeCategory;
    const list = sources ?? [];
    const open = activeSource ? list.filter((x) => x.id === activeSource) : activeSite ? list.filter((x) => siteOf(x.url) === activeSite) : [];
    const cats = new Set(open.map((x) => x.category ?? NO_CATEGORY));
    return cats.size === 1 ? [...cats][0] : null;
  }, [activeCategory, scopeCategory, activeSource, activeSite, sources]);
  const magazineHref = useMemo(() => {
    const params = new URLSearchParams();
    if (magazineCategory) params.set('cat', magazineCategory);
    if (activeTag) { params.set('tag', activeTag.id); params.set('tagName', activeTag.name); }
    else if (searchQ) params.set('q', searchQ);
    const qs = params.toString();
    return qs ? `/updates/magazine?${qs}` : '/updates/magazine';
  }, [magazineCategory, searchQ, activeTag]);

  const pageHref = useCallback((at?: string) => updatesHref(
    { source: activeSource, site: activeSite, category: activeCategory, scope: scopeCategory, unread: onlyUnread, q: searchQ, tag: activeTag }, at,
  ), [activeSource, activeSite, activeCategory, scopeCategory, onlyUnread, searchQ, activeTag]);

  useEffect(() => {
    if (ready) window.history.replaceState({}, '', pageHref());
  }, [ready, pageHref]);

  const loadSources = useCallback(async () => {
    // In parallelo all'elenco delle fonti, che è lento
    watchApi.hiddenKinds().then((r) => setOffKinds(new Set(r.kinds))).catch(() => {});
    try {
      const list = await watchApi.sources();
      setSources(list);
      setHiddenCats(new Set(list.flatMap((s) => (s.hiddenFromAll && s.category ? [s.category] : []))));
    } catch { /* il contatore resta quello precedente */ }
    try { setCredentials(await watchApi.credentials()); } catch { /* avviso accessi non disponibile */ }
    try { setDomainMoves(await watchApi.domainMoves()); } catch { /* avviso cambi di dominio non disponibile */ }
  }, []);

  // Filtri della lista: gli stessi per il caricamento e per l'aggiornamento automatico
  const itemsQuery = useCallback((p: number) => ({
    page: p,
    limit: PAGE_SIZE,
    // La ricerca vale nella fonte, nel sito o nella categoria selezionata (senza selezione: in tutte)
    q: activeTag ? undefined : searchQ || undefined,
    tagId: activeTag?.id,
    ...(activeSource ? { sourceId: activeSource } : activeSite ? { domain: activeSite } : activeCategory ? { category: activeCategory } : {}),
    unread: onlyUnread ? true : undefined,
    mustRead: onlyStarred ? true : undefined,
  }), [activeSource, activeSite, activeCategory, onlyUnread, searchQ, activeTag, onlyStarred]);

  // Ultimo caricamento partito: le risposte di quelli precedenti (filtri di prima) si scartano
  const loadSeq = useRef(0);
  const loadItems = useCallback(async (p = 1) => {
    const seq = ++loadSeq.current;
    setLoading(true);
    try {
      const res = await watchApi.items(await withEnglish(itemsQuery(p)));
      if (seq !== loadSeq.current) return;
      setItems((prev) => {
        if (p === 1) return res.data;
        // Con elementi arrivati nel frattempo (aggiornamento automatico) le pagine del server
        // scorrono: quelli già in lista non si ripetono
        const have = new Set(prev.map((i) => i.id));
        return [...prev, ...res.data.filter((i) => !have.has(i.id))];
      });
      if (p === 1) setDayPages({});
      if (p === 1 && focusFirstRef.current) { focusFirstRef.current = false; setFocusFirst(true); }
      setTotal(res.meta.total);
      setSearchPartial(!!res.meta.search && !res.meta.search.complete);
      setSearchConcepts(res.meta.search?.concepts ?? []);
      setPage(p);
    } catch {
      if (seq === loadSeq.current) ui.toast('Impossibile caricare gli aggiornamenti. Riprova tra poco.', { kind: 'error' });
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, [itemsQuery, ui]);

  // La ricerca parte quando si smette di scrivere
  useEffect(() => {
    const q = itemQuery.trim();
    if (q === searchQ) return;
    const t = setTimeout(() => { setSearchQ(q); setCursorId(null); if (q) setActiveTag(null); }, 500);
    return () => clearTimeout(t);
  }, [itemQuery, searchQ]);

  useEffect(() => { loadSources(); }, [loadSources]);

  /** Apre (o chiude) la ricerca di una chip: sostituisce la frase cercata. */
  const openChip = useCallback((tag: ItemTag | null) => {
    setActiveTag(tag);
    setItemQuery('');
    setSearchQ('');
    setCursorId(null);
    window.scrollTo({ top: 0 });
  }, []);

  // Tag appena messo da una selezione: compare sull'articolo; "Cerca" nel toast apre la chip
  useEffect(() => {
    const tagged = (e: Event) => {
      const { itemId, tag } = (e as CustomEvent<ItemTaggedDetail>).detail;
      setItems((prev) => prev.map((i) => (i.id === itemId && !(i.tags ?? []).some((t) => t.id === tag.id) ? { ...i, tags: [...(i.tags ?? []), tag] } : i)));
    };
    const open = (e: Event) => openChip((e as CustomEvent<ItemTag>).detail);
    const untagged = (e: Event) => {
      const { itemId, tagId } = (e as CustomEvent<ItemUntaggedDetail>).detail;
      setItems((prev) => prev.map((i) => (i.id === itemId ? { ...i, tags: (i.tags ?? []).filter((t) => t.id !== tagId) } : i)));
    };
    window.addEventListener(ITEM_TAGGED_EVENT, tagged);
    window.addEventListener(ITEM_UNTAGGED_EVENT, untagged);
    window.addEventListener(OPEN_CHIP_EVENT, open);
    return () => {
      window.removeEventListener(ITEM_TAGGED_EVENT, tagged);
      window.removeEventListener(ITEM_UNTAGGED_EVENT, untagged);
      window.removeEventListener(OPEN_CHIP_EVENT, open);
    };
  }, [openChip]);

  useEffect(() => { if (ready) loadItems(1); }, [ready, loadItems]);

  // Aggiornamento automatico: ogni minuto con la scheda visibile, e subito quando si torna sulla scheda.
  // Gli elementi nuovi entrano in cima senza ricaricare la lista (posizione, selezione e pagine restano)
  const refreshRef = useRef(async () => {});
  refreshRef.current = async () => {
    loadSources();
    if (!ready || loading || restoreRef.current) return;
    const query = itemsQuery(1);
    try {
      const res = await watchApi.items(await withEnglish(query));
      // Nel frattempo i filtri sono cambiati: la risposta non vale più
      if (JSON.stringify(query) !== JSON.stringify(itemsQueryRef.current(1))) return;
      setItems((prev) => {
        const have = new Set(prev.map((i) => i.id));
        const fresh = res.data.filter((i) => !have.has(i.id));
        if (fresh.length === 0) return prev;
        // Di solito i nuovi sono i più recenti; l'ordinamento copre quelli arrivati con una data più vecchia
        return [...fresh, ...prev].sort((a, b) => b.listedAt.localeCompare(a.listedAt));
      });
      setTotal(res.meta.total);
    } catch { /* si riprova al giro successivo */ }
  };
  const itemsQueryRef = useRef(itemsQuery);
  itemsQueryRef.current = itemsQuery;
  useEffect(() => {
    const tick = () => { if (document.visibilityState === 'visible') refreshRef.current(); };
    const t = setInterval(tick, 60_000);
    document.addEventListener('visibilitychange', tick);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', tick); };
  }, []);

  const sourceList = useMemo(() => (sources ?? []).filter((s) => !s.sourceType || !isTypeOff(offKinds, s.sourceType, s.category ?? null)), [sources, offKinds]);
  const expiredCreds = credentials.filter((c) => c.status === 'EXPIRED');

  // Il controllo delle fonti può aver appena segnato un accesso come scaduto: allinea l'header
  useEffect(() => {
    window.dispatchEvent(new Event(CREDENTIALS_CHANGED_EVENT));
  }, [expiredCreds.length]);
  // Le categorie escluse da "Tutti" non contano nel totale né nell'intestazione (restano nel loro contatore)
  const inAll = (x: WatchSource) => !x.category || !hiddenCats.has(x.category);
  const totalUnread = sourceList.reduce((s, x) => s + (inAll(x) ? x.unreadCount : 0), 0);
  // Il contatore nell'intestazione non conta le fonti in riepilogo: arrivano una volta al giorno
  const headerUnread = sourceList.reduce((s, x) => s + (x.delivery === 'DIGEST' || !inAll(x) ? 0 : x.unreadCount), 0);

  // Allinea il contatore nell'header (solo dopo il primo caricamento)
  useEffect(() => {
    if (sources) window.dispatchEvent(new CustomEvent(WATCH_UNREAD_EVENT, { detail: headerUnread }));
  }, [sources, headerUnread]);

  const grouped = useMemo(() => {
    const days: { day: string; items: WatchItem[]; groups: ItemGroup[] }[] = [];
    for (const it of items) {
      const day = dayLabel(it.listedAt);
      const last = days[days.length - 1];
      if (last && last.day === day) last.items.push(it);
      else days.push({ day, items: [it], groups: [] });
    }
    for (const d of days) {
      d.groups = layout.groupSimilar
        ? groupItems(d.items)
        : d.items.map((it) => ({ key: it.id, items: [it], thread: false, title: it.title }));
    }
    return days;
  }, [items, layout.groupSimilar]);

  // Pagina di ogni riga (elemento o gruppo) nel suo giorno: serve a mostrare la pagina giusta
  // quando la selezione o il ripristino della posizione finiscono su una riga non visibile
  const rowPages = useMemo(() => {
    const map = new Map<string, { day: string; page: number }>();
    for (const d of grouped) {
      d.groups.forEach((g, i) => {
        const at = { day: d.day, page: Math.floor(i / DAY_PAGE_SIZE) };
        map.set(`${d.day}|${g.key}`, at);
        for (const it of g.items) map.set(it.id, at);
      });
    }
    return map;
  }, [grouped]);

  const dayPageOf = (day: string, count: number) =>
    Math.min(dayPages[day] ?? 0, Math.max(0, Math.ceil(count / DAY_PAGE_SIZE) - 1));

  // A pagine, un giorno viene dopo l'ultima pagina di quello prima: sotto la prima pagina di
  // "Oggi" non deve comparire "Ieri" quando restano notizie di oggi da vedere
  const shownDays = useMemo(() => {
    if (continuous) return grouped;
    const stop = grouped.findIndex((d) => {
      const last = Math.ceil(d.groups.length / DAY_PAGE_SIZE) - 1;
      return Math.min(dayPages[d.day] ?? 0, last) < last;
    });
    return stop < 0 ? grouped : grouped.slice(0, stop + 1);
  }, [continuous, grouped, dayPages]);

  // Titoli non in italiano: traduzione tra parentesi sotto l'originale, salvata sul server
  // la prima volta (titleIt) e richiesta al traduttore solo per i titoli che ne sono privi
  const savedTitles = useMemo(() => {
    const saved = new Map<string, string>();
    for (const it of items) if (it.titleIt) saved.set(it.title, it.titleIt);
    return saved;
  }, [items]);
  const [, setTitlesTranslated] = useState(0);
  useEffect(() => {
    const titles = new Set<string>();
    for (const d of grouped) {
      for (const g of d.groups) {
        if (g.digest) continue;
        titles.add(g.title);
        for (const it of g.items) titles.add(it.title);
      }
    }
    const missing = [...titles].filter((t) => t.trim() && !savedTitles.has(t) && !titleTranslations.has(t));
    if (missing.length === 0) return;
    // Segnati subito: nessuna seconda richiesta per gli stessi titoli mentre la prima è in corso
    for (const t of missing) titleTranslations.set(t, null);
    translateTexts(missing)
      .then(({ texts, langs }) => {
        missing.forEach((t, i) => {
          const tr = texts[i]?.trim();
          const lang = langs[i];
          // lang può mancare (riga senza codice lingua): in quel caso vale il confronto col testo
          if (tr && !lang?.startsWith('it') && tr.toLowerCase() !== t.trim().toLowerCase()) titleTranslations.set(t, tr);
        });
        // Salvate sul server: così i titoli si trovano anche cercando in italiano
        const pairs = missing.flatMap((t) => { const it = titleTranslations.get(t); return it ? [{ title: t, it }] : []; });
        for (let i = 0; i < pairs.length; i += 200) watchApi.saveTitleTranslations(pairs.slice(i, i + 200)).catch(() => {});
        setTitlesTranslated((n) => n + 1);
      })
      // Traduttore non raggiungibile: si riprova al prossimo aggiornamento della lista
      .catch(() => { for (const t of missing) titleTranslations.delete(t); });
  }, [grouped, savedTitles]);

  const titleTr = (title: string) => {
    const tr = savedTitles.get(title) ?? titleTranslations.get(title);
    return tr ? <span className="title-tr" lang="it">({tr})</span> : null;
  };

  /** Mostra la pagina del giorno che contiene la riga; true se è cambiata. */
  function showRowPage(id: string): boolean {
    const at = rowPages.get(id);
    if (!at) return false;
    const next = { ...dayPages, [at.day]: at.page };
    // Un giorno si vede solo dall'ultima pagina di quelli prima
    for (const d of grouped) {
      if (d.day === at.day) break;
      next[d.day] = Math.max(0, Math.ceil(d.groups.length / DAY_PAGE_SIZE) - 1);
    }
    if (Object.keys(next).every((day) => (dayPages[day] ?? 0) === next[day])) return false;
    setDayPages(next);
    return true;
  }

  function goDayPage(day: string, to: number) {
    // La selezione da tastiera resterebbe sulla pagina lasciata
    if (cursorId && rowPages.get(cursorId)?.day === day) setCursorId(null);
    setDayPages((prev) => ({ ...prev, [day]: Math.max(0, to) }));
    // La nuova pagina parte dall'inizio, sia nel riquadro del giorno sia nella pagina
    requestAnimationFrame(() => {
      const sec = document.querySelector<HTMLElement>(`[data-day="${CSS.escape(day)}"]`);
      if (!sec) return;
      const list = sec.querySelector<HTMLElement>('.timeline-list');
      if (list) list.scrollTop = 0;
      if (sec.getBoundingClientRect().top < listTop(listScroller())) sec.scrollIntoView({ block: 'start' });
    });
  }

  // Ultimo giorno a pagine: se la pagina dopo quella mostrata non è completa si scaricano
  // subito gli elementi successivi, così arrivandoci è già piena
  useEffect(() => {
    if (continuous || loading || !ready || restoreRef.current || items.length >= total || grouped.length === 0) return;
    const { day, groups: dayGroups } = grouped[grouped.length - 1];
    if (dayGroups.length < DAY_PAGE_SIZE) return;
    if ((dayPageOf(day, dayGroups.length) + 2) * DAY_PAGE_SIZE > dayGroups.length) loadItems(page + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [continuous, grouped, dayPages, loading, ready, items.length, total, page, loadItems]);

  // Lista continua: avvicinandosi al fondo si scarica il blocco successivo
  useEffect(() => {
    const el = loadMoreRef.current;
    if (!continuous || !el || loading || !ready || restoreRef.current) return;
    const io = new IntersectionObserver(
      ([entry]) => { if (entry.isIntersecting) loadItems(page + 1); },
      { root: listScroller(), rootMargin: '400px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [continuous, loading, ready, items.length, total, page, loadItems]);

  function toggleGroup(id: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  /* ── Azioni elemento ─────────────────────────────────────────────────────── */
  const adjustUnread = (sourceId: string, delta: number) =>
    setSources((prev) => prev && prev.map((s) => (s.id === sourceId ? { ...s, unreadCount: Math.max(0, s.unreadCount + delta) } : s)));

  async function setRead(item: WatchItem, isRead: boolean) {
    if (item.isRead === isRead) return;
    setItems((prev) => prev.map((i) => (i.id === item.id ? { ...i, isRead } : i)));
    adjustUnread(item.sourceId, isRead ? -1 : 1);
    try { await watchApi.updateItem(item.id, { isRead }); } catch { loadItems(1); loadSources(); }
  }

  /** Apre l'elemento nel viewer remoto (stessa scheda), dopo averlo segnato come letto. */
  function openInViewer(e: React.MouseEvent<HTMLAnchorElement>, item: WatchItem) {
    if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) { setRead(item, true); return; }
    e.preventDefault();
    const href = e.currentTarget.href;
    // Tornando dal viewer si riapre l'anteprima di questo articolo
    rememberViewerPreview(item, pageHref(item.id));
    setRead(item, true).finally(() => { window.location.href = href; });
  }

  async function setReadMany(list: WatchItem[], isRead: boolean) {
    const changed = list.filter((i) => i.isRead !== isRead);
    if (changed.length === 0) return;
    const ids = new Set(changed.map((i) => i.id));
    setItems((prev) => prev.map((i) => (ids.has(i.id) ? { ...i, isRead } : i)));
    for (const i of changed) adjustUnread(i.sourceId, isRead ? -1 : 1);
    try {
      await Promise.all(changed.map((i) => watchApi.updateItem(i.id, { isRead })));
    } catch {
      loadItems(1);
      loadSources();
    }
  }

  async function hideMany(list: WatchItem[]) {
    const ids = new Set(list.map((i) => i.id));
    setItems((prev) => prev.filter((i) => !ids.has(i.id)));
    for (const i of list) if (!i.isRead) adjustUnread(i.sourceId, -1);
    try {
      await Promise.all(list.map((i) => watchApi.updateItem(i.id, { isHidden: true })));
      ui.toast(`${list.length} elementi nascosti`, {
        action: {
          label: 'Annulla',
          onClick: async () => {
            await Promise.all(list.map((i) => watchApi.updateItem(i.id, { isHidden: false }))).catch(() => {});
            loadItems(1);
            loadSources();
          },
        },
      });
    } catch {
      loadItems(1);
      loadSources();
    }
  }

  async function hide(item: WatchItem) {
    setItems((prev) => prev.filter((i) => i.id !== item.id));
    if (!item.isRead) adjustUnread(item.sourceId, -1);
    try {
      await watchApi.updateItem(item.id, { isHidden: true });
      ui.toast('Elemento nascosto', {
        action: {
          label: 'Annulla',
          onClick: async () => {
            await watchApi.updateItem(item.id, { isHidden: false }).catch(() => {});
            loadItems(1);
            loadSources();
          },
        },
      });
    } catch {
      loadItems(1);
      loadSources();
    }
  }

  async function save(item: WatchItem) {
    try {
      const { savedFolder, savedParent, ...updated } = await watchApi.saveItem(item.id);
      setItems((prev) => prev.map((i) => (i.id === item.id ? { ...i, ...updated, source: i.source } : i)));
      if (!item.isRead) adjustUnread(item.sourceId, -1);
      const where = savedFolder ? `Salvato in “${savedFolder.name}”` : 'Salvato tra i segnalibri';
      ui.toast(savedParent ? `${where}, sotto “${savedParent.title}”` : where, {
        action: { label: 'Cambia', onClick: () => void pickSavedFolder(updated.savedBookmarkId!, savedFolder?.id ?? '') },
      });
    } catch (err) {
      ui.toast(`Salvataggio non riuscito: ${(err as Error).message}`, { kind: 'error' });
    }
  }

  async function pickSavedFolder(bookmarkId: string, folderId: string) {
    try {
      setMoveSaved({ bookmarkId, folderId, folders: await foldersApi.list() });
    } catch {
      ui.toast('Cartelle non disponibili. Riprova.', { kind: 'error' });
    }
  }

  async function moveSavedBookmark() {
    if (!moveSaved) return;
    try {
      await bookmarksApi.update(moveSaved.bookmarkId, { folderId: moveSaved.folderId || null });
      const name = moveSaved.folders.find((f) => f.id === moveSaved.folderId)?.name;
      setMoveSaved(null);
      ui.toast(name ? `Spostato in “${name}”` : 'Spostato in Senza categoria');
    } catch {
      ui.toast('Spostamento non riuscito. Riprova.', { kind: 'error' });
    }
  }

  async function readAll() {
    try {
      await watchApi.readAll(
        activeSource ? { sourceId: activeSource } : activeSite ? { domain: activeSite } : activeCategory ? { category: activeCategory } : {},
      );
      loadItems(1);
      loadSources();
    } catch {
      ui.toast('Operazione non riuscita. Riprova.', { kind: 'error' });
    }
  }

  /** Segna come letti tutti gli aggiornamenti di una fonte, dalla colonna Fonti (con Annulla). */
  async function readSource(src: WatchSource) {
    try {
      // Gli id non letti servono per poter annullare
      const ids: string[] = [];
      for (let p = 1; p <= 20; p++) {
        const res = await watchApi.items({ sourceId: src.id, unread: true, limit: 200, page: p });
        ids.push(...res.data.map((i) => i.id));
        if (p >= res.meta.totalPages) break;
      }
      await watchApi.readAll({ sourceId: src.id });
      setSources((prev) => prev && prev.map((x) => (x.id === src.id ? { ...x, unreadCount: 0 } : x)));
      setItems((prev) => prev.map((i) => (i.sourceId === src.id ? { ...i, isRead: true } : i)));
      if (onlyUnread) loadItems(1);
      ui.toast(`${src.name}: ${ids.length === 1 ? '1 aggiornamento segnato come letto' : `${ids.length} aggiornamenti segnati come letti`}`, {
        action: {
          label: 'Annulla',
          onClick: async () => {
            for (let i = 0; i < ids.length; i += 20) {
              await Promise.all(ids.slice(i, i + 20).map((id) => watchApi.updateItem(id, { isRead: false }))).catch(() => {});
            }
            loadItems(1);
            loadSources();
          },
        },
      });
    } catch {
      ui.toast('Operazione non riuscita. Riprova.', { kind: 'error' });
      loadSources();
    }
  }

  /* ── Azioni fonte ────────────────────────────────────────────────────────── */
  const current = sourceList.find((s) => s.id === activeSource) ?? null;
  const currentSite = current ? siteOf(current.url) : '';
  const currentCredential = credentials.find((c) => currentSite === c.domain || currentSite.endsWith(`.${c.domain}`));
  /** Dove cerca la barra di ricerca: la selezione attiva, altrimenti ovunque. */
  const searchScope = current ? `in «${current.name}»`
    : activeSite ? `in ${activeSite}`
    : activeCategory ? (activeCategory === '-' ? 'nelle fonti senza categoria' : `in «${activeCategory}»`)
    : 'in tutti gli aggiornamenti';

  // Fonti raggruppate per sito, nell'ordine in cui compaiono
  const groups = useMemo(() => {
    const bySite = new Map<string, WatchSource[]>();
    for (const s of sourceList) {
      const site = siteOf(s.url);
      const list = bySite.get(site);
      if (list) list.push(s);
      else bySite.set(site, [s]);
    }
    return [...bySite].map(([site, list]) => ({ site, sources: list, unread: list.reduce((n, x) => n + x.unreadCount, 0) }));
  }, [sourceList]);
  const currentGroup = !current && activeSite ? groups.find((g) => g.site === activeSite) ?? null : null;

  // Colonna Fonti: categorie → siti → fonti, nell'ordine scelto
  const sortMode = layout.sourceSort;
  const sections = useMemo<Section[]>(() => {
    const list = [...sourceList];
    if (sortMode === 'unread') list.sort((a, b) => b.unreadCount - a.unreadCount || byPosition(a, b));
    else if (sortMode === 'name') list.sort((a, b) => a.name.localeCompare(b.name, 'it', { sensitivity: 'base' }));
    else if (sortMode === 'recent') list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    else list.sort(byPosition);

    const byCategory = new Map<string | null, Map<string, WatchSource[]>>();
    for (const c of pendingCategories) byCategory.set(c, new Map());
    for (const s of list) {
      const cat = s.category ?? null;
      const sites = byCategory.get(cat) ?? new Map<string, WatchSource[]>();
      byCategory.set(cat, sites);
      const site = siteOf(s.url);
      const bucket = sites.get(site);
      if (bucket) bucket.push(s);
      else sites.set(site, [s]);
    }
    const out = [...byCategory].map(([category, sites]) => {
      const siteGroups = [...sites].map(([site, srcs]) => ({ site, sources: srcs, unread: srcs.reduce((n, x) => n + x.unreadCount, 0) }));
      if (sortMode === 'unread') siteGroups.sort((a, b) => b.unread - a.unread);
      if (sortMode === 'name') siteGroups.sort((a, b) => a.site.localeCompare(b.site, 'it'));
      return {
        category,
        groups: siteGroups,
        unread: siteGroups.reduce((n, g) => n + g.unread, 0),
        count: siteGroups.reduce((n, g) => n + g.sources.length, 0),
      };
    });
    // Senza categoria sempre in fondo; nell'ordine personalizzato le categorie seguono le loro fonti
    out.sort((a, b) => {
      if (a.category === null || b.category === null) return (a.category === null ? 1 : 0) - (b.category === null ? 1 : 0);
      return sortMode === 'custom' ? 0 : a.category.localeCompare(b.category, 'it');
    });
    return out;
  }, [sourceList, sortMode, pendingCategories]);
  const hasCategories = sections.some((sec) => sec.category !== null);
  const categoryNames = sections.flatMap((sec) => (sec.category ? [sec.category] : []));

  // Panoramica: per categoria, i soli siti che hanno aggiornamenti non letti (più numerosi prima).
  // È un riepilogo di sola lettura con salto rapido: non altera i filtri né l'albero delle Fonti.
  const overview = useMemo(
    () => sections
      .map((sec) => {
        const sites = sec.groups.filter((g) => g.unread > 0).sort((a, b) => b.unread - a.unread);
        return {
          key: sec.category ?? NO_CATEGORY,
          label: sec.category ?? 'Senza categoria',
          unread: sec.unread,
          sites: sites.slice(0, OVERVIEW_SITES),
          rest: Math.max(0, sites.length - OVERVIEW_SITES),
        };
      })
      .filter((sec) => sec.sites.length > 0),
    [sections],
  );
  const overviewTotal = overview.reduce((n, sec) => n + sec.sites.length + sec.rest, 0);

  // Ricerca nella colonna Fonti: per nome, indirizzo, sito o categoria
  const query = fold(sourceQuery.trim());
  const visibleSections = useMemo(() => {
    const inScope = scopeCategory ? sections.filter((sec) => (sec.category ?? NO_CATEGORY) === scopeCategory) : sections;
    // Filtro stella: restano solo le fonti da non perdere
    const scoped = onlyStarred
      ? inScope
        .map((sec) => ({ ...sec, groups: sec.groups.map((g) => ({ ...g, sources: g.sources.filter((s) => s.mustRead) })).filter((g) => g.sources.length > 0) }))
        .filter((sec) => sec.groups.length > 0)
      : inScope;
    if (!query) return scoped;
    return scoped
      .map((sec) => {
        if (sec.category && fold(sec.category).includes(query)) return sec;
        const groupsF = sec.groups
          .map((g) => ({
            ...g,
            sources: fold(g.site).includes(query)
              ? g.sources
              : g.sources.filter((s) => fold(s.name).includes(query) || fold(s.url).includes(query)),
          }))
          .filter((g) => g.sources.length > 0);
        return { ...sec, groups: groupsF };
      })
      .filter((sec) => sec.groups.length > 0);
  }, [sections, query, scopeCategory, onlyStarred]);
  const visibleGroups = visibleSections.flatMap((sec) => sec.groups);
  const flatVisibleSources = visibleGroups.flatMap((g) => g.sources);
  // La colonna monta un tratto di siti: il resto entra quando il fondo della lista entra in vista.
  useEffect(() => { setSideShown(SIDE_PAGE); }, [query, scopeCategory, onlyStarred]);
  const sideSections = useMemo(() => {
    let left = sideShown;
    const out: Section[] = [];
    for (const sec of visibleSections) {
      if (left <= 0) break;
      const groups = sec.groups.slice(0, left);
      left -= groups.length;
      if (groups.length > 0) out.push({ ...sec, groups });
    }
    return out;
  }, [visibleSections, sideShown]);
  useEffect(() => {
    const node = sideSentinelRef.current;
    const root = sourceListRef.current;
    if (!node || !root || sideShown >= visibleGroups.length) return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) setSideShown((n) => Math.min(n + SIDE_PAGE, visibleGroups.length));
    }, { root, rootMargin: '240px' });
    io.observe(node);
    return () => io.disconnect();
  }, [sideShown, visibleGroups.length]);

  function toggleCategory(key: string) {
    const set = new Set(layout.collapsedCategories);
    if (set.has(key)) set.delete(key); else set.add(key);
    updateLayout({ collapsedCategories: [...set] });
  }

  function selectCategory(category: string) {
    focusFirstRef.current = true;
    setActiveCategory(category);
    setScopeCategory(category);
    setActiveSource(null);
    setActiveSite(null);
  }

  /** Spegne o riaccende un tipo di fonte: i suoi aggiornamenti spariscono ma si continuano a controllare. */
  // Dentro una categoria vale solo per quella (se il tipo non è già spento ovunque)
  async function toggleKind(kind: SourceType, category: string | null) {
    const previous = offKinds;
    const next = new Set(offKinds);
    const key = category && !offKinds.has(kind) ? `${kind}|${category}` : kind;
    // Spegnere un tipo ovunque nasconde intere categorie (Rivista compresa): si chiede conferma
    if (key === kind && !next.has(key)) {
      const label = (KIND_TOGGLES.find((k) => k.kind === kind)?.label ?? kind).toLowerCase();
      const ok = await ui.confirm({
        title: `Spegnere ${label} ovunque?`,
        message: <>Gli aggiornamenti di <strong>tutte</strong> le fonti di questo tipo spariscono da Lista, Rivista e Paper, in ogni categoria (si continuano a controllare). Per spegnerli in una sola categoria, aprila prima.</>,
        confirmLabel: 'Spegni ovunque',
      });
      if (!ok) return;
    }
    if (next.has(key)) next.delete(key); else next.add(key);
    setOffKinds(next);
    // La fonte aperta è di un tipo appena spento: si torna alla categoria o a tutte
    const open = activeSource ? (sources ?? []).find((x) => x.id === activeSource) : undefined;
    if (open?.sourceType && isTypeOff(next, open.sourceType, open.category ?? null)) {
      if (category) selectCategory(category); else selectSource(null);
    }
    try {
      await watchApi.setHiddenKinds([...next]);
      await Promise.all([loadItems(1), loadSources()]);
    } catch {
      setOffKinds(previous);
      ui.toast('Non sono riuscito a cambiare i tipi di fonte. Riprova.', { kind: 'error' });
    }
  }

  /**
   * Sposta fonti: before = id davanti a cui metterle ('END' in fondo, null = ordine invariato);
   * category = nuova categoria (undefined = invariata). Il riordino vale solo nell'ordine personalizzato.
   */
  async function moveSources(ids: string[], before: string | 'END' | null, category?: string | null) {
    const all = sources ?? [];
    const changeCat = category === undefined ? [] : ids.filter((id) => (all.find((s) => s.id === id)?.category ?? null) !== category);
    let order: string[] | null = null;
    if (before !== null && sortMode === 'custom' && !ids.includes(before)) {
      const rest = [...all].sort(byPosition).map((s) => s.id).filter((id) => !ids.includes(id));
      const at = before === 'END' ? rest.length : rest.indexOf(before);
      rest.splice(at < 0 ? rest.length : at, 0, ...ids);
      order = rest;
      if (order.every((id, i) => all.find((s) => s.id === id)?.position === i)) order = null;
    }
    if (!order && changeCat.length === 0) return;
    const previous = sources;
    setSources((prev) => prev && prev.map((s) => ({
      ...s,
      ...(order && { position: order.indexOf(s.id) }),
      ...(changeCat.includes(s.id) && { category: category ?? null }),
    })));
    if (category) setPendingCategories((prev) => prev.filter((c) => c !== category));
    try {
      if (changeCat.length) await Promise.all(changeCat.map((id) => watchApi.updateSource(id, { category: category ?? null })));
      if (order) await watchApi.reorderSources(order);
      if (changeCat.length) ui.toast(category ? `Spostat${changeCat.length === 1 ? 'a' : 'e'} in “${category}”` : 'Categoria tolta');
    } catch {
      setSources(previous);
      ui.toast('Spostamento non riuscito. Riprova.', { kind: 'error' });
    }
  }

  // Props per il trascinamento: cosa si trascina e dove si può lasciare
  function dragProps(ids: string[]) {
    return {
      draggable: true,
      onDragStart: (e: React.DragEvent) => {
        dragIds.current = ids;
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', ids.join(','));
      },
      onDragEnd: () => { dragIds.current = null; setDropTarget(null); },
    };
  }

  function dropProps(key: string, onDrop: (ids: string[]) => void) {
    return {
      onDragOver: (e: React.DragEvent) => {
        if (!dragIds.current) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        if (dropTarget !== key) setDropTarget(key);
      },
      onDragLeave: (e: React.DragEvent) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropTarget((t) => (t === key ? null : t));
      },
      onDrop: (e: React.DragEvent) => {
        e.preventDefault();
        const ids = dragIds.current;
        dragIds.current = null;
        setDropTarget(null);
        if (ids) onDrop(ids);
      },
    };
  }

  /** Alt+↑/↓ su una fonte: la sposta nell'ordine personalizzato (anche tra categorie). */
  function moveByKeyboard(e: React.KeyboardEvent, s: WatchSource) {
    if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    e.preventDefault();
    if (sortMode !== 'custom') {
      ui.toast('Per spostare le fonti scegli l’ordine “Personalizzato”');
      return;
    }
    const idx = flatVisibleSources.findIndex((x) => x.id === s.id);
    const target = e.key === 'ArrowUp' ? flatVisibleSources[idx - 1] : flatVisibleSources[idx + 1];
    if (!target) return;
    const before = e.key === 'ArrowUp' ? target.id : flatVisibleSources[idx + 2]?.id ?? 'END';
    moveSources([s.id], before, target.category ?? null).then(() => {
      setTimeout(() => document.querySelector<HTMLButtonElement>(`[data-source-btn="${CSS.escape(s.id)}"]`)?.focus(), 0);
    });
  }

  async function newCategory() {
    setSortMenuOpen(false);
    const name = (await ui.prompt({ title: 'Nuova categoria', label: 'Nome', placeholder: 'es. Riviste, Forum, News', confirmLabel: 'Crea' }))?.trim();
    if (!name) return;
    if (name.length > 40) { ui.toast('Nome troppo lungo (max 40 caratteri)', { kind: 'error' }); return; }
    if (!categoryNames.includes(name)) setPendingCategories((prev) => [...prev, name]);
    ui.toast(`Categoria “${name}” creata: trascinaci dentro le fonti, o sceglila modificando una fonte`);
  }

  async function renameCategory(from: string) {
    const to = (await ui.prompt({ title: 'Rinomina categoria', label: 'Nome', initialValue: from, confirmLabel: 'Rinomina' }))?.trim();
    if (to === undefined || to === from) return;
    if (!to) return removeCategory(from);
    if (to.length > 40) { ui.toast('Nome troppo lungo (max 40 caratteri)', { kind: 'error' }); return; }
    if (pendingCategories.includes(from)) {
      setPendingCategories((prev) => prev.map((c) => (c === from ? to : c)));
      return;
    }
    try {
      await watchApi.renameCategory(from, to);
      setSources((prev) => prev && prev.map((s) => (s.category === from ? { ...s, category: to } : s)));
      if (hiddenCats.has(from)) setHiddenCats((prev) => new Set([...prev].map((c) => (c === from ? to : c))));
      if (activeCategory === from) setActiveCategory(to);
      if (scopeCategory === from) setScopeCategory(to);
      ui.toast(categoryNames.includes(to) ? `Fonti unite in “${to}”` : 'Categoria rinominata');
    } catch {
      ui.toast('Operazione non riuscita. Riprova.', { kind: 'error' });
    }
  }

  /** Esclude (o riammette) la categoria da "Tutte le fonti": i suoi aggiornamenti restano nella categoria. */
  async function toggleHiddenFromAll(name: string) {
    const hide = !hiddenCats.has(name);
    try {
      await watchApi.setCategoryHidden(name, hide);
      setHiddenCats((prev) => {
        const next = new Set(prev);
        if (hide) next.add(name); else next.delete(name);
        return next;
      });
      if (!activeSource && !activeSite && !activeCategory) loadItems(1);
      ui.toast(hide ? `“${name}” non compare più in Tutte le fonti` : `“${name}” torna in Tutte le fonti`);
    } catch {
      ui.toast('Operazione non riuscita. Riprova.', { kind: 'error' });
    }
  }

  async function removeCategory(name: string) {
    if (pendingCategories.includes(name)) {
      setPendingCategories((prev) => prev.filter((c) => c !== name));
      return;
    }
    const ok = await ui.confirm({
      title: 'Togliere la categoria?',
      message: <>Le fonti di <strong>{name}</strong> restano, senza categoria.</>,
      confirmLabel: 'Togli categoria',
    });
    if (!ok) return;
    try {
      await watchApi.renameCategory(name, null);
      setSources((prev) => prev && prev.map((s) => (s.category === name ? { ...s, category: null } : s)));
      setHiddenCats((prev) => new Set([...prev].filter((c) => c !== name)));
      if (activeCategory === name) setActiveCategory(null);
      if (scopeCategory === name) setScopeCategory(null);
      ui.toast('Categoria tolta');
    } catch {
      ui.toast('Operazione non riuscita. Riprova.', { kind: 'error' });
    }
  }

  async function deleteCategory(name: string) {
    const ok = await ui.confirm({
      title: 'Eliminare la categoria?',
      message: <>Tutte le fonti di <strong>{name}</strong> e <strong>tutti i loro aggiornamenti</strong> verranno eliminati. L&apos;operazione non è reversibile.</>,
      confirmLabel: 'Elimina categoria',
      danger: true,
    });
    if (!ok) return;
    try {
      const { deletedSources } = await watchApi.deleteCategory(name);
      setSources((prev) => prev && prev.filter((s) => s.category !== name));
      setHiddenCats((prev) => new Set([...prev].filter((c) => c !== name)));
      if (activeCategory === name) setActiveCategory(null);
      if (scopeCategory === name) setScopeCategory(null);
      loadSources();
      loadItems(1);
      ui.toast(`Categoria eliminata (${deletedSources} fonti)`);
    } catch {
      ui.toast('Eliminazione non riuscita. Riprova.', { kind: 'error' });
    }
  }

  // Chiusura del menu Ordina con click esterno o Esc
  useEffect(() => {
    if (!sortMenuOpen) return;
    const onDown = (e: MouseEvent) => { if (!sortMenuRef.current?.contains(e.target as Node)) setSortMenuOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setSortMenuOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [sortMenuOpen]);

  function toggleSite(site: string) {
    const set = new Set(layout.collapsedSites);
    if (set.has(site)) set.delete(site); else set.add(site);
    updateLayout({ collapsedSites: [...set] });
  }

  function selectSource(id: string | null) {
    // Stessa fonte: la lista non si ricarica, la selezione va subito sul primo elemento
    if (id === activeSource && !activeSite && !activeCategory) { setFocusFirst(true); return; }
    focusFirstRef.current = true;
    setActiveSource(id);
    setActiveSite(null);
    setActiveCategory(null);
    // Una fonte fuori dalla categoria filtrata (o "tutte") toglie il filtro della colonna
    const inScope = id && sourceList.some((x) => x.id === id && (x.category ?? NO_CATEGORY) === scopeCategory);
    if (!inScope) setScopeCategory(null);
  }

  function selectSite(site: string) {
    focusFirstRef.current = true;
    setActiveSite(site);
    setActiveSource(null);
    setActiveCategory(null);
    if (!sourceList.some((x) => siteOf(x.url) === site && (x.category ?? NO_CATEGORY) === scopeCategory)) setScopeCategory(null);
  }

  const hasFilters = !!(activeSource || activeSite || activeCategory || scopeCategory || onlyUnread || itemQuery || searchQ || activeTag || sourceQuery || onlyStarred);

  /** Torna a tutti gli aggiornamenti di tutte le fonti, senza ricerca. */
  function resetFilters() {
    focusFirstRef.current = true;
    setActiveSource(null);
    setActiveSite(null);
    setActiveCategory(null);
    setScopeCategory(null);
    setOnlyUnread(false);
    setItemQuery('');
    setSearchQ('');
    setActiveTag(null);
    setSourceQuery('');
    setCursorId(null);
    // Anche il filtro stella: "Rimuovi filtri" deve riportare a tutto
    if (onlyStarred) toggleOnlyStarred();
  }

  /** Da non perdere: i non letti della fonte restano in cima alla Rivista finché non si leggono. */
  async function toggleMustRead(sourceId: string) {
    const s = (sources ?? []).find((x) => x.id === sourceId);
    if (!s) return;
    const on = !s.mustRead;
    setSources((prev) => prev && prev.map((x) => (x.id === sourceId ? { ...x, mustRead: on } : x)));
    try {
      await watchApi.updateSource(sourceId, { mustRead: on });
      ui.toast(on ? `${s.name}: da non perdere. I suoi articoli non letti restano in cima alla Rivista` : `${s.name} non è più tra quelle da non perdere`);
    } catch {
      setSources((prev) => prev && prev.map((x) => (x.id === sourceId ? { ...x, mustRead: !on } : x)));
      ui.toast('Modifica non salvata. Riprova.', { kind: 'error' });
    }
  }
  const mustReadIds = useMemo(() => new Set((sources ?? []).filter((x) => x.mustRead).map((x) => x.id)), [sources]);

  async function toggleActive(s: WatchSource) {
    try {
      const updated = await watchApi.updateSource(s.id, { isActive: !s.isActive });
      setSources((prev) => prev && prev.map((x) => (x.id === s.id ? { ...x, ...updated } : x)));
      ui.toast(updated.isActive ? 'Fonte riattivata' : 'Fonte sospesa');
    } catch {
      ui.toast('Operazione non riuscita. Riprova.', { kind: 'error' });
    }
  }

  async function changeInterval(s: WatchSource, minutes: number) {
    try {
      const updated = await watchApi.updateSource(s.id, { intervalMinutes: minutes });
      setSources((prev) => prev && prev.map((x) => (x.id === s.id ? { ...x, ...updated } : x)));
      ui.toast(`Controllo ogni ${every(minutes)}`);
    } catch {
      ui.toast('Modifica non riuscita. Riprova.', { kind: 'error' });
    }
  }

  /** Sposta fonti, elementi e segnalibri sul nuovo dominio (il worker riscarica le fonti: può volerci un po'). */
  async function applyMove(m: { id: string; oldHost: string; newHost: string }) {
    setMovingId(m.id);
    try {
      const r = await watchApi.applyDomainMove(m.id);
      const parts = [
        `${r.sources} ${r.sources === 1 ? 'fonte' : 'fonti'}`,
        r.bookmarks ? `${r.bookmarks} ${r.bookmarks === 1 ? 'segnalibro' : 'segnalibri'}` : null,
      ].filter(Boolean).join(' e ');
      ui.toast(`Spostati su ${r.newHost}: ${parts}. I controlli ripartono entro un minuto.`);
      loadSources();
      loadItems(1);
    } catch (err) {
      ui.toast((err as Error).message || 'Aggiornamento non riuscito. Riprova.', { kind: 'error' });
    } finally {
      setMovingId(null);
    }
  }

  async function dismissMove(m: DomainMove) {
    try {
      await watchApi.dismissDomainMove(m.id);
      setDomainMoves((prev) => prev.filter((x) => x.id !== m.id));
    } catch {
      ui.toast('Richiesta non riuscita. Riprova.', { kind: 'error' });
    }
  }

  /** Il sito ha cambiato indirizzo e Linko non se n'è accorto: lo indica l'utente. */
  async function changeDomain(s: WatchSource) {
    const from = siteOf(s.url);
    const to = (await ui.prompt({
      title: `${from} ha cambiato dominio?`,
      label: 'Nuovo indirizzo del sito',
      placeholder: 'es. https://eurekaddl.beer/',
      confirmLabel: 'Aggiorna',
    }))?.trim();
    if (!to) return;
    try {
      const move = await watchApi.createDomainMove(s.url, to);
      await applyMove(move);
    } catch (err) {
      ui.toast((err as Error).message || 'Indirizzo non valido.', { kind: 'error' });
    }
  }

  async function checkNow(s: WatchSource) {
    try {
      await watchApi.checkNow(s.id);
      ui.toast('Controllo richiesto: avverrà entro un minuto');
    } catch {
      ui.toast('Richiesta non riuscita. Riprova.', { kind: 'error' });
    }
  }

  // Sincronizza ora: tutte le fonti attive. La lista si riaggiorna man mano che i controlli finiscono.
  const [syncing, setSyncing] = useState(false);
  async function syncAll() {
    if (syncing) return;
    setSyncing(true);
    try {
      const r = await watchApi.syncAll();
      const n = r.server + r.browser;
      ui.toast(
        n === 0
          ? 'Nessuna fonte attiva da controllare'
          : `Controllo di ${n} ${n === 1 ? 'fonte' : 'fonti'} avviato${r.browser ? ` (${r.browser} dal browser, entro un minuto)` : ''}`,
      );
      for (const ms of [10_000, 30_000, 75_000]) {
        setTimeout(() => { loadItems(1); loadSources(); }, ms);
      }
      setTimeout(() => setSyncing(false), 30_000);
    } catch {
      ui.toast('Sincronizzazione non riuscita. Riprova.', { kind: 'error' });
      setSyncing(false);
    }
  }

  async function remove(s: WatchSource) {
    const ok = await ui.confirm({
      title: 'Eliminare la fonte?',
      message: <>La fonte <strong>{s.name}</strong> e tutti i suoi elementi verranno eliminati.</>,
      confirmLabel: 'Elimina fonte',
      danger: true,
    });
    if (!ok) return;
    try {
      await watchApi.deleteSource(s.id);
      if (activeSource === s.id) setActiveSource(null);
      setSources((prev) => prev && prev.filter((x) => x.id !== s.id));
      loadSources();
      loadItems(1);
      ui.toast('Fonte eliminata');
    } catch {
      ui.toast('Eliminazione non riuscita. Riprova.', { kind: 'error' });
    }
  }

  function openWizard() {
    setWizardUrl('');
    setWizardBookmarkId(undefined);
    setWizardTitle('');
    setShowWizard(true);
  }

  /* ── Navigazione da tastiera ──────────────────────────────────────────────── */
  // Righe nell'ordine in cui compaiono: un gruppo chiuso è una riga, se aperto seguono i suoi elementi
  const navRows = useMemo(() => {
    const rows: { id: string; group: ItemGroup; groupId: string; item?: WatchItem }[] = [];
    for (const d of grouped) {
      for (const g of d.groups) {
        const groupId = `${d.day}|${g.key}`;
        if (g.items.length === 1) { rows.push({ id: g.items[0].id, group: g, groupId, item: g.items[0] }); continue; }
        rows.push({ id: groupId, group: g, groupId });
        if (expanded.has(groupId)) for (const it of g.items) rows.push({ id: it.id, group: g, groupId, item: it });
      }
    }
    return rows;
  }, [grouped, expanded]);

  /** Elemento da aprire per un gruppo: in una discussione il primo post non letto, altrimenti il più recente. */
  function groupTarget(g: ItemGroup): WatchItem {
    const unread = g.items.filter((i) => !i.isRead);
    return g.thread && unread.length > 0 ? unread[unread.length - 1] : g.items[0];
  }

  // Anteprima: l'elemento si rilegge dalla lista (stato letto/salvato aggiornato)
  const previewItem = previewId
    ? items.find((i) => i.id === previewId) ?? (previewStash.current?.id === previewId ? previewStash.current : null)
    : null;

  function openPreview(it: WatchItem) {
    previewStash.current = it;
    setPreviewId(it.id);
    setRead(it, true);
  }

  function closePreview() {
    setPreviewId(null);
  }

  // Cambiando fonte (o sito/categoria) l'anteprima della fonte precedente si chiude
  useEffect(() => { setPreviewId(null); }, [activeSource, activeSite, activeCategory]);

  // Tornando dal viewer: riapre l'anteprima dell'articolo che l'aveva aperto. Dopo l'effetto
  // qui sopra (che azzera l'anteprima quando lo scope si assesta al montaggio) e una volta sola.
  const reopenedViewer = useRef(false);
  useEffect(() => {
    if (!ready || reopenedViewer.current) return;
    reopenedViewer.current = true;
    const it = takeViewerPreview();
    if (it) openPreview(it);
  }, [ready]);

  // Il gestore viene riletto a ogni render: usa sempre lo stato aggiornato
  const keyHandler = useRef<(e: KeyboardEvent) => void>(() => {});
  keyHandler.current = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const el = e.target as HTMLElement | null;
    if (el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName))) return;
    if (showWizard || editingSource || document.querySelector('[role="dialog"]')) return;

    const idx = navRows.findIndex((r) => r.id === cursorId);
    const row = idx >= 0 ? navRows[idx] : null;
    const move = (to: number) => {
      if (navRows.length === 0) return;
      const next = navRows[Math.max(0, Math.min(navRows.length - 1, to))];
      setCursorId(next.id);
      // Con l'anteprima aperta, j/k sfogliano gli aggiornamenti
      if (previewId) openPreview(next.item ?? groupTarget(next.group));
    };

    switch (e.key) {
      case 'j': e.preventDefault(); move(idx < 0 ? 0 : idx + 1); break;
      case 'k': e.preventDefault(); move(idx < 0 ? 0 : idx - 1); break;
      case 'Enter': {
        if (!row) return;
        // Invio su un pulsante o link mantiene il suo comportamento
        if (el && el !== document.body) return;
        e.preventDefault();
        openPreview(row.item ?? groupTarget(row.group));
        break;
      }
      case 'o': {
        if (!row) return;
        e.preventDefault();
        const target = row.item ?? groupTarget(row.group);
        window.open(target.url, '_blank', 'noopener,noreferrer');
        if (row.item) setRead(row.item, true); else setReadMany(row.group.items, true);
        break;
      }
      case 'v': {
        // Nel viewer remoto: l'anteprima aperta, altrimenti la riga selezionata
        const target = previewItem ?? (row ? row.item ?? groupTarget(row.group) : null);
        if (!target || !viewerAvailable) return;
        e.preventDefault();
        { const back = pageHref(target.id); rememberViewerReturn(back); rememberViewerPreview(target, back); setRead(target, true).finally(() => { window.location.href = viewerItemHref(target.id, back); }); }
        break;
      }
      case 'm':
        if (!row) return;
        e.preventDefault();
        if (row.item) setRead(row.item, !row.item.isRead);
        else setReadMany(row.group.items, row.group.items.some((i) => !i.isRead));
        break;
      case 's':
        if (!row?.item || row.item.savedBookmarkId) return;
        e.preventDefault();
        save(row.item);
        break;
      case 'h': {
        if (!row) return;
        e.preventDefault();
        // La selezione passa alla riga successiva (o precedente se era l'ultima)
        const gone = new Set(row.item ? [row.id] : [row.id, ...row.group.items.map((i) => i.id)]);
        const next = navRows.slice(idx + 1).find((r) => !gone.has(r.id)) ?? navRows.slice(0, idx).reverse().find((r) => !gone.has(r.id));
        setCursorId(next?.id ?? null);
        if (row.item) hide(row.item); else hideMany(row.group.items);
        break;
      }
      case 'x':
        if (!row || row.group.items.length < 2) return;
        e.preventDefault();
        toggleGroup(row.groupId);
        setCursorId(row.groupId);
        break;
      case 'u': e.preventDefault(); setOnlyUnread((v) => !v); setCursorId(null); break;
      case '/':
        e.preventDefault();
        if (!layout.sidebarOpen) updateLayout({ sidebarOpen: true });
        setTimeout(() => sourceSearchRef.current?.focus(), 0);
        break;
      case 'f':
        e.preventDefault();
        itemSearchRef.current?.focus();
        itemSearchRef.current?.select();
        break;
      case 'p': {
        if (!row) return;
        e.preventDefault();
        const target = row.item ?? groupTarget(row.group);
        if (previewId === target.id) closePreview(); else openPreview(target);
        break;
      }
      case 't':
        // Traduci / originale nell'anteprima aperta
        if (!previewId) return;
        e.preventDefault();
        document.querySelector<HTMLButtonElement>('[data-translate-toggle]')?.click();
        break;
      case 'r':
        // Riassunto a punti dell'anteprima aperta
        if (!previewId) return;
        e.preventDefault();
        document.querySelector<HTMLButtonElement>('[data-summary-toggle]')?.click();
        break;
      case '?': e.preventDefault(); setShowShortcuts(true); break;
      case 'Escape':
        if (previewId) closePreview(); else setCursorId(null);
        break;
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keyHandler.current(e);
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  // La riga selezionata resta visibile (anche su un'altra pagina del giorno: prima si mostra quella)
  const pendingReveal = useRef<string | null>(null);
  useEffect(() => {
    if (!cursorId) return;
    if (showRowPage(cursorId)) { pendingReveal.current = cursorId; return; }
    revealRow(cursorId, 'nearest');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cursorId]);
  useEffect(() => {
    const id = pendingReveal.current;
    pendingReveal.current = null;
    if (id) revealRow(id, 'nearest');
  }, [dayPages]);

  // Ritorno sulla pagina: si torna alla riga di prima (quella aperta nel viewer al centro,
  // altrimenti la prima visibile alla stessa altezza). Se è più in basso delle pagine
  // caricate si caricano le successive, almeno quante erano caricate prima di uscire.
  useEffect(() => {
    const r = restoreRef.current;
    if (!r || loading || !ready) return;
    // La riga di prima può stare su un'altra pagina del giorno: prima si mostra quella
    const known = (r.at && rowPages.has(r.at) ? r.at : null) ?? r.ids.find((id) => rowPages.has(id));
    if (known && showRowPage(known)) return;
    const found = r.ids.find((id) => document.querySelector(`[data-row="${CSS.escape(id)}"]`));
    const maxPages = Math.min(POS_MAX_PAGES, Math.max(r.pages + 1, 5));
    // Si ricaricano le pagine di prima (altrimenti sotto la riga manca la lista e non si può
    // riportarla alla stessa altezza); la riga aperta nel viewer è la prima scelta
    const more = !found || page < r.pages || (r.at && found !== r.at);
    if (more && items.length < total && page < maxPages) { loadItems(page + 1); return; }
    restoreRef.current = null;
    if (!found) return;
    const cursor = r.cursorId && document.querySelector(`[data-row="${CSS.escape(r.cursorId)}"]`) ? r.cursorId : null;
    if (cursor) setCursorId(cursor);
    // Le righe fuori schermo hanno un'altezza stimata (content-visibility): dopo il primo
    // scorrimento quelle vere spostano la lista, quindi si corregge finché la riga sta ferma
    const offset = found === r.at ? null : r.offset;
    restoringRef.current = true;
    let tries = 0;
    const settle = () => {
      const row = document.querySelector<HTMLElement>(`[data-row="${CSS.escape(found)}"]`);
      if (!row) { restoringRef.current = false; return; }
      const pane = listScroller();
      const top = listTop(pane);
      const want = offset ?? ((pane ? pane.clientHeight : window.innerHeight - top) - row.offsetHeight) / 2;
      const delta = row.getBoundingClientRect().top - top - want;
      if (Math.abs(delta) > 1) { if (pane) pane.scrollTop += delta; else window.scrollBy(0, delta); }
      if (++tries < 12 && (Math.abs(delta) > 1 || tries < 4)) setTimeout(settle, 60);
      else restoringRef.current = false;
    };
    settle();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, loading, ready, total, page, loadItems, rowPages, dayPages]);

  // Salvataggio della posizione: durante lo scorrimento, al cambio di selezione e uscendo
  const savePosRef = useRef(() => {});
  savePosRef.current = () => {
    // Mentre si ripristina, la lista non è ancora quella di prima
    if (restoreRef.current || restoringRef.current || loading) return;
    const rows = [...document.querySelectorAll<HTMLElement>('.timeline-pane [data-row]')];
    if (rows.length === 0) return;
    const pane = listScroller();
    const top = listTop(pane);
    const i = rows.findIndex((r) => r.getBoundingClientRect().bottom > top + 1);
    if (i < 0) return;
    const pos: SavedPos = {
      href: pageHref(),
      ids: rows.slice(i, i + POS_IDS).map((r) => r.dataset.row!),
      offset: rows[i].getBoundingClientRect().top - top,
      pages: page,
      cursorId,
      t: Date.now(),
    };
    try { sessionStorage.setItem(POS_KEY, JSON.stringify(pos)); } catch { /* storage non disponibile: niente ritorno */ }
  };
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onScroll = () => {
      if (timer) return;
      timer = setTimeout(() => { timer = undefined; savePosRef.current(); }, 250);
    };
    const flush = () => savePosRef.current();
    // capture: arriva anche lo scorrimento del riquadro su telefono
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    window.addEventListener('pagehide', flush);
    // Clic su un link verso un'altra pagina: si salva prima di uscire
    document.addEventListener('click', flush, true);
    return () => {
      document.removeEventListener('scroll', onScroll, { capture: true });
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('click', flush, true);
      clearTimeout(timer);
    };
  }, []);
  useEffect(() => { savePosRef.current(); }, [cursorId, items]);

  // Nuova fonte scelta: selezionato il primo elemento (il più recente, di solito in "Oggi"), lista in cima
  useEffect(() => {
    if (!focusFirst) return;
    setFocusFirst(false);
    const first = navRows[0];
    if (!first) return;
    setCursorId(first.id);
    // Telefono: la colonna torna in cima, così si vedono nome e azioni della fonte scelta
    const pane = scrollingPane();
    if (pane) pane.scrollTop = 0;
    else revealRow(first.id, 'center');
  }, [focusFirst, navRows]);

  /* ── Colonna Fonti: un sito con le sue fonti ─────────────────────────────── */
  function renderSiteGroup(g: SiteGroup, category: string | null, indent: number) {
    const multi = g.sources.length > 1;
    const collapsed = multi && !query && layout.collapsedSites.includes(g.site);
    const reorderable = sortMode === 'custom';
    const groupKey = `g:${category ?? NO_CATEGORY}|${g.site}`;
    return (
      <li key={g.site}>
        {multi && (
          <div
            className={`bookmark-item ${dropTarget === groupKey ? 'drop-before' : ''}`}
            style={{ paddingLeft: 4 + indent }}
            aria-current={activeSite === g.site ? 'true' : undefined}
            {...dragProps(g.sources.map((x) => x.id))}
            {...dropProps(groupKey, (ids) => moveSources(ids, reorderable ? g.sources[0].id : null, category))}
          >
            <button
              type="button"
              className="icon-btn icon-btn-sm shrink-0"
              onClick={() => toggleSite(g.site)}
              aria-expanded={!collapsed}
              aria-label={collapsed ? `Mostra le fonti di ${g.site}` : `Nascondi le fonti di ${g.site}`}
              title={collapsed ? 'Espandi' : 'Comprimi'}
            >
              {collapsed ? <ChevronRight size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
            </button>
            <button
              type="button"
              className="flex items-center gap-2.5 flex-1 min-w-0 text-left"
              style={{ border: 'none', background: 'none', font: 'inherit', color: 'inherit', cursor: 'pointer', padding: 0 }}
              title={`Tutte le ${g.sources.length} fonti di ${g.site}${reorderable ? ' · trascina per spostarle' : ''}`}
              onClick={() => selectSite(g.site)}
            >
              <SiteIcon site={g.site} />
              <span className="bookmark-title font-semibold" translate="no">{g.site}</span>
              <span className="text-xs text-fg-faint tabular-nums shrink-0" title={`${g.sources.length} fonti seguite`}>{g.sources.length} fonti</span>
              {g.unread > 0 && <span className="badge badge-soft">{g.unread}</span>}
            </button>
          </div>
        )}
        {!collapsed && (
          <ul style={{ listStyle: 'none' }} aria-label={multi ? `Fonti di ${g.site}` : undefined}>
            {g.sources.map((s) => {
              const key = `s:${s.id}`;
              return (
                <li key={s.id}>
                  <div
                    className={`bookmark-item ${dropTarget === key ? 'drop-before' : ''}`}
                    style={{ opacity: s.isActive ? 1 : 0.55, paddingLeft: (multi ? 30 : 14) + indent }}
                    aria-current={activeSource === s.id ? 'true' : undefined}
                    {...dragProps([s.id])}
                    {...dropProps(key, (ids) => moveSources(ids, reorderable ? s.id : null, category))}
                  >
                    {reorderable && <GripVertical size={12} className="drag-grip" aria-hidden="true" />}
                    <button
                      type="button"
                      data-source-btn={s.id}
                      className="flex items-center gap-2.5 flex-1 min-w-0 text-left"
                      style={{ border: 'none', background: 'none', font: 'inherit', color: 'inherit', cursor: 'pointer', padding: 0 }}
                      title={`${s.status === 'ERROR' ? `Errore: ${s.lastError}` : `Ultimo controllo ${relative(s.lastCheckedAt)}`}${reorderable ? ' · trascina o Alt+↑/↓ per spostare' : ''}`}
                      onClick={() => selectSource(s.id)}
                      onKeyDown={(e) => moveByKeyboard(e, s)}
                    >
                      {s.status === 'ERROR'
                        ? <AlertTriangle size={14} style={{ color: 'var(--danger)', flexShrink: 0 }} aria-label="Errore" />
                        : !s.isActive
                          ? <Pause size={14} style={{ color: 'var(--text-faint)', flexShrink: 0 }} aria-label="Sospesa" />
                          : !multi
                            ? <SiteIcon site={g.site} />
                            : s.mode === 'FEED'
                              ? <Rss size={14} style={{ color: 'var(--text-faint)', flexShrink: 0 }} aria-hidden="true" />
                              : s.mode === 'THREAD'
                                ? <MessagesSquare size={14} style={{ color: 'var(--text-faint)', flexShrink: 0 }} aria-hidden="true" />
                                : <LayoutList size={14} style={{ color: 'var(--text-faint)', flexShrink: 0 }} aria-hidden="true" />}
                      <span className="bookmark-title" style={layout.wrapSourceNames ? { whiteSpace: 'normal', overflowWrap: 'anywhere' } : undefined}>{s.name}</span>
                      {isNewSource(s.createdAt) && <span className="badge badge-new shrink-0" title={`Fonte aggiunta il ${new Date(s.createdAt).toLocaleDateString('it-IT')}`}>Nuova</span>}
                      <SourceKindIcon source={s} />
                      {s.fetcher === 'EXTENSION' && <Puzzle size={12} className="shrink-0 text-fg-faint" aria-label="Controllata dall'estensione del browser" />}
                      {s.delivery === 'INSTANT' && <Bell size={12} className="shrink-0 text-fg-faint" aria-label="Notifica subito" />}
                      {s.delivery === 'DIGEST' && <Newspaper size={12} className="shrink-0 text-fg-faint" aria-label="Riepilogo giornaliero" />}
                      {s.unreadCount > 0 && <span className="badge badge-soft">{s.unreadCount}</span>}
                    </button>
                    {/* Da non perdere: sempre visibile, anche su telefono */}
                    <button
                      type="button"
                      className={`icon-btn icon-btn-sm shrink-0 source-star ${s.mustRead ? 'must-read-on' : ''}`}
                      onClick={() => void toggleMustRead(s.id)}
                      aria-pressed={!!s.mustRead}
                      aria-label={s.mustRead ? `${s.name}: togli da “Da non perdere”` : `${s.name}: da non perdere`}
                      title={s.mustRead ? 'Da non perdere: clic per togliere' : 'Da non perdere: i suoi articoli in cima alla Rivista finché non li leggi'}
                    >
                      <Star size={13} aria-hidden="true" fill={s.mustRead ? 'currentColor' : 'none'} />
                    </button>
                    {/* Sempre visibile (non solo al passaggio del mouse) quando ci sono non letti */}
                    {s.unreadCount > 0 && (
                      <button
                        type="button"
                        className="icon-btn icon-btn-sm shrink-0 read-source-btn"
                        onClick={() => readSource(s)}
                        aria-label={`Segna come letti tutti gli aggiornamenti di ${s.name}`}
                        title={`Segna tutti letti (${s.unreadCount})`}
                      >
                        <CheckCheck size={14} aria-hidden="true" />
                      </button>
                    )}
                    {/* Sempre visibile: apre la pagina seguita in una nuova scheda */}
                    <a
                      href={s.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="icon-btn icon-btn-sm shrink-0 hide-mobile"
                      aria-label={`Apri ${s.name} nel browser`}
                      title={`Apri ${siteOf(s.url)}`}
                    >
                      <ExternalLink size={13} aria-hidden="true" />
                    </a>
                    <span className="hide-mobile shrink-0 inline-flex">
                      <ProxyOpenButton url={s.url} size={13} className="icon-btn icon-btn-sm" />
                    </span>
                    {viewerAvailable && (
                      // <a> e non <Link>: /viewer non fa parte dell'app Next
                      <a
                        href={viewerSourceHref(s.id, pageHref())}
                        className="icon-btn icon-btn-sm shrink-0 hide-mobile"
                        aria-label={`Apri ${s.name} nel viewer remoto`}
                        title="Apri nel viewer remoto"
                      >
                        <MonitorSmartphone size={13} aria-hidden="true" />
                      </a>
                    )}
                    {/* Su telefono modifica ed elimina stanno nella testata della fonte scelta */}
                    <span className="row-actions hide-mobile">
                      <button type="button" className="icon-btn icon-btn-sm" onClick={() => setEditingSource(s)} aria-label={`Modifica ${s.name}`} title="Modifica">
                        <Pencil size={13} aria-hidden="true" />
                      </button>
                      <button type="button" className="icon-btn icon-btn-sm icon-btn-danger" onClick={() => remove(s)} aria-label={`Smetti di seguire ${s.name}`} title="Smetti di seguire">
                        <Trash2 size={13} aria-hidden="true" />
                      </button>
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </li>
    );
  }

  /* ── Righe della timeline ────────────────────────────────────────────────── */
  const rowPad = layout.compact ? '6px 6px 6px 14px' : '10px 6px 10px 14px';
  const titleClass = `${layout.wrapTitles ? 'block break-words' : 'block truncate'} ${layout.compact ? 'text-[length:calc(13px*var(--fs,1))]' : 'text-[length:calc(14px*var(--fs,1))]'} hover:underline`;

  /**
   * Tutti gli articoli della fonte. Prima di uscire l'indirizzo di questa pagina prende la riga
   * di partenza (at): con Indietro la lista torna com'era, su quella riga.
   */
  function openSourceOf(e: React.MouseEvent<HTMLAnchorElement>, it: WatchItem) {
    if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    e.stopPropagation();
    window.history.replaceState({}, '', pageHref(it.id));
    window.location.assign(e.currentTarget.href);
  }

  function renderItem(it: WatchItem, nested = false) {
    return (
      <li
        key={it.id}
        data-row={it.id}
        className={`bookmark-item ${cursorId === it.id ? 'kbd-cursor' : ''} ${previewId === it.id ? 'is-previewed' : ''}`}
        onClick={(e) => {
          // Un clic sulla riga (non su link o pulsanti) apre l'anteprima; non dopo aver selezionato una parola
          if ((e.target as HTMLElement).closest('a, button') || hasTextSelection()) return;
          setCursorId(it.id);
          openPreview(it);
        }}
        style={{ padding: nested ? rowPad.replace(/14px$/, '38px') : rowPad, borderTop: '1px solid var(--border)', alignItems: 'flex-start' }}
      >
        <span
          className="mt-1.5 shrink-0 rounded-full"
          style={{ width: 7, height: 7, background: it.isRead ? 'transparent' : 'var(--accent)' }}
          aria-hidden="true"
        />
        <div className="min-w-0 flex-1" data-tag-item={it.id}>
          <a
            href={it.url}
            target="_blank"
            rel="noopener noreferrer"
            className={titleClass}
            // Senza trascinamento del link si può selezionare una parola del titolo (per taggarla)
            draggable={false}
            style={{ fontWeight: it.isRead ? 400 : 600, color: it.isRead ? 'var(--text-muted)' : 'var(--text-strong)' }}
            // Clic: prima l'anteprima, il sito si apre dal suo pulsante. Ctrl/Cmd/Maiusc + clic aprono il link
            onClick={(e) => {
              if (e.ctrlKey || e.metaKey || e.shiftKey) { setRead(it, true); return; }
              e.preventDefault();
              if (hasTextSelection()) return;
              setCursorId(it.id);
              openPreview(it);
            }}
            onAuxClick={(e) => { if (e.button === 1) setRead(it, true); }}
          >
            {!it.isRead && <span className="sr-only">Non letto: </span>}
            <KindIcon item={it} />
            {it.title}
          </a>
          {/* Fuori dal link: il titolo può essere troncato a una riga, la traduzione no */}
          {titleTr(it.title)}
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mt-0.5 text-xs text-fg-faint">
            {!nested && <>
              {activeSource === it.sourceId
                ? <span>{it.source.name}</span>
                : (
                  <a href={updatesHref({ source: it.sourceId, site: null, category: null, unread: false, q: '' })} className="source-link" onClick={(e) => openSourceOf(e, it)} title={`Tutti gli articoli di ${it.source.name}`}>
                    {it.source.name}
                  </a>
                )}
              <button
                type="button"
                className={`item-star ${mustReadIds.has(it.sourceId) ? 'must-read-on' : ''}`}
                onClick={(e) => { e.stopPropagation(); void toggleMustRead(it.sourceId); }}
                aria-pressed={mustReadIds.has(it.sourceId)}
                aria-label={mustReadIds.has(it.sourceId) ? `${it.source.name}: togli da “Da non perdere”` : `${it.source.name}: da non perdere`}
                title={mustReadIds.has(it.sourceId) ? 'Da non perdere: clic per togliere' : 'Da non perdere: i suoi articoli in cima alla Rivista finché non li leggi'}
              >
                <Star size={11} aria-hidden="true" fill={mustReadIds.has(it.sourceId) ? 'currentColor' : 'none'} />
              </button>
              <span aria-hidden="true">·</span>
            </>}
            <time dateTime={it.listedAt} className="tabular-nums">{fmtTime.format(new Date(it.listedAt))}</time>
            {it.kind === 'UPDATED' && <span style={{ color: 'var(--warning)' }}>· aggiornato</span>}
            {it.matchedTerms.map((t) => <span key={t} className="chip">{t}</span>)}
            <ItemTags itemId={it.id} tags={it.tags} onOpen={openChip} onRemoved={() => {}} />
            {it.savedBookmarkId && <span style={{ color: 'var(--success)' }}>· salvato</span>}
          </div>
        </div>
        <span className="row-actions">
          <button type="button" className="icon-btn hide-mobile" onClick={() => { setCursorId(it.id); openPreview(it); }} aria-label="Anteprima" title="Anteprima (p)">
            <Eye size={15} aria-hidden="true" />
          </button>
          {viewerAvailable && (
            <a href={viewerItemHref(it.id, pageHref(it.id))} className="icon-btn hide-mobile" onClick={(e) => openInViewer(e, it)} aria-label="Apri nel viewer remoto" title="Apri nel viewer remoto">
              <MonitorSmartphone size={15} aria-hidden="true" />
            </a>
          )}
          <span className="hide-mobile inline-flex">
            <ProxyOpenButton url={it.url} onOpen={() => setRead(it, true)} />
          </span>
          <button
            type="button"
            className="icon-btn"
            onClick={() => setRead(it, !it.isRead)}
            aria-label={it.isRead ? 'Segna come non letto' : 'Segna come letto'}
            title={it.isRead ? 'Segna come non letto' : 'Segna come letto'}
          >
            {it.isRead ? <Circle size={15} aria-hidden="true" /> : <Check size={15} aria-hidden="true" />}
          </button>
          {!it.savedBookmarkId && (
            <button type="button" className="icon-btn hide-mobile" onClick={() => save(it)} aria-label="Salva tra i segnalibri" title="Salva tra i segnalibri">
              <BookmarkPlus size={15} aria-hidden="true" />
            </button>
          )}
          <button type="button" className="icon-btn" onClick={() => hide(it)} aria-label="Nascondi" title="Nascondi">
            <EyeOff size={15} aria-hidden="true" />
          </button>
        </span>
      </li>
    );
  }

  function renderGroup(g: ItemGroup, day: string) {
    if (g.items.length === 1) return renderItem(g.items[0]);
    const id = `${day}|${g.key}`;
    const open = expanded.has(id);
    const unread = g.items.filter((i) => !i.isRead);
    const target = groupTarget(g);
    const sourceNames = [...new Set(g.items.map((i) => i.source.name))];
    const count = g.digest
      ? `${g.items.length} novità del giorno`
      : g.thread
        ? `${g.items.length} nuovi post`
        : `${g.items.length} volte`;
    return (
      <li key={g.key} style={{ borderTop: '1px solid var(--border)' }}>
        <div
          data-row={id}
          className={`bookmark-item ${cursorId === id ? 'kbd-cursor' : ''} ${previewId === target.id ? 'is-previewed' : ''}`}
          style={{ padding: rowPad, alignItems: 'flex-start' }}
          onClick={(e) => {
            if ((e.target as HTMLElement).closest('a, button')) return;
            setCursorId(id);
            openPreview(target);
          }}
        >
          <span
            className="mt-1.5 shrink-0 rounded-full"
            style={{ width: 7, height: 7, background: unread.length > 0 ? 'var(--accent)' : 'transparent' }}
            aria-hidden="true"
          />
          <div className="min-w-0 flex-1">
            <a
              href={target.url}
              target="_blank"
              rel="noopener noreferrer"
              className={titleClass}
              style={{ fontWeight: unread.length > 0 ? 600 : 400, color: unread.length > 0 ? 'var(--text-strong)' : 'var(--text-muted)' }}
              onClick={(e) => {
                if (e.ctrlKey || e.metaKey || e.shiftKey) { setReadMany(g.items, true); return; }
                e.preventDefault();
                setCursorId(id);
                openPreview(target);
              }}
              onAuxClick={(e) => { if (e.button === 1) setReadMany(g.items, true); }}
            >
              {g.digest && <Newspaper size={13} className="inline mr-1.5 -mt-0.5 text-fg-faint" aria-hidden="true" />}
              {g.thread && <MessagesSquare size={13} className="inline mr-1.5 -mt-0.5 text-fg-faint" aria-hidden="true" />}
              {!g.digest && !g.thread && <KindIcon item={target} />}
              {g.title}
            </a>
            {!g.digest && titleTr(g.title)}
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mt-0.5 text-xs text-fg-faint">
              <button
                type="button"
                className="pill"
                style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 2 }}
                aria-expanded={open}
                onClick={() => toggleGroup(id)}
              >
                <ChevronRight size={12} aria-hidden="true" style={{ transform: open ? 'rotate(90deg)' : undefined, transition: 'transform .12s' }} />
                {count}{unread.length > 0 && unread.length < g.items.length && <> · {unread.length} da leggere</>}
              </button>
              <span>{sourceNames.join(', ')}</span>
              <span aria-hidden="true">·</span>
              <time dateTime={g.items[0].listedAt} className="tabular-nums">
                {fmtTime.format(new Date(g.items[g.items.length - 1].listedAt))}–{fmtTime.format(new Date(g.items[0].listedAt))}
              </time>
            </div>
          </div>
          <span className="row-actions">
            <button type="button" className="icon-btn hide-mobile" onClick={() => { setCursorId(id); openPreview(target); }} aria-label="Anteprima" title={g.thread ? 'Anteprima del primo post da leggere (p)' : 'Anteprima (p)'}>
              <Eye size={15} aria-hidden="true" />
            </button>
            {viewerAvailable && (
              <a
                href={viewerItemHref(target.id, pageHref(id))}
                className="icon-btn hide-mobile"
                onClick={(e) => openInViewer(e, target)}
                aria-label="Apri nel viewer remoto"
                title={g.thread ? 'Apri nel viewer il primo post da leggere' : 'Apri nel viewer remoto'}
              >
                <MonitorSmartphone size={15} aria-hidden="true" />
              </a>
            )}
            <span className="hide-mobile inline-flex">
              <ProxyOpenButton url={target.url} onOpen={() => setReadMany(g.items, true)} />
            </span>
            <button
              type="button"
              className="icon-btn"
              onClick={() => setReadMany(g.items, unread.length > 0)}
              aria-label={unread.length > 0 ? 'Segna tutti come letti' : 'Segna tutti come non letti'}
              title={unread.length > 0 ? 'Segna tutti come letti' : 'Segna tutti come non letti'}
            >
              {unread.length > 0 ? <CheckCheck size={15} aria-hidden="true" /> : <Circle size={15} aria-hidden="true" />}
            </button>
            <button type="button" className="icon-btn" onClick={() => hideMany(g.items)} aria-label="Nascondi tutti" title="Nascondi tutti">
              <EyeOff size={15} aria-hidden="true" />
            </button>
          </span>
        </div>
        {open && <ul style={{ listStyle: 'none' }}>{g.items.map((it) => renderItem(it, true))}</ul>}
      </li>
    );
  }

  /* ── Render ──────────────────────────────────────────────────────────────── */
  return (
    <div className={previewItem ? 'has-preview' : undefined}>
      <div ref={barRef} className="updates-bar">
      <div className="toolbar">
        <h1 className="page-title mr-2">Aggiornamenti</h1>
        <div className="tabs" role="tablist" aria-label="Filtro">
          <button type="button" role="tab" className="tab" aria-selected={!onlyUnread} onClick={() => setOnlyUnread(false)}>Tutti</button>
          <button type="button" role="tab" className="tab" aria-selected={onlyUnread} onClick={() => setOnlyUnread(true)}>Non letti</button>
        </div>
        <Link href={magazineHref} className="btn btn-secondary btn-sm" title={magazineCategory ? `Rivista di «${magazineCategory === NO_CATEGORY ? 'Senza categoria' : magazineCategory}»` : 'Rivista: pochi aggiornamenti per fonte, divisi per categoria'}>
          <Newspaper size={14} aria-hidden="true" />
          <span>Rivista</span>
        </Link>
        <Link href="/updates/papers" className="btn btn-secondary btn-sm" title="Paper: abstract e PDF, senza riassunto automatico">
          <GraduationCap size={14} aria-hidden="true" />
          <span>Paper</span>
        </Link>
        <Link href="/updates/cerca" className="btn btn-secondary btn-sm" title="Cerca: motore di ricerca sul web e nel tuo archivio, con risposta sintetica">
          <Search size={14} aria-hidden="true" />
          <span>Cerca</span>
        </Link>
        <div className="kind-toggles" role="group" aria-label="Tipi di fonte">
          {KIND_TOGGLES.map(({ kind, label, Icon }) => {
            // In una categoria (scelta o della fonte aperta) l'interruttore vale per quella
            const chosen = activeSource ? (sources ?? []).find((x) => x.id === activeSource) : undefined;
            const cat = activeCategory && activeCategory !== NO_CATEGORY ? activeCategory : chosen?.category ?? null;
            const on = !isTypeOff(offKinds, kind, cat);
            const where = cat && !offKinds.has(kind) ? ` in “${cat}”` : ' ovunque';
            // Fuori da una categoria: spento solo in alcune categorie
            const partialIn = !cat && on ? [...offKinds].filter((k) => k.startsWith(`${kind}|`)).map((k) => k.slice(kind.length + 1)) : [];
            return (
              <button
                key={kind}
                type="button"
                className={`kind-toggle ${partialIn.length ? 'is-partial' : ''}`}
                aria-pressed={on}
                onClick={() => toggleKind(kind, cat)}
                title={partialIn.length ? `${label} spenti in: ${partialIn.join(', ')}. Clic per spegnerli ovunque` : on ? `Spegni ${label.toLowerCase()}${where}: i loro aggiornamenti non si vedono (ma si continuano a controllare)` : `Riaccendi ${label.toLowerCase()}${where}`}
              >
                <Icon size={14} aria-hidden="true" />
                <span>{label}</span>
              </button>
            );
          })}
        </div>
        {(() => {
          // Il menu Categoria dice il filtro attivo sulla colonna Fonti; il menu Fonte, con una
          // fonte scelta da "tutte", elenca quelle della sua categoria
          const chosen = activeSource ? sourceList.find((x) => x.id === activeSource) : undefined;
          const filterCategory = activeCategory ?? scopeCategory;
          const shownCategory = filterCategory ?? (chosen ? chosen.category ?? NO_CATEGORY : null);
          const inCategory = sourceList
            .filter((x) => !shownCategory || (x.category ?? NO_CATEGORY) === shownCategory)
            .sort((a, b) => a.name.localeCompare(b.name, 'it'));
          return (
            // Su telefono con la colonna Fonti aperta i menu a tendina la ripeterebbero
            <div className={`list-filters ${layout.sidebarOpen ? 'hide-mobile' : ''}`}>
              {hasCategories && (
                <>
                  <label htmlFor="category-filter" className="sr-only">Categoria</label>
                  <select
                    id="category-filter"
                    className="input list-filter"
                    value={filterCategory ?? ''}
                    onChange={(e) => (e.target.value ? selectCategory(e.target.value) : selectSource(null))}
                  >
                    <option value="">Tutte le categorie</option>
                    {categoryNames.map((c) => <option key={c} value={c}>{c}</option>)}
                    {sections.some((sec) => sec.category === null) && <option value={NO_CATEGORY}>Senza categoria</option>}
                  </select>
                </>
              )}
              {sourceList.length > 1 && (
                <>
                  <label htmlFor="source-filter" className="sr-only">Fonte</label>
                  <select
                    id="source-filter"
                    className="input list-filter"
                    value={chosen?.id ?? ''}
                    onChange={(e) => {
                      if (e.target.value) selectSource(e.target.value);
                      // "Tutte le fonti": si resta nella categoria in cui si era
                      else if (shownCategory) selectCategory(shownCategory);
                      else selectSource(null);
                    }}
                  >
                    <option value="">{shownCategory ? `Tutte le fonti (${inCategory.length})` : 'Tutte le fonti'}</option>
                    {inCategory.map((x) => <option key={x.id} value={x.id}>{sourceKindMark(x)}{x.name}</option>)}
                  </select>
                </>
              )}
              {hasFilters && (
                <button type="button" className="btn btn-ghost list-filter-reset" onClick={resetFilters} title="Mostra tutti gli aggiornamenti di tutte le fonti">
                  <FilterX size={15} aria-hidden="true" /> <span>Azzera filtri</span>
                </button>
              )}
            </div>
          );
        })()}
        <div className="flex-1" />
        <button
          type="button"
          className="btn btn-secondary"
          onClick={syncAll}
          disabled={syncing}
          aria-label="Sincronizza ora tutte le fonti"
          title="Controlla subito tutte le fonti attive"
        >
          <RefreshCw size={15} aria-hidden="true" className={syncing ? 'animate-spin' : undefined} />
          <span className="hidden sm:inline">{syncing ? 'Sincronizzo…' : 'Sincronizza ora'}</span>
        </button>
        <button
          type="button"
          className="icon-btn"
          onClick={() => setShowNotifications(true)}
          aria-label="Notifiche"
          title="Notifiche: Telegram, parole chiave, riepilogo"
        >
          <Bell size={16} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="icon-btn hidden md:inline-flex"
          onClick={() => setShowShortcuts(true)}
          aria-label="Scorciatoie da tastiera"
          title="Scorciatoie da tastiera (?)"
        >
          <Keyboard size={16} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="icon-btn"
          onClick={() => updateLayout({ sidebarOpen: !layout.sidebarOpen })}
          aria-pressed={layout.sidebarOpen}
          aria-label={layout.sidebarOpen ? 'Nascondi le fonti' : 'Mostra le fonti'}
          title={layout.sidebarOpen ? 'Nascondi le fonti' : 'Mostra le fonti'}
        >
          {layout.sidebarOpen ? <PanelLeftClose size={16} aria-hidden="true" /> : <PanelLeftOpen size={16} aria-hidden="true" />}
        </button>
        <div className="relative" ref={layoutMenuRef}>
          <button
            type="button"
            className="icon-btn"
            aria-haspopup="menu"
            aria-expanded={layoutMenuOpen}
            aria-label="Layout della pagina"
            title="Layout"
            onClick={() => setLayoutMenuOpen((o) => !o)}
          >
            <SlidersHorizontal size={16} aria-hidden="true" />
          </button>
          {layoutMenuOpen && (
            <div className="menu menu-sheet right-0 mt-2" role="menu" style={{ minWidth: 250 }}>
              {([
                ['sidebarOpen', 'Mostra la colonna Fonti'],
                ['wrapSourceNames', 'Nomi delle fonti completi'],
                ['fullWidth', 'Usa tutta la larghezza'],
                ['wrapTitles', 'Titoli completi su più righe'],
                ['compact', 'Vista compatta'],
                ['groupSimilar', 'Accorpa aggiornamenti uguali'],
              ] as const).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={layout[k]}
                  className="menu-item"
                  onClick={() => updateLayout({ [k]: !layout[k] })}
                >
                  <Check size={15} aria-hidden="true" style={{ opacity: layout[k] ? 1 : 0 }} /> {label}
                </button>
              ))}
              <div className="menu-sep" />
              <button
                type="button"
                role="menuitem"
                className="menu-item"
                onClick={() => updateLayout({ sidebarWidth: SIDEBAR_DEFAULT, sidebarHeight: null, mobileSourcesHeight: null })}
                disabled={layout.sidebarWidth === SIDEBAR_DEFAULT && layout.sidebarHeight == null && layout.mobileSourcesHeight == null}
              >
                <span style={{ width: 15 }} aria-hidden="true" /> Dimensioni fonti predefinite
              </button>
            </div>
          )}
        </div>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={readAll}
          disabled={!!searchQ}
          aria-label="Segna tutto come letto"
          title={searchQ ? 'Non disponibile durante la ricerca' : undefined}
        >
          <CheckCheck size={15} aria-hidden="true" /> <span className="hidden sm:inline">Segna tutto letto</span>
        </button>
        <button type="button" className="btn btn-primary" onClick={openWizard}>
          <Plus size={15} aria-hidden="true" /> Fonte
        </button>
      </div>
      </div>

      {/* Su telefono, con le Fonti aperte: schermo diviso Fonti / aggiornamenti (vedi .updates-split) */}
      <div
        ref={splitRef}
        className={`updates-split ${layout.sidebarOpen ? 'has-sources' : ''} flex flex-col md:flex-row gap-4 md:gap-0 px-4 pb-10 mx-auto items-start`}
        style={{
          maxWidth: layout.fullWidth ? 'none' : 1400,
          ...(layout.mobileSourcesHeight != null && { '--sources-h': `${layout.mobileSourcesHeight}px` }),
        } as React.CSSProperties}
      >
        {/* ── Fonti ──────────────────────────────────────────────────────── */}
        {layout.sidebarOpen && (<>
        <div
          ref={sourcesPaneRef}
          className="sources-pane w-full md:w-[var(--sources-w)] md:shrink-0 flex items-stretch md:sticky"
          style={{ top: 'calc(var(--header-h) + var(--bar-h) + 12px)', '--sources-w': `${layout.sidebarWidth}px` } as React.CSSProperties}
        >
        <div className="flex-1 min-w-0">
        <nav aria-label="Fonti" className="card overflow-hidden">
          <div className="card-header flex items-center">
            <span className="flex-1">Fonti</span>
            <button
              type="button"
              className={`icon-btn icon-btn-sm ${onlyStarred ? 'must-read-on is-active' : ''}`}
              onClick={toggleOnlyStarred}
              aria-pressed={onlyStarred}
              aria-label={onlyStarred ? 'Mostra tutte le fonti' : 'Solo le fonti da non perdere'}
              title={onlyStarred ? 'Filtro stella attivo: solo le fonti da non perdere e i loro aggiornamenti. Clic per vedere tutto' : 'Solo le fonti da non perdere (★) e i loro aggiornamenti'}
            >
              <Star size={14} aria-hidden="true" fill={onlyStarred ? 'currentColor' : 'none'} />
            </button>
            <div className="relative" ref={sortMenuRef}>
              <button
                type="button"
                className="icon-btn icon-btn-sm"
                aria-haspopup="menu"
                aria-expanded={sortMenuOpen}
                aria-label="Ordina e organizza le fonti"
                title={`Ordina: ${SORTS.find((x) => x.value === sortMode)?.label}`}
                onClick={() => setSortMenuOpen((o) => !o)}
              >
                <ArrowUpDown size={14} aria-hidden="true" />
              </button>
              {sortMenuOpen && (
                <div className="menu menu-sheet right-0 mt-2" role="menu" style={{ minWidth: 230 }}>
                  <div className="px-2.5 py-1.5 text-xs text-fg-faint">Ordina le fonti</div>
                  {SORTS.map((o) => (
                    <button
                      key={o.value}
                      type="button"
                      role="menuitemradio"
                      aria-checked={sortMode === o.value}
                      className="menu-item"
                      onClick={() => { updateLayout({ sourceSort: o.value }); setSortMenuOpen(false); }}
                    >
                      <Check size={15} aria-hidden="true" style={{ opacity: sortMode === o.value ? 1 : 0 }} /> {o.label}
                    </button>
                  ))}
                  <div className="menu-sep" />
                  <button type="button" role="menuitem" className="menu-item" onClick={newCategory}>
                    <FolderPlus size={15} aria-hidden="true" /> Nuova categoria…
                  </button>
                </div>
              )}
            </div>
            <button
              type="button"
              className="icon-btn icon-btn-sm"
              onClick={() => updateLayout({ sidebarOpen: false })}
              aria-label="Nascondi le fonti"
              title="Nascondi le fonti"
            >
              <PanelLeftClose size={14} aria-hidden="true" />
            </button>
          </div>
          <div className="source-search">
            <Search size={14} className="text-fg-faint shrink-0" aria-hidden="true" />
            <label htmlFor="source-search" className="sr-only">Cerca tra le fonti</label>
            <input
              ref={sourceSearchRef}
              id="source-search"
              type="search"
              name="source-search"
              autoComplete="off"
              spellCheck={false}
              placeholder="Cerca fonte…  ( / )"
              value={sourceQuery}
              onChange={(e) => setSourceQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') { setSourceQuery(''); e.currentTarget.blur(); }
                // Invio apre la prima fonte trovata
                if (e.key === 'Enter') {
                  const first = visibleGroups[0];
                  if (!first && visibleSections[0]?.category) selectCategory(visibleSections[0].category);
                  if (first) {
                    if (first.sources.length === 1) selectSource(first.sources[0].id); else selectSite(first.site);
                  }
                }
              }}
            />
            {sourceQuery && (
              <button type="button" className="icon-btn icon-btn-sm" onClick={() => { setSourceQuery(''); sourceSearchRef.current?.focus(); }} aria-label="Cancella ricerca">
                <X size={13} aria-hidden="true" />
              </button>
            )}
          </div>
          <ul
            ref={sourceListRef}
            className={`source-list py-1 overflow-y-auto md:max-h-[calc(100vh-200px-var(--bar-h))] ${layout.sidebarHeight == null ? 'max-h-[40vh]' : ''}`}
            style={{ listStyle: 'none', height: layout.sidebarHeight ?? undefined }}
          >
            <li>
              <button
                type="button"
                className="bookmark-item w-full text-left"
                style={{ border: 'none', font: 'inherit', cursor: 'pointer' }}
                aria-current={activeSource === null && activeSite === null && activeCategory === null ? 'true' : undefined}
                onClick={() => selectSource(null)}
              >
                <span className="bookmark-title">Tutte le fonti</span>
                {totalUnread > 0 && <span className="badge">{totalUnread}</span>}
              </button>
            </li>
            {sideSections.map((sec) => {
              const catKey = sec.category ?? NO_CATEGORY;
              const catCollapsed = hasCategories && !query && layout.collapsedCategories.includes(catKey);
              const dropKey = `c:${catKey}`;
              return (
                <li key={catKey}>
                  {hasCategories && (
                    <div
                      className={`bookmark-item category-row ${dropTarget === dropKey ? 'drop-into' : ''}`}
                      aria-current={activeCategory === catKey ? 'true' : undefined}
                      {...dropProps(dropKey, (ids) => moveSources(ids, null, sec.category))}
                    >
                      <button
                        type="button"
                        className="icon-btn icon-btn-sm shrink-0"
                        onClick={() => toggleCategory(catKey)}
                        aria-expanded={!catCollapsed}
                        aria-label={catCollapsed ? `Mostra ${sec.category ?? 'le fonti senza categoria'}` : `Nascondi ${sec.category ?? 'le fonti senza categoria'}`}
                        title={catCollapsed ? 'Espandi' : 'Comprimi'}
                      >
                        {catCollapsed ? <ChevronRight size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
                      </button>
                      <button
                        type="button"
                        className="flex items-center gap-2 flex-1 min-w-0 text-left"
                        style={{ border: 'none', background: 'none', font: 'inherit', color: 'inherit', cursor: 'pointer', padding: 0 }}
                        onClick={() => selectCategory(catKey)}
                        title={sec.category ? `Tutti gli aggiornamenti di “${sec.category}”` : 'Fonti senza categoria'}
                      >
                        <Folder size={14} className="shrink-0 text-fg-faint" aria-hidden="true" />
                        <span className="bookmark-title text-xs font-semibold uppercase tracking-wider">{sec.category ?? 'Senza categoria'}</span>
                        {sec.category && hiddenCats.has(sec.category) && (
                          <EyeOff size={12} className="shrink-0 text-fg-faint" aria-label="Esclusa da Tutte le fonti" />
                        )}
                        <span className="text-xs text-fg-faint tabular-nums shrink-0 normal-case">{sec.count} {sec.count === 1 ? 'fonte' : 'fonti'}</span>
                        {sec.unread > 0 && <span className="badge badge-soft">{sec.unread}</span>}
                      </button>
                      {sec.category && (
                        <span className="row-actions">
                          <button
                            type="button"
                            className="icon-btn icon-btn-sm"
                            onClick={() => toggleHiddenFromAll(sec.category!)}
                            aria-pressed={hiddenCats.has(sec.category)}
                            aria-label={hiddenCats.has(sec.category) ? `Mostra ${sec.category} in Tutte le fonti` : `Escludi ${sec.category} da Tutte le fonti`}
                            title={hiddenCats.has(sec.category) ? 'Mostra in Tutte le fonti' : 'Escludi da Tutte le fonti (resta visibile qui)'}
                          >
                            {hiddenCats.has(sec.category) ? <Eye size={13} aria-hidden="true" /> : <EyeOff size={13} aria-hidden="true" />}
                          </button>
                          <button type="button" className="icon-btn icon-btn-sm" onClick={() => renameCategory(sec.category!)} aria-label={`Rinomina ${sec.category}`} title="Rinomina">
                            <Pencil size={13} aria-hidden="true" />
                          </button>
                          <button type="button" className="icon-btn icon-btn-sm" onClick={() => removeCategory(sec.category!)} aria-label={`Togli la categoria ${sec.category}`} title="Togli la categoria (le fonti restano)">
                            <X size={13} aria-hidden="true" />
                          </button>
                          <button type="button" className="icon-btn icon-btn-sm icon-btn-danger" onClick={() => deleteCategory(sec.category!)} aria-label={`Elimina la categoria ${sec.category} con fonti e aggiornamenti`} title="Elimina categoria (fonti + aggiornamenti)">
                            <Trash2 size={13} aria-hidden="true" />
                          </button>
                        </span>
                      )}
                    </div>
                  )}
                  {!catCollapsed && sec.groups.length === 0 && (
                    <p className="px-3.5 py-2 text-xs text-fg-faint" style={{ paddingLeft: 36 }}>Trascina qui le fonti</p>
                  )}
                  {!catCollapsed && sec.groups.length > 0 && (
                    <ul style={{ listStyle: 'none' }} aria-label={sec.category ?? (hasCategories ? 'Senza categoria' : undefined)}>
                      {sec.groups.map((g) => renderSiteGroup(g, sec.category, hasCategories ? 14 : 0))}
                    </ul>
                  )}
                </li>
              );
            })}
            {sideShown < visibleGroups.length && (
              <li ref={sideSentinelRef} className="px-3.5 py-2 text-xs text-fg-faint">Altre fonti…</li>
            )}
            {onlyStarred && !query && visibleSections.length === 0 && (sources?.length ?? 0) > 0 && (
              <li className="px-3.5 py-2.5 text-xs text-fg-muted">
                <p>{scopeCategory ? `Nessuna fonte da non perdere in “${scopeCategory === NO_CATEGORY ? 'Senza categoria' : scopeCategory}”.` : 'Nessuna fonte da non perdere.'} Tocca ☆ accanto a una fonte per aggiungerla.</p>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {(scopeCategory || activeCategory) && (
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => { setScopeCategory(null); setActiveCategory(null); setActiveSource(null); setActiveSite(null); }}>Tutte le categorie</button>
                  )}
                  <button type="button" className="btn btn-secondary btn-sm" onClick={toggleOnlyStarred}>Togli il filtro ★</button>
                </div>
              </li>
            )}
            {query && visibleSections.length === 0 && (
              <li className="px-3.5 py-2.5 text-xs text-fg-muted">Nessuna fonte corrisponde a “{sourceQuery.trim()}”.</li>
            )}
            {sources?.length === 0 && (
              <li className="px-3.5 py-2.5 text-xs text-fg-muted">Nessuna fonte. Aggiungine una con “Fonte”.</li>
            )}
          </ul>
          <ResizeHandle
            vertical={false}
            className="hidden md:flex"
            label="Altezza dell'elenco fonti"
            value={layout.sidebarHeight ?? sourceListRef.current?.clientHeight ?? 400}
            min={LIST_MIN_HEIGHT}
            max={LIST_MAX_HEIGHT}
            onChange={(h) => updateLayout({ sidebarHeight: clampHeight(h) })}
            onReset={() => updateLayout({ sidebarHeight: null })}
          />
        </nav>
        </div>
        <ResizeHandle
          vertical
          className="hidden md:flex"
          label="Larghezza della colonna Fonti"
          value={layout.sidebarWidth}
          min={SIDEBAR_MIN}
          max={SIDEBAR_MAX}
          onChange={(w) => updateLayout({ sidebarWidth: clampWidth(w) })}
          onReset={() => updateLayout({ sidebarWidth: SIDEBAR_DEFAULT })}
        />
        </div>
        {/* Telefono: più spazio alle Fonti = meno agli aggiornamenti, e viceversa */}
        <ResizeHandle
          vertical={false}
          className="split-handle md:hidden"
          label="Spazio tra Fonti e aggiornamenti"
          value={layout.mobileSourcesHeight ?? sourcesPaneRef.current?.offsetHeight ?? 300}
          min={SPLIT_MIN}
          max={splitMax()}
          onChange={(h) => updateLayout({ mobileSourcesHeight: Math.round(Math.min(splitMax(), Math.max(SPLIT_MIN, h))) })}
          onReset={() => updateLayout({ mobileSourcesHeight: null })}
        />
        </>)}

        {/* ── Timeline ───────────────────────────────────────────────────── */}
        <section className="timeline-pane flex-1 min-w-0 w-full" aria-label="Elementi">
          <div className="card source-search item-search mb-4" role="search">
            <Search size={15} className="text-fg-faint shrink-0" aria-hidden="true" />
            <label htmlFor="item-search" className="sr-only">Cerca {searchScope}</label>
            <input
              ref={itemSearchRef}
              id="item-search"
              type="search"
              name="item-search"
              autoComplete="off"
              spellCheck={false}
              enterKeyHint="search"
              placeholder={`Cerca una frase ${searchScope}, "tra virgolette" se esatta…  ( f )`}
              value={itemQuery}
              onChange={(e) => setItemQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') { setItemQuery(''); setSearchQ(''); e.currentTarget.blur(); }
                // Invio cerca subito, senza aspettare
                if (e.key === 'Enter') { setSearchQ(itemQuery.trim()); e.currentTarget.blur(); }
              }}
            />
            {itemQuery && (
              <button type="button" className="icon-btn icon-btn-sm" onClick={() => { setItemQuery(''); setSearchQ(''); itemSearchRef.current?.focus(); }} aria-label="Cancella ricerca">
                <X size={13} aria-hidden="true" />
              </button>
            )}
          </div>
          <SearchChips active={activeTag?.id ?? null} onPick={openChip} />
          {activeSource && !searchQ && !activeTag && (
            <WeekList sourceId={activeSource} onOpen={openPreview} />
          )}
          {/* Panoramica dei siti con aggiornamenti, per categoria: solo al livello "tutti" (nessun
              filtro attivo), così non duplica il contesto quando si sta già guardando qualcosa. */}
          {!activeSource && !activeSite && !activeCategory && !scopeCategory && !activeTag && !searchQ && overview.length > 0 && (
            <div className="card px-3 py-3 mb-4">
              <button
                type="button"
                className="flex items-center gap-2 w-full text-left"
                style={{ border: 'none', background: 'none', font: 'inherit', color: 'inherit', cursor: 'pointer', padding: 0 }}
                onClick={() => setOverviewOpen((v) => !v)}
                aria-expanded={overviewOpen}
              >
                {overviewOpen ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
                <span className="text-xs font-semibold uppercase tracking-wider">Siti con aggiornamenti</span>
                <span className="badge badge-soft">{overviewTotal}</span>
              </button>
              {overviewOpen && (
                <div className="mt-3 flex flex-col gap-3">
                  {overview.map((sec) => (
                    <div key={sec.key}>
                      {hasCategories && (
                        <button
                          type="button"
                          className="inline-flex items-center gap-1.5 mb-1.5 text-fg-muted"
                          style={{ border: 'none', background: 'none', font: 'inherit', cursor: 'pointer', padding: 0 }}
                          onClick={() => selectCategory(sec.key)}
                          title={`Tutti gli aggiornamenti di ${sec.label}`}
                        >
                          <span className="text-xs font-semibold uppercase tracking-wider">{sec.label}</span>
                          <span className="badge badge-soft">{sec.unread}</span>
                        </button>
                      )}
                      <div className="flex flex-wrap gap-2">
                        {sec.sites.map((g) => (
                          <button
                            key={g.site}
                            type="button"
                            className="pill"
                            style={{ cursor: 'pointer' }}
                            onClick={() => selectSite(g.site)}
                            title={`Vai agli aggiornamenti di ${g.site}`}
                            translate="no"
                          >
                            <SiteIcon site={g.site} />
                            <span className="truncate" style={{ maxWidth: '12rem' }}>{g.site}</span>
                            <span className="badge badge-soft">{g.unread}</span>
                          </button>
                        ))}
                        {sec.rest > 0 && (
                          <button
                            type="button"
                            className="text-xs text-fg-muted"
                            style={{ border: 'none', background: 'none', font: 'inherit', cursor: 'pointer', padding: '4px 2px' }}
                            onClick={() => selectCategory(sec.key)}
                            title={`Apri ${sec.label}`}
                          >
                            Altri {sec.rest}
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
          {activeTag && !loading && (
            <p className="text-xs text-fg-muted mx-1 -mt-1 mb-3" role="status">
              {total === 0 ? 'Nessun articolo' : total === 1 ? '1 articolo' : `${total} articoli`} con «{activeTag.name}» o col tag #{activeTag.name} {searchScope === 'in tutti gli aggiornamenti' ? 'in tutte le fonti' : searchScope}
              {onlyUnread && ' (solo non letti)'}
              {searchConcepts.length > 0 && (
                <span className="block mt-0.5" translate="no">Cercato: {searchConcepts.map((c) => c.join(' / ')).join(' + ')}</span>
              )}
            </p>
          )}
          {searchQ && !activeTag && !loading && (
            <p className="text-xs text-fg-muted mx-1 -mt-2 mb-3" role="status">
              {total === 0 ? 'Nessun risultato' : total === 1 ? '1 risultato' : `${total} risultati`} per «{searchQ}» {searchScope === 'in tutti gli aggiornamenti' ? 'in tutte le fonti' : searchScope}
              {onlyUnread && ' (solo non letti)'}
              {searchPartial && total > 0 && ' · nessuno contiene tutte le parole: ecco quelli che ne hanno la maggior parte'}
              {searchConcepts.length > 0 && (
                <span className="block mt-0.5" translate="no">Cercato: {searchConcepts.map((c) => c.join(' / ')).join(' + ')}</span>
              )}
            </p>
          )}
          {domainMoves.map((m) => (
            <div key={m.id} className="card flex flex-wrap items-center gap-3 px-4 py-3 mb-4" role="status" style={{ borderColor: 'var(--warning)' }}>
              <ArrowRightLeft size={16} className="shrink-0" style={{ color: 'var(--warning)' }} aria-hidden="true" />
              <div className="flex-1 min-w-[220px] text-sm">
                <p>
                  <strong translate="no">{m.oldHost}</strong> sembra essersi spostato su{' '}
                  <a href={`https://${m.newHost}/`} target="_blank" rel="noopener noreferrer" className="underline text-accent-text" translate="no">{m.newHost}</a>
                  {m.reason === 'REDIRECT' ? ': il sito ora rimanda lì.' : m.reason === 'DNS' ? ': il vecchio dominio non esiste più e il nuovo ha lo stesso nome.' : '.'}
                </p>
                <p className="text-xs text-fg-muted mt-0.5">
                  Da aggiornare: {m.sources.length} {m.sources.length === 1 ? 'fonte' : 'fonti'}
                  {m.bookmarkCount > 0 && <> e {m.bookmarkCount} {m.bookmarkCount === 1 ? 'segnalibro' : 'segnalibri'}</>}
                  {m.sources.length > 0 && <> ({m.sources.map((x) => x.name).join(' · ')})</>}.
                  {m.reason === 'DNS' && ' Apri il nuovo sito per controllare che sia quello giusto.'}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button type="button" className="btn btn-sm btn-primary" onClick={() => applyMove(m)} disabled={movingId !== null}>
                  {movingId === m.id ? 'Aggiorno…' : 'Aggiorna'}
                </button>
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => dismissMove(m)} disabled={movingId !== null}>Ignora</button>
              </div>
            </div>
          ))}
          {expiredCreds.map((c) => (
            <div key={c.id} className="alert-error flex flex-wrap items-center gap-3 mb-4" role="alert">
              <KeyRound size={16} className="shrink-0" aria-hidden="true" />
              <span className="flex-1 min-w-[200px]">
                L&apos;accesso a <strong translate="no">{c.domain}</strong> è scaduto
                {c.sourceCount > 0 && <>: {c.sourceCount === 1 ? '1 fonte è ferma' : `${c.sourceCount} fonti sono ferme`}</>}.
                {' '}Rifai login nel browser e incolla il nuovo cookie.
              </span>
              <Link href={`/access?domain=${encodeURIComponent(c.domain)}`} className="btn btn-sm btn-danger">
                Aggiorna cookie
              </Link>
            </div>
          ))}
          {!current && !currentGroup && activeCategory && (
            <div className="card flex items-center gap-3 px-4 py-3 mb-4">
              <div className="min-w-0 flex-1">
                <h2 className="font-semibold text-fg-strong flex items-center gap-2">
                  <Folder size={15} className="text-fg-faint" aria-hidden="true" />
                  {activeCategory === NO_CATEGORY ? 'Senza categoria' : activeCategory}
                </h2>
                <p className="text-xs text-fg-muted mt-0.5">
                  {(() => {
                    const list = sourceList.filter((x) => (x.category ?? NO_CATEGORY) === activeCategory);
                    // Solo il numero: i nomi sono già nella colonna Fonti
                    return `${list.length} ${list.length === 1 ? 'fonte' : 'fonti'}`;
                  })()}
                </p>
                {hiddenCats.has(activeCategory) && (
                  <p className="text-xs text-fg-muted mt-1 flex items-center gap-1.5">
                    <EyeOff size={12} aria-hidden="true" /> Esclusa da Tutte le fonti: i suoi aggiornamenti si vedono solo qui
                  </p>
                )}
              </div>
              {activeCategory !== NO_CATEGORY && (
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => toggleHiddenFromAll(activeCategory)}
                  aria-pressed={hiddenCats.has(activeCategory)}
                  aria-label={hiddenCats.has(activeCategory) ? 'Mostra in Tutte le fonti' : 'Escludi da Tutte le fonti'}
                  title={hiddenCats.has(activeCategory) ? 'Mostra in Tutte le fonti' : 'Escludi da Tutte le fonti (resta visibile qui)'}
                >
                  {hiddenCats.has(activeCategory) ? <Eye size={16} aria-hidden="true" /> : <EyeOff size={16} aria-hidden="true" />}
                </button>
              )}
              {activeCategory !== NO_CATEGORY && (
                <button type="button" className="icon-btn" onClick={() => renameCategory(activeCategory)} aria-label="Rinomina categoria" title="Rinomina">
                  <Pencil size={16} aria-hidden="true" />
                </button>
              )}
              {activeCategory !== NO_CATEGORY && (
                <button type="button" className="icon-btn icon-btn-danger" onClick={() => deleteCategory(activeCategory)} aria-label="Elimina categoria con fonti e aggiornamenti" title="Elimina categoria (fonti + aggiornamenti)">
                  <Trash2 size={16} aria-hidden="true" />
                </button>
              )}
            </div>
          )}
          {currentGroup && (
            <div className="card px-4 py-3 mb-4">
              <h2 className="font-semibold text-fg-strong flex items-center gap-2" translate="no">
                <SiteIcon site={currentGroup.site} /> {currentGroup.site}
              </h2>
              <p className="text-xs text-fg-muted mt-0.5">
                {/* I nomi solo se sono pochi: oltre, basta il numero (sono nella colonna Fonti) */}
                {currentGroup.sources.length} fonti{currentGroup.sources.length <= 4 && `: ${currentGroup.sources.map((x) => x.name).join(' · ')}`}
              </p>
            </div>
          )}
          {current && (
            <div className="card flex items-center gap-3 flex-wrap px-4 py-3 mb-4">
              {/* Su schermi stretti i comandi vanno sotto invece di schiacciare il nome */}
              <div className="min-w-0 flex-1" style={{ flexBasis: 220 }}>
                <h2 className="font-semibold text-fg-strong flex items-center gap-2 min-w-0"><span className="truncate">{current.name}</span><SourceKindIcon source={current} size={14} /></h2>
                <p className="text-xs text-fg-muted">
                  {modeLabel(current.mode)} · ultimo controllo {relative(current.lastCheckedAt)} · ogni {every(current.currentIntervalMinutes)}
                  {current.filter && <> · filtro <code className="chip">{current.filter}</code></>}
                  {(currentCredential || current.status === 'ERROR') && (
                    <> · <Link href={`/access?domain=${encodeURIComponent(currentCredential?.domain ?? currentSite)}`} className="text-accent-text hover:underline">
                      {currentCredential ? 'Aggiorna cookie' : 'Aggiungi accesso'}
                    </Link></>
                  )}
                </p>
                {current.status === 'ERROR' && (
                  <p className="text-xs mt-1" style={{ color: 'var(--danger)' }}>
                    {current.lastError}{!current.isActive && ' — fonte sospesa dopo troppi errori: riattivala per riprovare.'}
                  </p>
                )}
              </div>
              <div className="flex items-center gap-0.5">
                <label className="sr-only" htmlFor="source-interval">Frequenza dei controlli</label>
                <select
                  id="source-interval"
                  name="interval"
                  className="input mr-1"
                  style={{ width: 'auto', height: 30, fontSize: 'calc(12px * var(--fs, 1))', padding: '0 8px' }}
                  value={current.intervalMinutes}
                  onChange={(e) => changeInterval(current, Number(e.target.value))}
                  title="Frequenza dei controlli"
                >
                  {[15, 30, 60, 360, 1440].map((m) => <option key={m} value={m}>ogni {every(m)}</option>)}
                </select>
                <a href={current.url} target="_blank" rel="noopener noreferrer" className="icon-btn" aria-label="Apri la pagina" title="Apri la pagina">
                  <ExternalLink size={16} aria-hidden="true" />
                </a>
                <ProxyOpenButton url={current.url} size={16} />
                {viewerAvailable && (
                  <a href={viewerSourceHref(current.id, pageHref())} className="icon-btn" aria-label="Apri la pagina nel viewer remoto" title="Apri nel viewer remoto">
                    <MonitorSmartphone size={16} aria-hidden="true" />
                  </a>
                )}
                <button
                  type="button"
                  className={`icon-btn ${current.mustRead ? 'must-read-on' : ''}`}
                  onClick={() => void toggleMustRead(current.id)}
                  aria-pressed={!!current.mustRead}
                  aria-label={current.mustRead ? 'Togli da “Da non perdere”' : 'Da non perdere'}
                  title={current.mustRead ? 'Da non perdere: clic per togliere' : 'Da non perdere: i suoi articoli in cima alla Rivista finché non li leggi'}
                >
                  <Star size={16} aria-hidden="true" fill={current.mustRead ? 'currentColor' : 'none'} />
                </button>
                <button type="button" className="icon-btn" onClick={() => setEditingSource(current)} aria-label="Modifica fonte" title="Modifica">
                  <Pencil size={16} aria-hidden="true" />
                </button>
                <button type="button" className="icon-btn" onClick={() => changeDomain(current)} disabled={movingId !== null} aria-label="Il sito ha cambiato dominio" title="Il sito ha cambiato dominio?">
                  <ArrowRightLeft size={16} aria-hidden="true" />
                </button>
                <button type="button" className="icon-btn" onClick={() => checkNow(current)} aria-label="Controlla ora" title="Controlla ora">
                  <RefreshCw size={16} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => toggleActive(current)}
                  aria-label={current.isActive ? 'Sospendi fonte' : 'Riattiva fonte'}
                  title={current.isActive ? 'Sospendi' : 'Riattiva'}
                >
                  {current.isActive ? <Pause size={16} aria-hidden="true" /> : <Play size={16} aria-hidden="true" />}
                </button>
                <button type="button" className="icon-btn icon-btn-danger" onClick={() => remove(current)} aria-label="Elimina fonte" title="Elimina fonte">
                  <Trash2 size={16} aria-hidden="true" />
                </button>
              </div>
            </div>
          )}

          {shownDays.map(({ day, groups: dayGroups }, di) => {
            // Giorno lungo (di solito "Oggi"): righe a pagine, in un riquadro che scorre da solo.
            // L'ultimo giorno caricato può continuare nelle pagine non ancora scaricate.
            const more = di === grouped.length - 1 && items.length < total;
            const pages = Math.ceil(dayGroups.length / DAY_PAGE_SIZE);
            const paged = !continuous && (pages > 1 || (more && dayGroups.length >= DAY_PAGE_SIZE));
            const cur = dayPageOf(day, dayGroups.length);
            const shown = paged ? dayGroups.slice(cur * DAY_PAGE_SIZE, (cur + 1) * DAY_PAGE_SIZE) : dayGroups;
            const from = cur * DAY_PAGE_SIZE + 1;
            return (
              <section key={day} className="mb-5" aria-label={day} data-day={day}>
                <h3 className="text-xs font-semibold uppercase tracking-wider text-fg-faint mx-1 mb-2 flex items-center gap-2">
                  <span className="flex-1">{day}</span>
                  {paged && <span className="normal-case tracking-normal font-normal tabular-nums">{dayGroups.length}{more ? '+' : ''} righe</span>}
                </h3>
                <ul className={`card overflow-hidden timeline-list ${paged ? 'day-scroll' : ''}`} style={{ listStyle: 'none' }}>
                  {shown.map((g) => renderGroup(g, day))}
                </ul>
                {paged && (
                  <nav className="day-pager" aria-label={`Pagine di ${day}`}>
                    <button type="button" className="btn btn-secondary btn-sm" disabled={cur === 0} onClick={() => goDayPage(day, cur - 1)} aria-label="Pagina precedente">
                      ‹<span className="hide-mobile"> Precedenti</span>
                    </button>
                    <span className="day-pager-info text-xs text-fg-muted tabular-nums">
                      <span className="hide-mobile">{from}–{from + shown.length - 1} di {dayGroups.length}{more ? '+' : ''} · </span>
                      pagina {cur + 1} di {pages}{more ? '+' : ''}
                    </span>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      aria-label="Pagina successiva"
                      disabled={loading || (cur >= pages - 1 && !more)}
                      onClick={() => {
                        if (cur < pages - 1) { goDayPage(day, cur + 1); return; }
                        // Ultima pagina caricata: si scarica il resto. Se la pagina non è piena resta
                        // quella (si completa sotto), altrimenti le sue righe mancanti verrebbero saltate
                        loadItems(page + 1);
                        if (shown.length >= DAY_PAGE_SIZE) goDayPage(day, cur + 1);
                      }}
                    >
                      <span className="hide-mobile">Successivi </span>›
                    </button>
                  </nav>
                )}
              </section>
            );
          })}

          {!loading && items.length === 0 && (
            <div className="empty-state card">
              {searchQ ? (
                <>
                  <p className="text-fg-strong font-medium mb-1">Nessun aggiornamento corrisponde a «{searchQ}»</p>
                  <p>{onlyUnread ? 'La ricerca è tra i non letti: prova in «Tutti».' : 'Prova con meno parole o una parola diversa.'}</p>
                </>
              ) : sourceList.length === 0 ? (
                <>
                  <p className="text-fg-strong font-medium mb-1">Nessuna fonte monitorata</p>
                  <p className="mb-4">Aggiungi un sito o un feed per vedere qui i nuovi contenuti.</p>
                  <button type="button" className="btn btn-primary" onClick={openWizard}><Plus size={15} aria-hidden="true" /> Aggiungi fonte</button>
                </>
              ) : onlyUnread ? (
                <>
                  <p className="text-fg-strong font-medium mb-1">Tutto letto</p>
                  <p>Non ci sono aggiornamenti da leggere.</p>
                </>
              ) : 'Nessun elemento ancora: il primo controllo avverrà entro un minuto.'}
            </div>
          )}
          {loading && (
            <div className="flex justify-center py-8" aria-busy="true">
              <div className="spinner" aria-label="Caricamento…" />
            </div>
          )}
          {!loading && items.length < total && (
            <div ref={loadMoreRef} className="text-center">
              <button type="button" className="btn btn-secondary" onClick={() => loadItems(page + 1)}>
                Carica altri ({total - items.length})
              </button>
            </div>
          )}
        </section>
      </div>

      {showWizard && (
        <AddSourceWizard
          sources={sourceList}
          initialUrl={wizardUrl}
          initialTitle={wizardTitle}
          bookmarkId={wizardBookmarkId}
          onClose={() => setShowWizard(false)}
          onCreated={() => { loadSources(); ui.toast('Fonte aggiunta: il primo controllo avverrà entro un minuto'); }}
        />
      )}
      {showNotifications && (
        <NotificationsModal
          sources={[...sourceList].sort(byPosition)}
          onClose={() => setShowNotifications(false)}
          onSourceUpdated={(updated) => setSources((prev) => prev && prev.map((x) => (x.id === updated.id ? { ...x, ...updated } : x)))}
        />
      )}
      {moveSaved && (
        <Modal
          title="Sposta il segnalibro salvato"
          onClose={() => setMoveSaved(null)}
          width={380}
          footer={(
            <>
              <button type="button" className="btn btn-secondary" onClick={() => setMoveSaved(null)}>Annulla</button>
              <button type="button" className="btn btn-primary" onClick={moveSavedBookmark}>Sposta</button>
            </>
          )}
        >
          <label className="block text-sm">
            <span className="text-fg-muted">Cartella</span>
            <select
              className="input mt-1 w-full"
              data-autofocus
              value={moveSaved.folderId}
              onChange={(e) => setMoveSaved({ ...moveSaved, folderId: e.target.value })}
            >
              <option value="">Senza categoria</option>
              {(() => {
                const byId = new Map(moveSaved.folders.map((f) => [f.id, f]));
                const path = (f: BookmarkFolder): string => (f.parentId && byId.has(f.parentId) ? `${path(byId.get(f.parentId)!)} / ${f.name}` : f.name);
                return moveSaved.folders
                  .map((f) => ({ id: f.id, label: path(f) }))
                  .sort((a, b) => a.label.localeCompare(b.label, 'it'))
                  .map((f) => <option key={f.id} value={f.id}>{f.label}</option>);
              })()}
            </select>
          </label>
        </Modal>
      )}
      {showShortcuts && (
        <Modal title="Scorciatoie da tastiera" onClose={() => setShowShortcuts(false)} width={420}>
          <dl className="grid gap-y-2 gap-x-4 text-sm" style={{ gridTemplateColumns: 'auto 1fr' }}>
            {SHORTCUTS.map(({ keys, label }) => (
              <div key={label} className="contents">
                <dt className="text-right whitespace-nowrap">
                  {keys.map((k, i) => (
                    <span key={k}>
                      {i > 0 && <span className="text-fg-faint text-xs mx-1">/</span>}
                      <kbd className="kbd">{k}</kbd>
                    </span>
                  ))}
                </dt>
                <dd className="text-fg-muted">{label}</dd>
              </div>
            ))}
          </dl>
        </Modal>
      )}
      {editingSource && (
        <AddSourceWizard
          key={editingSource.id}
          editing={editingSource}
          sources={sourceList}
          onClose={() => setEditingSource(null)}
          onCreated={(updated) => {
            setSources((prev) => prev && prev.map((x) => (x.id === updated.id ? { ...x, ...updated } : x)));
            loadSources();
            ui.toast('Fonte aggiornata');
          }}
        />
      )}
      {previewItem && (
        <ItemPreview
          key={previewItem.id}
          item={previewItem}
          viewerBack={pageHref(previewItem.id)}
          onClose={closePreview}
          onSave={save}
          onMarkUnread={(it) => { setRead(it, false); closePreview(); }}
          onOpenItem={openPreview}
        />
      )}
    </div>
  );
}
