'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { Search, ArrowLeft, Sparkles, Globe, BookmarkPlus, Bookmark, Rss, Newspaper, Loader2, MonitorSmartphone, FileText, Clock, Trash2, X, Save, Check, Image as ImageIcon, Play, MessagesSquare, VenetianMask, Copy, Send } from 'lucide-react';
import ProxyOpenButton from '@/components/ui/ProxyOpenButton';
import { useUI } from '@/components/ui/UIProvider';
import { bookmarks as bookmarksApi, watchApi } from '@/lib/api';
import { useViewerAvailable, viewerItemHref, viewerUrlHref } from '@/lib/viewer';
import type { AnalysisResponse, AnalysisReport, SavedAnalysisEntry, SimpleExplanation, AnalysisFollowup, SearchHistoryEntry, SearchResponse, OnionResult, SearchResult, SerpUsage, SocialPost, WebImage, WebVideo } from '@/types/api';

/* Cerca: motore di ricerca interno. La domanda va a SearXNG (web) e, in parallelo, ai propri
 * segnalibri e aggiornamenti; DeepSeek capisce la domanda, riordina i risultati e scrive una
 * risposta sintetica con citazioni [n]. "Analisi approfondita" scarica il testo delle prime
 * pagine e produce un report strutturato con citazioni e immagini. */

/** Spezza il testo in parti e citazioni [n] cliccabili (portano alla fonte con quel numero). */
function Cited({ text, onCite }: { text: string; onCite: (ref: number) => void }) {
  return (
    <>
      {text.split(/(\[\d+\])/g).map((p, i) => {
        const m = p.match(/^\[(\d+)\]$/);
        if (!m) return <span key={i}>{p}</span>;
        const ref = Number(m[1]);
        return (
          <button key={i} type="button" className="cite" onClick={() => onCite(ref)} title={`Vai alla fonte ${ref}`}>{ref}</button>
        );
      })}
    </>
  );
}

function ResultIcon({ kind }: { kind: SearchResult['kind'] }) {
  if (kind === 'bookmark') return <Bookmark size={14} className="shrink-0 text-fg-faint" aria-label="Dai tuoi segnalibri" />;
  if (kind === 'item') return <Newspaper size={14} className="shrink-0 text-fg-faint" aria-label="Da una fonte che segui" />;
  return <Globe size={14} className="shrink-0 text-fg-faint" aria-label="Dal web" />;
}

/** Miniatura remota: nasconde sé stessa se non si carica. */
function Thumb({ src, alt, className }: { src: string; alt: string; className?: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} alt={alt} loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)} className={className} />;
}

/** Figura dentro l'analisi: immagine con didascalia che porta alla pagina d'origine; sparisce se non si carica. */
function Figure({ img, className, height }: { img: WebImage; className?: string; height: number }) {
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  let site = '';
  try { site = new URL(img.url).hostname.replace(/^www\./, ''); } catch { /* indirizzo non valido */ }
  return (
    <figure className={className} style={{ margin: 0 }}>
      <a href={img.url} target="_blank" rel="noopener noreferrer" title={img.title || img.url} className="block rounded-lg overflow-hidden border border-line bg-surface-2">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={img.src} alt={img.title} loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)} className="w-full object-cover" style={{ height }} />
      </a>
      <figcaption className="mt-1 text-xs text-fg-faint" style={{ display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: 2, overflow: 'hidden' }}>
        {img.title || site}{img.title && site ? ` — ${site}` : ''}
      </figcaption>
    </figure>
  );
}

