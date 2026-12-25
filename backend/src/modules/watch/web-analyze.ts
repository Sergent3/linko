import { createHash } from 'crypto';
import { jsonrepair } from 'jsonrepair';
import { config } from '../../config';
import { redis } from '../../lib/redis';
import { plainText } from './summary';
import { publicUrl } from './web-similar';

/**
 * Analisi completa: dato un elenco di fonti (con il testo scaricato), DeepSeek scrive un report
 * strutturato in italiano — sintesi, punti chiave e sezioni — citando ogni affermazione con [n]
 * (n = numero della fonte). Qui anche il recupero del testo e dell'immagine di una pagina web.
 */

const FETCH_TIMEOUT_MS = 10_000;
const PAGE_MAX_BYTES = 800_000;
const TEXT_MAX_CHARS = 9_000;
const REPORT_TIMEOUT_MS = 90_000;
const TTL_S = 24 * 3600;
const FAIL_TTL_S = 5 * 60;
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36';

export interface AnalysisSource { ref: number; title: string; url: string; site: string; text: string }
export interface AnalysisReport {
  title: string;
  /** Abstract: 3-5 frasi che sintetizzano la ricerca. */
  abstract: string;
  /** Risultati principali (bullet con citazioni [n]). */
  keyFindings: string[];
  /** Sezioni tematiche sviluppate, con citazioni [n] inline. */
  sections: { heading: string; body: string }[];
  /** Esempi concreti citati nelle fonti (con [n]). */
  examples: string[];
  /** Tabelle di confronto/dati ricavate dalle fonti (celle con [n]). */
  tables: AnalysisTable[];
}
export interface AnalysisTable { title: string; columns: string[]; rows: string[][] }

