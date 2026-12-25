'use client';

import { useEffect, useRef, useState } from 'react';
import { Check, Globe, Loader2, Plus, Rss, Sparkles } from 'lucide-react';
import { useUI } from '@/components/ui/UIProvider';
import { watchApi } from '@/lib/api';
import { useViewerAvailable, viewerUrlHref } from '@/lib/viewer';
import { rememberViewerPreview } from '@/lib/viewer-return';
import type { WatchItem } from '@/types/api';

type Sites = Awaited<ReturnType<typeof watchApi.webSites>>['data'];
type Articles = Awaited<ReturnType<typeof watchApi.webArticles>>['data'];
type Check = Awaited<ReturnType<typeof watchApi.webCheck>>;

const fmtShort = new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'short' });

// Risultati già chiesti in questa sessione: riaprire il pannello è immediato.
// Stanno anche in sessionStorage: aprendo un risultato nel viewer la pagina si ricarica al ritorno.
type Entry = { sites?: Sites; articles?: Articles };
const cache = new Map<string, Entry>();
const storeKey = (id: string) => `linko:web-similar:${id}`;
const SIMILAR_RETURN_KEY = 'linko:viewer-similar';

function cached(id: string): Entry | undefined {
  const hit = cache.get(id);
  if (hit) return hit;
  try {
    const raw = sessionStorage.getItem(storeKey(id));
    if (!raw) return undefined;
    const entry = JSON.parse(raw) as Entry;
    cache.set(id, entry);
    return entry;
  } catch {
    return undefined;
  }
}

function persist(id: string, entry: Entry): void {
  try { sessionStorage.setItem(storeKey(id), JSON.stringify(entry)); } catch { /* storage non disponibile */ }
}

/** Tornando dal viewer: vero (una volta sola) se si era partiti dai risultati web di questo articolo. */
export function takeWebSimilarReturn(itemId: string): boolean {
  try {
    if (sessionStorage.getItem(SIMILAR_RETURN_KEY) !== itemId) return false;
    sessionStorage.removeItem(SIMILAR_RETURN_KEY);
    return true;
  } catch {
    return false;
  }
}

/**
 * "Cerca anche sul web", nel pannello degli articoli simili:
 *  - Fonti da seguire: siti sullo stesso argomento suggeriti da DeepSeek, con il controllo del feed;
 *  - Sul web: articoli recenti sullo stesso fatto, trovati da SearXNG.
 * "Segui" salva il sito nei preferiti (cartella della categoria dell'articolo) e lo aggiunge alle fonti.
 */
