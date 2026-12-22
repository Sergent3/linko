'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { BookmarkPlus, Check, CheckCheck, Circle, ExternalLink, FileDown, LayoutList, Megaphone, Newspaper, RefreshCw, Search, Sparkles, Star, X } from 'lucide-react';
import { PillScroller } from '@/components/updates/PillScroller';
import TopicIndex from '@/components/updates/TopicIndex';
import CategoryOrderModal from '@/components/updates/CategoryOrderModal';
import { useUI } from '@/components/ui/UIProvider';
import { watchApi } from '@/lib/api';
import { useCurrentSection } from '@/lib/current-section';
import { authorsLabel, sourceLabel } from '@/lib/paper';
import { translateTexts, withEnglish } from '@/lib/translate';

/* Paper, come la Rivista: una sezione per categoria (nell'ordine scelto in «Configura»), solo i
 * non letti, uno per id arXiv. In ogni sezione prima i paper "Per te" (con il motivo), poi i più
 * recenti. Con una ricerca o una fonte scelta, un elenco unico (anche i già letti). Nessun modello. */

const PERIODS = [
  { days: 1, label: 'Oggi' },
  { days: 3, label: '3 giorni' },
  { days: 7, label: '7 giorni' },
] as const;
type Days = (typeof PERIODS)[number]['days'];
const DAYS_KEY = 'linko_papers_days';
const SEARCH_DEBOUNCE_MS = 450;
const PAGE = 24;
const NO_CATEGORY = '-';
const keyOf = (category: string | null) => category ?? NO_CATEGORY;

type Sections = Awaited<ReturnType<typeof watchApi.paperSections>>;
type Shelf = Awaited<ReturnType<typeof watchApi.papers>>;
type Picks = Awaited<ReturnType<typeof watchApi.paperPicks>>;

/** Scheda di un paper: quello che serve a tutte le viste (sezioni, ricerca, Per te). */
interface CardPaper {
  id: string;
  url: string;
  title: string;
  titleIt: string | null;
  listedAt: string;
  isRead: boolean;
  savedBookmarkId: string | null;
  source: { id: string; name: string };
  paper: { source: string; id?: string; authors: string[]; categories: string[]; abstract: string; pdfUrl?: string };
  boost?: 'both' | 'author' | 'topic' | null;
  terms?: string[];
  refs?: { source: string; url: string }[];
  lists?: string[];
  memberIds?: string[];
}

const BOOST_LABEL = {
  both: 'Stesso autore e stesso tema di un paper salvato',
  author: 'Stesso autore di un paper salvato',
  topic: 'Stesso tema di un paper salvato',
} as const;