/** Tabella dell'analisi (celle con citazioni [n]); scorre in orizzontale sugli schermi stretti. */
function ReportTable({ table, onCite }: { table: { title: string; columns: string[]; rows: string[][] }; onCite: (ref: number) => void }) {
  return (
    <div className="mt-4">
      {table.title && <div className="mb-1.5 text-sm font-semibold text-fg-strong">{table.title}</div>}
      <div className="overflow-x-auto rounded-lg border border-line">
        <table className="w-full text-sm" style={{ borderCollapse: 'collapse', minWidth: table.columns.length > 3 ? 560 : undefined }}>
          <thead>
            <tr className="bg-surface-2">
              {table.columns.map((c, i) => <th key={i} className="px-3 py-2 text-left font-semibold text-fg-strong border-b border-line">{c}</th>)}
            </tr>
          </thead>
          <tbody>
            {table.rows.map((row, i) => (
              <tr key={i} className={i > 0 ? 'border-t border-line' : undefined}>
                {row.map((c, j) => (
                  <td key={j} className={`px-3 py-2 align-top leading-relaxed${j === 0 ? ' font-medium text-fg-strong' : ''}`}><Cited text={c} onCite={onCite} /></td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function ImageStrip({ images }: { images: WebImage[] | undefined }) {
  if (!images || images.length === 0) return null;
  return (
    <div className="mt-4 flex gap-2 overflow-x-auto pb-1">
      {images.map((img, i) => (
        <a key={i} href={img.url} target="_blank" rel="noopener noreferrer" title={img.title || img.url} className="shrink-0 rounded-lg overflow-hidden border border-line" style={{ width: 128, height: 88 }}>
          <Thumb src={img.src} alt={img.title} className="w-full h-full object-cover" />
        </a>
      ))}
    </div>
  );
}

/** Il report strutturato di un'analisi: abstract, risultati, sezioni con immagini, tabelle, esempi. */
function ReportView({ report, sources, images, onCite }: {
  report: AnalysisReport;
  sources: SearchResult[];
  images: WebImage[] | undefined;
  onCite: (ref: number) => void;
}) {
  const rep = report as Partial<AnalysisReport> & { summary?: string; keyPoints?: string[] };
  const abstract = rep.abstract ?? rep.summary ?? '';
  const keyFindings = rep.keyFindings ?? rep.keyPoints ?? [];
  const examples = rep.examples ?? [];
  const sections = rep.sections ?? [];
  const tables = rep.tables ?? [];
  // Immagini dentro il testo: prima quelle sul tema, poi quelle delle fonti (senza doppioni)
  const figs: WebImage[] = [];
  const seenSrc = new Set<string>();
  for (const im of [
    ...(images ?? []),
    ...sources.filter((s) => s.image).map((s) => ({ src: s.image as string, title: s.titleIt || s.title, url: s.url })),
  ]) {
    if (!im.src || seenSrc.has(im.src)) continue;
    seenSrc.add(im.src);
    figs.push(im);
  }
  const lead = figs.slice(0, 3);
  const inline = figs.slice(3);
  return (
    <article className="card p-5">
      {rep.title && <h2 className="text-lg font-bold text-fg-strong">{rep.title}</h2>}
      {abstract && (
        <>
          <div className="mt-2 text-xs font-semibold uppercase tracking-wide text-fg-faint">Abstract</div>
          <p className="mt-1 leading-relaxed"><Cited text={abstract} onCite={onCite} /></p>
        </>
      )}
      {lead.length > 0 && (
        <div className="mt-4 grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))' }}>
          {lead.map((im, i) => <Figure key={i} img={im} height={150} />)}
        </div>
      )}
      {keyFindings.length > 0 && (
        <>
          <div className="mt-4 text-xs font-semibold uppercase tracking-wide text-fg-faint">Risultati principali</div>
          <ul className="mt-1 flex flex-col gap-1.5 pl-5" style={{ listStyle: 'disc' }}>
            {keyFindings.map((k, i) => <li key={i} className="leading-relaxed"><Cited text={k} onCite={onCite} /></li>)}
          </ul>
        </>
      )}
      {sections.map((s, i) => (
        <section key={i} className="mt-4" style={{ display: 'flow-root' }}>
          <h3 className="font-semibold text-fg-strong">{s.heading}</h3>
          {inline[i] && <Figure img={inline[i]} height={120} className="mt-1 mb-2 sm:float-right sm:ml-4 sm:w-[200px]" />}
          <p className="mt-1 leading-relaxed whitespace-pre-wrap"><Cited text={s.body} onCite={onCite} /></p>
        </section>
      ))}
      {tables.length > 0 && (
        <>
          <div className="mt-5 text-xs font-semibold uppercase tracking-wide text-fg-faint">Tabelle</div>
          {tables.map((t, i) => <ReportTable key={i} table={t} onCite={onCite} />)}
        </>
      )}
      {examples.length > 0 && (
        <>
          <div className="mt-4 text-xs font-semibold uppercase tracking-wide text-fg-faint">Esempi</div>
          <ul className="mt-1 flex flex-col gap-1.5 pl-5" style={{ listStyle: 'disc' }}>
            {examples.map((e, i) => <li key={i} className="leading-relaxed"><Cited text={e} onCite={onCite} /></li>)}
          </ul>
        </>
      )}
    </article>
  );
}

export default function CercaPage() {
  const ui = useUI();
  const viewerAvailable = useViewerAvailable();
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [data, setData] = useState<SearchResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [analysis, setAnalysis] = useState<AnalysisResponse | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [images, setImages] = useState<WebImage[] | null>(null);
  const [imagesLoading, setImagesLoading] = useState(false);
  const [pdfs, setPdfs] = useState<SearchResult[] | null>(null);
  const [pdfsLoading, setPdfsLoading] = useState(false);
  const [videos, setVideos] = useState<WebVideo[] | null>(null);
  const [videosLoading, setVideosLoading] = useState(false);
  const [social, setSocial] = useState<SocialPost[] | null>(null);
  const [socialLoading, setSocialLoading] = useState(false);
  const [socialApi, setSocialApi] = useState<SerpUsage | null>(null);
  const [onions, setOnions] = useState<OnionResult[] | null>(null);
  const [onionsLoading, setOnionsLoading] = useState(false);
  const [mode, setMode] = useState<'search' | 'analysis' | 'images' | 'videos' | 'social' | 'onion' | 'pdf'>('search');
  const [followed, setFollowed] = useState<Set<number>>(new Set());
  const [saved, setSaved] = useState<Set<number>>(new Set());
  const [history, setHistory] = useState<SearchHistoryEntry[]>([]);
  const [savedList, setSavedList] = useState<SavedAnalysisEntry[]>([]);
  const [savingAnalysis, setSavingAnalysis] = useState(false);
  const [analysisSaved, setAnalysisSaved] = useState(false);
  const [explanation, setExplanation] = useState<SimpleExplanation | null>(null);
  const [explaining, setExplaining] = useState(false);
  const [followups, setFollowups] = useState<AnalysisFollowup[]>([]);
  const [followQ, setFollowQ] = useState('');
  const [followLoading, setFollowLoading] = useState(false);
  const seq = useRef(0);

  const loadHistory = useCallback(() => {
    watchApi.searchHistory().then(setHistory).catch(() => {});
  }, []);

  const loadSaved = useCallback(() => {
    watchApi.savedAnalyses().then(setSavedList).catch(() => {});
  }, []);

  // Per ogni scheda "pigra" ricordo la query per cui ho già i risultati, così cambiando domanda ri-cerco
  const loadedFor = useRef<{ images?: string; videos?: string; social?: string; onion?: string; pdf?: string }>({});

  const run = useCallback(async (q: string) => {
    const text = q.trim();
    if (!text) { inputRef.current?.focus(); return; }
    const n = ++seq.current;
    setLoading(true);
    setData(null);
    setAnalysis(null);
    setImages(null);
    setPdfs(null);
    setVideos(null);
    setSocial(null);
    setOnions(null);
    loadedFor.current = {};
    setMode('search');
    setFollowed(new Set());
    setSaved(new Set());
    const params = new URLSearchParams(window.location.search);
    params.set('q', text);
    window.history.replaceState({}, '', `/updates/cerca?${params}`);
    try {
      const res = await watchApi.search(text);
      if (n === seq.current) setData(res);
      loadHistory();
    } catch {
      if (n === seq.current) ui.toast('Ricerca non riuscita. Riprova tra poco.', { kind: 'error' });
    } finally {
      if (n === seq.current) setLoading(false);
    }
  }, [ui, loadHistory]);

  async function runAnalysis(q0?: string) {
    const text = (q0 ?? query).trim();
    setMode('analysis');
    if (!text) { inputRef.current?.focus(); return; }
    if (analyzing) return;
    if (analysis && analysis.query === text) return;
    setAnalyzing(true);
    setAnalysis(null);
    setAnalysisSaved(false);
    setExplanation(null);
    setFollowups([]);
    setFollowQ('');
    try {
      setAnalysis(await watchApi.analyze(text));
    } catch {
      ui.toast('Analisi non riuscita. Riprova tra poco.', { kind: 'error' });
      setMode('search');
    } finally {
      setAnalyzing(false);
    }
  }

  async function runImages(q0?: string) {
    const text = (q0 ?? query).trim();
    setMode('images');
    if (!text) { inputRef.current?.focus(); return; }
    if (imagesLoading) return;
    if (images && loadedFor.current.images === text) return;
    setImagesLoading(true);
    setImages(null);
    try {
      setImages((await watchApi.searchImagesOnly(text)).images);
      loadedFor.current.images = text;
    } catch {
      ui.toast('Ricerca immagini non riuscita. Riprova.', { kind: 'error' });
    } finally {
      setImagesLoading(false);
    }
  }

  async function runVideos(q0?: string) {
    const text = (q0 ?? query).trim();
    setMode('videos');
    if (!text) { inputRef.current?.focus(); return; }
    if (videosLoading) return;
    if (videos && loadedFor.current.videos === text) return;
    setVideosLoading(true);
    setVideos(null);
    try {
      setVideos((await watchApi.searchVideos(text)).videos);
      loadedFor.current.videos = text;
    } catch {
      ui.toast('Ricerca video non riuscita. Riprova.', { kind: 'error' });
    } finally {
      setVideosLoading(false);
    }
  }

  async function runSocial(q0?: string) {
    const text = (q0 ?? query).trim();
    setMode('social');
    if (!text) { inputRef.current?.focus(); return; }
    if (socialLoading) return;
    if (social && loadedFor.current.social === text) return;
    setSocialLoading(true);
    setSocial(null);
    try {
      const res = await watchApi.searchSocial(text);
      setSocial(res.posts);
      loadedFor.current.social = text;
      setSocialApi(res.api ?? null);
      // L'avviso compare anche come notifica, una volta per sessione, quando la quota finisce
      if (res.api?.blocked && !sessionStorage.getItem('cerca-quota-avviso')) {
        sessionStorage.setItem('cerca-quota-avviso', '1');
        ui.toast(res.api.blocked === 'quota' ? 'Quota mensile della ricerca social esaurita: risultati ridotti.' : 'La chiave dell\'API di ricerca è stata rifiutata: risultati ridotti.', { kind: 'error', durationMs: 7000 });
      }
    } catch {
      ui.toast('Ricerca social non riuscita. Riprova.', { kind: 'error' });
    } finally {
      setSocialLoading(false);
    }
  }

  async function runOnion(q0?: string) {
    const text = (q0 ?? query).trim();
    setMode('onion');
    if (!text) { inputRef.current?.focus(); return; }
    if (onionsLoading) return;
    if (onions && loadedFor.current.onion === text) return;
    setOnionsLoading(true);
    setOnions(null);
    try {
      setOnions((await watchApi.searchOnion(text)).results);
      loadedFor.current.onion = text;
    } catch {
      ui.toast('Ricerca dark web non riuscita (Tor può essere lento). Riprova.', { kind: 'error' });
    } finally {
      setOnionsLoading(false);
    }
  }

  async function saveOnion(r: OnionResult) {
    try {
      await bookmarksApi.create({ url: r.url, title: r.title || r.site, tags: [] });
      ui.toast('Salvato tra i segnalibri');
    } catch (err) {
      const msg = (err as Error).message;
      ui.toast(/409|già|esiste/i.test(msg) ? 'Già nei tuoi segnalibri' : `Salvataggio non riuscito: ${msg}`, /409|già|esiste/i.test(msg) ? undefined : { kind: 'error' });
    }
  }

  async function copyAddress(url: string) {
    try { await navigator.clipboard.writeText(url); ui.toast('Indirizzo copiato'); }
    catch { ui.toast('Copia non riuscita', { kind: 'error' }); }
  }

  async function runPdf(q0?: string) {
    const text = (q0 ?? query).trim();
    setMode('pdf');
    if (!text) { inputRef.current?.focus(); return; }
    if (pdfsLoading) return;
    if (pdfs && loadedFor.current.pdf === text) return;
    setPdfsLoading(true);
    setPdfs(null);
    try {
      setPdfs((await watchApi.searchPdf(text)).results);
      loadedFor.current.pdf = text;
    } catch {
      ui.toast('Ricerca PDF non riuscita. Riprova.', { kind: 'error' });
    } finally {
      setPdfsLoading(false);
    }
  }

  // Invio nella casella: cerca nella scheda attualmente selezionata
  function runCurrent(q: string) {
    switch (mode) {
      case 'images': return runImages(q);
      case 'videos': return runVideos(q);
      case 'social': return runSocial(q);
      case 'onion': return runOnion(q);
      case 'pdf': return runPdf(q);
      case 'analysis': return runAnalysis(q);
      default: return run(q);
    }
  }

  // Carica un'analisi salvata nello stato (senza toccare l'URL)
  const loadSavedInto = useCallback(async (id: string) => {
    setMode('analysis');
    setAnalyzing(true);
    setAnalysis(null);
    setAnalysisSaved(true);
    setExplanation(null);
    setFollowups([]);
    setFollowQ('');
    try {
      const full = await watchApi.getSavedAnalysis(id);
      setAnalysis(full);
      setQuery(full.query);
      setExplanation(full.explanation ?? null);
      setFollowups(full.followups ?? []);
    } catch {
      ui.toast('Impossibile aprire l\'analisi salvata', { kind: 'error' });
      setMode('search');
    } finally {
      setAnalyzing(false);
    }
  }, [ui]);

  // Stato iniziale dall'URL (?q=…&view=…) + cronologia
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const q = params.get('q') ?? '';
    const view = params.get('view');
    if (q) {
      setQuery(q);
      run(q);
      if (view === 'images') runImages(q);
      else if (view === 'videos') runVideos(q);
      else if (view === 'social') runSocial(q);
      else if (view === 'onion') runOnion(q);
      else if (view === 'pdf') runPdf(q);
      else if (view === 'analysis') runAnalysis(q);
    } else if (params.get('analysis')) {
      void loadSavedInto(params.get('analysis') as string);
    }
    inputRef.current?.focus();
    loadHistory();
    loadSaved();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run, loadHistory]);

  // La scheda attiva resta nell'URL (refresh/condivisione/Indietro coerenti); q lo scrive run()
  const prevModeRef = useRef(mode);
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    if (!p.get('q')) { prevModeRef.current = mode; return; }
    const urlView = p.get('view') ?? 'search';
    if (mode === 'search') p.delete('view'); else p.set('view', mode);
    const url = `/updates/cerca?${p}`;
    // Entrare nell'Analisi da un'altra scheda crea una nuova voce di cronologia: così «Indietro»
    // torna alla ricerca (stessa pagina) e non agli Aggiornamenti.
    if (mode === 'analysis' && prevModeRef.current !== 'analysis' && urlView !== 'analysis') {
      window.history.pushState({}, '', url);
    } else {
      window.history.replaceState({}, '', url);
    }
    prevModeRef.current = mode;
  }, [mode]);

  // Tasto Indietro del browser: se l'URL non ha più un'analisi salvata, torna alla ricerca
  useEffect(() => {
    function onPop() {
      const p = new URLSearchParams(window.location.search);
      const savedId = p.get('analysis');
      if (savedId) { void loadSavedInto(savedId); return; }
      setMode('search');
      setAnalysis(null);
      setAnalysisSaved(false);
      setExplanation(null);
      setFollowups([]);
      if (!p.get('q')) { setData(null); setQuery(''); }
    }
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [loadSavedInto]);

  async function removeHistory(id: string) {
    setHistory((prev) => prev.filter((h) => h.id !== id));
    await watchApi.deleteSearchHistoryItem(id).catch(() => loadHistory());
  }

  async function clearHistory() {
    if (!(await ui.confirm({ title: 'Cancellare la cronologia?', message: 'Verranno rimosse tutte le ricerche salvate.', confirmLabel: 'Cancella tutto', danger: true }))) return;
    setHistory([]);
    await watchApi.clearSearchHistory().catch(() => loadHistory());
  }

  function runFromHistory(q: string) {
    setQuery(q);
    run(q);
  }

  async function saveCurrentAnalysis() {
    if (!analysis || !analysis.report || savingAnalysis || analysisSaved) return;
    setSavingAnalysis(true);
    try {
      const entry = await watchApi.saveAnalysis({ query: analysis.query, report: analysis.report, sources: analysis.sources, images: analysis.images, explanation, followups });
      setAnalysisSaved(true);
      setSavedList((prev) => [entry, ...prev.filter((e) => e.id !== entry.id)]);
      ui.toast('Analisi salvata');
    } catch (err) {
      ui.toast((err as Error).message || 'Salvataggio non riuscito', { kind: 'error' });
    } finally {
      setSavingAnalysis(false);
    }
  }

  async function explainCurrent() {
    if (!analysis || !analysis.report || explaining) return;
    if (explanation) { setExplanation(null); return; } // già mostrata: un secondo clic la nasconde
    setExplaining(true);
    try {
      const { explanation: exp } = await watchApi.explainAnalysis(analysis.report);
      if (exp && (exp.tldr || exp.points.length)) {
        setExplanation(exp);
        // Se l'analisi è già salvata, persisti la spiegazione così si recupera in seguito
        if (analysis.id) await watchApi.updateSavedExplanation(analysis.id, exp).catch(() => undefined);
      } else ui.toast('Spiegazione non disponibile al momento. Riprova.', { kind: 'error' });
    } catch (err) {
      ui.toast((err as Error).message || 'Spiegazione non riuscita', { kind: 'error' });
    } finally {
      setExplaining(false);
    }
  }

  // Apre una fonte citata [n] dell'approfondimento (ogni approfondimento ha le proprie fonti)
  function openRefIn(sources: SearchResult[], ref: number) {
    const src = sources.find((s) => s.ref === ref);
    if (src?.url) window.open(src.url, '_blank', 'noopener,noreferrer');
  }

  async function askFollowup(e?: FormEvent) {
    e?.preventDefault();
    const q = followQ.trim();
    if (!analysis || !analysis.report || !q || followLoading) return;
    setFollowLoading(true);
    try {
      const rep = analysis.report as typeof analysis.report & { abstract?: string; summary?: string };
      const res = await watchApi.generateFollowup({
        question: q,
        query: analysis.query,
        reportTitle: rep.title || undefined,
        reportAbstract: (rep.abstract ?? rep.summary ?? '') || undefined,
      });
      if (!res.report) { ui.toast('Non sono riuscito a generare l\'approfondimento: prova a riformulare la domanda.', { kind: 'error' }); return; }
      const entry: AnalysisFollowup = { question: res.question || q, report: res.report, sources: res.sources, images: res.images, createdAt: new Date().toISOString() };
      const next = [...followups, entry];
      setFollowups(next);
      setFollowQ('');
      if (analysis.id) await watchApi.updateSavedFollowups(analysis.id, next).catch(() => undefined);
      requestAnimationFrame(() => window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' }));
    } catch (err) {
      ui.toast((err as Error).message || 'Approfondimento non riuscito', { kind: 'error' });
    } finally {
      setFollowLoading(false);
    }
  }

  async function removeFollowup(idx: number) {
    const next = followups.filter((_, i) => i !== idx);
    setFollowups(next);
    if (analysis?.id) await watchApi.updateSavedFollowups(analysis.id, next).catch(() => undefined);
  }

  // Apre un'analisi salvata come nuova pagina nella cronologia del browser (Indietro torna alla ricerca)
  function openSaved(id: string) {
    window.history.pushState({}, '', `/updates/cerca?analysis=${encodeURIComponent(id)}`);
    void loadSavedInto(id);
  }

  // Torna alla ricerca dalla vista analisi (ripulisce l'analisi se si veniva da un'analisi salvata)
  function backToSearch() {
    const p = new URLSearchParams(window.location.search);
    const hasQ = !!p.get('q');
    p.delete('analysis');
    p.delete('view');
    const qs = p.toString();
    window.history.replaceState({}, '', qs ? `/updates/cerca?${qs}` : '/updates/cerca');
    setMode('search');
    if (!hasQ) { setAnalysis(null); setAnalysisSaved(false); }
  }

  async function removeSaved(id: string) {
    setSavedList((prev) => prev.filter((e) => e.id !== id));
    await watchApi.deleteSavedAnalysis(id).catch(() => loadSaved());
  }

  function goToResult(ref: number) {
    const el = document.getElementById(`result-${ref}`);
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.classList.add('cite-flash');
    setTimeout(() => el.classList.remove('cite-flash'), 1200);
  }

  // Nel report dell'Analisi, cliccare una citazione [n] apre direttamente la fonte citata
  function openSourceRef(ref: number) {
    const src = analysis?.sources.find((s) => s.ref === ref);
    if (src?.url) window.open(src.url, '_blank', 'noopener,noreferrer');
    else goToResult(ref);
  }

  async function saveBookmark(r: SearchResult) {
    try {
      await bookmarksApi.create({ url: r.url, title: r.title || r.site, tags: [] });
      setSaved((prev) => new Set(prev).add(r.ref));
      ui.toast('Salvato tra i segnalibri');
    } catch (err) {
      const msg = (err as Error).message;
      if (/409|già|esiste/i.test(msg)) { setSaved((prev) => new Set(prev).add(r.ref)); ui.toast('Già nei tuoi segnalibri'); }
      else ui.toast(`Salvataggio non riuscito: ${msg}`, { kind: 'error' });
    }
  }

  async function followSite(r: SearchResult) {
    try {
      const res = await watchApi.webFollow({ url: r.url, pageTitle: r.title || undefined });
      setFollowed((prev) => new Set(prev).add(r.ref));
      ui.toast(res.created ? `Ora segui ${res.source.name}` : `${res.source.name} è già tra le tue fonti`);
    } catch (err) {
      ui.toast((err as Error).message || 'Non è stato possibile seguire il sito', { kind: 'error' });
    }
  }

  const cardProps = { viewerAvailable, followed, saved, saveBookmark, followSite };
  // Pagina iniziale (solo logo e casella) finché non c'è nulla da mostrare
  // Schermata iniziale: finché non c'è nulla da mostrare né in corso. Scegliere una scheda (mode) la
  // evidenzia restando qui, così si può digitare e premere Invio per cercare in quella scheda.
  const landing = !loading && !analyzing && !imagesLoading && !videosLoading && !socialLoading && !onionsLoading && !pdfsLoading
    && !data && !analysis && !images && !pdfs && !videos && !social && !onions;
  const searchBox = (big: boolean) => (
    <form className={`g-search${big ? ' g-search-lg' : ''}`} role="search" onSubmit={(e) => { e.preventDefault(); inputRef.current?.blur(); runCurrent(query); }}>
      {loading ? <Loader2 size={big ? 20 : 18} className="shrink-0 animate-spin text-fg-faint" aria-hidden="true" /> : <Search size={big ? 20 : 18} className="shrink-0 text-fg-faint" aria-hidden="true" />}
      <input
        ref={inputRef}
        className="g-search-input"
        type="text"
        inputMode="search"
        autoComplete="off"
        autoCapitalize="off"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={big ? 'Cerca o fai una domanda' : 'Cerca'}
        aria-label="Cerca"
        enterKeyHint="search"
      />
      {query && (
        <button type="button" className="icon-btn icon-btn-sm" onClick={() => { setQuery(''); inputRef.current?.focus(); }} aria-label="Svuota la casella" title="Svuota">
          <X size={16} aria-hidden="true" />
        </button>
      )}
      <button type="submit" className="sr-only">Cerca</button>
    </form>
  );
  const modeTabs = (
    <div className="g-tabs" role="tablist" aria-label="Vista">
      <button type="button" role="tab" className="g-tab" aria-selected={mode === 'search'} onClick={() => { setMode('search'); if (!data && !loading) run(query); }}>
        <Search size={14} aria-hidden="true" /> Tutti
      </button>
      <button type="button" role="tab" className="g-tab" aria-selected={mode === 'images'} onClick={() => runImages()}>
        <ImageIcon size={14} aria-hidden="true" /> Immagini
      </button>
      <button type="button" role="tab" className="g-tab" aria-selected={mode === 'videos'} onClick={() => runVideos()}>
        <Play size={14} aria-hidden="true" /> Video
      </button>
      <button type="button" role="tab" className="g-tab" aria-selected={mode === 'social'} onClick={() => runSocial()}>
        <MessagesSquare size={14} aria-hidden="true" /> Social
      </button>
      <button type="button" role="tab" className="g-tab" aria-selected={mode === 'onion'} onClick={() => runOnion()} title="Servizi .onion, cercati dal server attraverso Tor">
        <VenetianMask size={14} aria-hidden="true" /> Dark web
      </button>
      <button type="button" role="tab" className="g-tab" aria-selected={mode === 'pdf'} onClick={() => runPdf()}>
        <FileText size={14} aria-hidden="true" /> PDF
      </button>
      <button type="button" role="tab" className="g-tab" aria-selected={mode === 'analysis'} onClick={() => runAnalysis()} title="Scarica il testo delle prime pagine e genera un report con citazioni">
        <Sparkles size={14} aria-hidden="true" /> Analisi
      </button>
    </div>
  );
  const results = data?.results ?? [];
  const kept = data?.kept ?? results.length;
  const main = results.slice(0, data?.answered ? kept : results.length);
  const rest = data?.answered ? results.slice(kept) : [];

  return (
    <div className="mx-auto w-full max-w-3xl px-4 pb-24">
      {landing ? (
        <div className="flex flex-col items-center" style={{ paddingTop: '9vh' }}>
          <h1 className="g-logo">Linko<span>Cerca</span></h1>
          <div className="w-full" style={{ maxWidth: 584 }}>{searchBox(true)}</div>
          <p className="mt-4 text-center text-sm text-fg-faint">Web, segnalibri e aggiornamenti in un&apos;unica ricerca.</p>
          <div className="mt-5 w-full overflow-x-auto" style={{ maxWidth: 584 }}>{modeTabs}</div>
        </div>
      ) : (
        <div className="g-head sticky top-0 z-10 -mx-4 px-4 pt-3">
          <div className="min-w-0 flex-1">{searchBox(false)}</div>
          {modeTabs}
        </div>
      )}

      {landing && (
        <>
          {history.length > 0 && (
            <div className="mt-8">
              <div className="mb-2 flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-fg-muted"><Clock size={14} aria-hidden="true" /> Cronologia</span>
                <button type="button" className="btn btn-ghost btn-sm" onClick={clearHistory}><Trash2 size={13} aria-hidden="true" /> <span>Cancella tutto</span></button>
              </div>
              <ul className="flex flex-col" style={{ listStyle: 'none', padding: 0 }}>
                {history.map((h) => (
                  <li key={h.id} className="group flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-surface-hover">
                    <button type="button" className="flex min-w-0 flex-1 items-center gap-2 text-left" onClick={() => runFromHistory(h.query)}>
                      <Search size={13} className="shrink-0 text-fg-faint" aria-hidden="true" />
                      <span className="truncate">{h.query}</span>
                    </button>
                    <button type="button" className="icon-btn icon-btn-sm shrink-0" onClick={() => removeHistory(h.id)} aria-label={`Rimuovi «${h.query}» dalla cronologia`} title="Rimuovi">
                      <X size={13} aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {savedList.length > 0 && (
            <div className="mt-8">
              <span className="mb-2 inline-flex items-center gap-1.5 text-sm font-semibold text-fg-muted"><Bookmark size={14} aria-hidden="true" /> Analisi salvate</span>
              <ul className="flex flex-col" style={{ listStyle: 'none', padding: 0 }}>
                {savedList.map((s) => (
                  <li key={s.id} className="group flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-surface-hover">
                    <button type="button" className="flex min-w-0 flex-1 items-center gap-2 text-left" onClick={() => openSaved(s.id)}>
                      <FileText size={13} className="shrink-0 text-fg-faint" aria-hidden="true" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">{s.title || s.query}</span>
                        <span className="block truncate text-xs text-fg-faint">{new Date(s.createdAt).toLocaleDateString('it-IT', { day: 'numeric', month: 'short', year: 'numeric' })}</span>
                      </span>
                    </button>
                    <button type="button" className="icon-btn icon-btn-sm shrink-0" onClick={() => removeSaved(s.id)} aria-label={`Elimina l'analisi «${s.title || s.query}»`} title="Elimina">
                      <Trash2 size={13} aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}

      {loading && <Spinner label="Sto cercando…" />}

      {/* ── Analisi approfondita ─────────────────────────────────────────────── */}
      {mode === 'analysis' && (
        <>
          <button type="button" className="btn btn-ghost btn-sm mt-3" onClick={backToSearch}>
            <ArrowLeft size={14} aria-hidden="true" /> <span>Torna alla ricerca</span>
          </button>
          {analyzing && <Spinner label="Leggo le fonti e preparo l'analisi… (può richiedere qualche secondo)" />}
          {analysis && !analyzing && (
            <div className="mt-4">
              {analysis.report && (
                <div className="mb-3 flex items-center justify-between gap-2 flex-wrap">
                  <span className="text-xs text-fg-faint">
                    {analysis.savedAt ? `Salvata il ${new Date(analysis.savedAt).toLocaleDateString('it-IT', { day: 'numeric', month: 'short', year: 'numeric' })}` : ''}
                  </span>
                  <div className="flex items-center gap-2 shrink-0">
                    <button type="button" className="btn btn-secondary btn-sm" onClick={explainCurrent} disabled={explaining} aria-pressed={!!explanation} title="Riassunto chiaro dell'analisi, senza termini tecnici">
                      {explaining ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <Sparkles size={14} aria-hidden="true" />}
                      <span>{explanation ? 'Nascondi spiegazione' : 'Spiega semplice'}</span>
                    </button>
                    <button type="button" className="btn btn-secondary btn-sm" onClick={saveCurrentAnalysis} disabled={savingAnalysis || analysisSaved} title="Salva questa analisi sul tuo account">
                      {savingAnalysis ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : analysisSaved ? <Check size={14} aria-hidden="true" /> : <Save size={14} aria-hidden="true" />}
                      <span>{analysisSaved ? 'Salvata' : 'Salva analisi'}</span>
                    </button>
                  </div>
                </div>
              )}
              {explanation && (
                <div className="card p-4 mb-4" style={{ borderLeft: '3px solid var(--accent)' }}>
                  <div className="mb-2 inline-flex items-center gap-1.5 text-sm font-semibold text-fg-strong"><Sparkles size={15} aria-hidden="true" /> In parole semplici</div>
                  {explanation.tldr && <p className="leading-relaxed">{explanation.tldr}</p>}
                  {explanation.points.length > 0 && (
                    <ul className="mt-2 flex flex-col gap-1.5 pl-5" style={{ listStyle: 'disc' }}>
                      {explanation.points.map((p, i) => <li key={i} className="leading-relaxed">{p}</li>)}
                    </ul>
                  )}
                </div>
              )}
              {analysis.report ? (
                <ReportView report={analysis.report} sources={analysis.sources} images={analysis.images} onCite={openSourceRef} />
              ) : (
                <p className="text-center text-fg-faint">Non sono riuscito a generare l'analisi (le fonti potrebbero non bastare o DeepSeek non è disponibile). I risultati restano nella scheda «Risultati».</p>
              )}

              {!analysis.report && <ImageStrip images={analysis.images} />}

              {analysis.sources.length > 0 && (
                <>
                  <div className="mt-6 mb-2 text-sm font-semibold text-fg-muted">Fonti</div>
                  <ul className="g-results" style={{ listStyle: 'none', padding: 0 }}>
                    {analysis.sources.map((r) => <ResultCard key={r.ref} r={r} {...cardProps} />)}
                  </ul>
                </>
              )}

              {/* Approfondisci: resta subito sotto l'analisi iniziale; gli approfondimenti si accumulano qui sotto */}
              {analysis.report && (
                <section className="mt-8 border-t border-line pt-5">
                  <div className="mb-1 inline-flex items-center gap-1.5 text-sm font-semibold text-fg-strong">
                    <MessagesSquare size={15} aria-hidden="true" /> Approfondisci
                  </div>
                  <p className="mb-2 text-sm text-fg-faint">Fai una domanda: genero una nuova analisi completa sul punto (web + segnalibri + aggiornamenti), tenendo questa e le precedenti.</p>
                  <form onSubmit={askFollowup} className="flex items-center gap-2">
                    <input
                      className="input flex-1"
                      placeholder="Es. «quali sono i rischi?», «com'è in Italia?», «fai un confronto»…"
                      value={followQ}
                      onChange={(e) => setFollowQ(e.target.value)}
                      disabled={followLoading}
                    />
                    <button type="submit" className="btn btn-primary shrink-0" disabled={followLoading || !followQ.trim()}>
                      {followLoading ? <Loader2 size={15} className="animate-spin" aria-hidden="true" /> : <Send size={15} aria-hidden="true" />}
                      <span className="hidden sm:inline">Approfondisci</span>
                    </button>
                  </form>
                  {followLoading && <div className="mt-4"><Spinner label="Preparo il nuovo approfondimento… (può richiedere qualche secondo)" /></div>}
                </section>
              )}

              {/* Ogni approfondimento è una NUOVA analisi completa; le precedenti restano, sotto l'analisi iniziale */}
              {followups.map((f, i) => (
                <section key={i} className="mt-8 border-t border-line pt-5">
                  <div className="mb-3 flex items-start gap-2">
                    <span className="pill shrink-0">Approfondimento {i + 1}</span>
                    <p className="flex-1 font-medium text-fg-strong">{f.question}</p>
                    <button type="button" className="icon-btn shrink-0" title="Rimuovi approfondimento" onClick={() => removeFollowup(i)}><Trash2 size={14} aria-hidden="true" /></button>
                  </div>
                  {f.report ? (
                    <ReportView report={f.report} sources={f.sources} images={f.images} onCite={(ref) => openRefIn(f.sources, ref)} />
                  ) : (
                    <p className="text-center text-fg-faint">Non sono riuscito a generare questo approfondimento (le fonti potrebbero non bastare o DeepSeek non è disponibile).</p>
                  )}
                  {f.sources.length > 0 && (
                    <>
                      <div className="mt-6 mb-2 text-sm font-semibold text-fg-muted">Fonti dell'approfondimento</div>
                      <ul className="g-results" style={{ listStyle: 'none', padding: 0 }}>
                        {f.sources.map((r) => <ResultCard key={r.ref} r={r} {...cardProps} />)}
                      </ul>
                    </>
                  )}
                </section>
              ))}
            </div>
          )}
        </>
      )}

      {/* ── Immagini ─────────────────────────────────────────────────────────── */}
      {mode === 'images' && (
        <>
          {imagesLoading && <Spinner label="Cerco immagini…" />}
          {images && !imagesLoading && (
            images.length === 0
              ? <p className="mt-8 text-center text-fg-faint">Nessuna immagine trovata.</p>
              : (
                <div className="mt-4 grid gap-2" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))' }}>
                  {images.map((img, i) => (
                    <div key={i} className="relative rounded-lg overflow-hidden border border-line">
                      <a href={img.url} target="_blank" rel="noopener noreferrer" title={img.title || img.url} className="block">
                        <div style={{ aspectRatio: '4 / 3' }} className="bg-surface-2"><Thumb src={img.src} alt={img.title} className="w-full h-full object-cover" /></div>
                        {img.title && <div className="px-2 py-1 text-xs text-fg-muted truncate">{img.title}</div>}
                      </a>
                      <div className="absolute top-1 right-1"><ViewerOpenButton url={img.url} /></div>
                    </div>
                  ))}
                </div>
              )
          )}
        </>
      )}

      {/* ── Video ────────────────────────────────────────────────────────────── */}
      {mode === 'videos' && (
        <>
          {videosLoading && <Spinner label="Cerco video…" />}
          {videos && !videosLoading && (
            videos.length === 0
              ? <p className="mt-8 text-center text-fg-faint">Nessun video trovato per «{query.trim()}».</p>
              : (
                <ul className="g-results mt-2" style={{ listStyle: 'none', padding: 0 }}>
                  {videos.map((v, i) => <VideoRow key={i} v={v} />)}
                </ul>
              )
          )}
        </>
      )}

      {/* ── Social ───────────────────────────────────────────────────────────── */}
      {mode === 'social' && (
        <>
          {socialLoading && <Spinner label="Cerco sui social…" />}
          {social && !socialLoading && socialApi?.enabled && (
            socialApi.blocked ? (
              <div className="alert-error mt-3" role="status">
                {socialApi.blocked === 'quota'
                  ? `Quota mensile dell'API di ricerca esaurita (${socialApi.used} chiamate su ${socialApi.limit}). Fino al mese prossimo i social vengono cercati solo con i motori interni: i risultati sono meno e meno precisi.`
                  : 'La chiave dell\'API di ricerca è stata rifiutata. I social vengono cercati solo con i motori interni: i risultati sono meno e meno precisi.'}
              </div>
            ) : socialApi.used >= socialApi.limit * 0.8 ? (
              <p className="mt-3 text-xs text-fg-faint">Quota mensile dell&apos;API di ricerca quasi finita: {socialApi.used} chiamate su {socialApi.limit}.</p>
            ) : null
          )}
          {social && !socialLoading && (
            social.length === 0
              ? <p className="mt-8 text-center text-fg-faint">Nessun post trovato per «{query.trim()}».</p>
              : (
                <ul className="g-results mt-2" style={{ listStyle: 'none', padding: 0 }}>
                  {social.map((p, i) => <SocialRow key={i} p={p} />)}
                </ul>
              )
          )}
        </>
      )}

      {/* ── Dark web ─────────────────────────────────────────────────────────── */}
      {mode === 'onion' && (
        <>
          {onionsLoading && <Spinner label="Cerco nel dark web attraverso Tor… (può richiedere qualche secondo)" />}
          {onions && !onionsLoading && (
            onions.length === 0
              ? <p className="mt-8 text-center text-fg-faint">Nessun servizio .onion trovato per «{query.trim()}».</p>
              : (
                <>
                  <p className="mt-3 text-xs text-fg-faint">
                    Risultati da più motori .onion (Ahmia, Tordex, Tor66, OnionLand), interrogati dal server attraverso Tor. Gli indici del dark web sono piccoli e pieni di spam: usa poche parole chiave (meglio in inglese). Gli indirizzi .onion si aprono solo con Tor Browser: copia l&apos;indirizzo oppure salvalo tra i segnalibri.
                  </p>
                  <ul className="g-results" style={{ listStyle: 'none', padding: 0 }}>
                    {onions.map((r, i) => <OnionRow key={i} r={r} onSave={saveOnion} onCopy={copyAddress} />)}
                  </ul>
                </>
              )
          )}
        </>
      )}

      {/* ── PDF ──────────────────────────────────────────────────────────────── */}
      {mode === 'pdf' && (
        <>
          {pdfsLoading && <Spinner label="Cerco documenti PDF…" />}
          {pdfs && !pdfsLoading && (
            pdfs.length === 0
              ? <p className="mt-8 text-center text-fg-faint">Nessun PDF trovato per «{query.trim()}».</p>
              : (
                <ul className="mt-5 g-results" style={{ listStyle: 'none', padding: 0 }}>
                  {pdfs.map((r) => <ResultCard key={r.ref} r={r} {...cardProps} />)}
                </ul>
              )
          )}
        </>
      )}

      {/* ── Risultati ────────────────────────────────────────────────────────── */}
      {mode === 'search' && data && (
        <>
          {data.concepts.length > 0 && (
            <div className="mt-4 flex flex-wrap items-center gap-1.5 text-xs text-fg-faint">
              <span>Concetti:</span>
              {data.concepts.map((forms, i) => <span key={i} className="pill">{forms[0]}</span>)}
            </div>
          )}

          {data.answer && (
            <div className="card mt-4 p-4">
              <div className="mb-2 inline-flex items-center gap-2 text-sm font-semibold text-accent">
                <Sparkles size={15} aria-hidden="true" /> Risposta
              </div>
              <p className="leading-relaxed whitespace-pre-wrap"><Cited text={data.answer} onCite={goToResult} /></p>
            </div>
          )}

          <ImageStrip images={data.images} />

          {results.length === 0 && <p className="mt-8 text-center text-fg-faint">Nessun risultato per «{data.query}».</p>}

          <ul className="mt-5 g-results" style={{ listStyle: 'none', padding: 0 }}>
            {main.map((r) => <ResultCard key={r.ref} r={r} {...cardProps} />)}
          </ul>

          {rest.length > 0 && (
            <>
              <div className="mt-6 mb-2 text-sm font-semibold text-fg-muted">Altri risultati</div>
              <ul className="g-results" style={{ listStyle: 'none', padding: 0 }}>
                {rest.map((r) => <ResultCard key={r.ref} r={r} {...cardProps} />)}
              </ul>
            </>
          )}
        </>
      )}
    </div>
  );
}

function Spinner({ label }: { label: string }) {
  return (
    <div className="mt-8 flex items-center justify-center gap-2 text-fg-faint">
      <Loader2 size={18} className="animate-spin" aria-hidden="true" /> {label}
    </div>
  );
}

/** Icona del sito (favicon); se manca, l'icona del tipo di risultato. */
function Favicon({ url, kind }: { url: string; kind?: SearchResult['kind'] }) {
  const [failed, setFailed] = useState(false);
  let host = '';
  try { host = new URL(url).hostname; } catch { /* indirizzo non valido */ }
  return (
    <span className="g-favicon" aria-hidden="true">
      {host && !failed
        // eslint-disable-next-line @next/next/no-img-element
        ? <img src={`https://www.google.com/s2/favicons?domain=${host}&sz=64`} alt="" width={18} height={18} loading="lazy" onError={() => setFailed(true)} />
        : <ResultIcon kind={kind ?? 'web'} />}
    </span>
  );
}

/** Indirizzo in forma di percorso: sito › cartella › pagina. */
function crumb(url: string): string {
  try {
    const u = new URL(url);
    const parts = u.pathname.split('/').filter(Boolean).slice(0, 2).map((p) => { try { return decodeURIComponent(p); } catch { return p; } });
    return [`${u.protocol}//${u.hostname.replace(/^www\./, '')}`, ...parts].join(' › ');
  } catch { return url; }
}

function shortDate(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('it-IT', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** Apre un indirizzo qualsiasi nel viewer remoto (profilo con i login reali). Nullo se il viewer non c'è. */
function ViewerOpenButton({ url, variant = 'icon' }: { url: string; variant?: 'icon' | 'action' }) {
  const available = useViewerAvailable();
  if (!available || !/^https?:\/\//i.test(url)) return null;
  // Alla chiusura del viewer (✕) si torna esattamente ai risultati correnti (query + scheda, codificati nell'URL)
  const back = typeof window !== 'undefined' ? window.location.pathname + window.location.search : '/updates/cerca';
  const href = viewerUrlHref(url, back);
  if (variant === 'action') {
    return (
      <a href={href} className="g-action" title="Apri nel viewer remoto">
        <MonitorSmartphone size={13} aria-hidden="true" /> <span>Viewer</span>
      </a>
    );
  }
  return (
    <a href={href} className="icon-btn icon-btn-sm" title="Apri nel viewer remoto" aria-label="Apri nel viewer remoto">
      <MonitorSmartphone size={13} aria-hidden="true" />
    </a>
  );
}

function ResultCard({
  r, viewerAvailable, followed, saved, saveBookmark, followSite,
}: {
  r: SearchResult;
  viewerAvailable: boolean;
  followed: Set<number>;
  saved: Set<number>;
  saveBookmark: (r: SearchResult) => void;
  followSite: (r: SearchResult) => void;
}) {
  const internalHref = r.kind === 'item'
    ? `/updates?q=${encodeURIComponent(r.title)}`
    : r.kind === 'bookmark'
      ? `/bookmarks?q=${encodeURIComponent(r.title)}`
      : null;
  const isFollowed = followed.has(r.ref) || r.known === 'source';
  return (
    <li id={`result-${r.ref}`} className="g-result">
      <div className="flex items-start gap-4">
        <div className="min-w-0 flex-1">
          <a href={r.url} target="_blank" rel="noopener noreferrer" className="g-result-link">
            <span className="flex items-center gap-2.5">
              <Favicon url={r.url} kind={r.kind} />
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5 text-sm text-fg">
                  <span className="truncate" translate="no">{r.kind === 'item' && r.sourceName ? r.sourceName : r.site}</span>
                  {r.kind === 'item' && <span className="badge badge-soft shrink-0">aggiornamenti</span>}
                  {r.kind === 'bookmark' && <span className="badge badge-soft shrink-0">{r.folder ? `segnalibri · ${r.folder}` : 'segnalibri'}</span>}
                  {r.kind === 'web' && r.known === 'source' && <span className="badge badge-soft shrink-0">già seguito</span>}
                  {r.kind === 'web' && r.known === 'bookmark' && <span className="badge badge-soft shrink-0">nei segnalibri</span>}
                </span>
                <span className="block truncate text-xs text-fg-faint" translate="no">{crumb(r.url)}</span>
              </span>
            </span>
            <span className="g-result-title">{r.title || r.url}</span>
          </a>
          {r.titleIt && r.titleIt !== r.title && <span className="title-tr block" lang="it">({r.titleIt})</span>}
          {r.snippet && <p className="search-snippet mt-1 text-sm text-fg-muted">{r.snippet}</p>}

          <div className="g-actions">
            <span className="g-ref tabular-nums" title={`Fonte ${r.ref}`}>{r.ref}</span>
            {r.kind === 'web' && (
              <>
                <button type="button" className="g-action" onClick={() => saveBookmark(r)} disabled={saved.has(r.ref)} title="Salva tra i segnalibri">
                  <BookmarkPlus size={13} aria-hidden="true" /> <span>{saved.has(r.ref) ? 'Salvato' : 'Salva'}</span>
                </button>
                <button type="button" className="g-action" onClick={() => followSite(r)} disabled={isFollowed} title="Segui questo sito come fonte">
                  <Rss size={13} aria-hidden="true" /> <span>{isFollowed ? 'Seguito' : 'Segui'}</span>
                </button>
              </>
            )}
            {internalHref && (
              <Link href={internalHref} className="g-action" title={r.kind === 'item' ? 'Trova negli Aggiornamenti' : 'Trova nei Segnalibri'}>
                <Search size={13} aria-hidden="true" /> <span>Nel tuo archivio</span>
              </Link>
            )}
            <ProxyOpenButton url={r.url} size={13} className="icon-btn icon-btn-sm" />
            {viewerAvailable && r.kind === 'item' && r.itemId ? (
              <a href={viewerItemHref(r.itemId, typeof window !== 'undefined' ? window.location.pathname + window.location.search : '/updates/cerca')} className="icon-btn icon-btn-sm" title="Apri nel viewer remoto" aria-label="Apri nel viewer remoto">
                <MonitorSmartphone size={13} aria-hidden="true" />
              </a>
            ) : (
              <ViewerOpenButton url={r.url} />
            )}
          </div>
        </div>
        {r.image && (
          <a href={r.url} target="_blank" rel="noopener noreferrer" tabIndex={-1} aria-hidden="true" className="g-thumb hidden sm:block">
            <Thumb src={r.image} alt="" className="w-full h-full object-cover" />
          </a>
        )}
      </div>
    </li>
  );
}

function VideoRow({ v }: { v: WebVideo }) {
  const meta = [v.author, shortDate(v.publishedAt)].filter(Boolean).join(' · ');
  return (
    <li className="g-result">
      <div className="flex items-start gap-4">
        <a href={v.url} target="_blank" rel="noopener noreferrer" tabIndex={-1} aria-hidden="true" className="g-video-thumb">
          {v.thumbnail ? <Thumb src={v.thumbnail} alt="" className="w-full h-full object-cover" /> : null}
          <span className="g-video-play"><Play size={16} aria-hidden="true" /></span>
          {v.duration && <span className="g-video-time tabular-nums">{v.duration}</span>}
        </a>
        <div className="min-w-0 flex-1">
          <a href={v.url} target="_blank" rel="noopener noreferrer" className="g-result-link">
            <span className="flex items-center gap-2 text-sm text-fg">
              <Favicon url={v.url} />
              <span className="truncate" translate="no">{v.site}</span>
            </span>
            <span className="g-result-title">{v.title}</span>
          </a>
          {meta && <div className="mt-0.5 text-xs text-fg-faint">{meta}</div>}
          {v.snippet && <p className="search-snippet mt-1 text-sm text-fg-muted" style={{ WebkitLineClamp: 2 }}>{v.snippet}</p>}
          <div className="g-actions"><ViewerOpenButton variant="action" url={v.url} /></div>
        </div>
      </div>
    </li>
  );
}

function OnionRow({ r, onSave, onCopy }: { r: OnionResult; onSave: (r: OnionResult) => void; onCopy: (url: string) => void }) {
  const seen = shortDate(r.lastSeen);
  return (
    <li className="g-result">
      <a href={r.url} target="_blank" rel="noopener noreferrer" className="g-result-link">
        <span className="flex items-center gap-2.5">
          <span className="g-favicon" aria-hidden="true"><VenetianMask size={15} className="text-fg-faint" /></span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm text-fg" translate="no">{r.site.slice(0, 16)}…onion</span>
            <span className="block truncate text-xs text-fg-faint" translate="no">{r.url}</span>
          </span>
        </span>
        <span className="g-result-title">{r.title}</span>
      </a>
      {r.snippet && <p className="search-snippet mt-1 text-sm text-fg-muted">{r.snippet}</p>}
      <div className="g-actions">
        <button type="button" className="g-action" onClick={() => onCopy(r.url)} title="Copia l'indirizzo .onion">
          <Copy size={13} aria-hidden="true" /> <span>Copia indirizzo</span>
        </button>
        <button type="button" className="g-action" onClick={() => onSave(r)} title="Salva tra i segnalibri">
          <BookmarkPlus size={13} aria-hidden="true" /> <span>Salva</span>
        </button>
        <ViewerOpenButton variant="action" url={r.url} />
        {r.engines && r.engines.length > 1 && (
          <span className="badge badge-soft ml-1" title={`Trovato da: ${r.engines.join(', ')}`}>{r.engines.length} motori</span>
        )}
        {seen && <span className="ml-1 text-xs text-fg-faint">visto il {seen}</span>}
      </div>
    </li>
  );
}

function SocialRow({ p }: { p: SocialPost }) {
  const date = shortDate(p.publishedAt);
  return (
    <li className="g-result">
      <div className="flex items-start gap-4">
        <div className="min-w-0 flex-1">
          <a href={p.url} target="_blank" rel="noopener noreferrer" className="g-result-link">
            <span className="flex items-center gap-2.5">
              <Favicon url={p.url} />
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5 text-sm text-fg">
                  <span className="truncate">{p.network}</span>
                  {date && <span className="shrink-0 text-xs text-fg-faint">· {date}</span>}
                </span>
                <span className="block truncate text-xs text-fg-faint" translate="no">{crumb(p.url)}</span>
              </span>
            </span>
            <span className="g-result-title">{p.title}</span>
          </a>
          {p.snippet && <p className="search-snippet mt-1 text-sm text-fg-muted">{p.snippet}</p>}
          <div className="g-actions"><ViewerOpenButton variant="action" url={p.url} /></div>
        </div>
        {p.image && (
          <a href={p.url} target="_blank" rel="noopener noreferrer" tabIndex={-1} aria-hidden="true" className="g-thumb hidden sm:block">
            <Thumb src={p.image} alt="" className="w-full h-full object-cover" />
          </a>
        )}
      </div>
    </li>
  );
}
