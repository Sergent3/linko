'use client';

import { useEffect, useRef, useState } from 'react';
import { Globe, Loader2, RefreshCw, Scale, ThumbsDown, ThumbsUp, TriangleAlert, X } from 'lucide-react';
import { watchApi } from '@/lib/api';
import { useViewerAvailable, viewerUrlHref } from '@/lib/viewer';
import { rememberViewerPreview } from '@/lib/viewer-return';
import type { ProCon, WatchItem } from '@/types/api';

type Opposing = Awaited<ReturnType<typeof watchApi.itemProConWeb>>;

// Già chiesti in questa sessione: riaprire il pannello è immediato
const results = new Map<string, ProCon>();
const opposing = new Map<string, Opposing>();
// Anche in sessionStorage: aprendo un articolo nel viewer la pagina si ricarica al ritorno
const RETURN_KEY = 'linko:viewer-procon';
const storeKey = (id: string) => `linko:procon:${id}`;

function restore(id: string): void {
  if (results.has(id)) return;
  try {
    const raw = sessionStorage.getItem(storeKey(id));
    if (!raw) return;
    const saved = JSON.parse(raw) as { data?: ProCon; web?: Opposing };
    if (saved.data) results.set(id, saved.data);
    if (saved.web) opposing.set(id, saved.web);
  } catch { /* storage non disponibile o dato rovinato */ }
}

function persist(id: string): void {
  try { sessionStorage.setItem(storeKey(id), JSON.stringify({ data: results.get(id), web: opposing.get(id) })); } catch { /* storage non disponibile */ }
}

/** Tornando dal viewer: vero (una volta sola) se si era partiti dal pannello pro e contro di questo articolo. */
export function takeProConReturn(itemId: string): boolean {
  try {
    if (sessionStorage.getItem(RETURN_KEY) !== itemId) return false;
    sessionStorage.removeItem(RETURN_KEY);
    return true;
  } catch {
    return false;
  }
}

const fmtShort = new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'short' });

/**
 * Pro e contro dell'articolo (DeepSeek): la tesi, gli argomenti a favore, le obiezioni e cosa
 * resta da verificare. Sotto, su richiesta, articoli veri dal web con la posizione opposta.
 */
