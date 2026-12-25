'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { Layers, Sparkles, BookmarkPlus, Check, CheckCheck, ArrowDownWideNarrow, ArrowUpNarrowWide, ChevronLeft, ChevronRight, Circle, Clock, ExternalLink, EyeOff, FileDown, FileText, FilterX, GraduationCap, LayoutDashboard, LayoutList, MonitorSmartphone, RefreshCw, Search, Star, X } from 'lucide-react';
import ItemPreview from '@/components/updates/ItemPreview';
import WeekList from '@/components/updates/WeekList';
import CategoryOrderModal from '@/components/updates/CategoryOrderModal';
import TopicIndex from '@/components/updates/TopicIndex';
import { useCurrentSection } from '@/lib/current-section';
import { PillScroller } from '@/components/updates/PillScroller';
import SearchChips, { ItemTags } from '@/components/updates/SearchChips';
import { ITEM_TAGGED_EVENT, ITEM_UNTAGGED_EVENT, OPEN_CHIP_EVENT, hasTextSelection, type ItemTaggedDetail, type ItemUntaggedDetail } from '@/components/updates/SelectionTagger';
import SummaryModal from '@/components/updates/SummaryModal';
import { useUI } from '@/components/ui/UIProvider';
import { watchApi } from '@/lib/api';
import { asPaper, authorsLabel, sourceLabel } from '@/lib/paper';
import { translateTexts, withEnglish } from '@/lib/translate';
import { useViewerAvailable, viewerItemHref } from '@/lib/viewer';
import { rememberViewerPreview, takeViewerPreview } from '@/lib/viewer-return';
import type { ItemTag, MagazineItem, MagazineResponse, MagazineSection, MagazineStory, MagazineTopic, StoryReason, WatchItem, WatchSource } from '@/types/api';

/* Rivista degli aggiornamenti: pochi elementi per fonte, divisi per categoria. Nella rivista intera
 * le novità più recenti per prime; nell'argomento aperto le fonti in ordine di volume (rare o grandi prima).
 * Mostra solo i non letti: leggendo, la sezione si rinnova. */

const PERIODS = [
  { days: 1, label: 'Oggi' },
  { days: 3, label: '3 giorni' },
  { days: 7, label: '7 giorni' },
] as const;
const DAYS_KEY = 'linko_magazine_days';
const ORDER_KEY = 'linko_magazine_order';
const ALL_ORDER_KEY = 'linko_magazine_all_order';
type Order = 'rare' | 'busy' | 'recent' | 'stories';
type AllOrder = 'stories' | 'recent';
// Argomento aperto in ordine di tempo: più schede per fonte, così le fonti molto attive non perdono le novità
const RECENT_PER_SOURCE = 12;
const ORDERS: { order: Order; label: string; title: string }[] = [
  { order: 'stories', label: 'In evidenza', title: 'Lo stesso fatto ripreso da più fonti diventa una storia sola; prima le più riprese, quelle delle fonti che salvi e delle fonti rare' },
  { order: 'recent', label: 'Più recenti', title: 'Tutte le schede dalla più nuova, senza raggruppare per fonte' },
  { order: 'rare', label: 'Fonti rare', title: 'Per fonte: prima quelle che pubblicano meno' },
  { order: 'busy', label: 'Fonti grandi', title: 'Per fonte: prima quelle che pubblicano di più' },
];
const SECTION_SIZE = 9;
// In evidenza: storie per sezione nella rivista intera e nell'argomento aperto, articoli letti per fonte
const STORY_SECTION = 12;
const STORY_TOPIC = 60;
const STORY_PER_SOURCE = 10;
const REASON_LABEL: Record<Exclude<StoryReason['kind'], 'coverage'>, string> = {
  affinity: 'Fonte che salvi',
  rare: 'Fonte rara',
  new: 'Fonte nuova',
};
const REASON_TITLE: Record<Exclude<StoryReason['kind'], 'coverage'>, string> = {
  affinity: 'Da una fonte di cui hai salvato o taggato articoli',
  rare: 'Da una fonte che pubblica poco (al massimo 3 articoli in 7 giorni)',
  new: 'Da una fonte aggiunta da meno di una settimana',
};
// Argomento aperto da solo: tutte le sue fonti, ognuna con le sue prime schede
const TOPIC_PER_SOURCE = 8;
const TOPIC_SIZE = 2000;
// Schede aggiunte da "Mostra altri" di una fonte, e tetto oltre il quale si passa alla lista
const SOURCE_MORE = 24;
const SOURCE_MAX = 200;
// Vista di una fonte: articoli per pagina
const SOURCE_PAGE = 30;
const NO_CATEGORY = '-';
// Ricerca nella rivista intera: più schede per fonte, così una fonte con tanti risultati riempie la sezione
const SEARCH_PER_SOURCE = 4;
const SEARCH_DEBOUNCE_MS = 450;
// Una fonte resta "Nuova" per una settimana dalla sua aggiunta
const NEW_SOURCE_MS = 7 * 24 * 60 * 60 * 1000;
function isNewSource(createdAt: string | undefined): boolean {
  if (!createdAt) return false;
  const t = new Date(createdAt).getTime();
  return Number.isFinite(t) && Date.now() - t < NEW_SOURCE_MS;
}


/** Indirizzo della rivista con argomento e ricerca (Indietro torna alla vista precedente). */
/** La vista della rivista nell'indirizzo, senza la fonte aperta e l'anteprima (che non la cambiano). */
function viewKeyOf(search: string): string {
  const params = new URLSearchParams(search);
  params.delete('src');
  params.delete('site');
  params.delete('item');
  return params.toString();
}

function magazineUrl(cat: string | null, q: string | null, tag?: ItemTag | null): string {
  const params = new URLSearchParams();
  if (cat !== null) params.set('cat', cat);
  if (tag) { params.set('tag', tag.id); params.set('tagName', tag.name); }
  else if (q) params.set('q', q);
  // Il filtro stella resta acceso cambiando argomento, ricerca o chip
  if (typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('star') === '1') params.set('star', '1');
  const qs = params.toString();
  return qs ? `/updates/magazine?${qs}` : '/updates/magazine';
}

/* ── Orari ───────────────────────────────────────────────────────────────────
 * Sulla scheda: quanto tempo fa e l'ora esatta ("25 min fa · 14:32", "ieri 09:10", "lun 18:05").
 * Nel suggerimento: pubblicazione e arrivo in Linko, che possono differire (fonti controllate di rado). */
const fmtHour = new Intl.DateTimeFormat('it-IT', { hour: '2-digit', minute: '2-digit' });
const fmtWeekday = new Intl.DateTimeFormat('it-IT', { weekday: 'short' });
const fmtDay = new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'short' });
const fmtFull = new Intl.DateTimeFormat('it-IT', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

function startOfDay(t: number): number { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); }

/** Etichetta compatta dell'orario e grado di freschezza della scheda. */
function when(iso: string, now: number): { label: string; fresh: 'new' | 'recent' | 'today' | 'old' } {
  const t = new Date(iso).getTime();
  const min = Math.max(0, Math.round((now - t) / 60_000));
  const hour = fmtHour.format(t);
  const today = startOfDay(now);
  if (min < 1) return { label: 'adesso', fresh: 'new' };
  if (min < 60) return { label: `${min} min fa · ${hour}`, fresh: 'new' };
  if (t >= today) return { label: `${Math.floor(min / 60)} h fa · ${hour}`, fresh: min < 360 ? 'recent' : 'today' };
  if (t >= today - 86_400_000) return { label: `ieri ${hour}`, fresh: 'old' };
  if (t >= today - 6 * 86_400_000) return { label: `${fmtWeekday.format(t)} ${hour}`, fresh: 'old' };
  return { label: fmtDay.format(t), fresh: 'old' };
}

function timeTitle(item: WatchItem): string {
  const seen = `Arrivato in Linko: ${fmtFull.format(new Date(item.firstSeenAt))}`;
  if (!item.publishedAt) return `${seen} (data di pubblicazione non indicata dal sito)`;
  const pub = new Date(item.publishedAt).getTime();
  const late = new Date(item.firstSeenAt).getTime() - pub;
  return `Pubblicato: ${fmtFull.format(pub)}\n${seen}${late > 2 * 3_600_000 ? ` (trovato ${Math.round(late / 3_600_000)} h dopo)` : ''}`;
}

/** Ora corrente, rinfrescata ogni minuto: gli orari relativi restano veri a pagina aperta. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000);
    const onVisible = () => { if (!document.hidden) setNow(Date.now()); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', onVisible); };
  }, []);
  return now;
}

function siteOf(url: string): string {
  try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ''); } catch { return ''; }
}

const keyOf = (category: string | null) => category ?? NO_CATEGORY;

/* ── Copertine ───────────────────────────────────────────────────────────────
 * Cercate dal server la prima volta che la scheda entra in vista, quattro alla volta:
 * ogni ricerca scarica la pagina dell'articolo e passa dalla stessa coda dei controlli. */
const covers = new Map<string, string | null>();
const coverQueue: { id: string; cancelled: boolean; done: (image: string | null) => void }[] = [];
let coverRunning = 0;

function pumpCovers() {
  // Il backend serve queste richieste su una corsia dedicata (linko-watch-user): si possono
  // chiedere più copertine in parallelo senza restare dietro al rate limit del crawling.
  while (coverRunning < 8 && coverQueue.length > 0) {
    const job = coverQueue.shift()!;
    if (job.cancelled) continue;
    coverRunning++;
    watchApi.itemImage(job.id)
      .then((r) => r.image, () => null)
      .then((image) => {
        covers.set(job.id, image);
        coverRunning--;
        job.done(image);
        pumpCovers();
      });
  }
}

/** Copertina della scheda: undefined = ancora da cercare, null = non c'è. */
function useCover(item: MagazineItem): [string | null | undefined, React.RefObject<HTMLElement | null>, () => void] {
  const ref = useRef<HTMLElement>(null);
  const [image, setImage] = useState<string | null | undefined>(
    covers.has(item.id) ? covers.get(item.id) : item.imageCheckedAt ? item.image ?? null : undefined,
  );
  useEffect(() => {
    if (image !== undefined || !ref.current) return;
    let job: (typeof coverQueue)[number] | null = null;
    const io = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      io.disconnect();
      job = { id: item.id, cancelled: false, done: setImage };
      coverQueue.push(job);
      pumpCovers();
    }, { rootMargin: '200px' });
    io.observe(ref.current);
    return () => { io.disconnect(); if (job) job.cancelled = true; };
  }, [image, item.id]);
  // Immagine che non si carica (rimossa, bloccata): la scheda resta di solo testo
  const failed = useCallback(() => { covers.set(item.id, null); setImage(null); }, [item.id]);
  return [image, ref, failed];
}

