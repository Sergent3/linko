'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BookmarkPlus, ChevronLeft, ChevronRight, Circle, ExternalLink, Languages, MonitorSmartphone, Pause, Play, RefreshCw, Scale, Search, Sparkles, Square, Volume2, X } from 'lucide-react';
import { watchApi } from '@/lib/api';
import { asPaper, escapeHtml } from '@/lib/paper';
import { translateHtml, translateTexts } from '@/lib/translate';
import { useViewerAvailable, viewerItemHref } from '@/lib/viewer';
import { rememberViewerPreview } from '@/lib/viewer-return';
import ProxyOpenButton from '@/components/ui/ProxyOpenButton';
import WebSimilar, { takeWebSimilarReturn } from '@/components/updates/WebSimilar';
import ProConPanel, { takeProConReturn } from '@/components/updates/ProConPanel';
import PaperPanel from '@/components/updates/PaperPanel';
import { ItemTags } from '@/components/updates/SearchChips';
import { ITEM_TAGGED_EVENT, OPEN_CHIP_EVENT, type ItemTaggedDetail } from '@/components/updates/SelectionTagger';
import type { ItemTag, SimilarItem, WatchItem, WatchItemContent } from '@/types/api';

const fmtDate = new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
// Data compatta per la lista degli articoli simili
const fmtShort = new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'short', year: 'numeric' });

// Contenuti già scaricati in questa sessione: tornare su un elemento è immediato
const cache = new Map<string, WatchItemContent>();
// Traduzioni già fatte in questa sessione, per elemento
interface Translation { title: string; html: string; from: string | null }
const translations = new Map<string, Translation>();
// Riassunti già chiesti in questa sessione, per elemento
type Summary = { bullets: string[]; conclusion: string };
const summaries = new Map<string, Summary>();

const languageName = new Intl.DisplayNames(['it'], { type: 'language' });
function langLabel(code: string | null): string {
  try { return code ? languageName.of(code) ?? code : 'un\'altra lingua'; } catch { return code ?? 'un\'altra lingua'; }
}

interface Props {
  item: WatchItem;
  /** Pagina di Linko a cui torna la ✕ del viewer remoto (di default quella aperta adesso). */
  viewerBack?: string;
  onClose: () => void;
  onSave: (item: WatchItem) => void;
  onMarkUnread: (item: WatchItem) => void;
  /** Apre un articolo simile nell'anteprima stessa (se assente, i simili aprono il sito). */
  onOpenItem?: (item: WatchItem) => void;
  /** Apre l'anteprima col pannello "Articoli simili" già aperto (dal pulsante nella rivista/lista). */
  initialSimilar?: boolean;
  /** Lettura continua: vai all'articolo precedente/successivo senza tornare alla griglia. */
  onPrev?: () => void;
  onNext?: () => void;
  hasPrev?: boolean;
  hasNext?: boolean;
}

/**
 * Anteprima di un aggiornamento senza lasciare Linko: il post del forum o il
 * corpo dell'articolo, scaricati dal worker con i cookie del sito e ripuliti
 * dal backend (niente script, stili o iframe).
 */
/** Pagina aperta adesso (percorso e filtri), per tornarci dal viewer. */
function backHere(): string {
  return typeof window === 'undefined' ? '/updates' : window.location.pathname + window.location.search;
}

