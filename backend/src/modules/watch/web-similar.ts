import { createHash } from 'crypto';
import { isIP } from 'net';
import { config } from '../../config';
import { redis } from '../../lib/redis';
import { serpSearch } from './web-serp';

/**
 * "Cerca simili sul web", a partire da un articolo:
 *  - siti da seguire sullo stesso argomento, suggeriti da DeepSeek (veloce, dalla sua conoscenza:
 *    niente articoli, che non conosce, solo testate e blog stabili);
 *  - articoli recenti trovati da SearXNG (~/searxng, sulla rete docker searxng_searxng);
 *  - feed del sito, cercato nella home per sapere se si può seguire con un clic.
 */

export interface SiteSuggestion { name: string; url: string; why: string }
export interface WebResult { url: string; title: string; snippet: string; site: string; publishedAt: string | null; image: string | null }
export interface WebImage { src: string; title: string; url: string }

const SITES_TIMEOUT_MS = 20_000;
const SITES_TTL_S = 14 * 24 * 3600;
const WEB_TTL_S = 3 * 3600;
const MAX_SITES = 8;
// Social e piattaforme video: post e clip, non fonti da leggere o seguire
const SOCIAL = /(^|\.)(facebook|instagram|youtube|youtu|tiktok|twitter|x|threads|dailymotion|pinterest|linkedin|vk|ok)\.(com|be|net|ru)$/i;

const SITES_PROMPT = [
  'Ricevi un articolo: titolo, eventuale traduzione, un breve testo e la categoria in cui l\'utente lo tiene.',
  'Suggerisci fino a 8 siti che pubblicano regolarmente sullo stesso argomento specifico, da seguire con un feed: testate specializzate, blog di esperti, centri studi, siti ufficiali, riviste di settore.',
  'Solo siti reali e attivi che conosci con certezza: se non sei sicuro di un indirizzo, non metterlo.',
  'Niente aggregatori (Google News, Yahoo, MSN), niente social (Reddit, X, YouTube, Facebook), niente siti di sole notizie generali a meno che abbiano una sezione dedicata: in quel caso dai l\'indirizzo della sezione.',
  'Mescola fonti in inglese e, se esistono, in italiano.',
  'Per ognuno: name (nome del sito), url (https, home o pagina della sezione), why (perché seguirlo, al massimo 12 parole in italiano).',
  'Rispondi solo con JSON: {"sites":[{"name":"","url":"","why":""}]}.',
].join(' ');

/** Indirizzo http(s) verso un host pubblico: niente IP privati, localhost o nomi interni di docker. */
export function publicUrl(raw: string): URL | null {
  let u: URL;
  try { u = new URL(raw.trim()); } catch { return null; }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password) return null;
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host.includes('.') || host.endsWith('.local') || host.endsWith('.internal') || host === 'localhost') return null;
  if (isIP(host)) {
    if (isIP(host) === 6) return null;
    const [a, b] = host.split('.').map(Number);
    if (a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127)) return null;
  }
  return u;
}

export function siteOf(url: string): string {
  try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ''); } catch { return ''; }
}

/** Siti dalla risposta del modello; scarta quelli senza indirizzo valido e i doppioni. */
export function parseSites(answer: string): SiteSuggestion[] {
  let data: unknown;
  try { data = JSON.parse(answer.replace(/^\s*```(?:json)?|```\s*$/g, '')); } catch { return []; }
  const raw = (data as { sites?: unknown } | null)?.sites;
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: SiteSuggestion[] = [];
  for (const r of raw as Record<string, unknown>[]) {
    if (!r || typeof r !== 'object') continue;
    const url = typeof r.url === 'string' ? publicUrl(r.url.startsWith('http') ? r.url : `https://${r.url}`) : null;
    const name = typeof r.name === 'string' ? r.name.trim().slice(0, 80) : '';
    if (!url || !name) continue;
    const site = siteOf(url.href);
    if (seen.has(site)) continue;
    seen.add(site);
    out.push({ name, url: url.href, why: typeof r.why === 'string' ? r.why.trim().slice(0, 140) : '' });
    if (out.length >= MAX_SITES) break;
  }
  return out;
}