function Favicon({ site }: { site: string }) {
  const [failed, setFailed] = useState(false);
  if (!site || failed) return <span className="favicon favicon-fallback" aria-hidden="true" />;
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

/* ── Storie ──────────────────────────────────────────────────────────────────
 * "In evidenza": la scheda è il primo articolo di una storia; sotto, quante testate la riprendono
 * (si aprono con un clic) e perché è in alto. */
function markMembersRead(ids: string[]) {
  if (ids.length > 0) watchApi.readMany(ids).catch(() => { /* non essenziale */ });
}

function StoryInfo({ story, now, onOpenMember }: { story: MagazineStory; now: number; onOpenMember?: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const reasons = story.reasons.filter((r): r is Exclude<StoryReason, { kind: 'coverage' }> => r.kind !== 'coverage');
  if (story.outlets < 2 && reasons.length === 0) return null;
  return (
    <div className="mag-story">
      <div className="mag-story-tags">
        {story.outlets >= 2 && (
          <button type="button" className="mag-story-cov" aria-expanded={open} onClick={() => setOpen((v) => !v)} title="Notizie simili raccolte: le altre testate che riprendono lo stesso fatto. Clic per vederle">
            <Layers size={12} aria-hidden="true" />
            {story.outlets} testate
            <ChevronRight size={12} aria-hidden="true" className={open ? 'rotate-90' : undefined} />
          </button>
        )}
        {story.outlets >= 2 && !open && (
          <span className="mag-story-also" translate="no">
            anche su {story.members.slice(0, 3).map((m) => m.outlet).join(', ')}{story.outlets - 1 > 3 ? ` e altre ${story.outlets - 4}` : ''}
          </span>
        )}
        {reasons.map((r) => <span key={r.kind} className={`mag-story-why is-${r.kind}`} title={REASON_TITLE[r.kind]}>{REASON_LABEL[r.kind]}</span>)}
      </div>
      {open && (
        <ul className="mag-story-list">
          {story.members.map((m) => (
            <li key={m.id}>
              <a
                href={m.url}
                target="_blank"
                rel="noopener noreferrer"
                title={`${m.title} · apri l’anteprima (Ctrl/⌘-clic: il sito)`}
                onClick={(e) => {
                  // Clic semplice: anteprima in Linko; con un modificatore o col tasto centrale, il sito
                  if (onOpenMember && e.button === 0 && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) {
                    e.preventDefault();
                    onOpenMember(m.id);
                  } else markMembersRead([m.id]);
                }}
              >
                <b translate="no">{m.outlet}</b>
                <span className="truncate">{m.titleIt || m.title}</span>
              </a>
              <time dateTime={m.listedAt}>{when(m.listedAt, now).label}</time>
            </li>
          ))}
          {story.outlets - 1 > story.members.length && <li className="text-fg-muted">e altre {story.outlets - 1 - story.members.length}</li>}
        </ul>
      )}
    </div>
  );
}

interface CardProps {
  item: MagazineItem;
  now: number;
  lead: boolean;
  translation: string | undefined;
  /** Rivista intera: apre l'argomento sulla fonte, dove si vedono tutti i suoi aggiornamenti. */
  onMore?: () => void;
  /** Ricerca attiva: i conteggi della fonte sono di risultati, non di non letti. */
  searching?: boolean;
  onOpen: (item: WatchItem) => void;
  onRead: (item: WatchItem, isRead: boolean) => void | Promise<void>;
  onSave: (item: WatchItem) => void;
  onHide: (item: MagazineItem) => void;
  onSummary: (item: WatchItem) => void;
  onOpenTag: (tag: ItemTag) => void;
  onUntag: (item: MagazineItem, tagId: string) => void;
  /** Clic sul nome della fonte: tutti i suoi articoli (assente nella vista della fonte stessa). */
  onSource?: (item: MagazineItem) => void;
  /** La fonte è stata aggiunta da meno di una settimana. */
  isNew?: boolean;
  /** Cerca articoli simili a questo (apre l'anteprima col pannello dei simili). */
  onSimilar?: (item: MagazineItem) => void;
  /** In evidenza: la storia di cui la scheda è il primo articolo. */
  story?: MagazineStory;
  /** Apre in anteprima un'altra testata della storia. */
  onOpenMember?: (id: string) => void;
  /** La fonte è "da non perdere" (stella piena); clic per cambiarlo. */
  mustRead?: boolean;
  onMustRead?: (item: MagazineItem) => void;
}

function Card({ item, now, lead, translation, onMore, searching, onOpen, onRead, onSave, onHide, onSummary, onOpenTag, onUntag, onSource, isNew, onSimilar, story, onOpenMember, mustRead, onMustRead }: CardProps) {
  const ui = useUI();
  const [pdfBusy, setPdfBusy] = useState(false);
  useEffect(() => { setPdfBusy(false); }, [item.id]);
  const paper = asPaper(item.paper);
  // Un paper non ha copertina: non si va a cercare l'og:image della pagina
  const [image, ref, imageFailed] = useCover(paper ? { ...item, image: null, imageCheckedAt: item.imageCheckedAt ?? item.listedAt } : item);
  // Altri non letti della stessa fonte nel periodo
  const others = Math.max(0, item.sourceFresh - 1);
  const time = when(item.listedAt, now);
  const viewerAvailable = useViewerAvailable();
  // Viewer remoto: segna letto, poi apre; la ✕ del viewer riapre l'anteprima di questo articolo
  const openViewer = (e: React.MouseEvent<HTMLAnchorElement>) => {
    if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) { onRead(item, true); return; }
    e.preventDefault();
    const back = window.location.pathname + window.location.search;
    const href = viewerItemHref(item.id, back);
    rememberViewerPreview(item, back);
    Promise.resolve(onRead(item, true)).finally(() => { window.location.href = href; });
  };
  const open =(e: React.MouseEvent) => {
    // Con Ctrl, Maiusc o tasto centrale il link apre il sito, come ogni link
    if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) { onRead(item, true); return; }
    e.preventDefault();
    // Dopo aver selezionato una parola (per taggarla) il clic non apre l'articolo
    if (hasTextSelection()) return;
    onOpen(item);
  };
  return (
    <article ref={ref} className={`mag-card ${lead ? 'is-lead' : ''} ${item.isRead ? 'is-read' : ''}`}>
      {/* Il riquadro c'è sempre, anche senza immagine: così la pagina non si muove mentre le copertine arrivano */}
      {paper ? (
        <a href={item.url} className="mag-cover mag-cover-paper" onClick={open} tabIndex={-1} aria-hidden="true" target="_blank" rel="noopener noreferrer">
          <span className="mag-paper-kicker">{sourceLabel(paper.source)}</span>
          {paper.id && <span className="mag-paper-id">{paper.id}</span>}
          {paper.categories.length > 0 && <span className="mag-paper-cats">{paper.categories.slice(0, 3).join(' · ')}</span>}
        </a>
      ) : (
        <a href={item.url} className={`mag-cover ${image === null ? 'is-empty' : ''}`} onClick={open} tabIndex={-1} aria-hidden="true" target="_blank" rel="noopener noreferrer">
          {image && <img src={image} alt="" loading="lazy" referrerPolicy="no-referrer" onError={imageFailed} />}
          {image === null && <span className="mag-cover-name">{item.source.name}</span>}
        </a>
      )}
      <div className="mag-body" data-tag-item={item.id}>
        <div className="mag-source">
          <Favicon site={siteOf(item.url)} />
          {onSource
            ? <button type="button" className="mag-source-link truncate" onClick={() => onSource(item)} title={`Tutti gli articoli di ${item.source.name}`}>{item.source.name}</button>
            : <span className="truncate">{item.source.name}</span>}
          {mustRead && <Star size={12} className="shrink-0 must-read-on" fill="currentColor" aria-label="Fonte da non perdere" />}
          {isNew && <span className="badge badge-new shrink-0" title="Fonte aggiunta di recente">Nuova</span>}
          <span className="mag-dot" aria-hidden="true">·</span>
          <time dateTime={item.listedAt} className={`mag-time is-${time.fresh}`} title={timeTitle(item)}>
            {time.fresh === 'new' && <span className="mag-new-dot" aria-hidden="true" />}
            {time.label}
          </time>
        </div>
        <h3 className="mag-title">
          <a href={item.url} onClick={open} target="_blank" rel="noopener noreferrer" draggable={false}>{item.title}</a>
        </h3>
        {translation && <p className="mag-title-it" lang="it">{translation}</p>}
        {paper && paper.authors.length > 0 && <p className="mag-paper-authors">{authorsLabel(paper.authors)}</p>}
        {paper && <p className="mag-paper-abstract">{paper.abstract}</p>}
        {story && <StoryInfo story={story} now={now} onOpenMember={onOpenMember} />}
        {item.tags && item.tags.length > 0 && (
          <div className="mag-tags">
            <ItemTags itemId={item.id} tags={item.tags} onOpen={onOpenTag} onRemoved={(tagId) => onUntag(item, tagId)} />
          </div>
        )}
        <div className="mag-foot">
          <span className="mag-volume" title={`Questa fonte ha dato ${item.weekVolume} ${item.weekVolume === 1 ? 'aggiornamento' : 'aggiornamenti'} negli ultimi 7 giorni`}>
            {item.weekVolume} in 7 giorni
          </span>
          <span className="mag-actions">
            {onMustRead && (
              <button
                type="button"
                className={`icon-btn icon-btn-sm ${mustRead ? 'must-read-on' : ''}`}
                onClick={() => onMustRead(item)}
                aria-pressed={!!mustRead}
                aria-label={mustRead ? `${item.source.name}: togli da “Da non perdere”` : `${item.source.name}: da non perdere`}
                title={mustRead ? `${item.source.name} è da non perdere (filtro ★). Clic per togliere` : `Da non perdere: aggiungi ${item.source.name} al filtro ★ Da non perdere`}
              >
                <Star size={14} aria-hidden="true" fill={mustRead ? 'currentColor' : 'none'} />
              </button>
            )}
            <button type="button" className="icon-btn icon-btn-sm" onClick={() => onSummary(item)} aria-label="Riassunto rapido" title="Riassunto rapido (senza aprire l’articolo)">
              <FileText size={14} aria-hidden="true" />
            </button>
            {onSimilar && (
              <button type="button" className="icon-btn icon-btn-sm" onClick={() => onSimilar(item)} aria-label="Articoli simili" title="Articoli simili: altri aggiornamenti sullo stesso tema">
                <Search size={14} aria-hidden="true" />
              </button>
            )}
            {paper?.pdfUrl && (
              <button
                type="button"
                className="icon-btn icon-btn-sm"
                disabled={pdfBusy}
                aria-label="Scarica il PDF"
                title="Scarica il PDF"
                onClick={() => {
                  if (pdfBusy) return;
                  setPdfBusy(true);
                  watchApi.downloadItemPdf(item.id, (message) => ui.toast(message, { kind: 'error' }))
                    .then(() => onRead(item, true))
                    .catch((err: unknown) => ui.toast(err instanceof Error ? err.message : 'Non riesco a scaricare il PDF', { kind: 'error' }))
                    .finally(() => setPdfBusy(false));
                }}
              >
                <FileDown size={14} aria-hidden="true" />
              </button>
            )}
            {viewerAvailable && (
              <a href={viewerItemHref(item.id, '/updates/magazine')} className="icon-btn icon-btn-sm" onClick={openViewer} aria-label="Apri nel viewer remoto" title="Apri nel viewer remoto">
                <MonitorSmartphone size={14} aria-hidden="true" />
              </a>
            )}
            <a href={item.url} className="icon-btn icon-btn-sm" target="_blank" rel="noopener noreferrer" onClick={() => onRead(item, true)} aria-label="Apri il sito" title="Apri il sito">
              <ExternalLink size={14} aria-hidden="true" />
            </a>
            <button type="button" className="icon-btn icon-btn-sm" onClick={() => onSave(item)} disabled={!!item.savedBookmarkId} aria-label="Salva tra i segnalibri" title={item.savedBookmarkId ? 'Già salvato' : 'Salva tra i segnalibri'}>
              <BookmarkPlus size={14} aria-hidden="true" />
            </button>
            <button type="button" className="icon-btn icon-btn-sm" onClick={() => onRead(item, !item.isRead)} aria-label={item.isRead ? 'Segna come non letto' : 'Segna come letto'} title={item.isRead ? 'Segna come non letto' : 'Segna come letto'}>
              {item.isRead ? <Circle size={14} aria-hidden="true" /> : <Check size={14} aria-hidden="true" />}
            </button>
            <button type="button" className="icon-btn icon-btn-sm" onClick={() => onHide(item)} aria-label="Nascondi" title="Nascondi">
              <EyeOff size={14} aria-hidden="true" />
            </button>
          </span>
        </div>
        {onMore && others > 0 && !story && (
          <button type="button" className="mag-others" onClick={onMore}>
            <span>{searching
              ? (others === 1 ? 'Un altro risultato di questa fonte' : `Altri ${others} risultati di questa fonte`)
              : (others === 1 ? 'Un altro aggiornamento di questa fonte' : `Altri ${others} aggiornamenti di questa fonte`)}</span>
            <ChevronRight size={14} aria-hidden="true" />
          </button>
        )}
      </div>
    </article>
  );
}