export default function WebSimilar({ item, viewerBack }: { item: WatchItem; viewerBack?: string }) {
  const ui = useUI();
  const viewerAvailable = useViewerAvailable();
  const [open, setOpen] = useState(() => !!cached(item.id));
  const [sites, setSites] = useState<Sites | null>(() => cached(item.id)?.sites ?? null);
  const [articles, setArticles] = useState<Articles | null>(() => cached(item.id)?.articles ?? null);
  const [sitesError, setSitesError] = useState('');
  const [articlesError, setArticlesError] = useState('');
  const [checks, setChecks] = useState<Map<string, Check | 'busy'>>(new Map());
  const [following, setFollowing] = useState<Set<string>>(new Set());
  const [followed, setFollowed] = useState<Set<string>>(new Set());
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  function start() {
    setOpen(true);
    const entry = cached(item.id) ?? {};
    cache.set(item.id, entry);
    if (!entry.sites) {
      watchApi.webSites(item.id)
        .then((r) => { entry.sites = r.data; persist(item.id, entry); if (alive.current) setSites(r.data); })
        .catch((err: Error) => { if (alive.current) setSitesError(err.message || 'Suggerimenti non disponibili'); });
    }
    if (!entry.articles) {
      watchApi.webArticles(item.id)
        .then((r) => { entry.articles = r.data; persist(item.id, entry); if (alive.current) setArticles(r.data); })
        .catch((err: Error) => { if (alive.current) setArticlesError(err.message || 'Ricerca non disponibile'); });
    }
  }

  // Per ogni sito suggerito: risponde? ha un feed? (in parallelo, mentre si legge)
  useEffect(() => {
    if (!sites) return;
    for (const s of sites) {
      if (s.known === 'source' || checks.has(s.url)) continue;
      setChecks((prev) => new Map(prev).set(s.url, 'busy'));
      watchApi.webCheck(s.url)
        .then((c) => { if (alive.current) setChecks((prev) => new Map(prev).set(s.url, c)); })
        .catch(() => { if (alive.current) setChecks((prev) => new Map(prev).set(s.url, { ok: false, feedUrl: null, finalUrl: null, latest: [] })); });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sites]);

  async function follow(key: string, body: { url: string; name?: string; pageTitle?: string; feedUrl?: string }) {
    setFollowing((prev) => new Set(prev).add(key));
    try {
      const r = await watchApi.webFollow({ itemId: item.id, ...body });
      setFollowed((prev) => new Set(prev).add(key));
      ui.toast(r.created
        ? `Segui ${r.source.name}${r.folder ? ` · nei preferiti in “${r.folder}”` : ''}. Il primo controllo entro un minuto.`
        : `${r.source.name} era già tra le fonti: salvato nei preferiti`);
    } catch (err) {
      ui.toast((err as Error).message || 'Non riesco a seguirlo', { kind: 'error' });
    } finally {
      setFollowing((prev) => { const next = new Set(prev); next.delete(key); return next; });
    }
  }

  // I risultati si aprono nel viewer remoto (stessa scheda); la ✕ del viewer riporta qui,
  // con l'anteprima e questo pannello riaperti. Senza viewer: il sito in una nuova scheda.
  const openProps = (url: string) => {
    if (!viewerAvailable || !/^https?:\/\//i.test(url)) return { href: url, target: '_blank', rel: 'noopener noreferrer' };
    const back = viewerBack ?? (window.location.pathname + window.location.search);
    return {
      href: viewerUrlHref(url, back),
      onClick: () => {
        rememberViewerPreview(item, back);
        try { sessionStorage.setItem(SIMILAR_RETURN_KEY, item.id); } catch { /* storage non disponibile */ }
      },
    };
  };

  if (!open) {
    return (
      <button type="button" className="btn btn-secondary btn-sm web-similar-start" onClick={start} title="Siti da seguire (DeepSeek) e articoli recenti (motore di ricerca)">
        <Globe size={14} aria-hidden="true" /> Cerca anche sul web
      </button>
    );
  }

  const followBtn = (key: string, known: 'source' | 'bookmark' | null, onClick: () => void, label = 'Segui') => {
    if (known === 'source' || followed.has(key)) return <span className="web-similar-known"><Check size={12} aria-hidden="true" /> {followed.has(key) ? 'Seguito' : 'Già tra le fonti'}</span>;
    return (
      <button type="button" className="btn btn-secondary btn-sm" onClick={onClick} disabled={following.has(key)} title="Salva nei preferiti e aggiungi alle fonti degli aggiornamenti">
        {following.has(key) ? <Loader2 size={13} className="animate-spin" aria-hidden="true" /> : <Plus size={13} aria-hidden="true" />} {label}
      </button>
    );
  };

  return (
    <div className="web-similar">
      <div className="web-similar-head"><Sparkles size={13} aria-hidden="true" /> Fonti da seguire <span className="text-fg-faint">· suggerite da DeepSeek</span></div>
      {!sites && !sitesError && <p className="web-similar-status" role="status"><Loader2 size={12} className="animate-spin" aria-hidden="true" /> Cerco siti sullo stesso argomento…</p>}
      {sitesError && <p className="web-similar-status" role="alert" style={{ color: 'var(--danger)' }}>{sitesError}</p>}
      {sites && sites.length === 0 && <p className="web-similar-status">Nessun sito da suggerire.</p>}
      {sites && sites.length > 0 && (
        <ul className="web-similar-list">
          {sites.map((s) => {
            const c = checks.get(s.url);
            return (
              <li key={s.url}>
                <div className="web-similar-main">
                  <a {...openProps(s.url)} className="web-similar-title" translate="no">{s.name}</a>
                  <span className="web-similar-meta">
                    <span translate="no">{s.site}</span>
                    {c === 'busy' && <span className="text-fg-faint">· controllo…</span>}
                    {c && c !== 'busy' && c.feedUrl && <span className="web-similar-feed"><Rss size={11} aria-hidden="true" /> feed</span>}
                    {c && c !== 'busy' && !c.ok && <span className="text-fg-faint">· non risponde</span>}
                    {s.known === 'bookmark' && <span className="text-fg-faint">· già nei preferiti</span>}
                  </span>
                  {s.why && <span className="web-similar-why">{s.why}</span>}
                  {c && c !== 'busy' && c.latest.length > 0 && (
                    <ul className="web-similar-latest" aria-label={`Ultimi articoli di ${s.name}`}>
                      {c.latest.map((a) => (
                        <li key={a.url}>
                          <a {...openProps(a.url)} title={a.titleIt ? a.title : undefined}>{a.titleIt ?? a.title}</a>
                          {a.publishedAt && <span className="text-fg-faint"> · {fmtShort.format(new Date(a.publishedAt))}</span>}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                {followBtn(s.url, s.known, () => void follow(s.url, { url: s.url, name: s.name, ...(c && c !== 'busy' && c.feedUrl ? { feedUrl: c.feedUrl } : {}) }))}
              </li>
            );
          })}
        </ul>
      )}

      <div className="web-similar-head"><Globe size={13} aria-hidden="true" /> Sul web <span className="text-fg-faint">· articoli dell’ultimo mese, filtrati da DeepSeek</span></div>
      {!articles && !articlesError && <p className="web-similar-status" role="status"><Loader2 size={12} className="animate-spin" aria-hidden="true" /> Cerco articoli sullo stesso fatto…</p>}
      {articlesError && <p className="web-similar-status" role="alert" style={{ color: 'var(--danger)' }}>{articlesError}</p>}
      {articles && articles.length === 0 && <p className="web-similar-status">Nessun articolo trovato.</p>}
      {articles && articles.length > 0 && (
        <ul className="web-similar-list">
          {articles.map((a) => (
            <li key={a.url}>
              <div className="web-similar-main">
                <a {...openProps(a.url)} className="web-similar-title" title={a.titleIt ? a.title : undefined}>{a.titleIt ?? a.title}</a>
                <span className="web-similar-meta">
                  {a.relation && <span className={`web-similar-rel is-${a.relation}`}>{a.relation === 'fatto' ? 'stesso fatto' : 'stesso tema'}</span>}
                  <span translate="no">{a.site}</span>
                  {a.publishedAt && <span>· {fmtShort.format(new Date(a.publishedAt))}</span>}
                  {a.known === 'bookmark' && <span className="text-fg-faint">· sito nei preferiti</span>}
                </span>
              </div>
              {followBtn(a.url, a.known, () => void follow(a.url, { url: a.url, name: a.site, pageTitle: a.title }), 'Segui il sito')}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