export default function ProConPanel({ item, html, viewerBack, onClose }: { item: WatchItem; html: string | undefined; viewerBack?: string; onClose: () => void }) {
  const itemId = item.id;
  const viewerAvailable = useViewerAvailable();
  const [data, setData] = useState<ProCon | null>(() => { restore(itemId); return results.get(itemId) ?? null; });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [web, setWeb] = useState<Opposing | null>(() => opposing.get(itemId) ?? null);
  const [webBusy, setWebBusy] = useState(false);
  const [webError, setWebError] = useState('');
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  async function load(force = false) {
    setBusy(true);
    setError('');
    try {
      const res = await watchApi.itemProCon(itemId, html, force);
      results.set(itemId, res);
      if (force) { opposing.delete(itemId); if (alive.current) setWeb(null); }
      persist(itemId);
      if (alive.current) setData(res);
    } catch (err) {
      if (alive.current) setError((err as Error).message || 'Analisi non riuscita');
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  useEffect(() => { if (!data) void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  async function findOpposing() {
    setWebBusy(true);
    setWebError('');
    try {
      const res = await watchApi.itemProConWeb(itemId);
      opposing.set(itemId, res);
      persist(itemId);
      if (alive.current) setWeb(res);
    } catch (err) {
      if (alive.current) setWebError((err as Error).message || 'Ricerca non riuscita');
    } finally {
      if (alive.current) setWebBusy(false);
    }
  }

  // Gli articoli si aprono nel viewer remoto (stessa scheda); la ✕ del viewer riporta qui,
  // con l'anteprima e questo pannello riaperti. Senza viewer: il sito in una nuova scheda.
  const openProps = (url: string) => {
    if (!viewerAvailable || !/^https?:\/\//i.test(url)) return { href: url, target: '_blank', rel: 'noopener noreferrer' };
    const back = viewerBack ?? (window.location.pathname + window.location.search);
    return {
      href: viewerUrlHref(url, back),
      onClick: () => {
        rememberViewerPreview(item, back);
        try { sessionStorage.setItem(RETURN_KEY, itemId); } catch { /* storage non disponibile */ }
      },
    };
  };

  return (
    <section className="procon" aria-label="Pro e contro">
      <div className="procon-head">
        <Scale size={14} aria-hidden="true" />
        <span className="flex-1">Pro e contro <span className="text-fg-faint">· DeepSeek</span></span>
        {data && (
          <button type="button" className="icon-btn icon-btn-sm" onClick={() => void load(true)} disabled={busy} aria-label="Rifai l'analisi" title="Rifai l'analisi">
            {busy ? <span className="spinner" style={{ width: 12, height: 12 }} aria-hidden="true" /> : <RefreshCw size={13} aria-hidden="true" />}
          </button>
        )}
        <button type="button" className="icon-btn icon-btn-sm" onClick={onClose} aria-label="Chiudi pro e contro" title="Chiudi">
          <X size={13} aria-hidden="true" />
        </button>
      </div>
      {busy && !data && <p className="procon-status" role="status"><Loader2 size={12} className="animate-spin" aria-hidden="true" /> Leggo l’articolo e cerco gli argomenti a favore e contro…</p>}
      {error && <p className="procon-status" role="alert" style={{ color: 'var(--danger)' }}>{error}</p>}
      {data && (
        <>
          {data.thesis && <p className="procon-thesis"><strong>Tesi:</strong> {data.thesis}</p>}
          <div className="procon-cols">
            <div className="procon-col is-pro">
              <h4><ThumbsUp size={13} aria-hidden="true" /> A favore</h4>
              <ul>{data.pro.map((p, i) => <li key={i}>{p}</li>)}</ul>
            </div>
            <div className="procon-col is-contro">
              <h4><ThumbsDown size={13} aria-hidden="true" /> Contro</h4>
              <ul>{data.contro.map((p, i) => <li key={i}>{p}</li>)}</ul>
            </div>
          </div>
          {data.verify.length > 0 && (
            <div className="procon-col is-verify">
              <h4><TriangleAlert size={13} aria-hidden="true" /> Da verificare</h4>
              <ul>{data.verify.map((p, i) => <li key={i}>{p}</li>)}</ul>
            </div>
          )}

          <div className="procon-web">
            {!web && (
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => void findOpposing()} disabled={webBusy} title={data.counterQuery ? `Ricerca: ${data.counterQuery}` : undefined}>
                {webBusy ? <Loader2 size={13} className="animate-spin" aria-hidden="true" /> : <Globe size={13} aria-hidden="true" />} Cerca sul web chi la pensa diversamente
              </button>
            )}
            {webError && <p className="procon-status" role="alert" style={{ color: 'var(--danger)' }}>{webError}</p>}
            {web && (
              <>
                <h4><Globe size={13} aria-hidden="true" /> Sul web, l’altra posizione <span className="text-fg-faint">· “{web.query}”</span></h4>
                {web.data.length === 0 && <p className="procon-status">Nessun articolo con una posizione diversa.</p>}
                <ul className="web-similar-list">
                  {web.data.map((a) => (
                    <li key={a.url}>
                      <div className="web-similar-main">
                        <a {...openProps(a.url)} className="web-similar-title" title={a.titleIt ? a.title : undefined}>{a.titleIt ?? a.title}</a>
                        <span className="web-similar-meta">
                          {a.stance && <span className={`web-similar-rel is-${a.stance}`}>{a.stance === 'contro' ? 'contro' : 'critico'}</span>}
                          <span translate="no">{a.site}</span>
                          {a.publishedAt && <span>· {fmtShort.format(new Date(a.publishedAt))}</span>}
                        </span>
                      </div>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        </>
      )}
    </section>
  );
}