/** Parametri della richiesta: rivista intera (key null) o argomento aperto, con l'ordine effettivo. */
function magazineQuery(days: number, key: string | null, ord: Order, searching: boolean) {
  // In evidenza non vale con la ricerca: i risultati restano in ordine di tempo
  if (ord === 'stories' && !searching) {
    return key === null
      ? { days, order: 'stories' as const, limit: STORY_SECTION, perSource: STORY_PER_SOURCE }
      : { days, order: 'stories' as const, limit: STORY_TOPIC, perSource: STORY_PER_SOURCE, category: key };
  }
  if (key === null) return { days, order: 'recent' as const, limit: SECTION_SIZE, ...(searching && { perSource: SEARCH_PER_SOURCE }) };
  const o = ord === 'stories' ? 'recent' : ord;
  return { days, order: o, limit: TOPIC_SIZE, perSource: o === 'recent' ? RECENT_PER_SOURCE : TOPIC_PER_SOURCE, category: key };
}

export default function MagazinePage() {
  const ui = useUI();
  // Elenco fonti (con i non letti) per mostrare, nella categoria scelta, i siti che hanno aggiornamenti
  const [allSources, setAllSources] = useState<WatchSource[]>([]);
  const [days, setDays] = useState<number | null>(null);
  const [sections, setSections] = useState<MagazineSection[] | null>(null);
  // Ultima vista (argomento, ricerca, chip) scritta nell'indirizzo: vedi read() e noteView()
  const lastView = useRef<string | null>(null);
  const noteView = () => { lastView.current = viewKeyOf(window.location.search); };
  // Da non perdere: i non letti delle fonti con la stella, in cima alla Rivista intera
  // Filtro stella (?star=1): solo le fonti da non perdere. Ref: lo legge load() senza cambiarne la firma
  const [starOnly, setStarOnly] = useState(false);
  const starOnlyRef = useRef(false);
  starOnlyRef.current = starOnly;
  const [mustReadSources, setMustReadSources] = useState<Set<string>>(new Set());
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  // Argomento aperto da solo (chiave della categoria); undefined = non ancora letto dall'indirizzo
  const [topic, setTopic] = useState<string | null | undefined>(undefined);
  // Ricerca: testo nel campo e frase applicata (dopo una pausa nella scrittura, o con Invio)
  const [query, setQuery] = useState('');
  const [q, setQ] = useState<string | null>(null);
  // Chip di ricerca aperta: q ne tiene il nome (per i testi), la richiesta usa il tag
  const [tag, setTag] = useState<ItemTag | null>(null);
  // Vista di una fonte (?src=…) o di un sito (?site=…): gli articoli restano nella rivista
  const [srcId, setSrcId] = useState<string | null>(null);
  const [srcSite, setSrcSite] = useState<string | null>(null);
  const [srcItems, setSrcItems] = useState<MagazineItem[] | null>(null);
  const [srcTotal, setSrcTotal] = useState(0);
  const [srcPage, setSrcPage] = useState(1);
  const [srcLoading, setSrcLoading] = useState(false);
  // Scheda di partenza (per le cifre della fonte) e posizione da ritrovare tornando indietro
  const srcFrom = useRef<MagazineItem | null>(null);
  const srcBack = useRef<{ y: number; itemId: string } | null>(null);
  const srcPushed = useRef(false);
  const [searchInfo, setSearchInfo] = useState<MagazineResponse['search']>(undefined);
  const searchRef = useRef<HTMLInputElement>(null);
  // Tutti gli argomenti, per l'indice anche quando se ne guarda uno solo
  const [topics, setTopics] = useState<MagazineTopic[]>([]);
  // Finestra "Ordina gli argomenti" (l'ordine arriva già dal server, in topics e sezioni)
  const [ordering, setOrdering] = useState(false);
  // «Tutti»: la sezione (categoria) che si sta leggendo, evidenziata nella riga degli argomenti
  const [current, setCurrent] = useState<string | null>(null);
  // Ordine delle fonti: quelle che pubblicano meno per prime, o al contrario
  const [order, setOrder] = useState<Order>('stories');
  // Rivista intera: In evidenza (storie) o Più recenti
  const [allOrder, setAllOrder] = useState<AllOrder>('stories');
  const [busy, setBusy] = useState<Set<string>>(new Set());
  // Argomento aperto: schede aggiunte con "Mostra altri" (per fonte), fonti in caricamento o senza altro da mostrare
  const [extras, setExtras] = useState<Record<string, MagazineItem[]>>({});
  const [moreBusy, setMoreBusy] = useState<Set<string>>(new Set());
  const [exhausted, setExhausted] = useState<Set<string>>(new Set());
  // Fonte da portare in vista appena l'argomento è caricato
  const pendingSource = useRef<string | null>(null);
  const [preview, setPreview] = useState<WatchItem | null>(null);
  // Anteprima aperta col pannello "Articoli simili" già aperto (pulsante sulla scheda)
  const [previewSimilar, setPreviewSimilar] = useState(false);
  // Finestra "Riassunto" rapido, senza aprire l'articolo
  const [summaryFor, setSummaryFor] = useState<WatchItem | null>(null);
  const [translations, setTranslations] = useState<Map<string, string>>(new Map());
  const asked = useRef(new Set<string>());
  const loadSeq = useRef(0);
  const now = useNow();
  // Altezza della barra fissa (periodo + argomenti): le ancore delle fonti si fermano sotto
  const barRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const bar = barRef.current;
    if (!bar) return;
    const root = document.documentElement;
    const ro = new ResizeObserver(() => root.style.setProperty('--bar-h', `${bar.offsetHeight}px`));
    ro.observe(bar);
    return () => { ro.disconnect(); root.style.removeProperty('--bar-h'); };
  }, []);

  // Periodo ricordato nel browser (letto dopo il montaggio: il server non lo conosce)
  useEffect(() => {
    let saved = 1;
    try { saved = Number(localStorage.getItem(DAYS_KEY)) || 1; } catch { /* storage non disponibile */ }
    try {
      const saved = localStorage.getItem(ORDER_KEY);
      if (saved === 'busy' || saved === 'recent' || saved === 'rare' || saved === 'stories') setOrder(saved);
      if (localStorage.getItem(ALL_ORDER_KEY) === 'recent') setAllOrder('recent');
    } catch { /* storage non disponibile */ }
    setDays(PERIODS.some((p) => p.days === saved) ? saved : 1);
    // L'argomento sta nell'indirizzo (?cat=…): così Indietro torna alla rivista intera.
    // lastView.current si aggiorna anche quando la pagina stessa cambia l'indirizzo (noteView):
    // altrimenti, tornando indietro a una vista già vista, sembrava che nulla fosse cambiato.
    const read = () => {
      const params = new URLSearchParams(window.location.search);
      const src = params.get('src');
      const site = params.get('site');
      params.delete('src');
      params.delete('site');
      // Anteprima nell'indirizzo: Indietro la chiude o torna all'articolo di prima
      const itemId = params.get('item');
      params.delete('item');
      syncPreview.current(itemId);
      const view = params.toString();
      setSrcId(src);
      setSrcSite(src ? null : site);
      // Aperta o chiusa solo la vista della fonte: la rivista sotto resta com'è
      if (lastView.current === view) return;
      lastView.current = view;
      const tagId = params.get('tag');
      const chip = tagId ? { id: tagId, name: params.get('tagName') ?? '' } : null;
      const found = chip ? chip.name : params.get('q')?.trim() || null;
      setSections(null);
      setTopic(params.get('cat'));
      setStarOnly(params.get('star') === '1');
      setTag(chip);
      setQ(found);
      setQuery(chip ? '' : found ?? '');
    };
    read();
    window.addEventListener('popstate', read);
    return () => window.removeEventListener('popstate', read);
  }, []);

  function chooseTopic(key: string | null, sourceId?: string) {
    if (key === topic) return;
    pendingSource.current = sourceId ?? null;
    window.history.pushState(null, '', magazineUrl(key, q, tag));
    noteView();
    // Subito vuota: le schede della vista precedente non devono comparire, nemmeno per un attimo, nella nuova
    setSections(null);
    setTopic(key);
    setPreview(null);
    window.scrollTo({ top: 0 });
  }

  /** Applica la frase di ricerca (vuota = torna alla rivista dei non letti). */
  const applySearch = useCallback((text: string, force = false) => {
    const next = text.trim() || null;
    // Con una chip aperta il campo vuoto non chiude la ricerca: la chiude scrivere altro o la ✕
    if (tag && !next && !force) return;
    if (next === q && !tag) return;
    // La ricerca non crea un passo nella cronologia: si aggiorna l'indirizzo e basta
    window.history.replaceState(null, '', magazineUrl(new URLSearchParams(window.location.search).get('cat'), next));
    noteView();
    setSections(null);
    setPreview(null);
    setTag(null);
    setQ(next);
  }, [q, tag]);

  /** Apre (o chiude) la ricerca di una chip. */
  const pickChip = useCallback((chip: ItemTag | null) => {
    // Aprire un tag è un passo della cronologia: Indietro torna alla vista di prima
    const href = magazineUrl(new URLSearchParams(window.location.search).get('cat'), chip?.name ?? null, chip);
    if (chip) window.history.pushState(null, '', href);
    else window.history.replaceState(null, '', href);
    lastView.current = viewKeyOf(window.location.search);
    setSections(null);
    setPreview(null);
    setQuery('');
    setTag(chip);
    setQ(chip?.name ?? null);
    window.scrollTo({ top: 0 });
  }, []);

  // Scrivendo: la ricerca parte da sola dopo una breve pausa
  useEffect(() => {
    if (topic === undefined) return;
    const timer = setTimeout(() => applySearch(query), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query, topic, applySearch]);

  // "/" porta al campo di ricerca (se non si sta già scrivendo altrove)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
      e.preventDefault();
      searchRef.current?.focus();
      searchRef.current?.select();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  function clearSearch() {
    setQuery('');
    applySearch('', true);
  }

  /** Azzera tutti i filtri: torna alla rivista «Tutti», senza ricerca, chip, stella o fonte. */
  function resetFilters() {
    window.history.pushState(null, '', '/updates/magazine');
    noteView();
    setSections(null);
    setPreview(null);
    setSrcId(null);
    setSrcSite(null);
    setStarOnly(false);
    setTag(null);
    setQ(null);
    setQuery('');
    setTopic(null);
    window.scrollTo({ top: 0 });
  }

  // ord: ordine effettivo (nella rivista intera quello di allOrder)
  const load = useCallback(async (d: number, key: string | null, ord: Order, text: string | null, chip: ItemTag | null) => {
    const seq = ++loadSeq.current;
    setLoading(true);
    setError('');
    try {
      const base = { ...magazineQuery(d, key, ord, !!(text || chip)), ...(starOnlyRef.current && { mustRead: true }) };
      const res = await watchApi.magazine(chip ? { ...base, tagId: chip.id } : text ? await withEnglish({ ...base, q: text }) : base);
      if (seq !== loadSeq.current) return;
      setSections(res.sections);
      setSearchInfo(res.search);
      setExtras({});
      setExhausted(new Set());
      setTopics(res.topics);
      setMustReadSources(new Set(res.mustReadSources ?? []));
    } catch (err) {
      if (seq === loadSeq.current) setError((err as Error).message || 'Rivista non disponibile');
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, []);

  // Ordine che vale nella vista aperta
  const effOrder: Order = topic === null ? allOrder : order;
  useEffect(() => {
    if (days === null || topic === undefined) return;
    setSections(null);
    load(days, topic, effOrder, q, tag);
  }, [days, topic, effOrder, q, tag, starOnly, load]);

  function chooseOrder(next: Order) {
    setPreview(null);
    if (topic === null) {
      if (next !== 'stories' && next !== 'recent') return;
      if (next === allOrder) return;
      setAllOrder(next);
      try { localStorage.setItem(ALL_ORDER_KEY, next); } catch { /* storage non disponibile */ }
      return;
    }
    if (next === order) return;
    setOrder(next);
    try { localStorage.setItem(ORDER_KEY, next); } catch { /* storage non disponibile */ }
  }

  function choosePeriod(d: number) {
    setDays(d);
    setPreview(null);
    try { localStorage.setItem(DAYS_KEY, String(d)); } catch { /* storage non disponibile */ }
  }

  // Titoli non in italiano: traduzione sotto l'originale, salvata sul server la prima volta
  useEffect(() => {
    if (!sections) return;
    const missing = [...new Set([...sections.flatMap((s) => s.items), ...Object.values(extras).flat(), ...(srcItems ?? [])].filter((i) => !i.titleIt && i.title.trim() && !asked.current.has(i.title)).map((i) => i.title))];
    if (missing.length === 0) return;
    for (const t of missing) asked.current.add(t);
    translateTexts(missing)
      .then(({ texts, langs }) => {
        const pairs = missing.flatMap((t, i) => {
          const tr = texts[i]?.trim();
          const lang = langs[i];
          // lang può mancare (riga senza codice lingua): in quel caso vale il confronto col testo
          return tr && !lang?.startsWith('it') && tr.toLowerCase() !== t.trim().toLowerCase() ? [{ title: t, it: tr }] : [];
        });
        if (pairs.length === 0) return;
        setTranslations((prev) => { const next = new Map(prev); for (const p of pairs) next.set(p.title, p.it); return next; });
        for (let i = 0; i < pairs.length; i += 200) watchApi.saveTitleTranslations(pairs.slice(i, i + 200)).catch(() => {});
      })
      // Traduttore non raggiungibile: si riprova al prossimo caricamento
      .catch(() => { for (const t of missing) asked.current.delete(t); });
  }, [sections, extras, srcItems]);

  const patchItem = (id: string, patch: Partial<MagazineItem>) => {
    setSections((prev) => prev && prev.map((s) => (s.items.some((i) => i.id === id) ? { ...s, items: s.items.map((i) => (i.id === id ? { ...i, ...patch } : i)) } : s)));
    setExtras((prev) => {
      const sid = Object.keys(prev).find((k) => prev[k].some((i) => i.id === id));
      return sid ? { ...prev, [sid]: prev[sid].map((i) => (i.id === id ? { ...i, ...patch } : i)) } : prev;
    });
    setPreview((p) => (p && p.id === id ? { ...p, ...patch } : p));
    setSrcItems((prev) => prev && (prev.some((i) => i.id === id) ? prev.map((i) => (i.id === id ? { ...i, ...patch } : i)) : prev));
  };

  /** Stella sulla fonte: da non perdere sì/no. Con il filtro attivo la Rivista si ricarica. */
  async function toggleMustRead(item: MagazineItem) {
    const on = !mustReadSources.has(item.sourceId);
    const flip = (value: boolean) => setMustReadSources((prev) => { const next = new Set(prev); if (value) next.add(item.sourceId); else next.delete(item.sourceId); return next; });
    flip(on);
    try {
      await watchApi.updateSource(item.sourceId, { mustRead: on });
      ui.toast(on
        ? `${item.source.name}: da non perdere. La trovi col filtro ★ Da non perdere`
        : `${item.source.name} non è più tra quelle da non perdere`);
      if (starOnly && days !== null && topic !== undefined) load(days, topic, effOrder, q, tag);
    } catch {
      flip(!on);
      ui.toast('Modifica non salvata. Riprova.', { kind: 'error' });
    }
  }

  /** Filtro stella: un passo nella cronologia, così Indietro lo spegne. */
  function toggleStarOnly() {
    const url = new URL(window.location.href);
    if (starOnly) url.searchParams.delete('star'); else url.searchParams.set('star', '1');
    url.searchParams.delete('item');
    window.history.pushState(null, '', url.pathname + url.search);
    noteView();
    setSections(null);
    setPreview(null);
    setStarOnly(!starOnly);
    window.scrollTo({ top: 0 });
  }

  async function setRead(item: WatchItem, isRead: boolean) {
    if (item.isRead === isRead) return;
    patchItem(item.id, { isRead });
    try { await watchApi.updateItem(item.id, { isRead }); } catch {
      patchItem(item.id, { isRead: !isRead });
      ui.toast('Modifica non salvata. Riprova.', { kind: 'error' });
    }
  }

  /* Anteprima nell'indirizzo (?item=…). Aprirne una aggiunge un passo alla cronologia
   * (anche da dentro l'anteprima: un'altra testata, un articolo simile), così Indietro torna
   * all'articolo di prima e poi chiude; le frecce ← → sostituiscono il passo; la ✕ chiude tutto. */
  const previewItems = useRef(new Map<string, WatchItem>());
  const previewDepth = () => (typeof window !== 'undefined' && (window.history.state as { linkoPreview?: number } | null)?.linkoPreview) || 0;
  function previewUrl(id: string | null): string {
    const url = new URL(window.location.href);
    if (id) url.searchParams.set('item', id); else url.searchParams.delete('item');
    return url.pathname + url.search;
  }
  function showPreview(item: WatchItem, similar: boolean, how: 'push' | 'replace') {
    previewItems.current.set(item.id, item);
    const depth = previewDepth();
    if (how === 'push' || depth === 0) window.history.pushState({ linkoPreview: depth + 1 }, '', previewUrl(item.id));
    else window.history.replaceState({ linkoPreview: depth }, '', previewUrl(item.id));
    setPreviewSimilar(similar);
    setPreview(item);
  }
  function closePreview() {
    const depth = previewDepth();
    if (depth > 0) { window.history.go(-depth); return; } // popstate chiude l'anteprima
    if (new URLSearchParams(window.location.search).has('item')) window.history.replaceState(null, '', previewUrl(null));
    setPreview(null);
  }
  // Indietro/Avanti del browser: apre l'articolo dell'indirizzo (in memoria o dal server) o chiude
  const syncPreview = useRef<(id: string | null) => void>(() => undefined);
  syncPreview.current = (id) => {
    if (!id) { setPreview(null); return; }
    const known = previewItems.current.get(id) ?? itemsByIdRef.current.get(id);
    if (known) { setPreviewSimilar(false); setPreview(known); return; }
    watchApi.getItem(id)
      .then((it) => {
        if (new URLSearchParams(window.location.search).get('item') !== id) return;
        previewItems.current.set(it.id, it);
        setPreviewSimilar(false);
        setPreview(it);
      })
      .catch(() => window.history.replaceState(null, '', previewUrl(null)));
  };

  function openPreview(item: WatchItem) {
    showPreview(item, false, 'push');
    setRead(item, true);
  }

  // Un'altra testata della storia: l'articolo si carica dal server
  async function openPreviewById(id: string) {
    const known = previewItems.current.get(id) ?? itemsByIdRef.current.get(id);
    try {
      const it = known ?? await watchApi.getItem(id);
      showPreview(it, false, 'push');
      if (!it.isRead) {
        watchApi.updateItem(it.id, { isRead: true }).catch(() => { /* non essenziale */ });
        previewItems.current.set(it.id, { ...it, isRead: true });
      }
    } catch (err) {
      ui.toast(`Anteprima non disponibile: ${(err as Error).message}`, { kind: 'error' });
    }
  }

  // Dalla scheda: apre l'anteprima col pannello "Articoli simili" già aperto
  function openSimilar(item: WatchItem) {
    showPreview(item, true, 'push');
    setRead(item, true);
  }

  // Lettura continua: dal reader si va all'articolo prima/dopo seguendo l'ordine
  // effettivo mostrato nella pagina (ordine DOM delle schede, qualunque sia il raggruppamento).
  const mainRef = useRef<HTMLElement>(null);
  const itemsById = useMemo(() => {
    const m = new Map<string, WatchItem>();
    for (const it of [...(sections ?? []).flatMap((s) => s.items), ...Object.values(extras).flat(), ...(srcItems ?? [])]) m.set(it.id, it);
    return m;
  }, [sections, extras, srcItems]);
  const itemsByIdRef = useRef(itemsById);
  itemsByIdRef.current = itemsById;
  const [navEnds, setNavEnds] = useState<{ prev: string | null; next: string | null }>({ prev: null, next: null });
  useEffect(() => {
    if (!preview) { setNavEnds({ prev: null, next: null }); return; }
    const ids = Array.from(mainRef.current?.querySelectorAll<HTMLElement>('[data-tag-item]') ?? [])
      .map((el) => el.dataset.tagItem)
      .filter((id): id is string => !!id && itemsById.has(id));
    const i = ids.indexOf(preview.id);
    setNavEnds({ prev: i > 0 ? ids[i - 1] : null, next: i >= 0 && i < ids.length - 1 ? ids[i + 1] : null });
  }, [preview, itemsById]);
  function goToId(id: string | null) {
    const it = id ? itemsById.get(id) : undefined;
    if (!it) return;
    showPreview(it, false, 'replace');
    setRead(it, true);
    requestAnimationFrame(() => {
      mainRef.current?.querySelector<HTMLElement>(`[data-tag-item="${CSS.escape(it.id)}"]`)?.closest('.mag-card')?.scrollIntoView({ block: 'nearest' });
    });
  }

  // Tornando dal viewer: riapre l'anteprima dell'articolo che l'aveva aperto
  useEffect(() => {
    const it = takeViewerPreview();
    if (it) { setPreviewSimilar(false); setPreview(it); }
  }, []);

  async function save(item: WatchItem) {
    try {
      const { savedFolder, savedParent, ...updated } = await watchApi.saveItem(item.id);
      patchItem(item.id, { savedBookmarkId: updated.savedBookmarkId, isRead: updated.isRead });
      const where = savedFolder ? `Salvato in “${savedFolder.name}”` : 'Salvato tra i segnalibri';
      ui.toast(savedParent ? `${where}, sotto “${savedParent.title}”` : where);
    } catch (err) {
      ui.toast(`Salvataggio non riuscito: ${(err as Error).message}`, { kind: 'error' });
    }
  }

  async function hide(item: MagazineItem) {
    const before = sections;
    const beforeExtras = extras;
    setSections((prev) => prev && prev.map((s) => ({ ...s, items: s.items.filter((i) => i.id !== item.id) })));
    setExtras((prev) => (prev[item.sourceId]?.some((i) => i.id === item.id) ? { ...prev, [item.sourceId]: prev[item.sourceId].filter((i) => i.id !== item.id) } : prev));
    if (preview?.id === item.id) setPreview(null);
    const beforeSrc = srcItems;
    setSrcItems((prev) => prev && prev.filter((i) => i.id !== item.id));
    try {
      await watchApi.updateItem(item.id, { isHidden: true });
      ui.toast('Elemento nascosto', {
        action: {
          label: 'Annulla',
          onClick: () => { watchApi.updateItem(item.id, { isHidden: false }).then(() => { setSections(before); setExtras(beforeExtras); setSrcItems(beforeSrc); }).catch(() => {}); },
        },
      });
    } catch {
      setSections(before);
      setExtras(beforeExtras);
      ui.toast('Modifica non salvata. Riprova.', { kind: 'error' });
    }
  }

  /** Un solo passo di cronologia per la vista aperta: cambiare fonte sostituisce, non impila. */
  function writeFocus(mutate: (url: URL) => void) {
    const url = new URL(window.location.href);
    mutate(url);
    url.searchParams.delete('item'); // la vista della fonte chiude l'anteprima
    const href = url.pathname + url.search;
    if (srcId || srcSite) window.history.replaceState(null, '', href);
    else {
      window.history.pushState(null, '', href);
      srcPushed.current = true;
    }
    setPreview(null);
  }

  /** Tutti gli articoli della fonte; Indietro (anche del browser) torna qui, alla stessa scheda. */
  function openSource(item: MagazineItem) {
    srcFrom.current = item;
    if (!srcId && !srcSite) srcBack.current = { y: window.scrollY, itemId: item.id };
    writeFocus((url) => {
      url.searchParams.set('src', item.sourceId);
      url.searchParams.delete('site');
    });
    setSrcSite(null);
    setSrcId(item.sourceId);
  }

  // Apertura di una fonte dall'indice dei siti (senza una scheda di partenza)
  function openSourceById(sourceId: string) {
    srcFrom.current = null;
    if (!srcId && !srcSite) srcBack.current = { y: window.scrollY, itemId: '' };
    writeFocus((url) => {
      url.searchParams.set('src', sourceId);
      url.searchParams.delete('site');
    });
    setSrcSite(null);
    setSrcId(sourceId);
  }

  /** Stesso host, più fonti: gli articoli restano nella rivista, non si esce verso la lista. */
  function openSiteView(site: string) {
    srcFrom.current = null;
    if (!srcId && !srcSite) srcBack.current = { y: window.scrollY, itemId: '' };
    writeFocus((url) => {
      url.searchParams.delete('src');
      url.searchParams.set('site', site);
    });
    setSrcId(null);
    setSrcSite(site);
  }

  /** Clic su un sito dell'indice: una fonte sola, oppure tutte quelle dello stesso sito. */
  function openSite(site: string, sourceIds: string[]) {
    if (sourceIds.length === 1) openSourceById(sourceIds[0]);
    else openSiteView(site);
  }

  function closeSource() {
    // Arrivati qui da una scheda: si torna indietro nella cronologia; da un indirizzo diretto, si tolgono ?src e ?site
    if (srcPushed.current) { window.history.back(); return; }
    const url = new URL(window.location.href);
    url.searchParams.delete('src');
    url.searchParams.delete('site');
    window.history.replaceState(null, '', url.pathname + url.search);
    setSrcId(null);
    setSrcSite(null);
  }

  const loadSource = useCallback(async (id: string, page: number) => {
    setSrcLoading(true);
    try {
      const res = await watchApi.items({ sourceId: id, page, limit: SOURCE_PAGE });
      const from = srcFrom.current?.sourceId === id ? srcFrom.current : null;
      const rows = res.data.map((i) => ({ ...i, weekVolume: from?.weekVolume ?? 0, sourceFresh: from?.sourceFresh ?? 0 }));
      setSrcItems((prev) => (page === 1 || !prev ? rows : [...prev, ...rows.filter((r) => !prev.some((x) => x.id === r.id))]));
      setSrcTotal(res.meta.total);
      setSrcPage(page);
    } catch (err) {
      ui.toast(`Articoli della fonte non caricati: ${(err as Error).message}`, { kind: 'error' });
    } finally {
      setSrcLoading(false);
    }
  }, [ui]);

  const loadSite = useCallback(async (site: string, page: number) => {
    setSrcLoading(true);
    try {
      const res = await watchApi.items({ domain: site, page, limit: SOURCE_PAGE });
      const rows = res.data.map((i) => ({ ...i, weekVolume: 0, sourceFresh: 0 }));
      setSrcItems((prev) => (page === 1 || !prev ? rows : [...prev, ...rows.filter((r) => !prev.some((x) => x.id === r.id))]));
      setSrcTotal(res.meta.total);
      setSrcPage(page);
    } catch (err) {
      ui.toast(`Articoli del sito non caricati: ${(err as Error).message}`, { kind: 'error' });
    } finally {
      setSrcLoading(false);
    }
  }, [ui]);

  // Entrando nella vista della fonte o del sito: da capo, in cima; uscendo: la rivista torna dov'era
  useEffect(() => {
    if (srcId || srcSite) {
      setSrcItems(null);
      window.scrollTo({ top: 0 });
      if (srcId) loadSource(srcId, 1);
      else if (srcSite) loadSite(srcSite, 1);
      return;
    }
    srcPushed.current = false;
    const back = srcBack.current;
    srcBack.current = null;
    setSrcItems(null);
    if (!back) return;
    // Dopo il rendering della rivista: prima la posizione salvata, poi la scheda stessa se si è spostata
    requestAnimationFrame(() => requestAnimationFrame(() => {
      window.scrollTo({ top: back.y });
      const card = document.querySelector(`[data-tag-item="${back.itemId}"]`)?.closest('.mag-card');
      if (card) {
        const r = card.getBoundingClientRect();
        if (r.bottom < 0 || r.top > window.innerHeight) card.scrollIntoView({ block: 'center' });
      }
    }));
  }, [srcId, srcSite, loadSource, loadSite]);

  // Fonti dell'utente (con i non letti), per l'indice dei siti della categoria
  useEffect(() => { watchApi.sources().then(setAllSources).catch(() => { /* indice siti non disponibile */ }); }, []);

  // Fonti aggiunte da meno di una settimana: le loro schede mostrano il badge "Nuova"
  const newSourceIds = useMemo(() => {
    const set = new Set<string>();
    for (const s of allSources) if (isNewSource(s.createdAt)) set.add(s.id);
    return set;
  }, [allSources]);


  // Siti con aggiornamenti (non letti) nella categoria scelta, più carichi prima. Solo con una
  // categoria specifica aperta (non in «Tutti» e non durante una ricerca). Resta visibile anche
  // mentre si guardano gli articoli di una fonte, così si può passare a un altro sito.
  const catSites = useMemo(() => {
    if (q || topic == null) return [];
    const bySite = new Map<string, { site: string; unread: number; ids: string[] }>();
    for (const s of allSources) {
      if (s.unreadCount <= 0 || keyOf(s.category) !== topic) continue;
      const site = siteOf(s.url);
      if (!site || site.length < 3) continue;
      const g = bySite.get(site) ?? { site, unread: 0, ids: [] };
      g.unread += s.unreadCount;
      g.ids.push(s.id);
      bySite.set(site, g);
    }
    return [...bySite.values()].sort((a, b) => b.unread - a.unread);
  }, [allSources, topic, q]);

  // Il tag tolto da una scheda arriva anche come evento (ITEM_UNTAGGED_EVENT): qui non serve altro
  const untag = () => {};

  // Tag appena messo da una selezione: compare sulla scheda; "Cerca" nel toast apre la chip
  const patchRef = useRef(patchItem);
  patchRef.current = patchItem;
  const tagsOf = useRef(new Map<string, ItemTag[]>());
  tagsOf.current = new Map([...(sections ?? []).flatMap((x) => x.items), ...Object.values(extras).flat(), ...(srcItems ?? [])].map((i) => [i.id, i.tags ?? []]));
  useEffect(() => {
    const tagged = (e: Event) => {
      const { itemId, tag: t } = (e as CustomEvent<ItemTaggedDetail>).detail;
      const have = tagsOf.current.get(itemId);
      if (have && !have.some((x) => x.id === t.id)) patchRef.current(itemId, { tags: [...have, t] });
    };
    const open = (e: Event) => pickChip((e as CustomEvent<ItemTag>).detail);
    const untagged = (e: Event) => {
      const { itemId, tagId } = (e as CustomEvent<ItemUntaggedDetail>).detail;
      const have = tagsOf.current.get(itemId);
      if (have?.some((x) => x.id === tagId)) patchRef.current(itemId, { tags: have.filter((x) => x.id !== tagId) });
    };
    window.addEventListener(ITEM_TAGGED_EVENT, tagged);
    window.addEventListener(ITEM_UNTAGGED_EVENT, untagged);
    window.addEventListener(OPEN_CHIP_EVENT, open);
    return () => {
      window.removeEventListener(ITEM_TAGGED_EVENT, tagged);
      window.removeEventListener(ITEM_UNTAGGED_EVENT, untagged);
      window.removeEventListener(OPEN_CHIP_EVENT, open);
    };
  }, [pickChip]);

  // Inizio del periodo, allineato a quello del server (ultime N×24 ore)
  const since = Date.now() - (days ?? 1) * 86_400_000;

  /** Ricarica una sola sezione; se non ha più nulla da leggere, sparisce. */
  async function reloadSection(category: string | null) {
    if (days === null) return;
    const key = keyOf(category);
    const alone = topic === key;
    setBusy((prev) => new Set(prev).add(key));
    try {
      const base = { ...magazineQuery(days, alone ? key : null, alone ? order : allOrder, !!(q || tag)), category: key, ...(starOnly && { mustRead: true }) };
      const res = await watchApi.magazine(tag ? { ...base, tagId: tag.id } : q ? await withEnglish({ ...base, q }) : base);
      setTopics(res.topics);
      const fresh = res.sections.find((s) => s.category === category);
      setSections((prev) => prev && prev.flatMap((s) => (s.category === category ? (fresh ? [fresh] : []) : [s])));
      if (alone) { setExtras({}); setExhausted(new Set()); }
    } catch (err) {
      ui.toast(`Sezione non aggiornata: ${(err as Error).message}`, { kind: 'error' });
    } finally {
      setBusy((prev) => { const next = new Set(prev); next.delete(key); return next; });
    }
  }

  /** Segna lette le schede in vista e mostra le successive della sezione. */
  async function nextBatch(section: MagazineSection) {
    const all = topic === keyOf(section.category) ? [...section.items, ...Object.values(extras).flat()] : section.items;
    // Con le storie si segnano lette anche tutte le versioni delle altre testate
    const ids = [...new Set([...all.filter((i) => !i.isRead).map((i) => i.id), ...(section.stories ?? []).flatMap((st) => st.memberIds)])];
    const key = keyOf(section.category);
    setBusy((prev) => new Set(prev).add(key));
    try {
      for (let i = 0; i < ids.length; i += 2000) await watchApi.readMany(ids.slice(i, i + 2000));
    } catch {
      ui.toast('Non tutte le schede sono state segnate. Riprova.', { kind: 'error' });
    }
    if (preview && all.some((i) => i.id === preview.id)) closePreview();
    await reloadSection(section.category);
  }

  /** Argomento aperto: altre schede della fonte, dopo quelle già in pagina. */
  async function loadMore(sourceId: string, group: MagazineItem[]) {
    setMoreBusy((prev) => new Set(prev).add(sourceId));
    try {
      const limit = Math.min(SOURCE_MAX, group.length + SOURCE_MORE);
      const res = await watchApi.items(tag ? { sourceId, tagId: tag.id, limit } : q ? await withEnglish({ sourceId, q, limit }) : { sourceId, unread: true, limit });
      const have = new Set(group.map((i) => i.id));
      const first = group[0];
      const added = res.data
        .filter((i) => !have.has(i.id) && new Date(i.listedAt).getTime() >= since)
        .slice(0, SOURCE_MORE)
        .map((i) => ({ ...i, weekVolume: first.weekVolume, sourceFresh: first.sourceFresh }));
      if (added.length === 0) setExhausted((prev) => new Set(prev).add(sourceId));
      else setExtras((prev) => ({ ...prev, [sourceId]: [...(prev[sourceId] ?? []), ...added] }));
    } catch (err) {
      ui.toast(`Aggiornamenti non caricati: ${(err as Error).message}`, { kind: 'error' });
    } finally {
      setMoreBusy((prev) => { const next = new Set(prev); next.delete(sourceId); return next; });
    }
  }

  // Argomento aperto: schede raggruppate per fonte (le fonti che pubblicano meno per prime,
  // come arrivano dal server), dentro la fonte dalla più recente
  const groups = useMemo(() => {
    if (!topic || !sections || order === 'recent' || order === 'stories') return [];
    const map = new Map<string, MagazineItem[]>();
    for (const item of sections.filter((s) => keyOf(s.category) === topic).flatMap((s) => s.items)) {
      const list = map.get(item.sourceId);
      if (list) list.push(item); else map.set(item.sourceId, [item]);
    }
    return [...map].map(([sourceId, items]) => ({
      sourceId,
      items: [...items.sort((a, b) => new Date(b.listedAt).getTime() - new Date(a.listedAt).getTime()), ...(extras[sourceId] ?? [])],
    }));
  }, [topic, sections, extras, order]);

  // Arrivando da "Altri N aggiornamenti di questa fonte": la fonte va in vista
  useEffect(() => {
    const id = pendingSource.current;
    if (!id || groups.length === 0) return;
    pendingSource.current = null;
    const el = document.getElementById(`fonte-${id}`);
    const main = el?.closest('.mag');
    if (!el || !main) return;
    el.scrollIntoView({ block: 'start' });
    // I titoli tradotti arrivano dopo e allungano le schede sopra: per qualche secondo la fonte
    // viene riportata in vista, finché non si tocca la pagina
    const ro = new ResizeObserver(() => el.scrollIntoView({ block: 'start' }));
    const stop = () => {
      ro.disconnect();
      clearTimeout(timer);
      for (const ev of ['wheel', 'touchstart', 'keydown', 'mousedown'] as const) window.removeEventListener(ev, stop);
    };
    const timer = setTimeout(stop, 5000);
    for (const ev of ['wheel', 'touchstart', 'keydown', 'mousedown'] as const) window.addEventListener(ev, stop, { passive: true });
    ro.observe(main);
    return stop;
  }, [groups]);

  const shown = sections ?? [];
  // Sezione in lettura: l'ultima il cui titolo è passato sotto la barra fissa
  useCurrentSection(mainRef, topic === null && !srcId && !srcSite && !!sections, sections, setCurrent);

  const cards = shown.reduce((n, s) => n + s.items.length, 0);
  const results = shown.reduce((n, s) => n + s.total, 0);
  // Parole dei conteggi: con la ricerca sono risultati, non elementi da leggere
  const countWord = q ? 'risultati' : 'da leggere';
  // Ricerca da passare alla lista: la frase o la chip
  const listSearch = tag ? `tag=${encodeURIComponent(tag.id)}&tagName=${encodeURIComponent(tag.name)}` : `q=${encodeURIComponent(q ?? '')}`;
  const focus = !!(srcId || srcSite);
  const hasActiveFilters = !!(q || tag || starOnly || topic || focus);
  const headSite = srcSite || (srcItems?.[0] ? siteOf(srcItems[0].url) : '');

  return (
    <div className={preview ? 'has-preview' : undefined}>
      <div className="updates-bar mag-sticky" ref={barRef}>
        <div className="toolbar mag-bar">
          <h1 className="page-title mr-2">Rivista</h1>
          {/* Nella vista di una fonte o di un sito periodo, ricerca e ordine non valgono */}
          {!focus && (<>
          <div className="tabs" role="tablist" aria-label="Periodo">
            {PERIODS.map((p) => (
              <button key={p.days} type="button" role="tab" className="tab" aria-selected={days === p.days} onClick={() => choosePeriod(p.days)}>{p.label}</button>
            ))}
          </div>
          <div className="mag-search" role="search">
            <Search size={15} aria-hidden="true" className="mag-search-icon" />
            <label htmlFor="mag-search" className="sr-only">Cerca negli aggiornamenti</label>
            <input
              ref={searchRef}
              id="mag-search"
              type="search"
              className="input mag-search-input"
              placeholder="Cerca…  ( / )"
              value={query}
              autoComplete="off"
              enterKeyHint="search"
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') applySearch(query);
                if (e.key === 'Escape') { if (query) clearSearch(); else e.currentTarget.blur(); }
              }}
            />
            {query && (
              <button type="button" className="mag-search-clear" onClick={clearSearch} aria-label="Cancella la ricerca" title="Cancella la ricerca">
                <X size={14} aria-hidden="true" />
              </button>
            )}
          </div>
          {topic !== undefined && !q && (
            <div className="tabs mag-order" role="tablist" aria-label="Ordine delle schede">
              {ORDERS.filter((o) => topic !== null || o.order === 'stories' || o.order === 'recent').map((o) => (
                <button key={o.order} type="button" role="tab" className="tab" aria-selected={effOrder === o.order} onClick={() => chooseOrder(o.order)} title={o.title}>
                  {o.order === 'stories' ? <Sparkles size={13} aria-hidden="true" /> : o.order === 'recent' ? <Clock size={13} aria-hidden="true" /> : o.order === 'rare' ? <ArrowUpNarrowWide size={13} aria-hidden="true" /> : <ArrowDownWideNarrow size={13} aria-hidden="true" />}
                  <span>{o.label}</span>
                </button>
              ))}
            </div>
          )}
          </>)}
          <span className="flex-1" />
          {hasActiveFilters && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={resetFilters} title="Azzera i filtri e torna alla rivista completa">
              <FilterX size={14} aria-hidden="true" />
              <span className="hidden sm:inline">Azzera filtri</span>
            </button>
          )}
          <button type="button" className="icon-btn" onClick={() => days !== null && topic !== undefined && load(days, topic, effOrder, q, tag)} disabled={loading} aria-label="Aggiorna la rivista" title="Aggiorna la rivista">
            <RefreshCw size={16} aria-hidden="true" className={loading ? 'animate-spin' : undefined} />
          </button>
          <Link href="/updates/overview" className="btn btn-secondary btn-sm" title="Panoramica: cosa succede a colpo d'occhio">
            <LayoutDashboard size={14} aria-hidden="true" />
            <span className="hidden sm:inline">Panoramica</span>
          </Link>
          <Link href="/updates/papers" className="btn btn-secondary btn-sm" title="Paper: abstract e PDF, senza riassunto automatico">
            <GraduationCap size={14} aria-hidden="true" />
            <span className="hidden sm:inline">Paper</span>
          </Link>
          <Link href="/updates" className="btn btn-secondary btn-sm" aria-label="Lista degli aggiornamenti" title="Lista degli aggiornamenti">
            <LayoutList size={14} aria-hidden="true" />
            <span className="hidden sm:inline">Lista</span>
          </Link>
        </div>
        {!focus && <SearchChips active={tag?.id ?? null} onPick={pickChip} />}
        {!focus && topics.length > 1 && <TopicIndex topics={topics} topic={topic} onChoose={chooseTopic} searching={!!q} onReorder={() => setOrdering(true)} current={current} star={{ on: starOnly, sources: mustReadSources.size, onToggle: toggleStarOnly }} />}
        {catSites.length > 0 && (
          <PillScroller label="Siti con aggiornamenti" prevLabel="Siti precedenti" nextLabel="Altri siti" follow={topics.length > 1} watch={srcId ?? srcSite ?? ''} navClass="mag-site-index">
            {catSites.map((g) => (
              <button
                key={g.site}
                type="button"
                className="pill"
                aria-pressed={srcSite === g.site || (srcId != null && g.ids.includes(srcId))}
                onClick={() => openSite(g.site, g.ids)}
                title={`Vai agli aggiornamenti di ${g.site}`}
                translate="no"
              >
                <Favicon site={g.site} />
                <span className="truncate" style={{ maxWidth: '12rem' }}>{g.site}</span>
                <span className="mag-pill-count">{g.unread}</span>
              </button>
            ))}
          </PillScroller>
        )}
      </div>

      <main className="mag" ref={mainRef}>
        {focus ? (
          <section className="mag-section mag-source-view" aria-busy={srcLoading}>
            <header className="mag-section-head">
              <button type="button" className="btn btn-secondary btn-sm" onClick={closeSource} title="Torna alla rivista, dov’eri">
                <ChevronLeft size={14} aria-hidden="true" /> Indietro
              </button>
              {headSite && <Favicon site={headSite} />}
              <h2 className="truncate">{srcSite ?? srcItems?.[0]?.source.name ?? srcFrom.current?.source.name ?? 'Fonte'}</h2>
              <span className="mag-count">
                {srcItems ? `${srcTotal} ${srcTotal === 1 ? 'articolo' : 'articoli'}` : ''}
                {srcId && srcFrom.current?.sourceId === srcId && ` · ${srcFrom.current.weekVolume} in 7 giorni`}
              </span>
              <span className="flex-1" />
              <Link href={srcId ? `/updates?source=${encodeURIComponent(srcId)}` : `/updates?site=${encodeURIComponent(srcSite ?? '')}`} className="btn btn-ghost btn-sm" title="Apri nella lista">Lista</Link>
            </header>
            {srcItems === null ? (
              <div className="mag-grid" aria-label="Caricamento">
                {Array.from({ length: 6 }, (_, i) => <div key={i} className="mag-card mag-skeleton" />)}
              </div>
            ) : srcItems.length === 0 ? (
              <div className="mag-empty"><p>{srcSite ? 'Questo sito non ha articoli.' : 'Questa fonte non ha articoli.'}</p></div>
            ) : (
              <div className="mag-grid">
                {srcItems.map((item) => (
                  <Card
                    key={item.id}
                    item={item}
                    now={now}
                    lead={false}
                    translation={item.titleIt ?? translations.get(item.title)}
                    onOpen={openPreview}
                    onRead={setRead}
                    onSave={save}
                    onHide={hide}
                    onSummary={setSummaryFor}
                    onOpenTag={(t) => { srcBack.current = null; setSrcId(null); setSrcSite(null); pickChip(t); }}
                    onUntag={untag}
                    onSource={srcSite ? openSource : undefined}
                    onSimilar={openSimilar}
                    mustRead={mustReadSources.has(item.sourceId)}
                    onMustRead={toggleMustRead}
                  />
                ))}
              </div>
            )}
            {srcItems && srcItems.length < srcTotal && (
              <div className="mag-more">
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => { if (srcId) loadSource(srcId, srcPage + 1); else if (srcSite) loadSite(srcSite, srcPage + 1); }} disabled={srcLoading}>
                  {srcLoading ? 'Carico…' : `Mostra altri ${Math.min(SOURCE_PAGE, srcTotal - srcItems.length)} (ne restano ${srcTotal - srcItems.length})`}
                </button>
              </div>
            )}
            {srcId && <WeekList sourceId={srcId} onOpen={openPreview} />}
          </section>
        ) : (<>
        {error && (
          <div className="mag-empty" role="alert">
            <p>{error}</p>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => days !== null && topic !== undefined && load(days, topic, effOrder, q, tag)}>Riprova</button>
          </div>
        )}
        {!error && sections === null && (
          <div className="mag-grid" aria-busy="true" aria-label="Caricamento">
            {Array.from({ length: 6 }, (_, i) => <div key={i} className="mag-card mag-skeleton" />)}
          </div>
        )}
        {!error && q && sections !== null && cards > 0 && (
          <div className="mag-search-summary" role="status">
            <span>
              <strong>{results}</strong> {results === 1 ? 'risultato' : 'risultati'} per {tag ? <>«{q}» o col tag #{tag.name}</> : <>«{q}»</>}
              {topic ? ' in questo argomento' : ''} · {PERIODS.find((p) => p.days === days)?.label.toLowerCase()}, letti compresi
            </span>
            {searchInfo && !searchInfo.complete && <span className="text-fg-muted">Nessun titolo con tutte le parole: i più vicini</span>}
            {searchInfo && searchInfo.concepts.length > 0 && (
              <span className="text-fg-muted" title="Forme cercate per ciascun concetto">
                Anche: {searchInfo.concepts.map((c) => c.slice(0, 3).join(' / ')).join(' + ')}
              </span>
            )}
            <span className="flex-1" />
            <Link href={`/updates?${listSearch}${topic ? `&category=${encodeURIComponent(topic)}` : ''}`} className="btn btn-ghost btn-sm">Cerca in tutto l’archivio</Link>
            <button type="button" className="btn btn-ghost btn-sm" onClick={clearSearch}><X size={14} aria-hidden="true" /> Chiudi ricerca</button>
          </div>
        )}
        {!error && sections !== null && cards === 0 && (q ? (
          <div className="mag-empty">
            <p>Nessun risultato per «{q}» {topic ? 'in questo argomento, ' : ''}nel periodo scelto.</p>
            <p className="text-fg-muted">Prova un periodo più lungo, parole diverse, oppure cerca in tutto l’archivio.</p>
            <div className="flex gap-2">
              <Link href={`/updates?${listSearch}`} className="btn btn-secondary btn-sm">Cerca in tutto l’archivio</Link>
              <button type="button" className="btn btn-ghost btn-sm" onClick={clearSearch}>Chiudi ricerca</button>
            </div>
          </div>
        ) : (
          starOnly ? (
            <div className="mag-empty">
              <p>{mustReadSources.size === 0
                ? 'Nessuna fonte da non perdere.'
                : topic ? 'Niente di non letto dalle fonti da non perdere in questo argomento, nel periodo scelto.' : 'Niente di non letto dalle fonti da non perdere, nel periodo scelto.'}</p>
              <p className="text-fg-muted">{mustReadSources.size === 0 ? 'Tocca ☆ in fondo a una scheda per aggiungere la sua fonte.' : 'Prova un periodo più lungo.'}</p>
              <div className="flex gap-2">
                {topic && <button type="button" className="btn btn-secondary btn-sm" onClick={() => chooseTopic(null)}>Torna a «Tutti» (★)</button>}
                <button type="button" className="btn btn-secondary btn-sm" onClick={toggleStarOnly}>{topic ? 'Mostra tutte le fonti di questo argomento' : 'Mostra tutte le fonti'}</button>
              </div>
            </div>
          ) : (
          <div className="mag-empty">
            <p>{topic ? 'Niente di non letto in questo argomento, nel periodo scelto.' : 'Niente di non letto in questo periodo.'}</p>
            <p className="text-fg-muted">Prova un periodo più lungo, oppure apri la lista completa.</p>
          </div>
          )
        ))}
        {shown.map((section) => {
          const key = keyOf(section.category);
          const isBusy = busy.has(key);
          const more = section.storyCount !== undefined ? section.storyCount > section.items.length : section.total > section.items.length;
          const alone = topic === key;
          const listHref = q ? `/updates?category=${encodeURIComponent(key)}&${listSearch}` : `/updates?category=${encodeURIComponent(key)}&view=unread`;
          if (section.items.length === 0) return null;
          return (
            <section key={key} className="mag-section" aria-busy={isBusy} data-cat={key}>
              <header className="mag-section-head">
                <h2>
                  {alone
                    ? (section.category ?? 'Senza categoria')
                    : <button type="button" className="mag-topic-link" onClick={() => chooseTopic(key)} title="Apri solo questo argomento: tutti gli aggiornamenti, fonte per fonte">{section.category ?? 'Senza categoria'}</button>}
                </h2>
                <span className="mag-count">
                  {section.storyCount !== undefined
                    ? `${section.storyCount} ${section.storyCount === 1 ? 'storia' : 'storie'} da ${section.total} ${countWord} · ${section.sources} ${section.sources === 1 ? 'fonte' : 'fonti'}`
                    : alone
                    ? `${section.total} ${countWord} · ${section.sources} ${section.sources === 1 ? 'fonte' : 'fonti'}`
                    : `${section.items.length} di ${section.sources} ${section.sources === 1 ? 'fonte' : 'fonti'} · ${section.total} ${countWord}`}
                </span>
                <span className="flex-1" />
                {!q && (
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => nextBatch(section)} disabled={isBusy} title={alone ? 'Segna lette tutte le schede in pagina' : 'Segna lette queste schede e mostra le successive'}>
                    <CheckCheck size={14} aria-hidden="true" />
                    <span>{alone ? 'Segna tutte lette' : more ? 'Lette, avanti' : 'Segna lette'}</span>
                  </button>
                )}
                <Link href={listHref} className="btn btn-ghost btn-sm" title="Apri la categoria nella lista">Lista</Link>
              </header>
              {section.stories ? (() => {
                const storyOf = new Map(section.stories.map((st) => [st.leadId, st]));
                // Tutte le storie come schede; la prima grande se la sezione ne ha almeno tre
                const cardsTop = section.items;
                return (<>
                  <div className="mag-grid">
                    {cardsTop.map((item, i) => (
                      <Card
                        key={item.id}
                        item={item}
                        now={now}
                        lead={i === 0 && cardsTop.length >= 3}
                        translation={item.titleIt ?? translations.get(item.title)}
                        onOpen={openPreview}
                        onRead={setRead}
                        onSave={save}
                        onHide={hide}
                        onSummary={setSummaryFor}
                        onOpenTag={pickChip}
                        onUntag={untag}
                        onSource={openSource}
                        isNew={newSourceIds.has(item.sourceId)}
                        onSimilar={openSimilar}
                        mustRead={mustReadSources.has(item.sourceId)}
                        onMustRead={toggleMustRead}
                        story={storyOf.get(item.id)}
                        onOpenMember={openPreviewById}
                      />
                    ))}
                  </div>
                </>);
              })() : alone && (order === 'recent' || order === 'stories') ? (
                // Ordine di tempo: tutte le schede dell'argomento dalla più nuova, senza gruppi per fonte
                <div className="mag-grid">
                  {[...section.items].sort((a, b) => b.listedAt.localeCompare(a.listedAt)).map((item) => (
                    <Card
                      key={item.id}
                      item={item}
                      now={now}
                      lead={false}
                      translation={item.titleIt ?? translations.get(item.title)}
                      searching={!!q}
                      onOpen={openPreview}
                      onRead={setRead}
                      onSave={save}
                      onHide={hide}
                      onSummary={setSummaryFor}
                      onOpenTag={pickChip}
                      onUntag={untag}
                      onSource={openSource}
                      isNew={newSourceIds.has(item.sourceId)}
                      onSimilar={openSimilar}
                      mustRead={mustReadSources.has(item.sourceId)}
                      onMustRead={toggleMustRead}
                    />
                  ))}
                </div>
              ) : alone ? groups.map((g) => {
                const first = g.items[0];
                const left = first.sourceFresh - g.items.length;
                const loadingMore = moreBusy.has(g.sourceId);
                return (
                  <div key={g.sourceId} id={`fonte-${g.sourceId}`} className="mag-group">
                    <header className="mag-group-head">
                      <Favicon site={siteOf(first.url)} />
                      <h3>{first.source.name}</h3>
                      {newSourceIds.has(g.sourceId) && <span className="badge badge-new shrink-0" title="Fonte aggiunta di recente">Nuova</span>}
                      <span className="mag-count">
                        {first.sourceFresh} {countWord} · {first.weekVolume} in 7 giorni
                      </span>
                      <span className="flex-1" />
                      <Link href={q ? `/updates?source=${g.sourceId}&${listSearch}` : `/updates?source=${g.sourceId}&view=unread`} className="btn btn-ghost btn-sm" title="Apri la fonte nella lista">Lista</Link>
                    </header>
                    <div className="mag-grid">
                      {g.items.map((item) => (
                        <Card
                          key={item.id}
                          item={item}
                          now={now}
                          lead={false}
                          translation={item.titleIt ?? translations.get(item.title)}
                          onOpen={openPreview}
                          onRead={setRead}
                          onSave={save}
                          onHide={hide}
                          onSummary={setSummaryFor}
                      onOpenTag={pickChip}
                      onUntag={untag}
                      onSource={openSource}
                      isNew={newSourceIds.has(item.sourceId)}
                      onSimilar={openSimilar}
                      mustRead={mustReadSources.has(item.sourceId)}
                      onMustRead={toggleMustRead}
                        />
                      ))}
                    </div>
                    {left > 0 && !exhausted.has(g.sourceId) && (
                      <div className="mag-more">
                        {g.items.length < SOURCE_MAX ? (
                          <button type="button" className="btn btn-secondary btn-sm" onClick={() => loadMore(g.sourceId, g.items)} disabled={loadingMore}>
                            {loadingMore ? 'Carico…' : left <= SOURCE_MORE ? `Mostra gli altri ${left}` : `Mostra altri ${SOURCE_MORE} (ne restano ${left})`}
                          </button>
                        ) : (
                          <Link href={q ? `/updates?source=${g.sourceId}&${listSearch}` : `/updates?source=${g.sourceId}&view=unread`} className="btn btn-secondary btn-sm">Vedi i restanti {left} nella lista</Link>
                        )}
                      </div>
                    )}
                  </div>
                );
              }) : (
                <div className="mag-grid">
                  {section.items.map((item, i) => (
                    <Card
                      key={item.id}
                      item={item}
                      now={now}
                      lead={i === 0 && section.items.length >= 3}
                      translation={item.titleIt ?? translations.get(item.title)}
                      onMore={() => chooseTopic(key, item.sourceId)}
                      searching={!!q}
                      onOpen={openPreview}
                      onRead={setRead}
                      onSave={save}
                      onHide={hide}
                      onSummary={setSummaryFor}
                      onOpenTag={pickChip}
                      onUntag={untag}
                      onSource={openSource}
                      isNew={newSourceIds.has(item.sourceId)}
                      onSimilar={openSimilar}
                      mustRead={mustReadSources.has(item.sourceId)}
                      onMustRead={toggleMustRead}
                    />
                  ))}
                </div>
              )}
              {!alone && more && (
                <div className="mag-more">
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => chooseTopic(key)}>
                    {section.storyCount !== undefined
                      ? `Tutte le ${section.storyCount} storie dell’argomento`
                      : <>Vedi tutto l’argomento ({section.sources} {section.sources === 1 ? 'fonte' : 'fonti'}, {section.total} {q ? 'risultati' : 'aggiornamenti'})</>}
                  </button>
                </div>
              )}
            </section>
          );
        })}
        </>)}
      </main>

      {preview && (
        <ItemPreview
          key={preview.id}
          item={preview}
          onClose={closePreview}
          onSave={save}
          onMarkUnread={(it) => { setRead(it, false); closePreview(); }}
          onOpenItem={openPreview}
          initialSimilar={previewSimilar}
          onPrev={() => goToId(navEnds.prev)}
          onNext={() => goToId(navEnds.next)}
          hasPrev={!!navEnds.prev}
          hasNext={!!navEnds.next}
        />
      )}

      {ordering && (
        <CategoryOrderModal
          topics={topics}
          onClose={() => setOrdering(false)}
          onSaved={() => { if (days !== null && topic !== undefined) load(days, topic, effOrder, q, tag); }}
        />
      )}

      {summaryFor && (
        <SummaryModal
          key={summaryFor.id}
          item={summaryFor}
          onClose={() => setSummaryFor(null)}
          onOpenArticle={() => { const it = summaryFor; setSummaryFor(null); openPreview(it); }}
        />
      )}
    </div>
  );
}