/** Siti da seguire sull'argomento dell'articolo (DeepSeek). Vuoto se il modello non risponde. */
export async function suggestSites(input: { title: string; titleIt?: string | null; text?: string | null; category?: string | null }): Promise<SiteSuggestion[]> {
  if (!config.DEEPSEEK_API_KEY) return [];
  const prompt = [
    `Titolo: ${input.title}`,
    input.titleIt && input.titleIt !== input.title ? `Traduzione: ${input.titleIt}` : '',
    input.text ? `Testo: ${input.text.replace(/\s+/g, ' ').slice(0, 900)}` : '',
    input.category ? `Categoria dell'utente: ${input.category}` : '',
  ].filter(Boolean).join('\n');
  const key = `watch:web-sites:v1:${createHash('sha256').update(prompt).digest('hex')}`;
  const cached = await redis.get(key).catch(() => null);
  if (cached) return JSON.parse(cached) as SiteSuggestion[];
  const res = await fetch(`${config.DEEPSEEK_BASE_URL}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.DEEPSEEK_API_KEY}` },
    body: JSON.stringify({
      model: config.DEEPSEEK_MODEL,
      temperature: 0.2,
      max_tokens: 900,
      response_format: { type: 'json_object' },
      messages: [{ role: 'system', content: SITES_PROMPT }, { role: 'user', content: prompt }],
    }),
    signal: AbortSignal.timeout(SITES_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`DeepSeek ${res.status}`);
  const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
  const sites = parseSites(data.choices?.[0]?.message?.content ?? '');
  if (sites.length > 0) await redis.set(key, JSON.stringify(sites), 'EX', SITES_TTL_S).catch(() => undefined);
  return sites;
}

interface SearxResult { url?: string; title?: string; content?: string; publishedDate?: string | null; img_src?: string; thumbnail_src?: string; thumbnail?: string; length?: string | number | null; author?: string | null; engine?: string }