/** og:image (o twitter:image) dichiarata nella pagina, se è un indirizzo pubblico. */
function metaImage(html: string, base: string): string | null {
  for (const re of [
    /<meta[^>]+(?:property|name)=["'](?:og:image|twitter:image)(?::url)?["'][^>]*content=["']([^"']+)["']/i,
    /<meta[^>]+content=["']([^"']+)["'][^>]*(?:property|name)=["'](?:og:image|twitter:image)(?::url)?["']/i,
  ]) {
    const m = html.match(re);
    if (m?.[1]) {
      try { const abs = new URL(m[1].replace(/&amp;/g, '&'), base).href; if (publicUrl(abs)) return abs; } catch { /* non valido */ }
    }
  }
  return null;
}

/** Testo leggibile e immagine principale di una pagina web; testo vuoto se non raggiungibile. */
export async function fetchArticleText(rawUrl: string): Promise<{ text: string; image: string | null }> {
  const u = publicUrl(rawUrl);
  if (!u) return { text: '', image: null };
  const key = `watch:page-text:v1:${createHash('sha256').update(u.href).digest('hex')}`;
  const cached = await redis.get(key).catch(() => null);
  if (cached) return JSON.parse(cached) as { text: string; image: string | null };
  let result = { text: '', image: null as string | null };
  try {
    const res = await fetch(u.href, {
      redirect: 'follow',
      headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    const type = res.headers.get('content-type') ?? '';
    if (res.ok && /text\/html|application\/xhtml/i.test(type)) {
      const html = (await res.text()).slice(0, PAGE_MAX_BYTES);
      const base = publicUrl(res.url) ? res.url : u.href;
      // Via copioni, stili e intestazioni/pié di pagina evidenti, poi al testo semplice
      const body = html
        .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
        .replace(/<(nav|footer|header|aside)\b[\s\S]*?<\/\1>/gi, ' ');
      result = { text: plainText(body).replace(/\s+/g, ' ').trim().slice(0, TEXT_MAX_CHARS), image: metaImage(html, base) };
    }
  } catch { /* pagina non raggiungibile: si userà il solo snippet */ }
  await redis.set(key, JSON.stringify(result), 'EX', result.text ? TTL_S : FAIL_TTL_S).catch(() => undefined);
  return result;
}

const SYSTEM_PROMPT = [
  'Sei un ricercatore esperto. Ricevi una domanda e un elenco numerato di fonti: per ognuna numero, titolo, sito e un estratto del contenuto.',
  'Scrivi un\'analisi lunga e approfondita nello stile di una rassegna scientifica (literature review), in italiano, basata ESCLUSIVAMENTE sugli estratti forniti: non aggiungere fatti non presenti e non inventare.',
  'Usa il più possibile il materiale: attingi a TUTTE le fonti pertinenti, non solo alle prime, e incrocia ciò che dicono. Ogni affermazione che riporta un fatto, un dato o un\'opinione deve citare la fonte con [n] (n = numero della fonte; più fonti insieme: [2][5]).',
  'Sii ricco, dettagliato e rigoroso: spiega i meccanismi e il "perché", non limitarti a elencare; riporta numeri, date, nomi e dati concreti quando presenti; distingui i fatti accertati dalle ipotesi; dove le fonti si contraddicono o divergono dillo esplicitamente citando entrambe; evidenzia implicazioni, limiti e questioni ancora aperte. Se un aspetto non è coperto dagli estratti, segnalalo invece di inventare.',
  'Struttura molto ampia: un titolo; un abstract di 5-7 frasi; 8-12 risultati principali (keyFindings), ciascuno una frase informativa e specifica con [n]; 8-12 sezioni tematiche approfondite (contesto/background storico, definizioni e concetti, aspetti tecnici specifici, dati e numeri, confronti tra approcci, casi reali e applicazioni, attori/protagonisti, cronologia, implicazioni, rischi e critiche, limiti delle fonti, prospettive e sviluppi futuri…), ognuna sviluppata in modo esteso — più paragrafi densi, almeno 4-6 frasi per sezione, circa 150-300 parole — con citazioni [n] frequenti; 6-10 esempi concreti e circostanziati tratti dalle fonti (examples), ciascuno con [n].',
  'Aggiungi 2-4 tabelle (tables) che organizzano le informazioni in modo confrontabile: confronto tra alternative/approcci/prodotti, dati e numeri, cronologia, pro e contro. Ogni tabella ha un titolo, 2-6 colonne e 3-12 righe; celle brevi (poche parole o un dato) con citazione [n]. Solo contenuti presenti negli estratti: se non c\'è nulla di tabellabile, tables resta [].',
  'IMPORTANTE per un JSON valido: dentro i testi non usare MAI le virgolette doppie ("): per citare o evidenziare un termine usa le virgolette basse « » o gli apici singoli. Non andare a capo dentro le stringhe. Produci JSON rigorosamente valido e completo.',
  'Scrivi testo abbondante e sostanzioso: copri l\'argomento in modo esaustivo, non riassumere in poche righe, sviluppa a fondo ogni sezione sfruttando tutto il materiale rilevante. Rispondi solo con JSON valido: {"title":"","abstract":"","keyFindings":["con [n]"],"sections":[{"heading":"","body":"paragrafi ricchi con [n]"}],"examples":["esempio concreto con [n]"],"tables":[{"title":"","columns":["",""],"rows":[["cella [n]","cella [n]"]]}]}.',
].join(' ');

function cleanList(v: unknown, max: number, cap: number): string[] {
  return Array.isArray(v)
    ? v.filter((k): k is string => typeof k === 'string').map((k) => k.trim().slice(0, cap)).filter(Boolean).slice(0, max)
    : [];
}

const cell = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '').trim().slice(0, 300);

/** Tabelle ben formate: 2-6 colonne, righe della stessa larghezza, almeno 2 righe con contenuto. */
function cleanTables(v: unknown): AnalysisTable[] {
  if (!Array.isArray(v)) return [];
  const out: AnalysisTable[] = [];
  for (const t of v as { title?: unknown; columns?: unknown; rows?: unknown }[]) {
    if (!t || typeof t !== 'object' || !Array.isArray(t.columns) || !Array.isArray(t.rows)) continue;
    const columns = t.columns.map(cell).slice(0, 6);
    if (columns.length < 2 || columns.some((c) => !c)) continue;
    const rows = t.rows
      .filter((r): r is unknown[] => Array.isArray(r))
      .map((r) => columns.map((_c, i) => cell(r[i])))
      .filter((r) => r.filter(Boolean).length >= 2)
      .slice(0, 12);
    if (rows.length < 2) continue;
    out.push({ title: cell(t.title).slice(0, 200), columns, rows });
    if (out.length >= 4) break;
  }
  return out;
}

function parseReport(raw: string, valid: Set<number>): AnalysisReport | null {
  // Il modello a volte incornicia il JSON o lascia virgole finali: si prova prima così com'è, poi riparato
  const a = raw.indexOf('{');
  const z = raw.lastIndexOf('}');
  const body = a >= 0 && z > a ? raw.slice(a, z + 1) : raw;
  let data: unknown;
  try { data = JSON.parse(body); } catch {
    try { data = JSON.parse(body.replace(/,\s*([}\]])/g, '$1').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ')); } catch {
      // Ultimo tentativo: jsonrepair sistema virgolette interne brevi, a-capo nelle stringhe, ecc.
      try { data = JSON.parse(jsonrepair(body)); } catch (err) {
        const pos = Number(/position (\d+)/.exec((err as Error).message)?.[1] ?? -1);
        console.error(`[search] report non è JSON valido: ${(err as Error).message}${pos >= 0 ? ` — vicino a: ${JSON.stringify(body.slice(Math.max(0, pos - 120), pos + 40))}` : ''}`);
        return null;
      }
    }
  }
  const o = data as Partial<AnalysisReport> | null;
  if (!o || typeof o !== 'object') return null;
  const abstract = typeof o.abstract === 'string' ? o.abstract.trim() : '';
  const sections = Array.isArray(o.sections)
    ? o.sections
      .filter((s): s is { heading: string; body: string } => !!s && typeof s.heading === 'string' && typeof s.body === 'string')
      .map((s) => ({ heading: s.heading.trim().slice(0, 160), body: s.body.trim().slice(0, 8000) }))
      .filter((s) => s.heading && s.body)
      .slice(0, 14)
    : [];
  const keyFindings = cleanList(o.keyFindings, 16, 600);
  const examples = cleanList(o.examples, 16, 700);
  const tables = cleanTables(o.tables);
  // Basta che il modello abbia prodotto qualcosa di utile (non pretendiamo abstract E sezioni)
  if (!abstract && sections.length === 0 && keyFindings.length === 0 && examples.length === 0) return null;
  // Nota: i numeri [n] non validi restano nel testo come scritti; valid serve solo a documentare l'intento
  void valid;
  return {
    title: typeof o.title === 'string' && o.title.trim() ? o.title.trim().slice(0, 200) : '',
    abstract,
    keyFindings,
    sections,
    examples,
    tables,
  };
}

/** Report dalle fonti; null se DeepSeek non è configurato o non risponde. */
export async function buildReport(query: string, sources: AnalysisSource[]): Promise<AnalysisReport | null> {
  if (!config.DEEPSEEK_API_KEY || sources.length === 0) return null;
  const fingerprint = createHash('sha256')
    .update(query.toLowerCase())
    .update('\u0000')
    .update(sources.map((s) => `${s.ref}:${s.url}`).join('\u0001'))
    .digest('hex');
  const key = `watch:search-report:v5:${fingerprint}`;
  const cached = await redis.get(key).catch(() => null);
  if (cached) return JSON.parse(cached) as AnalysisReport | null;
  const list = sources
    .map((s) => `[${s.ref}] ${s.title} (${s.site})\n${(s.text || '').slice(0, TEXT_MAX_CHARS)}`)
    .join('\n\n---\n\n');
  let report: AnalysisReport | null = null;
  try {
    const res = await fetch(`${config.DEEPSEEK_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.DEEPSEEK_API_KEY}` },
      body: JSON.stringify({
        model: config.DEEPSEEK_MODEL,
        temperature: 0.3,
        max_tokens: 8000,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: `Domanda: ${query}\n\nFonti:\n${list}` },
        ],
      }),
      signal: AbortSignal.timeout(REPORT_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`DeepSeek ${res.status}`);
    const data = (await res.json()) as { choices?: { message?: { content?: string; }; finish_reason?: string }[] };
    const choice = data.choices?.[0];
    const content = choice?.message?.content ?? '';
    report = parseReport(content, new Set(sources.map((s) => s.ref)));
    if (!report) {
      console.error(`[search] report scartato: finish=${choice?.finish_reason ?? '?'} len=${content.length} fonti=${sources.length}`);
    }
  } catch (err) {
    console.error(`[search] analisi non disponibile: ${(err as Error).message}`);
  }
  // I report validi si tengono 24h; i fallimenti NON si mettono in cache, così un riprovare rifà davvero la richiesta
  if (report) await redis.set(key, JSON.stringify(report), 'EX', TTL_S).catch(() => undefined);
  return report;
}

// ── «Spiega in parole semplici» un'analisi ───────────────────────────────────

export interface SimpleExplanation { tldr: string; points: string[] }

const EXPLAIN_PROMPT = [
  'Ti do un\'analisi tecnica (titolo, abstract, punti, sezioni).',
  'Riscrivila in modo SEMPLICE e breve, come la spiegheresti a una persona senza competenze tecniche o a un ragazzo delle medie: parole di tutti i giorni, frasi corte, niente gergo; se un termine difficile è inevitabile, spiegalo tra parentesi con parole semplici.',
  'Dammi: tldr = 2-3 frasi che riassumono tutto in parole semplici; points = 3-6 frasi, ciascuna spiega in modo chiaro un concetto chiave dell\'analisi (cosa è e perché conta).',
  'Non aggiungere informazioni nuove e non usare citazioni tipo [1]: usa solo ciò che c\'è nell\'analisi, in parole tue e semplici. Rispondi solo con JSON valido: {"tldr":"","points":["",""]}.',
].join(' ');

/** Versione «in parole semplici» di un report; null se DeepSeek non è configurato o non risponde. */
export async function explainSimply(report: AnalysisReport): Promise<SimpleExplanation | null> {
  if (!config.DEEPSEEK_API_KEY) return null;
  const content = [
    report.title && `Titolo: ${report.title}`,
    report.abstract && `Abstract: ${report.abstract}`,
    (report.keyFindings ?? []).length ? `Punti principali: ${(report.keyFindings ?? []).join(' | ')}` : '',
    ...(report.sections ?? []).map((s) => `${s.heading}: ${s.body}`),
  ].filter(Boolean).join('\n').slice(0, 14_000);
  if (!content.trim()) return null;
  const key = `watch:search-explain:v1:${createHash('sha256').update(content).digest('hex')}`;
  const cached = await redis.get(key).catch(() => null);
  if (cached) return JSON.parse(cached) as SimpleExplanation | null;
  let out: SimpleExplanation | null = null;
  try {
    const res = await fetch(`${config.DEEPSEEK_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.DEEPSEEK_API_KEY}` },
      body: JSON.stringify({
        model: config.DEEPSEEK_MODEL,
        temperature: 0.4,
        max_tokens: 1200,
        response_format: { type: 'json_object' },
        messages: [{ role: 'system', content: EXPLAIN_PROMPT }, { role: 'user', content }],
      }),
      signal: AbortSignal.timeout(40_000),
    });
    if (!res.ok) throw new Error(`DeepSeek ${res.status}`);
    const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    const raw = data.choices?.[0]?.message?.content ?? '';
    type ParsedExplain = { tldr?: unknown; points?: unknown };
    let obj: ParsedExplain | null = null;
    try { obj = JSON.parse(raw) as ParsedExplain; } catch { try { obj = JSON.parse(jsonrepair(raw)) as ParsedExplain; } catch { obj = null; } }
    const tldr = obj && typeof obj.tldr === 'string' ? obj.tldr.trim().slice(0, 1200) : '';
    const points = cleanList(obj?.points, 8, 400);
    if (tldr || points.length) out = { tldr, points };
  } catch (err) {
    console.error(`[search] spiegazione semplice non disponibile: ${(err as Error).message}`);
  }
  if (out) await redis.set(key, JSON.stringify(out), 'EX', TTL_S).catch(() => undefined);
  return out;
}