const fmtDay = new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** Spezza un abstract lungo: il traduttore rifiuta un testo di varie migliaia di caratteri. */
function piecesOf(text: string): string[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  const max = 2800;
  const parts: string[] = [];
  let rest = clean;
  while (rest.length > max) {
    const slice = rest.slice(0, max);
    const cut = slice.lastIndexOf('. ');
    const at = cut > 400 ? cut + 1 : max;
    parts.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

function excerptOf(text: string, max = 260): { short: string; more: boolean } {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return { short: clean, more: false };
  const slice = clean.slice(0, max);
  const cut = Math.max(slice.lastIndexOf('. '), slice.lastIndexOf('? '), slice.lastIndexOf('! '));
  return { short: `${(cut > 120 ? slice.slice(0, cut + 1) : slice).trim()}…`, more: true };
}

const abstractCache = new Map<string, string | null>();

/** Scheda nello stile della Rivista: liste, titolo (e traduzione), autori, perché è qui, abstract riducibile. */
function PaperCard({ item, titleIt, onRead, onSaved, mustRead, onMustRead }: {
  item: CardPaper;
  titleIt?: string;
  onRead: (item: CardPaper, isRead: boolean) => void;
  onSaved: (id: string) => void;
  /** La fonte è "da non perdere" (stella piena); clic per cambiarlo. */
  mustRead?: boolean;
  onMustRead?: (source: { id: string; name: string }) => void;
}) {
  const ui = useUI();
  const paper = item.paper;
  const [open, setOpen] = useState(false);
  const [it, setIt] = useState<string | null | undefined>(abstractCache.get(item.id));
  const [original, setOriginal] = useState(false);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const italianTitle = titleIt || item.titleIt || '';
  // L'abstract si traduce solo quando lo si apre: in «Tutti» le schede sono centinaia
  useEffect(() => {
    if (!open || it !== undefined) return;
    let alive = true;
    translateTexts(piecesOf(paper.abstract))
      .then(({ texts, langs }) => {
        const joined = texts.map((t) => t.trim()).filter(Boolean).join(' ');
        const value = !langs[0]?.startsWith('it') && joined && joined.toLowerCase() !== paper.abstract.trim().toLowerCase() ? joined : null;
        abstractCache.set(item.id, value);
        if (alive) setIt(value);
      })
      .catch(() => { if (alive) setIt(null); });
    return () => { alive = false; };
  }, [open, it, item.id, paper.abstract]);
  const body = open ? (!original && it ? it : paper.abstract) : excerptOf(paper.abstract).short;
  const lists = item.lists && item.lists.length > 0 ? item.lists : [item.source.name];

  return (
    <article className={`mag-card paper-card ${item.isRead ? 'is-read' : ''}`}>
      <div className="mag-body" data-tag-item={item.id}>
        <p className="paper-card-kicker" translate="no">
          {sourceLabel(paper.source)}{paper.id ? ` · ${paper.id}` : ''}
          <span className="text-fg-faint"> · {fmtDay.format(new Date(item.listedAt))}</span>
        </p>
        <h3 className="mag-title">
          <a href={item.url} target="_blank" rel="noopener noreferrer" translate="no" onClick={() => onRead(item, true)}>{item.title}</a>
        </h3>
        {italianTitle && italianTitle !== item.title && <p className="mag-title-it" lang="it">{italianTitle}</p>}
        {paper.authors.length > 0 && <p className="mag-paper-authors" translate="no">{authorsLabel(paper.authors)}</p>}
        {((item.terms?.length ?? 0) > 0 || (item.refs?.length ?? 0) > 0 || item.boost) && (
          <p className="paper-card-why">
            <Sparkles size={12} aria-hidden="true" />
            {item.refs && item.refs.length > 0 && (
              <span className="paper-picks-ref">
                <Megaphone size={12} aria-hidden="true" />
                Segnalato da {item.refs.map((r, k) => <span key={r.url}>{k > 0 && ', '}<a href={r.url} target="_blank" rel="noopener noreferrer" translate="no">{r.source}</a></span>)}
              </span>
            )}
            {item.boost && <span>{BOOST_LABEL[item.boost]}</span>}
            {item.terms && item.terms.length > 0 && <span>parla di <b translate="no">{item.terms.join(', ')}</b></span>}
          </p>
        )}
        <p className="paper-card-abstract" lang={open && it && !original ? 'it' : undefined}>{body}</p>
        <p className="paper-card-links">
          <button type="button" onClick={() => setOpen((v) => !v)}>{open ? 'Riduci' : 'Abstract intero'}</button>
          {open && it && <button type="button" onClick={() => setOriginal((v) => !v)}>{original ? 'In italiano' : 'Originale'}</button>}
        </p>
        <div className="mag-foot">
          <span className="mag-volume truncate" translate="no" title={lists.join('\n')}>{lists.length > 1 ? `in ${lists.length} liste` : lists[0]}</span>
          <span className="mag-actions">
            {onMustRead && (
              <button
                type="button"
                className={`icon-btn icon-btn-sm ${mustRead ? 'must-read-on' : ''}`}
                onClick={() => onMustRead(item.source)}
                aria-pressed={!!mustRead}
                aria-label={mustRead ? `${item.source.name}: togli da “Da non perdere”` : `${item.source.name}: da non perdere`}
                title={mustRead ? `${item.source.name} è da non perdere: clic per togliere` : `Da non perdere: metti gli articoli di ${item.source.name} in cima alla Rivista finché non li leggi`}
              >
                <Star size={14} aria-hidden="true" fill={mustRead ? 'currentColor' : 'none'} />
              </button>
            )}
            {paper.pdfUrl && (
              <button
                type="button"
                className="icon-btn icon-btn-sm"
                disabled={pdfBusy}
                aria-label="Scarica il PDF"
                title="Scarica il PDF"
                onClick={() => {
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
            <a href={item.url} className="icon-btn icon-btn-sm" target="_blank" rel="noopener noreferrer" onClick={() => onRead(item, true)} aria-label="Apri la pagina" title="Apri la pagina">
              <ExternalLink size={14} aria-hidden="true" />
            </a>
            <button
              type="button"
              className="icon-btn icon-btn-sm"
              disabled={!!item.savedBookmarkId || saving}
              aria-label="Salva"
              title={item.savedBookmarkId ? 'Già salvato' : 'Salva: i prossimi paper simili salgono'}
              onClick={() => {
                setSaving(true);
                watchApi.saveItem(item.id)
                  .then(() => onSaved(item.id))
                  .catch((err: unknown) => ui.toast(err instanceof Error ? err.message : 'Non riesco a salvarlo', { kind: 'error' }))
                  .finally(() => setSaving(false));
              }}
            >
              <BookmarkPlus size={14} aria-hidden="true" />
            </button>
            <button type="button" className="icon-btn icon-btn-sm" onClick={() => onRead(item, !item.isRead)} aria-label={item.isRead ? 'Segna come non letto' : 'Segna come letto'} title={item.isRead ? 'Segna come non letto' : 'Segna come letto'}>
              {item.isRead ? <Circle size={14} aria-hidden="true" /> : <Check size={14} aria-hidden="true" />}
            </button>
          </span>
        </div>
      </div>
    </article>
  );
}

/** "Per te": riassunto in cima a «Tutti», i 10 paper più vicini ai tuoi interessi. */
function PaperPicks({ picks, titleIt }: { picks: Picks; titleIt: (title: string) => string | undefined }) {
  if (picks.data.length === 0) return null;
  return (
    <section className="paper-picks" aria-label="Paper per te">
      <header className="paper-picks-head">
        <Sparkles size={15} aria-hidden="true" />
        <h2>Per te</h2>
        <span className="text-fg-muted">i più vicini ai tuoi interessi e i più segnalati, da tutte le categorie</span>
      </header>
      <ol>
        {picks.data.map((p, i) => {
          const it = titleIt(p.title) || p.titleIt || '';
          return (
            <li key={p.id} className={p.isRead ? 'is-read' : undefined}>
              <span className="paper-picks-n">{i + 1}</span>
              <div className="paper-picks-main">
                <a href={p.url} target="_blank" rel="noopener noreferrer" className="paper-picks-title" translate="no" onClick={() => watchApi.updateItem(p.id, { isRead: true }).catch(() => {})}>{p.title}</a>
                {it && it !== p.title && <span className="paper-picks-it" lang="it">{it}</span>}
                <span className="paper-picks-why">
                  {p.refs.length > 0 && (
                    <span className="paper-picks-ref">
                      <Megaphone size={12} aria-hidden="true" />
                      Segnalato da {p.refs.map((r, k) => <span key={r.url}>{k > 0 && ', '}<a href={r.url} target="_blank" rel="noopener noreferrer" translate="no">{r.source}</a></span>)}
                    </span>
                  )}
                  {p.boost && <span className="paper-picks-boost">{BOOST_LABEL[p.boost]}</span>}
                  {p.terms.length > 0 && <span>parla di <b translate="no">{p.terms.join(', ')}</b></span>}
                  <span className="text-fg-faint" translate="no">{p.source.name}</span>
                </span>
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

export default function PapersPage() {
  const ui = useUI();
  const [days, setDays] = useState<Days>(1);
  // Argomento aperto (chiave della categoria, "-" = senza); null = «Tutti»
  const [category, setCategory] = useState<string | null>(null);
  const [source, setSource] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [q, setQ] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [sections, setSections] = useState<Sections | null>(null);
  const [shelf, setShelf] = useState<Shelf | null>(null);
  const [topics, setTopics] = useState<Sections['topics']>([]);
  const [picks, setPicks] = useState<Picks | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [shown, setShown] = useState(PAGE);
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [ordering, setOrdering] = useState(false);
  const [current, setCurrent] = useState<string | null>(null);
  const [titleTr, setTitleTr] = useState<Map<string, string>>(new Map());
  // Fonti "da non perdere" (stella), come nella Rivista e nella Lista
  const [mustReadIds, setMustReadIds] = useState<Set<string>>(new Set());
  const askedTitles = useRef(new Set<string>());
  const searchRef = useRef<HTMLInputElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const seq = useRef(0);
  // Con una ricerca o una fonte: elenco unico (anche i già letti); altrimenti le sezioni
  const flat = !!q || !!source;

  // Altezza della barra fissa: i titoli delle sezioni si fermano sotto
  useEffect(() => {
    const bar = barRef.current;
    if (!bar) return;
    const root = document.documentElement;
    const ro = new ResizeObserver(() => root.style.setProperty('--bar-h', `${bar.offsetHeight}px`));
    ro.observe(bar);
    return () => { ro.disconnect(); root.style.removeProperty('--bar-h'); };
  }, []);

  // Indietro/Avanti: categoria, fonte e ricerca tornano quelle dell'indirizzo
  useEffect(() => {
    const onPop = () => {
      const params = new URLSearchParams(window.location.search);
      const text = params.get('q')?.trim() || null;
      setCategory(params.get('cat'));
      setSource(params.get('src'));
      setQuery(text ?? '');
      setQ(text);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const queryDays = Number(params.get('days'));
    const saved = Number(localStorage.getItem(DAYS_KEY));
    const next: Days = queryDays === 1 || queryDays === 3 || queryDays === 7 ? queryDays : saved === 3 || saved === 7 ? saved : 1;
    const text = params.get('q')?.trim() || null;
    setDays(next);
    setCategory(params.get('cat'));
    setSource(params.get('src'));
    setQuery(text ?? '');
    setQ(text);
    setReady(true);
  }, []);

  const load = useCallback(async (period: Days, cat: string | null, src: string | null, text: string | null) => {
    const n = ++seq.current;
    setLoading(true);
    setError('');
    try {
      if (!text && !src) {
        const body = await watchApi.paperSections(period, cat ?? undefined);
        if (n !== seq.current) return;
        setSections(body);
        setTopics(body.topics);
        setShelf(null);
        setMustReadIds(new Set(body.mustReadSources ?? []));
      } else {
        const qAlt = text ? (await withEnglish({ q: text })).qAlt : undefined;
        const body = await watchApi.papers(period, cat ?? undefined, src ?? undefined, text ?? undefined, qAlt);
        if (n !== seq.current) return;
        setShelf(body);
        setSections(null);
        setShown(PAGE);
        setMustReadIds(new Set(body.mustReadSources ?? []));
      }
    } catch (err) {
      if (n === seq.current) setError(err instanceof Error ? err.message : 'Non riesco a caricare i paper');
    } finally {
      if (n === seq.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (ready) void load(days, category, source, q);
  }, [ready, days, category, source, q, load]);

  // Per te: a parte (la prima volta il server impiega qualche secondo)
  const loadPicks = useCallback((period: Days) => {
    watchApi.paperPicks(period).then(setPicks).catch(() => setPicks(null));
  }, []);
  useEffect(() => { if (ready) loadPicks(days); }, [ready, days, loadPicks]);

  const applySearch = useCallback((text: string) => {
    const next = text.trim() || null;
    if (next === q) return;
    const url = new URL(window.location.href);
    if (next === null) url.searchParams.delete('q');
    else url.searchParams.set('q', next);
    window.history.replaceState(null, '', url);
    setQ(next);
  }, [q]);

  useEffect(() => {
    if (!ready) return;
    const timer = setTimeout(() => applySearch(query), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query, ready, applySearch]);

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

  const visible: CardPaper[] = useMemo(
    () => (sections ? sections.sections.flatMap((s) => s.items) : (shelf?.data.slice(0, shown) ?? [])),
    [sections, shelf, shown],
  );

  // Titoli tradotti nel browser (stesso traduttore del resto di Linko, niente DeepSeek)
  useEffect(() => {
    const titles = [...new Set([...visible, ...(picks?.data ?? [])].filter((i) => !i.titleIt && i.title.trim() && !askedTitles.current.has(i.title)).map((i) => i.title))];
    if (titles.length === 0) return;
    for (const t of titles) askedTitles.current.add(t);
    translateTexts(titles)
      .then(({ texts, langs }) => {
        const pairs = titles.flatMap((title, i) => {
          const tr = texts[i]?.trim();
          return tr && !langs[i]?.startsWith('it') && tr.toLowerCase() !== title.trim().toLowerCase() ? [{ title, it: tr }] : [];
        });
        if (pairs.length === 0) return;
        setTitleTr((prev) => { const next = new Map(prev); for (const p of pairs) next.set(p.title, p.it); return next; });
        for (let i = 0; i < pairs.length; i += 200) watchApi.saveTitleTranslations(pairs.slice(i, i + 200)).catch(() => {});
      })
      .catch(() => { for (const t of titles) askedTitles.current.delete(t); });
  }, [visible, picks]);

  useCurrentSection(mainRef, !flat && category === null && !!sections, sections, setCurrent);

  function chooseDays(period: Days) {
    setDays(period);
    localStorage.setItem(DAYS_KEY, String(period));
    const url = new URL(window.location.href);
    url.searchParams.set('days', String(period));
    window.history.replaceState(null, '', url);
  }

  function chooseCategory(next: string | null) {
    if (next === category) return;
    setCategory(next);
    setSource(null);
    const url = new URL(window.location.href);
    if (next === null) url.searchParams.delete('cat');
    else url.searchParams.set('cat', next);
    url.searchParams.delete('src');
    // Un passo nella cronologia: Indietro torna a «Tutti» (o alla categoria di prima)
    window.history.pushState(null, '', url);
    window.scrollTo({ top: 0 });
  }

  function chooseSource(next: string | null) {
    setSource(next);
    const url = new URL(window.location.href);
    if (next === null) url.searchParams.delete('src');
    else url.searchParams.set('src', next);
    window.history.pushState(null, '', url);
  }

  /** Stella sulla fonte: da non perdere sì/no (vale per Rivista, Lista e Paper). */
  async function toggleMustRead(src: { id: string; name: string }) {
    const on = !mustReadIds.has(src.id);
    const flip = (value: boolean) => setMustReadIds((prev) => { const next = new Set(prev); if (value) next.add(src.id); else next.delete(src.id); return next; });
    flip(on);
    try {
      await watchApi.updateSource(src.id, { mustRead: on });
      ui.toast(on ? `${src.name}: da non perdere. I suoi articoli non letti restano in cima alla Rivista` : `${src.name} non è più tra quelle da non perdere`);
    } catch {
      flip(!on);
      ui.toast('Modifica non salvata. Riprova.', { kind: 'error' });
    }
  }

  const patch = (id: string, change: Partial<CardPaper>) => {
    setSections((prev) => prev && ({ ...prev, sections: prev.sections.map((s) => ({ ...s, items: s.items.map((i) => (i.id === id ? { ...i, ...change } : i)) })) }));
    setShelf((prev) => prev && ({ ...prev, data: prev.data.map((i) => (i.id === id ? { ...i, ...change } : i)) }));
  };

  function setRead(item: CardPaper, isRead: boolean) {
    if (item.isRead === isRead) return;
    patch(item.id, { isRead });
    // Tutte le copie (liste arXiv diverse) insieme
    watchApi.readMany(item.memberIds?.length ? item.memberIds : [item.id], isRead).catch(() => {
      patch(item.id, { isRead: !isRead });
      ui.toast('Modifica non salvata. Riprova.', { kind: 'error' });
    });
  }

  function saved(id: string) {
    patch(id, { savedBookmarkId: id, isRead: true });
    ui.toast('Salvato. I prossimi paper simili salgono in cima.');
    loadPicks(days);
  }

  /** Segna lette le schede della sezione e mostra le successive. */
  async function nextBatch(section: Sections['sections'][number]) {
    const key = keyOf(section.category);
    const ids = section.items.filter((i) => !i.isRead).flatMap((i) => i.memberIds);
    setBusy((prev) => new Set(prev).add(key));
    try {
      for (let i = 0; i < ids.length; i += 2000) await watchApi.readMany(ids.slice(i, i + 2000));
      const body = await watchApi.paperSections(days, category ?? undefined);
      setSections(body);
      setTopics(body.topics);
    } catch (err) {
      ui.toast(`Sezione non aggiornata: ${(err as Error).message}`, { kind: 'error' });
    } finally {
      setBusy((prev) => { const next = new Set(prev); next.delete(key); return next; });
    }
  }

  const sourcePills = sections?.sources ?? shelf?.sources.filter((row) => category === null || (row.category ?? NO_CATEGORY) === category) ?? [];
  const sourceTotal = sourcePills.reduce((sum, row) => sum + row.count, 0);
  const cards = sections ? sections.sections.reduce((n, s) => n + s.items.length, 0) : (shelf?.data.length ?? 0);

  return (
    <div>
      <div className="updates-bar mag-sticky" ref={barRef}>
        <div className="toolbar mag-bar">
          <h1 className="page-title mr-2">Paper</h1>
          <div className="tabs" role="tablist" aria-label="Periodo">
            {PERIODS.map((period) => (
              <button key={period.days} type="button" role="tab" className="tab" aria-selected={days === period.days} onClick={() => chooseDays(period.days)}>
                {period.label}
              </button>
            ))}
          </div>
          <div className="mag-search" role="search">
            <Search size={15} aria-hidden="true" className="mag-search-icon" />
            <label htmlFor="paper-search" className="sr-only">Cerca nei paper</label>
            <input
              ref={searchRef}
              id="paper-search"
              type="search"
              className="input mag-search-input"
              placeholder="Cerca…  ( / )"
              value={query}
              autoComplete="off"
              enterKeyHint="search"
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') { e.preventDefault(); applySearch(query); }
                if (e.key === 'Escape') {
                  if (query) { setQuery(''); applySearch(''); }
                  else e.currentTarget.blur();
                }
              }}
            />
            {query && (
              <button type="button" className="mag-search-clear" onClick={() => { setQuery(''); applySearch(''); }} aria-label="Cancella la ricerca" title="Cancella la ricerca">
                <X size={14} aria-hidden="true" />
              </button>
            )}
          </div>
          <span className="flex-1" />
          <button type="button" className="icon-btn" onClick={() => { void load(days, category, source, q); loadPicks(days); }} disabled={loading} aria-label="Aggiorna i paper" title="Aggiorna i paper">
            <RefreshCw size={16} aria-hidden="true" className={loading ? 'animate-spin' : undefined} />
          </button>
          <Link href="/updates/magazine" className="btn btn-secondary btn-sm" title="Rivista">
            <Newspaper size={14} aria-hidden="true" />
            <span className="hidden sm:inline">Rivista</span>
          </Link>
          <Link href="/updates" className="btn btn-secondary btn-sm" title="Lista degli aggiornamenti">
            <LayoutList size={14} aria-hidden="true" />
            <span className="hidden sm:inline">Lista</span>
          </Link>
        </div>
        {topics.length > 0 && (
          <TopicIndex topics={topics} topic={category} onChoose={chooseCategory} searching={!!q} onReorder={() => setOrdering(true)} current={current} unit="da leggere" />
        )}
        {category !== null && sourcePills.length > 1 && (
          <PillScroller label="Fonti" prevLabel="Fonti precedenti" nextLabel="Altre fonti" follow watch={source ?? ''} navClass="mag-site-index">
            <button type="button" className="pill" aria-pressed={source === null} onClick={() => chooseSource(null)}>
              Tutte le fonti
              <span className="mag-pill-count">{sourceTotal}</span>
            </button>
            {sourcePills.map((row) => (
              <button key={row.id} type="button" className="pill" translate="no" title={row.name} aria-pressed={source === row.id} onClick={() => chooseSource(row.id)}>
                <span className="truncate" style={{ maxWidth: '16rem' }}>{row.name}</span>
                <span className="mag-pill-count">{row.count}</span>
              </button>
            ))}
          </PillScroller>
        )}
      </div>

      <main className="mag" ref={mainRef}>
        {error && (
          <div className="mag-empty" role="alert">
            <p>{error}</p>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => void load(days, category, source, q)}>Riprova</button>
          </div>
        )}
        {!error && loading && !sections && !shelf && (
          <div className="mag-grid" aria-busy="true" aria-label="Caricamento">
            {Array.from({ length: 6 }, (_, i) => <div key={i} className="mag-card mag-skeleton" />)}
          </div>
        )}
        {!error && !loading && cards === 0 && (
          <div className="mag-empty">
            <p>{q ? 'Nessun paper per questa ricerca.' : source ? 'Nessun paper di questa fonte, nel periodo scelto.' : category ? 'Niente di non letto in questa categoria, nel periodo scelto.' : 'Niente di non letto in questo periodo.'}</p>
            <p className="text-fg-muted">Prova un periodo più lungo{q ? ' o parole diverse' : ''}.</p>
          </div>
        )}

        {!flat && category === null && picks && <PaperPicks picks={picks} titleIt={(t) => titleTr.get(t)} />}

        {sections?.sections.map((section) => {
          const key = keyOf(section.category);
          const alone = category === key;
          const isBusy = busy.has(key);
          if (section.items.length === 0) return null;
          return (
            <section key={key} className="mag-section" aria-busy={isBusy} data-cat={key}>
              <header className="mag-section-head">
                <h2>
                  {alone
                    ? (section.category ?? 'Senza categoria')
                    : <button type="button" className="mag-topic-link" onClick={() => chooseCategory(key)} title="Apri solo questa categoria">{section.category ?? 'Senza categoria'}</button>}
                </h2>
                <span className="mag-count">
                  {section.total} da leggere{section.picks > 0 ? ` · ${section.picks} per te` : ''}
                </span>
                <span className="flex-1" />
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => void nextBatch(section)} disabled={isBusy} title={section.total > section.items.length ? 'Segna lette queste schede e mostra le successive' : 'Segna lette le schede della sezione'}>
                  <CheckCheck size={14} aria-hidden="true" />
                  <span>{section.total > section.items.length ? 'Lette, avanti' : 'Segna lette'}</span>
                </button>
              </header>
              <div className="mag-grid">
                {section.items.map((item) => (
                  <PaperCard key={item.id} item={item} titleIt={titleTr.get(item.title)} onRead={setRead} onSaved={saved} mustRead={mustReadIds.has(item.source.id)} onMustRead={toggleMustRead} />
                ))}
              </div>
              {!alone && section.total > section.items.length && (
                <div className="mag-more">
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => chooseCategory(key)}>
                    Tutti i {section.total} paper della categoria
                  </button>
                </div>
              )}
            </section>
          );
        })}

        {shelf && (
          <section className="mag-section">
            <header className="mag-section-head">
              <h2>{q ? `Risultati per «${q}»` : shelf.sources.find((s) => s.id === source)?.name ?? 'Fonte'}</h2>
              <span className="mag-count">{shelf.data.length} paper{shelf.capped ? ' (i 300 più recenti)' : ''}, letti compresi</span>
              <span className="flex-1" />
              {source && <button type="button" className="btn btn-ghost btn-sm" onClick={() => chooseSource(null)}><X size={14} aria-hidden="true" /> Tutte le fonti</button>}
            </header>
            <div className="mag-grid">
              {shelf.data.slice(0, shown).map((item) => (
                <PaperCard key={item.id} item={item} titleIt={titleTr.get(item.title)} onRead={setRead} onSaved={saved} mustRead={mustReadIds.has(item.source.id)} onMustRead={toggleMustRead} />
              ))}
            </div>
            {shown < shelf.data.length && (
              <div className="mag-more">
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setShown((n) => n + PAGE)}>Altri paper ({shelf.data.length - shown})</button>
              </div>
            )}
          </section>
        )}
      </main>

      {ordering && (
        <CategoryOrderModal
          topics={topics}
          onClose={() => setOrdering(false)}
          onSaved={() => void load(days, category, source, q)}
        />
      )}
    </div>
  );
}
