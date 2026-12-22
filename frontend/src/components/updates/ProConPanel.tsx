'use client';

import { useEffect, useRef, useState } from 'react';
import { Globe, Loader2, RefreshCw, Scale, ThumbsDown, ThumbsUp, TriangleAlert, X } from 'lucide-react';
import { watchApi } from '@/lib/api';
import type { ProCon } from '@/types/api';

type Opposing = Awaited<ReturnType<typeof watchApi.itemProConWeb>>;

// Già chiesti in questa sessione: riaprire il pannello è immediato
const results = new Map<string, ProCon>();
const opposing = new Map<string, Opposing>();

const fmtShort = new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'short' });

/**
 * Pro e contro dell'articolo (DeepSeek): la tesi, gli argomenti a favore, le obiezioni e cosa
 * resta da verificare. Sotto, su richiesta, articoli veri dal web con la posizione opposta.
 */
export default function ProConPanel({ itemId, html, onClose }: { itemId: string; html: string | undefined; onClose: () => void }) {
  const [data, setData] = useState<ProCon | null>(results.get(itemId) ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [web, setWeb] = useState<Opposing | null>(opposing.get(itemId) ?? null);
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
      if (alive.current) setWeb(res);
    } catch (err) {
      if (alive.current) setWebError((err as Error).message || 'Ricerca non riuscita');
    } finally {
      if (alive.current) setWebBusy(false);
    }
  }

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
                        <a href={a.url} target="_blank" rel="noopener noreferrer" className="web-similar-title" title={a.titleIt ? a.title : undefined}>{a.titleIt ?? a.title}</a>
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