/** Immagine di un risultato SearXNG, solo se è un indirizzo pubblico mostrabile dal browser. */
function resultImage(r: SearxResult): string | null {
  for (const cand of [r.img_src, r.thumbnail_src, r.thumbnail]) {
    if (cand && /^https?:\/\//i.test(cand) && publicUrl(cand)) return cand;
  }
  return null;
}

/** Una pagina di risultati SearXNG per categoria (news/general/images); array vuoto o eccezione in caso d'errore. */
async function askSearx(q: string, categories: string, opts: { timeRange?: 'month' | null; pageno?: number; engines?: string } = {}): Promise<SearxResult[]> {
  const params = new URLSearchParams({ q, format: 'json', categories, safesearch: '0' });
  if (opts.engines) { params.delete('categories'); params.set('engines', opts.engines); }
  if (opts.timeRange) params.set('time_range', opts.timeRange);
  if (opts.pageno && opts.pageno > 1) params.set('pageno', String(opts.pageno));
  const res = await fetch(`${config.SEARXNG_URL}/search?${params}`, { signal: AbortSignal.timeout(12_000) });
  if (!res.ok) throw new Error(`SearXNG ${res.status}`);
  const body = (await res.json()) as { results?: SearxResult[] };
  return body.results ?? [];
}

/**
 * Risultati dal web (SearXNG), senza doppioni, con eventuale immagine.
 * deep=false (default, per "Cerca simili"): notizie e risultati generali dell'ultimo mese.
 * deep=true (per la Cerca e l'analisi): notizie recenti + risultati generali senza limite di
 * tempo su più pagine, fino a `max` risultati, per una ricerca più approfondita.
 */
export async function searchWeb(query: string, opts: { deep?: boolean; max?: number } = {}): Promise<WebResult[]> {
  const q = query.replace(/\s+/g, ' ').trim().slice(0, 200);
  if (!q) return [];
  const deep = opts.deep ?? false;
  const max = opts.max ?? (deep ? 60 : 30);
  const key = `watch:web-search:v2:${deep ? 'd' : 's'}:${max}:${createHash('sha256').update(q).digest('hex')}`;
  const cached = await redis.get(key).catch(() => null);
  if (cached) return JSON.parse(cached) as WebResult[];
  // Notizie sempre recenti; i risultati generali: un mese (normale) o senza limite su più pagine (approfondito)
  const jobs = deep
    ? [askSearx(q, 'news', { timeRange: 'month' }), askSearx(q, 'general'), askSearx(q, 'general', { pageno: 2 }), askSearx(q, 'general', { pageno: 3 })]
    : [askSearx(q, 'news', { timeRange: 'month' }), askSearx(q, 'general', { timeRange: 'month' })];
  const settled = await Promise.allSettled(jobs);
  if (settled.every((s) => s.status === 'rejected')) throw new Error('Ricerca sul web non disponibile');
  const seen = new Set<string>();
  const out: WebResult[] = [];
  for (const s of settled) {
    if (s.status !== 'fulfilled') continue;
    for (const r of s.value) {
      const u = r.url ? publicUrl(r.url) : null;
      if (!u || !r.title) continue;
      if (SOCIAL.test(u.hostname)) continue;
      const k = u.href.replace(/[?#].*$/, '').replace(/\/$/, '');
      if (seen.has(k)) continue;
      seen.add(k);
      const date = r.publishedDate ? new Date(r.publishedDate) : null;
      out.push({
        url: u.href,
        title: r.title.trim().slice(0, 300),
        snippet: (r.content ?? '').replace(/\s+/g, ' ').trim().slice(0, 280),
        site: siteOf(u.href),
        publishedAt: date && !Number.isNaN(date.getTime()) ? date.toISOString() : null,
        image: resultImage(r),
      });
      if (out.length >= max) break;
    }
    if (out.length >= max) break;
  }
  await redis.set(key, JSON.stringify(out), 'EX', WEB_TTL_S).catch(() => undefined);
  return out;
}

/** Immagini sul tema (categoria images di SearXNG), senza doppioni e solo da indirizzi pubblici. */
export async function searchImages(query: string, max = 12): Promise<WebImage[]> {
  const q = query.replace(/\s+/g, ' ').trim().slice(0, 200);
  if (!q) return [];
  const key = `watch:web-images:v1:${max}:${createHash('sha256').update(q).digest('hex')}`;
  const cached = await redis.get(key).catch(() => null);
  if (cached) return JSON.parse(cached) as WebImage[];
  let results: SearxResult[] = [];
  try {
    results = await askSearx(q, 'images');
  } catch (err) {
    console.error(`[search] immagini non disponibili: ${(err as Error).message}`);
    return [];
  }
  const seen = new Set<string>();
  const out: WebImage[] = [];
  for (const r of results) {
    const src = resultImage(r);
    const u = r.url ? publicUrl(r.url) : null;
    if (!src || !u) continue;
    if (SOCIAL.test(u.hostname)) continue;
    if (seen.has(src)) continue;
    seen.add(src);
    out.push({ src, title: (r.title ?? '').trim().slice(0, 200), url: u.href });
    if (out.length >= max) break;
  }
  await redis.set(key, JSON.stringify(out), 'EX', WEB_TTL_S).catch(() => undefined);
  return out;
}

/** È l'indirizzo di un PDF? (estensione .pdf, ignorando query string e frammento) */
function isPdfUrl(url: string): boolean {
  try { return /\.pdf$/i.test(new URL(url).pathname); } catch { return false; }
}

/** Documenti PDF sul tema (SearXNG, query con filetype:pdf); tiene solo i risultati che puntano a un .pdf. */
export async function searchPdf(query: string, max = 30): Promise<WebResult[]> {
  const q = query.replace(/\s+/g, ' ').trim().slice(0, 180);
  if (!q) return [];
  const key = `watch:web-pdf:v1:${max}:${createHash('sha256').update(q).digest('hex')}`;
  const cached = await redis.get(key).catch(() => null);
  if (cached) return JSON.parse(cached) as WebResult[];
  let results: SearxResult[] = [];
  try {
    results = await askSearx(`${q} filetype:pdf`, 'general');
  } catch (err) {
    console.error(`[search] ricerca PDF non disponibile: ${(err as Error).message}`);
    throw new Error('Ricerca PDF non disponibile');
  }
  const seen = new Set<string>();
  const out: WebResult[] = [];
  for (const r of results) {
    const u = r.url ? publicUrl(r.url) : null;
    if (!u || !r.title || !isPdfUrl(u.href)) continue;
    if (SOCIAL.test(u.hostname)) continue;
    const k = u.href.replace(/[?#].*$/, '');
    if (seen.has(k)) continue;
    seen.add(k);
    const date = r.publishedDate ? new Date(r.publishedDate) : null;
    out.push({
      url: u.href,
      title: r.title.trim().slice(0, 300),
      snippet: (r.content ?? '').replace(/\s+/g, ' ').trim().slice(0, 280),
      site: siteOf(u.href),
      publishedAt: date && !Number.isNaN(date.getTime()) ? date.toISOString() : null,
      image: resultImage(r),
    });
    if (out.length >= max) break;
  }
  await redis.set(key, JSON.stringify(out), 'EX', WEB_TTL_S).catch(() => undefined);
  return out;
}

/** Feed dichiarato nella pagina (<link rel="alternate" type="application/rss+xml|atom+xml">). */
export function feedLinks(html: string, base: string): string[] {
  const out: string[] = [];
  for (const m of html.matchAll(/<link\b[^>]*>/gi)) {
    const tag = m[0];
    if (!/rel\s*=\s*["']?alternate/i.test(tag) || !/type\s*=\s*["']?application\/(rss|atom)\+xml/i.test(tag)) continue;
    const href = tag.match(/href\s*=\s*["']([^"']+)["']/i)?.[1];
    if (!href) continue;
    try { out.push(new URL(href.replace(/&amp;/g, '&'), base).href); } catch { /* indirizzo non valido */ }
  }
  return [...new Set(out)];
}

/** Il sito risponde? Ha un feed? Solo la home, 8 secondi al massimo. */
export interface SiteCheck { ok: boolean; feedUrl: string | null; finalUrl: string | null; latest: { title: string; url: string; publishedAt: string | null }[] }

/** Ultimi articoli di un feed RSS/Atom (titolo, link, data), senza librerie. */
export function feedEntries(xml: string, base: string, max = 3): { title: string; url: string; publishedAt: string | null }[] {
  const decode = (t: string) => t.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ').trim();
  const out: { title: string; url: string; publishedAt: string | null }[] = [];
  for (const m of xml.matchAll(/<(item|entry)\b[\s\S]*?<\/\1>/gi)) {
    const block = m[0];
    const title = decode(block.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '');
    const href = block.match(/<link\b[^>]*href=["']([^"']+)["'][^>]*>/i)?.[1] ?? decode(block.match(/<link\b[^>]*>([\s\S]*?)<\/link>/i)?.[1] ?? '');
    const date = decode(block.match(/<(pubDate|published|updated|dc:date)\b[^>]*>([\s\S]*?)<\/\1>/i)?.[2] ?? '');
    let url: string | null = null;
    try { url = href ? new URL(href, base).href : null; } catch { url = null; }
    if (!title || !url || !publicUrl(url)) continue;
    const d = date ? new Date(date) : null;
    out.push({ title: title.slice(0, 300), url, publishedAt: d && !Number.isNaN(d.getTime()) ? d.toISOString() : null });
    if (out.length >= max) break;
  }
  return out;
}

export async function checkSite(raw: string): Promise<SiteCheck> {
  const u = publicUrl(raw);
  if (!u) return { ok: false, feedUrl: null, finalUrl: null, latest: [] };
  const key = `watch:web-check:v2:${createHash('sha256').update(u.href).digest('hex')}`;
  const cached = await redis.get(key).catch(() => null);
  if (cached) return JSON.parse(cached) as SiteCheck;
  let result: SiteCheck;
  try {
    const res = await fetch(u.href, {
      redirect: 'follow',
      headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36', Accept: 'text/html,application/xhtml+xml' },
      signal: AbortSignal.timeout(8_000),
    });
    const finalUrl = publicUrl(res.url) ? res.url : null;
    const html = res.ok ? (await res.text()).slice(0, 400_000) : '';
    const feed = feedLinks(html, res.url).find((f) => !/comments/i.test(f)) ?? null;
    // Anche un 403 dice che il sito esiste (protezione anti-bot): lo seguirà il worker
    const feedUrl = feed && publicUrl(feed) ? feed : null;
    // Gli ultimi articoli del sito, per capire cosa pubblica prima di seguirlo
    let latest: SiteCheck['latest'] = [];
    if (feedUrl) {
      try {
        const fr = await fetch(feedUrl, { headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36' }, signal: AbortSignal.timeout(6_000) });
        if (fr.ok) latest = feedEntries((await fr.text()).slice(0, 600_000), fr.url, 3);
      } catch { /* niente anteprima: si segue lo stesso */ }
    }
    result = { ok: res.ok || res.status === 403 || res.status === 429, feedUrl, finalUrl, latest };
  } catch {
    result = { ok: false, feedUrl: null, finalUrl: null, latest: [] };
  }
  await redis.set(key, JSON.stringify(result), 'EX', 24 * 3600).catch(() => undefined);
  return result;
}

// ── Pertinenza dei simili (DeepSeek) e traduzione dei titoli (dal server) ──────

export type Relation = 'fatto' | 'tema';

const JUDGE_TIMEOUT_MS = 15_000;
const JUDGE_TTL_S = 7 * 24 * 3600;

const JUDGE_PROMPT = [
  'Ricevi un articolo e un elenco numerato di titoli di altri articoli, in varie lingue.',
  'Per ogni titolo decidi: "fatto" se racconta lo stesso fatto o evento specifico dell\'articolo (anche con parole o lingua diverse);',
  '"tema" se parla dello stesso argomento specifico con gli stessi soggetti principali, ma di un fatto diverso;',
  'altrimenti è da scartare.',
  'Sii severo: avere in comune un paese, un\'azienda, una parola o un argomento generico (Cina, AI, sicurezza, guerra) non basta.',
  'Rispondi solo con JSON: {"items":[{"i":numero,"rel":"fatto"}]}, includendo solo i titoli da tenere, nell\'ordine dell\'elenco.',
].join(' ');

/** Titoli da tenere, con la relazione; null se il modello non è disponibile (si tiene tutto). */
export function parseJudgement(answer: string, count: number): Map<number, Relation> | null {
  let data: unknown;
  try { data = JSON.parse(answer.replace(/^\s*```(?:json)?|```\s*$/g, '')); } catch { return null; }
  const raw = (data as { items?: unknown } | null)?.items;
  if (!Array.isArray(raw)) return null;
  const out = new Map<number, Relation>();
  for (const r of raw as Record<string, unknown>[]) {
    const i = Number(r?.i);
    if (!Number.isInteger(i) || i < 0 || i >= count) continue;
    if (r.rel === 'fatto' || r.rel === 'tema') out.set(i, r.rel);
  }
  return out;
}

/** Quali titoli parlano davvero dello stesso fatto o tema dell'articolo (DeepSeek, in memoria 7 giorni). */
export async function judgeSimilar(article: { title: string; titleIt?: string | null; text?: string | null }, titles: string[]): Promise<Map<number, Relation> | null> {
  if (!config.DEEPSEEK_API_KEY || titles.length === 0) return null;
  const prompt = [
    `ARTICOLO: ${article.title}`,
    article.titleIt && article.titleIt !== article.title ? `(in italiano: ${article.titleIt})` : '',
    article.text ? `Testo: ${article.text.replace(/\s+/g, ' ').slice(0, 600)}` : '',
    '',
    'TITOLI:',
    ...titles.map((t, i) => `${i}. ${t.replace(/\s+/g, ' ').slice(0, 220)}`),
  ].join('\n');
  const key = `watch:similar-judge:v1:${createHash('sha256').update(prompt).digest('hex')}`;
  const cached = await redis.get(key).catch(() => null);
  if (cached) return new Map(JSON.parse(cached) as [number, Relation][]);
  try {
    const res = await fetch(`${config.DEEPSEEK_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.DEEPSEEK_API_KEY}` },
      body: JSON.stringify({
        model: config.DEEPSEEK_MODEL,
        temperature: 0,
        max_tokens: 800,
        response_format: { type: 'json_object' },
        messages: [{ role: 'system', content: JUDGE_PROMPT }, { role: 'user', content: prompt }],
      }),
      signal: AbortSignal.timeout(JUDGE_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`DeepSeek ${res.status}`);
    const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    const judged = parseJudgement(data.choices?.[0]?.message?.content ?? '', titles.length);
    if (judged) await redis.set(key, JSON.stringify([...judged]), 'EX', JUDGE_TTL_S).catch(() => undefined);
    return judged;
  } catch (err) {
    console.error(`[similar] controllo di pertinenza non disponibile: ${(err as Error).message}`);
    return null;
  }
}

/**
 * Titoli in italiano, dal server (stesso servizio pubblico di Google Traduttore del browser):
 * nel browser la stessa chiamata viene fatta per centinaia di titoli e a volte viene rifiutata.
 * null = già in italiano o traduzione non disponibile. In memoria 30 giorni.
 */
export async function translateTitles(titles: string[]): Promise<(string | null)[]> {
  const keys = titles.map((t) => `watch:title-it:v1:${createHash('sha256').update(t).digest('hex')}`);
  const cached = keys.length ? await redis.mget(...keys).catch(() => keys.map(() => null)) : [];
  const out: (string | null)[] = cached.map((c) => (c === null ? null : c === '' ? null : c));
  const missing = titles.map((t, i) => ({ t, i })).filter(({ i }) => cached[i] === null);
  if (missing.length === 0) return out;
  try {
    const body = new URLSearchParams();
    for (const { t } of missing) body.append('q', t);
    const res = await fetch('https://translate.googleapis.com/translate_a/t?client=gtx&sl=auto&tl=it', { method: 'POST', body, signal: AbortSignal.timeout(8_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data: unknown = await res.json();
    const rows = Array.isArray(data) && data.length === missing.length ? data : [data];
    rows.forEach((r, k) => {
      const m = missing[k];
      if (!m) return;
      const text = typeof r === 'string' ? r : Array.isArray(r) && typeof r[0] === 'string' ? r[0] : null;
      const lang = Array.isArray(r) && typeof r[1] === 'string' ? r[1] : null;
      const it = text && !lang?.startsWith('it') && text.trim().toLowerCase() !== m.t.trim().toLowerCase() ? text.trim() : null;
      out[m.i] = it;
      void redis.set(keys[m.i], it ?? '', 'EX', 30 * 24 * 3600).catch(() => undefined);
    });
  } catch (err) {
    console.error(`[web-similar] traduzione non disponibile: ${(err as Error).message}`);
  }
  return out;
}

const OPPOSING_PROMPT = [
  'Ricevi un articolo (con la sua tesi) e un elenco numerato di risultati di ricerca, in varie lingue.',
  'Tieni solo quelli che trattano lo stesso argomento specifico con una posizione critica, contraria o diversa dalla tesi:',
  '"contro" se la contestano apertamente, "critica" se ne mettono in luce limiti, rischi o dubbi.',
  'Scarta quelli che la ripetono o la sostengono, quelli fuori tema e le pagine che non sono articoli (negozi, profili, elenchi).',
  'Rispondi solo con JSON: {"items":[{"i":numero,"rel":"contro"}]}, nell\'ordine dell\'elenco.',
].join(' ');

export type Opposition = 'contro' | 'critica';

/** Quali risultati sostengono la posizione opposta (DeepSeek, in memoria 7 giorni); null se non risponde. */
export async function judgeOpposing(article: { title: string; thesis: string }, titles: string[]): Promise<Map<number, Opposition> | null> {
  if (!config.DEEPSEEK_API_KEY || titles.length === 0) return null;
  const prompt = [`ARTICOLO: ${article.title}`, `TESI: ${article.thesis}`, '', 'RISULTATI:', ...titles.map((t, i) => `${i}. ${t.replace(/\s+/g, ' ').slice(0, 260)}`)].join('\n');
  const key = `watch:opposing-judge:v1:${createHash('sha256').update(prompt).digest('hex')}`;
  const cached = await redis.get(key).catch(() => null);
  if (cached) return new Map(JSON.parse(cached) as [number, Opposition][]);
  try {
    const res = await fetch(`${config.DEEPSEEK_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.DEEPSEEK_API_KEY}` },
      body: JSON.stringify({
        model: config.DEEPSEEK_MODEL,
        temperature: 0,
        max_tokens: 800,
        response_format: { type: 'json_object' },
        messages: [{ role: 'system', content: OPPOSING_PROMPT }, { role: 'user', content: prompt }],
      }),
      signal: AbortSignal.timeout(JUDGE_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`DeepSeek ${res.status}`);
    const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    let raw: unknown;
    try { raw = (JSON.parse(data.choices?.[0]?.message?.content ?? '') as { items?: unknown }).items; } catch { return null; }
    if (!Array.isArray(raw)) return null;
    const out = new Map<number, Opposition>();
    for (const r of raw as Record<string, unknown>[]) {
      const i = Number(r?.i);
      if (Number.isInteger(i) && i >= 0 && i < titles.length && (r.rel === 'contro' || r.rel === 'critica')) out.set(i, r.rel);
    }
    await redis.set(key, JSON.stringify([...out]), 'EX', JUDGE_TTL_S).catch(() => undefined);
    return out;
  } catch (err) {
    console.error(`[procon] filtro degli articoli contrari non disponibile: ${(err as Error).message}`);
    return null;
  }
}

// ── Cerca: video e social ────────────────────────────────────────────────────

export interface WebVideo { url: string; title: string; snippet: string; site: string; thumbnail: string | null; duration: string | null; author: string | null; publishedAt: string | null }
export interface SocialPost { url: string; title: string; snippet: string; site: string; network: string; publishedAt: string | null; image: string | null }

const isoDate = (v: string | null | undefined): string | null => {
  const date = v ? new Date(v) : null;
  return date && !Number.isNaN(date.getTime()) ? date.toISOString() : null;
};

/** Durata di un video come m:ss / h:mm:ss (SearXNG la dà come testo o come secondi). */
function videoDuration(v: string | number | null | undefined): string | null {
  if (typeof v === 'string') { const t = v.trim(); return /^\d{1,2}(:\d{2}){1,2}$/.test(t) ? t.replace(/^0(\d:)/, '$1') : null; }
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return null;
  const sec = Math.round(v);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), ss = String(sec % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** Video sul tema (categoria videos di SearXNG: YouTube, Dailymotion, Bing/DuckDuckGo video…). */
export async function searchVideos(query: string, max = 40): Promise<WebVideo[]> {
  const q = query.replace(/\s+/g, ' ').trim().slice(0, 200);
  if (!q) return [];
  const key = `watch:web-videos:v1:${max}:${createHash('sha256').update(q).digest('hex')}`;
  const cached = await redis.get(key).catch(() => null);
  if (cached) return JSON.parse(cached) as WebVideo[];
  let results: SearxResult[] = [];
  try {
    results = await askSearx(q, 'videos');
  } catch (err) {
    console.error(`[search] video non disponibili: ${(err as Error).message}`);
    throw new Error('Ricerca video non disponibile');
  }
  const seen = new Set<string>();
  const out: WebVideo[] = [];
  for (const r of results) {
    const u = r.url ? publicUrl(r.url) : null;
    if (!u || !r.title) continue;
    const k = u.href.replace(/#.*$/, '');
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({
      url: u.href,
      title: r.title.trim().slice(0, 300),
      snippet: (r.content ?? '').replace(/\s+/g, ' ').trim().slice(0, 280),
      site: siteOf(u.href),
      thumbnail: resultImage(r),
      duration: videoDuration(r.length),
      author: typeof r.author === 'string' && r.author.trim() ? r.author.trim().slice(0, 120) : null,
      publishedAt: isoDate(r.publishedDate),
    });
    if (out.length >= max) break;
  }
  await redis.set(key, JSON.stringify(out), 'EX', WEB_TTL_S).catch(() => undefined);
  return out;
}

/** Reti sociali riconosciute dall'host; "site" è il dominio usato per la ricerca mirata (assente = solo riconoscimento). */
const NETWORKS: { name: string; host: RegExp; site?: string }[] = [
  { name: 'Reddit', host: /(^|\.)reddit\.com$/i, site: 'reddit.com' },
  { name: 'X', host: /(^|\.)(x|twitter)\.com$/i, site: 'x.com' },
  { name: 'Facebook', host: /(^|\.)facebook\.com$/i, site: 'facebook.com' },
  { name: 'Instagram', host: /(^|\.)instagram\.com$/i, site: 'instagram.com' },
  { name: 'TikTok', host: /(^|\.)tiktok\.com$/i, site: 'tiktok.com' },
  { name: 'LinkedIn', host: /(^|\.)linkedin\.com$/i, site: 'linkedin.com' },
  { name: 'Threads', host: /(^|\.)threads\.(net|com)$/i },
  { name: 'Pinterest', host: /(^|\.)pinterest\.[a-z.]+$/i },
];
const FEDIVERSE_ENGINES = 'lemmy posts,tootfinder';
const HIDDEN_SNIPPET = /site owner hides the web page description/i;

/** Titolo leggibile quando il motore restituisce solo "Link to sito": lo si ricava dall'indirizzo. */
function socialTitle(raw: string, u: URL, network: string): string {
  const t = raw.replace(/\s*:?\s*Link to \S+\s*$/i, '').trim();
  if (t && !/^https?:\/\//i.test(t) && t !== u.hostname) return t.slice(0, 300);
  const parts = u.pathname.split('/').filter(Boolean).map((p) => { try { return decodeURIComponent(p); } catch { return p; } });
  const sub = network === 'Reddit' && parts[0] === 'r' && parts[1] ? `r/${parts[1]}: ` : '';
  const slug = [...parts].reverse().find((p) => /[a-zA-ZÀ-￿]{3,}/.test(p) && p.length > 8 && !/^[A-Za-z0-9_-]{6,14}$/.test(p)) ?? '';
  const words = slug.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (words) return (sub + words.charAt(0).toUpperCase() + words.slice(1)).slice(0, 300);
  return `${sub}${network} — ${parts.slice(0, 2).join('/') || u.hostname}`.slice(0, 300);
}

const plainWords = (t: string): string => ` ${t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;

/**
 * I motori rispettano solo in parte "site:" e restituiscono anche profili e pagine che non c'entrano:
 * si tiene un risultato solo se titolo, estratto o indirizzo contengono le parole della domanda
 * (tutte se sono una o due, altrimenti almeno i due terzi).
 */
function aboutQuery(query: string): (text: string) => boolean {
  const terms = [...new Set(plainWords(query).trim().split(' ').filter((w) => w.length >= 2))];
  if (terms.length === 0) return () => true;
  const need = terms.length <= 2 ? terms.length : Math.ceil((terms.length * 2) / 3);
  return (text) => {
    const hay = plainWords(text);
    // Parole corte e numeri valgono solo interi ("21" non deve combaciare con "2021")
    const hits = terms.filter((w) => (w.length >= 4 && !/^\d+$/.test(w) ? hay.includes(w) : hay.includes(` ${w} `))).length;
    return hits >= need;
  };
}

/**
 * Post e discussioni dai social: una ricerca mirata per rete (site:…) più il fediverso (Lemmy, Mastodon).
 * Si tengono solo i risultati che stanno davvero su un social; le reti si alternano nell'elenco.
 */
export async function searchSocial(query: string, max = 48): Promise<SocialPost[]> {
  const q = query.replace(/\s+/g, ' ').trim().slice(0, 160);
  if (!q) return [];
  const key = `watch:web-social:v4:${max}:${createHash('sha256').update(q).digest('hex')}`;
  const cached = await redis.get(key).catch(() => null);
  if (cached) return JSON.parse(cached) as SocialPost[];
  const targeted = NETWORKS.filter((n) => n.site);
  const batches = await Promise.all([
    // Prima l'API di ricerca (DuckDuckGo, che da qui SearXNG non raggiunge); se non è disponibile, SearXNG
    ...targeted.map(async (n): Promise<SearxResult[]> =>
      (await serpSearch(`${q} site:${n.site}`)) ?? (await askSearx(`${q} site:${n.site}`, 'general').catch(() => [] as SearxResult[]))),
    askSearx(q, 'social media', { engines: FEDIVERSE_ENGINES }).then((rs) => rs.map((r) => ({ ...r, engine: 'fediverse' }))).catch(() => [] as SearxResult[]),
  ]);
  if (batches.every((b) => b.length === 0)) throw new Error('Ricerca social non disponibile');
  const seen = new Set<string>();
  const relevant = aboutQuery(q);
  const byNetwork = new Map<string, SocialPost[]>();
  for (const r of batches.flat()) {
    const u = r.url ? publicUrl(r.url) : null;
    if (!u) continue;
    const network = r.engine === 'fediverse' ? 'Fediverso' : NETWORKS.find((n) => n.host.test(u.hostname))?.name;
    if (!network) continue;
    // Home, login e pagine di servizio non sono contenuti
    if (u.pathname.replace(/\/+$/, '') === '' || /logout|login|signup/i.test(u.pathname + u.search)) continue;
    const k = u.href.replace(/[?#].*$/, '').replace(/\/+$/, '');
    if (seen.has(k)) continue;
    seen.add(k);
    const content = (r.content ?? '').replace(/\s+/g, ' ').trim();
    // Il fediverso ha motori propri che cercano già nel testo; per gli altri si verifica la pertinenza
    let path = u.pathname;
    try { path = decodeURIComponent(path); } catch { /* resta com'è */ }
    if (network !== 'Fediverso' && !relevant(`${r.title ?? ''} ${HIDDEN_SNIPPET.test(content) ? '' : content} ${path}`)) continue;
    const list = byNetwork.get(network) ?? [];
    list.push({
      url: u.href,
      title: socialTitle((r.title ?? '').trim(), u, network),
      snippet: HIDDEN_SNIPPET.test(content) ? '' : content.slice(0, 320),
      site: siteOf(u.href),
      network,
      publishedAt: isoDate(r.publishedDate),
      image: resultImage(r),
    });
    byNetwork.set(network, list);
  }
  // Alternanza: un risultato per rete a giro, così nessuna rete occupa tutta la pagina
  const out: SocialPost[] = [];
  const lists = [...byNetwork.values()];
  for (let i = 0; out.length < max && lists.some((l) => i < l.length); i++) {
    for (const l of lists) if (i < l.length && out.length < max) out.push(l[i]);
  }
  if (out.length) await redis.set(key, JSON.stringify(out), 'EX', WEB_TTL_S).catch(() => undefined);
  return out;
}