export default function ItemPreview({ item, viewerBack, onClose, onSave, onMarkUnread, onOpenItem, initialSimilar, onPrev, onNext, hasPrev, hasNext }: Props) {
  const viewerAvailable = useViewerAvailable();
  const [showSimilar, setShowSimilar] = useState(!!initialSimilar);
  const [similar, setSimilar] = useState<SimilarItem[] | null>(null);
  const [similarLoading, setSimilarLoading] = useState(false);
  const [similarError, setSimilarError] = useState('');
  const [pdfBusy, setPdfBusy] = useState(false);
  const [pdfError, setPdfError] = useState('');
  useEffect(() => { setPdfBusy(false); setPdfError(''); }, [item.id]);
  // Titoli dei simili tradotti in italiano (solo quelli senza traduzione già salvata)
  const [similarTitles, setSimilarTitles] = useState<Map<string, string>>(new Map());
  // L'elemento attivo: evita di applicare un risultato arrivato dopo aver cambiato articolo
  const similarIdRef = useRef(item.id);
  similarIdRef.current = item.id;
  const loadSimilar = useCallback(async (id: string) => {
    setSimilarLoading(true);
    setSimilarError('');
    try {
      const res = await watchApi.similar(id, { limit: 20 });
      if (similarIdRef.current !== id) return;
      setSimilar(res.data);
      // Traduce i titoli che non hanno già una traduzione salvata
      const toTranslate = res.data.filter((s) => !s.titleIt);
      if (toTranslate.length > 0) {
        translateTexts(toTranslate.map((s) => s.title), 'it')
          .then(({ texts }) => {
            if (similarIdRef.current !== id) return;
            setSimilarTitles((prev) => {
              const next = new Map(prev);
              toTranslate.forEach((s, i) => { if (texts[i]) next.set(s.id, texts[i]); });
              return next;
            });
          })
          .catch(() => { /* traduzione non disponibile: resta il titolo originale */ });
      }
    } catch (err) {
      if (similarIdRef.current === id) setSimilarError((err as Error).message);
    } finally {
      if (similarIdRef.current === id) setSimilarLoading(false);
    }
  }, []);
  const paper = asPaper(item.paper);
  const [content, setContent] = useState<WatchItemContent | null>(paper ? null : cache.get(item.id) ?? null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(!paper && !cache.has(item.id));
  const bodyRef = useRef<HTMLDivElement>(null);
  // Tag messi a mano: anche quelli aggiunti mentre l'anteprima è aperta
  const [tags, setTags] = useState<ItemTag[]>(item.tags ?? []);
  useEffect(() => { setTags(item.tags ?? []); }, [item.id, item.tags]);
  useEffect(() => {
    const tagged = (e: Event) => {
      const { itemId, tag } = (e as CustomEvent<ItemTaggedDetail>).detail;
      if (itemId === item.id) setTags((prev) => (prev.some((t) => t.id === tag.id) ? prev : [...prev, tag]));
    };
    window.addEventListener(ITEM_TAGGED_EVENT, tagged);
    return () => window.removeEventListener(ITEM_TAGGED_EVENT, tagged);
  }, [item.id]);
  const [translation, setTranslation] = useState<Translation | null>(translations.get(item.id) ?? null);
  const [showTranslation, setShowTranslation] = useState(translations.has(item.id));
  const [translating, setTranslating] = useState(false);
  const [translateError, setTranslateError] = useState('');
  const [summary, setSummary] = useState<Summary | null>(summaries.get(item.id) ?? null);
  const [summarizing, setSummarizing] = useState(false);
  const [summaryError, setSummaryError] = useState('');
  // Pro e contro: pannello aperto per questo articolo
  const [showProCon, setShowProCon] = useState(false);
  // Tornando dal viewer aperto da un articolo del pannello: il pannello si riapre
  useEffect(() => { setShowProCon(takeProConReturn(item.id)); }, [item.id]);
  // Lettura: avanzamento nello scroll e dimensione del testo (ricordata per questo browser)
  const [progress, setProgress] = useState(0);
  const [fontScale, setFontScale] = useState(1);
  useEffect(() => {
    try { const v = Number(localStorage.getItem('linko_reader_font')); if (v >= 0.8 && v <= 1.6) setFontScale(v); } catch { /* storage non disponibile */ }
  }, []);
  const changeFont = (delta: number) => setFontScale((s) => {
    const next = Math.min(1.6, Math.max(0.8, Math.round((s + delta) * 10) / 10));
    try { localStorage.setItem('linko_reader_font', String(next)); } catch { /* ignora */ }
    return next;
  });
  useEffect(() => { setProgress(0); }, [item.id]);
  const onBodyScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    const max = el.scrollHeight - el.clientHeight;
    setProgress(max > 0 ? Math.min(1, el.scrollTop / max) : 0);
  };
  // Swipe orizzontale sul telefono: scorre tra gli articoli, senza intralciare lo scroll verticale
  const touch = useRef<{ x: number; y: number } | null>(null);
  const onTouchStart = (e: React.TouchEvent) => { const t = e.touches[0]; touch.current = { x: t.clientX, y: t.clientY }; };
  const onTouchEnd = (e: React.TouchEvent) => {
    const start = touch.current;
    touch.current = null;
    if (!start) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    if (Math.abs(dx) < 70 || Math.abs(dx) < Math.abs(dy) * 1.6) return;
    if (dx < 0 && hasNext) onNext?.();
    else if (dx > 0 && hasPrev) onPrev?.();
  };
  // Frecce ←/→: articolo precedente/successivo (solo quando la navigazione è attiva)
  useEffect(() => {
    if (!onPrev && !onNext) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
      if (e.key === 'ArrowRight' && hasNext) { e.preventDefault(); onNext?.(); }
      else if (e.key === 'ArrowLeft' && hasPrev) { e.preventDefault(); onPrev?.(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onPrev, onNext, hasPrev, hasNext]);
  // Ascolto (Web Speech API del browser, nessun servizio esterno)
  const [ttsSupported, setTtsSupported] = useState(false);
  const [ttsState, setTtsState] = useState<'idle' | 'playing' | 'paused'>('idle');
  const speakIndex = useRef(0);
  const speakToken = useRef<string | null>(null); // l'articolo per cui si sta leggendo: ferma i callback vecchi
  const contentRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    setTtsSupported(typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined');
  }, []);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const clearHighlight = () => { try { (globalThis as any).CSS?.highlights?.delete('tts-sentence'); } catch { /* API Highlight assente */ } };
  const stopSpeak = useCallback(() => {
    speakToken.current = null;
    try { window.speechSynthesis.cancel(); } catch { /* API non disponibile */ }
    clearHighlight();
    setTtsState('idle');
  }, []);

  useEffect(() => {
    setSummary(summaries.get(item.id) ?? null);
    setSummaryError('');
    setSummarizing(false);
  }, [item.id]);

  // Articoli simili: ripartono a ogni elemento. Col pulsante della rivista/lista (initialSimilar)
  // il pannello parte già aperto e li carica subito; altrimenti alla prima apertura.
  useEffect(() => {
    setSimilar(null);
    setSimilarError('');
    setSimilarLoading(false);
    setSimilarTitles(new Map());
    // Tornando dal viewer aperto da un risultato web: il pannello si riapre dov'era
    const show = !!initialSimilar || takeWebSimilarReturn(item.id);
    setShowSimilar(show);
    if (show) loadSimilar(item.id);
  }, [item.id, initialSimilar, loadSimilar]);

  useEffect(() => {
    bodyRef.current?.scrollTo({ top: 0 });
    // Un paper ha già abstract e autori nel feed: non si scarica la pagina, né il PDF
    if (asPaper(item.paper)) {
      setContent(null);
      setError('');
      setLoading(false);
      return;
    }
    const cached = cache.get(item.id);
    if (cached) {
      setContent(cached);
      setError('');
      setLoading(false);
      return;
    }
    let cancelled = false;
    setContent(null);
    setError('');
    setLoading(true);
    watchApi.itemContent(item.id)
      .then((c) => {
        cache.set(item.id, c);
        if (!cancelled) setContent(c);
      })
      .catch((err: Error) => { if (!cancelled) setError(err.message); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [item.id, item.paper]);

  const when = content?.publishedAt ?? item.publishedAt ?? item.firstSeenAt;
  // Per i post di una discussione il titolo dell'elemento è "autore: testo": meglio quello della discussione
  const originalHeading = item.source.mode === 'THREAD' && content?.title ? content.title : item.title;
  const translated = showTranslation && translation;
  const heading = translated ? translation.title : originalHeading;
  const html = translated ? translation.html : content?.html ?? '';
  // Testo semplice del contenuto mostrato (per tempo di lettura e ascolto), lato client
  const plainText = useMemo(() => {
    if (typeof window === 'undefined' || !html.trim()) return '';
    return (new DOMParser().parseFromString(html, 'text/html').body.textContent ?? '').replace(/\s+/g, ' ').trim();
  }, [html]);
  // Tempo di lettura stimato (~200 parole/min)
  const readMinutes = useMemo(() => {
    const words = plainText ? plainText.split(/\s+/).filter(Boolean).length : 0;
    return words > 0 ? Math.max(1, Math.round(words / 200)) : 0;
  }, [plainText]);

  // Ferma la lettura quando si cambia articolo o si chiude l'anteprima
  useEffect(() => stopSpeak, [item.id, stopSpeak]);

  function startSpeak() {
    const synth = window.speechSynthesis;
    const container = contentRef.current;
    if (!container) return;
    try { synth.cancel(); } catch { return; }
    clearHighlight();

    // Testo del contenuto + mappa offset→nodo, camminando i nodi di testo (per evidenziare
    // l'intervallo in corso senza toccare il DOM, via CSS Custom Highlight API)
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    const map: { node: Text; start: number }[] = [];
    let full = '';
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const t = n as Text;
      map.push({ node: t, start: full.length });
      full += t.data;
    }
    if (!full.trim()) return;

    // Frasi raggruppate in pezzi ≤220 caratteri (anti-taglio ~15s di Chrome), ognuno un intervallo [a,b)
    const bounds: [number, number][] = [];
    const re = /[^.!?。！？]+[.!?。！？]+|\S[^.!?。！？]*$/g;
    for (let m = re.exec(full); m; m = re.exec(full)) {
      if (!m[0].trim()) continue;
      const a = m.index, b = m.index + m[0].length;
      const last = bounds[bounds.length - 1];
      if (last && b - last[0] <= 220) last[1] = b; else bounds.push([a, b]);
    }
    if (bounds.length === 0) return;

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const C = (globalThis as any).CSS;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const HL = (globalThis as any).Highlight;
    const supportsHL = (() => { try { return C && 'highlights' in C && typeof HL === 'function'; } catch { return false; } })();
    const locate = (pos: number, atEnd: boolean) => {
      let lo = 0, hi = map.length - 1, idx = 0;
      const target = pos - (atEnd ? 1 : 0);
      while (lo <= hi) { const mid = (lo + hi) >> 1; if (map[mid].start <= target) { idx = mid; lo = mid + 1; } else hi = mid - 1; }
      return { node: map[idx].node, offset: Math.max(0, Math.min(pos - map[idx].start, map[idx].node.data.length)) };
    };
    const highlight = (a: number, b: number) => {
      if (!supportsHL) return;
      try {
        const r = document.createRange();
        const s = locate(a, false), e = locate(b, true);
        r.setStart(s.node, s.offset); r.setEnd(e.node, e.offset);
        C.highlights.set('tts-sentence', new HL(r));
        (r.startContainer.parentElement as HTMLElement | null)?.scrollIntoView({ block: 'nearest' });
      } catch { /* intervallo non valido: nessun evidenziatore */ }
    };

    speakIndex.current = 0;
    speakToken.current = item.id;
    setTtsState('playing');
    const speakNext = () => {
      if (speakToken.current !== item.id) return;
      const i = speakIndex.current;
      if (i >= bounds.length) { clearHighlight(); setTtsState('idle'); return; }
      const [a, b] = bounds[i];
      const u = new SpeechSynthesisUtterance(full.slice(a, b).trim());
      if (translated) u.lang = 'it'; // per l'originale lasciamo la voce predefinita del browser
      u.onstart = () => { if (speakToken.current === item.id) highlight(a, b); };
      u.onend = () => { speakIndex.current = i + 1; speakNext(); };
      u.onerror = () => { clearHighlight(); setTtsState('idle'); };
      synth.speak(u);
    };
    speakNext();
  }
  function pauseSpeak() { try { window.speechSynthesis.pause(); setTtsState('paused'); } catch { /* API non disponibile */ } }
  function resumeSpeak() { try { window.speechSynthesis.resume(); setTtsState('playing'); } catch { /* API non disponibile */ } }

  async function toggleTranslation() {
    stopSpeak(); // il testo mostrato cambia: evita che la lettura resti disallineata
    if (translation) { setShowTranslation((v) => !v); return; }
    if (!paper && !content) return;
    setTranslating(true);
    setTranslateError('');
    try {
      const t = paper
        ? await translateTexts([originalHeading, paper.abstract]).then((r) => ({ title: r.texts[0], html: r.texts[1], from: r.from }))
        : await Promise.all([translateHtml(content!.html), translateTexts([originalHeading])]).then(([body, title]) => ({ title: title.texts[0], html: body.html, from: body.from ?? title.from }));
      translations.set(item.id, t);
      setTranslation(t);
      setShowTranslation(true);
    } catch (err) {
      setTranslateError(`Traduzione non riuscita: ${(err as Error).message}`);
    } finally {
      setTranslating(false);
    }
  }

  async function requestSummary(force = false) {
    if (summarizing) return;
    if (summary && !force) { setSummary(null); return; }
    const id = item.id;
    setSummarizing(true);
    setSummaryError('');
    try {
      const html = paper ? `<p>${escapeHtml(paper.abstract)}</p>` : content?.html || undefined;
      if (!html) return;
      const res = await watchApi.itemSummary(id, html, force);
      const next: Summary = { bullets: res.bullets, conclusion: res.conclusion };
      summaries.set(id, next);
      if (id === item.id) setSummary(next);
    } catch (err) {
      if (id === item.id) setSummaryError(`Riassunto non riuscito: ${(err as Error).message}`);
    } finally {
      if (id === item.id) setSummarizing(false);
    }
  }

  function toggleSimilar() {
    if (showSimilar) { setShowSimilar(false); return; }
    setShowSimilar(true);
    if (!similar && !similarLoading) loadSimilar(item.id);
  }

  // Ripiego quando il server non riesce a leggere la pagina: il viewer remoto è il browser
  // dell'utente, con i login e le verifiche anti-bot già superate. Il sito resta come secondaria.
  const openFallback = (
    <div className="mt-2 flex flex-wrap gap-2">
      {viewerAvailable && (
        <a
          href={viewerItemHref(item.id, viewerBack ?? backHere())}
          className="btn btn-sm btn-primary"
          onClick={() => rememberViewerPreview(item, viewerBack ?? backHere())}
        >
          <MonitorSmartphone size={14} aria-hidden="true" /> Apri nel viewer remoto
        </a>
      )}
      <a href={item.url} target="_blank" rel="noopener noreferrer" className="btn btn-sm btn-secondary">
        <ExternalLink size={14} aria-hidden="true" /> Apri sul sito
      </a>
    </div>
  );

  return (
    <aside className="item-preview" aria-label="Anteprima">
      <div className="item-preview-bar">
        {(onPrev || onNext) && (
          <>
            <button type="button" className="icon-btn" onClick={() => onPrev?.()} disabled={!hasPrev} data-prev aria-label="Articolo precedente" title="Articolo precedente (←)">
              <ChevronLeft size={16} aria-hidden="true" />
            </button>
            <button type="button" className="icon-btn" onClick={() => onNext?.()} disabled={!hasNext} data-next aria-label="Articolo successivo" title="Articolo successivo (→)">
              <ChevronRight size={16} aria-hidden="true" />
            </button>
          </>
        )}
        <span className="text-xs text-fg-faint truncate flex-1">{item.source.name}</span>
        {content && content.html.trim() && (
          <span className="reader-font" role="group" aria-label="Dimensione del testo">
            <button type="button" className="icon-btn" onClick={() => changeFont(-0.1)} disabled={fontScale <= 0.8} aria-label="Testo più piccolo" title="Testo più piccolo">
              <span aria-hidden="true" className="reader-font-a reader-font-sm">A</span>
            </button>
            <button type="button" className="icon-btn" onClick={() => changeFont(0.1)} disabled={fontScale >= 1.6} aria-label="Testo più grande" title="Testo più grande">
              <span aria-hidden="true" className="reader-font-a reader-font-lg">A</span>
            </button>
          </span>
        )}
        {(paper || (content && content.html.trim())) && (
          <button
            type="button"
            className="icon-btn"
            onClick={toggleTranslation}
            disabled={translating}
            aria-pressed={!!translated}
            aria-label={translated ? 'Mostra l\'originale' : 'Traduci in italiano'}
            title={translated ? 'Mostra l\'originale (t)' : 'Traduci in italiano (t)'}
            data-translate-toggle
          >
            {translating
              ? <span className="spinner" style={{ width: 14, height: 14 }} aria-hidden="true" />
              : <Languages size={16} aria-hidden="true" style={translated ? { color: 'var(--accent-text)' } : undefined} />}
          </button>
        )}
        {(paper || (content && content.html.trim())) && (
          <button
            type="button"
            className="icon-btn"
            onClick={() => requestSummary()}
            disabled={summarizing}
            aria-pressed={!!summary}
            aria-label={summary ? 'Nascondi il riassunto' : 'Riassunto a punti con AI'}
            title={summary ? 'Nascondi il riassunto (r)' : 'Riassunto a punti con AI (r)'}
            data-summary-toggle
          >
            {summarizing
              ? <span className="spinner" style={{ width: 14, height: 14 }} aria-hidden="true" />
              : <Sparkles size={16} aria-hidden="true" style={summary ? { color: 'var(--accent-text)' } : undefined} />}
          </button>
        )}
        {(paper || (content && content.html.trim())) && (
          <button
            type="button"
            className="icon-btn"
            onClick={() => setShowProCon((v) => !v)}
            aria-pressed={showProCon}
            aria-label={showProCon ? 'Nascondi pro e contro' : 'Pro e contro con AI'}
            title={showProCon ? 'Nascondi pro e contro' : 'Pro e contro: argomenti a favore e contro, con AI'}
          >
            <Scale size={16} aria-hidden="true" style={showProCon ? { color: 'var(--accent-text)' } : undefined} />
          </button>
        )}
        {ttsSupported && content && content.html.trim() && (
          <>
            <button
              type="button"
              className="icon-btn"
              onClick={() => (ttsState === 'idle' ? startSpeak() : ttsState === 'playing' ? pauseSpeak() : resumeSpeak())}
              aria-pressed={ttsState !== 'idle'}
              aria-label={ttsState === 'playing' ? 'Metti in pausa' : ttsState === 'paused' ? 'Riprendi la lettura' : 'Ascolta l\'articolo'}
              title={ttsState === 'playing' ? 'Metti in pausa' : ttsState === 'paused' ? 'Riprendi la lettura' : 'Ascolta l\'articolo'}
            >
              {ttsState === 'playing'
                ? <Pause size={16} aria-hidden="true" style={{ color: 'var(--accent-text)' }} />
                : ttsState === 'paused'
                  ? <Play size={16} aria-hidden="true" style={{ color: 'var(--accent-text)' }} />
                  : <Volume2 size={16} aria-hidden="true" />}
            </button>
            {ttsState !== 'idle' && (
              <button type="button" className="icon-btn" onClick={stopSpeak} aria-label="Ferma la lettura" title="Ferma la lettura">
                <Square size={16} aria-hidden="true" />
              </button>
            )}
          </>
        )}
        {viewerAvailable && (
          <a
            href={viewerItemHref(item.id, viewerBack ?? backHere())}
            className="icon-btn"
            aria-label="Apri nel viewer remoto"
            title="Apri nel viewer remoto (v)"
            data-viewer-open
            onClick={() => rememberViewerPreview(item, viewerBack ?? backHere())}
          >
            <MonitorSmartphone size={16} aria-hidden="true" />
          </a>
        )}
        <a href={item.url} target="_blank" rel="noopener noreferrer" className="icon-btn" aria-label="Apri sul sito" title="Apri sul sito (o)">
          <ExternalLink size={16} aria-hidden="true" />
        </a>
        <ProxyOpenButton url={item.url} size={16} />
        {!item.savedBookmarkId && (
          <button type="button" className="icon-btn" onClick={() => onSave(item)} aria-label="Salva tra i segnalibri" title="Salva tra i segnalibri (s)">
            <BookmarkPlus size={16} aria-hidden="true" />
          </button>
        )}
        <button
          type="button"
          className="icon-btn"
          onClick={toggleSimilar}
          aria-pressed={showSimilar}
          aria-label="Articoli simili"
          title="Articoli simili: altri aggiornamenti sullo stesso tema"
        >
          <Search size={16} aria-hidden="true" style={showSimilar ? { color: 'var(--accent-text)' } : undefined} />
        </button>
        <button type="button" className="icon-btn" onClick={() => onMarkUnread(item)} aria-label="Segna come non letto" title="Segna come non letto (m)">
          <Circle size={16} aria-hidden="true" />
        </button>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="Chiudi anteprima" title="Chiudi (Esc)">
          <X size={16} aria-hidden="true" />
        </button>
      </div>

      {content && content.html.trim() && (
        <div className="item-preview-progress" aria-hidden="true"><div style={{ transform: `scaleX(${progress})` }} /></div>
      )}

      {/* data-tag-item: selezionando una parola del titolo o del testo la si può taggare */}
      <div className="item-preview-body" ref={bodyRef} data-tag-item={item.id} onScroll={onBodyScroll} onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
        {showSimilar && (
          <section className="item-similar" aria-label="Articoli simili">
            <div className="item-similar-head">
              <Search size={14} aria-hidden="true" />
              <span className="flex-1">Articoli simili</span>
              <button type="button" className="icon-btn icon-btn-sm" onClick={() => setShowSimilar(false)} aria-label="Nascondi gli articoli simili" title="Nascondi">
                <X size={13} aria-hidden="true" />
              </button>
            </div>
            {similarLoading && <p className="text-xs text-fg-muted mt-2" role="status">Cerco altri aggiornamenti sullo stesso tema…</p>}
            {similarError && <p className="text-xs mt-2" role="alert" style={{ color: 'var(--danger)' }}>Ricerca non riuscita: {similarError}</p>}
            {similar && !similarLoading && similar.length === 0 && (
              <p className="text-xs text-fg-muted mt-2">Nessun altro aggiornamento sullo stesso tema.</p>
            )}
            <WebSimilar key={item.id} item={item} viewerBack={viewerBack} />
            {similar && similar.length > 0 && (
              <ul className="item-similar-list">
                {similar.map((s) => {
                  const date = s.publishedAt ?? s.listedAt ?? s.firstSeenAt;
                  return (
                  <li key={s.id}>
                    <a
                      href={s.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      title={`${s.source.name} · ${s.shared} ${s.shared === 1 ? 'soggetto' : 'soggetti'} in comune`}
                      onClick={(e) => {
                        if (onOpenItem && e.button === 0 && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) {
                          e.preventDefault();
                          onOpenItem(s);
                        }
                      }}
                    >
                      <span className="item-similar-title">{s.titleIt || similarTitles.get(s.id) || s.title}</span>
                      <span className="item-similar-src">
                        {s.source.name}
                        {date && <> · <time dateTime={date}>{fmtShort.format(new Date(date))}</time></>}
                      </span>
                    </a>
                  </li>
                  );
                })}
              </ul>
            )}
          </section>
        )}
        <h2 className="reader-title text-fg-strong">
          <a href={item.url} target="_blank" rel="noopener noreferrer" className="hover:underline" draggable={false}>{heading}</a>
        </h2>
        <p className="text-xs text-fg-faint mt-1">
          {content?.author && <>{content.author} · </>}
          <time dateTime={when}>{fmtDate.format(new Date(when))}</time>
          {readMinutes > 0 && <> · {readMinutes} min di lettura</>}
        </p>
        {tags.length > 0 && (
          <p className="flex flex-wrap gap-1 mt-2">
            <ItemTags
              itemId={item.id}
              tags={tags}
              onOpen={(t) => window.dispatchEvent(new CustomEvent<ItemTag>(OPEN_CHIP_EVENT, { detail: t }))}
              onRemoved={(tagId) => setTags((prev) => prev.filter((t) => t.id !== tagId))}
            />
          </p>
        )}
        <div className="flex flex-wrap gap-2 mt-3">
          <a href={item.url} target="_blank" rel="noopener noreferrer" className="btn btn-primary btn-sm">
            <ExternalLink size={14} aria-hidden="true" /> {paper ? 'Apri la pagina' : 'Apri il link'}
          </a>
          {paper?.pdfUrl && (
            <a href={paper.pdfUrl} target="_blank" rel="noopener noreferrer" className="btn btn-secondary btn-sm">
              PDF intero
            </a>
          )}
          {paper?.pdfUrl && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={pdfBusy}
              onClick={() => {
                setPdfBusy(true);
                setPdfError('');
                watchApi.downloadItemPdf(item.id, setPdfError)
                  .catch((err: unknown) => setPdfError(err instanceof Error ? err.message : 'Non riesco a scaricare il PDF'))
                  .finally(() => setPdfBusy(false));
              }}
            >
              {pdfBusy ? 'Scarico…' : 'Scarica PDF'}
            </button>
          )}
        </div>
        {pdfError && <p className="text-xs mt-2" role="alert" style={{ color: 'var(--danger)' }}>{pdfError}</p>}
        {translated && (
          <p className="text-xs text-fg-muted mt-2" role="status">
            {translation.from === 'it'
              ? 'Il testo è già in italiano.'
              : <>Tradotto da {langLabel(translation.from)} con Google Traduttore · </>}
            {translation.from !== 'it' && (
              <button type="button" className="underline text-accent-text" onClick={() => setShowTranslation(false)}>mostra l&apos;originale</button>
            )}
          </p>
        )}
        {translateError && <p className="text-xs mt-2" role="alert" style={{ color: 'var(--danger)' }}>{translateError}</p>}
        {summarizing && !summary && (
          <p className="text-xs text-fg-muted mt-3" role="status">Sto preparando il riassunto…</p>
        )}
        {summaryError && <p className="text-xs mt-2" role="alert" style={{ color: 'var(--danger)' }}>{summaryError}</p>}
        {summary && (
          <section className="item-summary" aria-label="Riassunto">
            <div className="item-summary-head">
              <Sparkles size={14} aria-hidden="true" />
              <span className="flex-1">Riassunto AI</span>
              <button type="button" className="icon-btn" onClick={() => requestSummary(true)} disabled={summarizing} aria-label="Rifai il riassunto" title="Rifai il riassunto">
                {summarizing
                  ? <span className="spinner" style={{ width: 12, height: 12 }} aria-hidden="true" />
                  : <RefreshCw size={13} aria-hidden="true" />}
              </button>
            </div>
            <ul>
              {summary.bullets.map((b, i) => <li key={i}>{b}</li>)}
            </ul>
            {summary.conclusion && (
              <p className="item-summary-conclusion">
                <strong>Conclusione:</strong> {summary.conclusion}
              </p>
            )}
          </section>
        )}

        {showProCon && (
          <ProConPanel
            key={item.id}
            item={item}
            viewerBack={viewerBack}
            html={paper ? `<p>${escapeHtml(paper.abstract)}</p>` : content?.html || undefined}
            onClose={() => setShowProCon(false)}
          />
        )}

        {loading && (
          <div className="flex justify-center py-10" aria-busy="true">
            <div className="spinner" aria-label="Caricamento dell'anteprima…" />
          </div>
        )}
        {error && (
          <div className="alert-error mt-4" role="alert">
            Anteprima non disponibile: {error}
            <p className="text-xs mt-1 opacity-80">Il server non riesce a scaricare questa pagina (login o verifica anti-bot): nel viewer remoto, col tuo browser, di solito si apre.</p>
            {openFallback}
          </div>
        )}
        {paper && !loading && (
          <PaperPanel itemId={item.id} paper={paper} abstractText={translated ? translation.html : paper.abstract} />
        )}
        {!paper && content && !loading && (
          <>
            {content.image && !content.html.includes(content.image) && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={content.image} alt="" className="item-preview-cover" referrerPolicy="no-referrer" loading="lazy" />
            )}
            {html.trim() ? (
              // HTML ripulito dal backend (sanitize-html): solo testo, link, immagini e video.
              // La traduzione cambia solo i nodi di testo (translateHtml)
              <div className="item-preview-content" ref={contentRef} lang={translated ? 'it' : undefined} style={{ fontSize: `calc(${(15 * fontScale).toFixed(1)}px * var(--fs, 1))` }} dangerouslySetInnerHTML={{ __html: html }} />
            ) : (
              <div className="mt-4">
                <p className="text-sm text-fg-muted">Questa pagina non ha un testo leggibile in anteprima (spesso serve un login o il sito blocca il server).</p>
                {openFallback}
              </div>
            )}
          </>
        )}
      </div>
    </aside>
  );
}
