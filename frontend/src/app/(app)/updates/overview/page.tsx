'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { ArrowUpDown, ExternalLink, LayoutList, Newspaper, RefreshCw } from 'lucide-react';
import { watchApi } from '@/lib/api';
import CategoryOrderModal from '@/components/updates/CategoryOrderModal';
import type { MagazineResponse, WatchItem, WatchSource } from '@/types/api';

const NEW_SOURCE_MS = 10 * 24 * 3600 * 1000; // una fonte è "nuova" per 10 giorni
const isNew = (createdAt?: string) => { const t = createdAt ? new Date(createdAt).getTime() : NaN; return Number.isFinite(t) && Date.now() - t < NEW_SOURCE_MS; };
const NO_CAT = '-'; // stesso sentinel della Rivista (keyOf(null))
const label = (c: string) => (c === NO_CAT ? 'Senza categoria' : c);
const fmtWhen = new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'long' });
const fmtAgo = (iso?: string) => {
  if (!iso) return '';
  const m = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (m < 60) return `${m} min fa`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h fa`;
  return `${Math.round(h / 24)} g fa`;
};
// Colore stabile della fonte dal nome (solo decorativo)
const hue = (s: string) => { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 360; return h; };

interface Cat { key: string; today: number; avg: number; peak: boolean }

export default function OverviewPage() {
  const [today, setToday] = useState<MagazineResponse | null>(null);
  const [week, setWeek] = useState<MagazineResponse | null>(null);
  const [sources, setSources] = useState<WatchSource[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  // Finestra "Ordina gli argomenti": l'ordine è sul server, lo stesso della Rivista e della Lista
  const [reorder, setReorder] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    setError('');
    Promise.all([
      watchApi.magazine({ days: 1, limit: 60, perSource: 1 }),
      watchApi.magazine({ days: 7, limit: 1, perSource: 1 }),
      watchApi.sources(),
    ])
      .then(([t, w, s]) => { setToday(t); setWeek(w); setSources(s); })
      .catch((e: Error) => setError(e.message || 'Panoramica non disponibile'))
      .finally(() => setLoading(false));
  }, []);
  useEffect(load, [load]);

  const cats = useMemo<Cat[]>(() => {
    if (!today || !week) return [];
    const todayMap = new Map(today.topics.map((t) => [t.category ?? NO_CAT, t.total]));
    const base = week.topics
      .filter((t) => t.total > 0)
      .map((t) => {
        const key = t.category ?? NO_CAT;
        const td = todayMap.get(key) ?? 0;
        const avg = t.total / 7;
        return { key, today: td, avg, peak: td > 0 && td >= Math.max(3, avg * 1.4) };
      });
    // Nell'ordine scelto dall'utente (quello dei topics del server)
    return base;
  }, [today, week]);

  const maxToday = useMemo(() => Math.max(1, ...cats.map((c) => c.today)), [cats]);

  const tiles = useMemo(() => {
    const nuovi = (today?.topics ?? []).reduce((n, t) => n + t.total, 0);
    const settimana = (week?.topics ?? []).reduce((n, t) => n + t.total, 0);
    const attive = sources.filter((s) => s.unreadCount > 0).length;
    const nuove = sources.filter((s) => isNew(s.createdAt)).length;
    const caldi = cats.filter((c) => c.peak).length;
    return { nuovi, settimana, attive, nuove, seguite: sources.length, caldi };
  }, [today, week, sources, cats]);

  // In evidenza: poche novità notevoli di oggi (recenza + fonte nuova/poco frequente), fonti distinte
  const evidenza = useMemo(() => {
    const items = (today?.sections ?? []).flatMap((s) => s.items).filter((i) => !i.paper);
    const score = (i: typeof items[number]) => {
      const ageH = (Date.now() - new Date(i.listedAt).getTime()) / 3.6e6;
      return -ageH + (i.weekVolume <= 3 ? 24 : 0);
    };
    const sorted = [...items].sort((a, b) => score(b) - score(a));
    const out: WatchItem[] = [];
    const seen = new Set<string>();
    for (const i of sorted) { if (seen.has(i.sourceId)) continue; seen.add(i.sourceId); out.push(i); if (out.length >= 3) break; }
    return out;
  }, [today]);

  const newRare = useMemo(() => {
    const byId = new Map(sources.map((s) => [s.id, s]));
    const chips: { id: string; name: string; note: string }[] = [];
    for (const s of sources.filter((s) => isNew(s.createdAt)).slice(0, 4)) chips.push({ id: s.id, name: s.name, note: 'nuova' });
    const items = (today?.sections ?? []).flatMap((s) => s.items);
    const rareSeen = new Set(chips.map((c) => c.id));
    for (const i of items) {
      if (rareSeen.has(i.sourceId) || i.weekVolume > 3) continue;
      rareSeen.add(i.sourceId);
      chips.push({ id: i.sourceId, name: byId.get(i.sourceId)?.name ?? i.source.name, note: 'poco frequente' });
      if (chips.length >= 6) break;
    }
    return chips;
  }, [sources, today]);

  return (
    <main className="ov">
      <div className="ov-head">
        <h1>Panoramica</h1>
        <span className="ov-when">{fmtWhen.format(new Date())}</span>
        <span className="ov-sp" />
        <button type="button" className="icon-btn" onClick={() => setReorder(true)} aria-label="Configura gli argomenti" title="Argomenti: ordine, presenza in «Tutti», schede">
          <ArrowUpDown size={18} aria-hidden="true" />
        </button>
        <button type="button" className="icon-btn" onClick={load} disabled={loading} aria-label="Aggiorna" title="Aggiorna"><RefreshCw size={18} aria-hidden="true" /></button>
        <Link href="/updates/magazine" className="btn btn-secondary btn-sm"><Newspaper size={14} aria-hidden="true" /> Rivista</Link>
        <Link href="/updates" className="btn btn-secondary btn-sm" aria-label="Lista"><LayoutList size={14} aria-hidden="true" /></Link>
      </div>

      {loading && <div className="ov-center" aria-busy="true"><div className="spinner" aria-label="Caricamento…" /></div>}
      {error && !loading && (
        <div className="ov-empty" role="alert"><p>{error}</p><button type="button" className="btn btn-secondary btn-sm" onClick={load}>Riprova</button></div>
      )}

      {!loading && !error && today && week && (
        <>
          <p className="ov-lede">
            Oggi <b>{tiles.nuovi}</b> {tiles.nuovi === 1 ? 'nuovo aggiornamento' : 'nuovi aggiornamenti'} da <b>{tiles.attive}</b> {tiles.attive === 1 ? 'fonte' : 'fonti'} in <b>{cats.filter((c) => c.today > 0).length}</b> argomenti.
            {tiles.caldi > 0 && <> <b>{tiles.caldi}</b> {tiles.caldi === 1 ? 'argomento' : 'argomenti'} sopra la media.</>}
          </p>

          <div className="ov-tiles">
            <div className="ov-tile"><div className="k">Nuovi oggi</div><div className="v">{tiles.nuovi}</div><div className="d">in {cats.filter((c) => c.today > 0).length} argomenti</div></div>
            <div className="ov-tile"><div className="k">Non letti · 7g</div><div className="v">{tiles.settimana}</div><div className="d">{tiles.caldi} argomenti caldi</div></div>
            <div className="ov-tile"><div className="k">Fonti attive</div><div className="v">{tiles.attive}<small> / {tiles.seguite}</small></div><div className="d">{tiles.nuove > 0 ? `${tiles.nuove} nuove` : 'nessuna nuova'}</div></div>
            <div className="ov-tile"><div className="k">Argomenti</div><div className="v">{cats.length}</div><div className="d">con novità in 7g</div></div>
          </div>

          {evidenza.length > 0 && (
            <section className="ov-block">
              <div className="ov-block-h"><h2>In evidenza</h2><span className="ov-hint">novità più notevoli di oggi</span></div>
              <div className="ov-now">
                {evidenza.map((i) => (
                  <a key={i.id} href={i.url} target="_blank" rel="noopener noreferrer" className="ov-story">
                    <span className="ov-thumb" style={{ background: `linear-gradient(135deg, hsl(${hue(i.source.name)} 45% 42%), hsl(${(hue(i.source.name) + 40) % 360} 45% 30%))` }} />
                    <span className="ov-bd">
                      <span className="ov-src"><span className="ov-dot" style={{ background: `hsl(${hue(i.source.name)} 55% 55%)` }} />{i.source.name} · {fmtAgo(i.listedAt)}</span>
                      <span className="ov-title">{i.titleIt || i.title}</span>
                    </span>
                    <ExternalLink size={14} aria-hidden="true" className="ov-ext" />
                  </a>
                ))}
              </div>
            </section>
          )}

          <section className="ov-block">
            <div className="ov-block-h">
              <h2>Attività per argomento</h2>
              <span className="ov-hint">aggiornamenti oggi · ┆ media 7g</span>
            </div>
            <div className="ov-chart">
              {cats.map((c) => (
                <div className="ov-bar-row" key={c.key}>
                  <Link href={`/updates/magazine?cat=${encodeURIComponent(c.key)}`} className="ov-lab ov-lab-link">{label(c.key)}</Link>
                  <div className="ov-track" title={`${c.today} oggi · media 7g ${c.avg.toFixed(1)}`}>
                    <div className="ov-fill" style={{ width: `${Math.max(4, (c.today / maxToday) * 100)}%` }} />
                    <span className="ov-avg" style={{ left: `${Math.min(100, (c.avg / maxToday) * 100)}%` }} aria-hidden="true" />
                  </div>
                  <span className="ov-val"><b>{c.today}</b>{c.peak && <span className="ov-peak">▲ picco</span>}</span>
                </div>
              ))}
              {cats.length === 0 && <p className="ov-muted">Nessuna attività nel periodo.</p>}
            </div>
          </section>

          {newRare.length > 0 && (
            <section className="ov-block">
              <div className="ov-block-h"><h2>Fonti nuove o rare</h2><span className="ov-hint">tornate a pubblicare</span></div>
              <div className="ov-srcs">
                {newRare.map((s) => (
                  <Link key={s.id} href={`/updates?source=${encodeURIComponent(s.id)}`} className="ov-srcchip">
                    <span className="ov-fav" style={{ background: `hsl(${hue(s.name)} 50% 50%)` }} />
                    <span className="ov-srcname">{s.name}</span>
                    <span className={`ov-tag ${s.note === 'nuova' ? 'is-new' : ''}`}>{s.note}</span>
                  </Link>
                ))}
              </div>
            </section>
          )}
        </>
      )}
      {reorder && week && (
        <CategoryOrderModal topics={week.topics} onClose={() => setReorder(false)} onSaved={load} />
      )}
    </main>
  );
}
