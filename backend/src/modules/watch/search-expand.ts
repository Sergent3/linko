import { createHash } from 'crypto';
import { config } from '../../config';
import { redis } from '../../lib/redis';
import { keywords } from './search';

/**
 * Frase di ricerca → concetti, ciascuno con le forme in cui compare nei titoli (DeepSeek):
 * "ef2000 dell'aeronautica" → [[ef2000, eurofighter…], [aeronautica militare, italian air force…]].
 * Facoltativo: se il modello non risponde in tempo la ricerca procede con le sole parole scritte.
 */

const TIMEOUT_MS = 4_000;
const TTL_S = 30 * 24 * 3600;
// Dopo un errore si riprova tra poco: la lista si aggiorna ogni minuto e non deve aspettare ogni volta
const FAIL_TTL_S = 5 * 60;
const MAX_CONCEPTS = 4;
const MAX_FORMS = 8;
const MAX_FORM_CHARS = 50;

const SYSTEM_PROMPT = [
  'Ricevi una ricerca in un archivio di titoli di notizie, in italiano e inglese.',
  'Scomponila nei concetti essenziali che un titolo deve contenere: ignora le parole che dicono solo cosa si vuole fare (notizie, cerco, articoli).',
  'Per ogni concetto elenca le forme in cui compare davvero nei titoli: la parola scritta, nome ufficiale, sigle, sinonimi stretti, traduzione italiana e inglese.',
  'Mai una parola generica o con altri significati da sola, né sigle corte ambigue: al loro posto la forma completa.',
  'Per esempio typhoon da solo è anche un tifone o Volt Typhoon, quindi va scritto eurofighter typhoon; air force da solo è di qualunque paese, quindi va scritto italian air force se si parla di quella italiana.',
  'Rispondi solo con JSON: {"concepts":[["forma","forma"],["forma"]]}, massimo 4 concetti e 8 forme per concetto.',
  'Esempio: "gli f35 della marina" → {"concepts":[["f35","lightning ii"],["marina militare","us navy","royal navy"]]}.',
].join(' ');

/** La coda di una forma più lunga è meno specifica: typhoon ⊂ eurofighter typhoon, air force ⊂ italian air force. */
const dropTails = (forms: string[]) => forms.filter((f) => !forms.some((o) => o.endsWith(` ${f}`)));

/** Concetti dalla risposta del modello; null se non è utilizzabile. */
export function parseConcepts(answer: string): string[][] | null {
  let data: unknown;
  try {
    data = JSON.parse(answer.replace(/^\s*```(?:json)?|```\s*$/g, ''));
  } catch {
    return null;
  }
  const raw = (data as { concepts?: unknown } | null)?.concepts;
  if (!Array.isArray(raw)) return null;
  const concepts = raw
    .filter(Array.isArray)
    .map((forms: unknown[]) => dropTails([...new Set(
      forms
        .filter((f): f is string => typeof f === 'string')
        .map((f) => f.trim().toLowerCase())
        .filter((f) => f.length > 0 && f.length <= MAX_FORM_CHARS),
    )]).slice(0, MAX_FORMS))
    .filter((forms) => forms.length > 0)
    .slice(0, MAX_CONCEPTS);
  return concepts.length > 0 ? concepts : null;
}

async function askModel(q: string): Promise<string[][] | null> {
  const res = await fetch(`${config.DEEPSEEK_BASE_URL}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.DEEPSEEK_API_KEY}` },
    body: JSON.stringify({
      model: config.DEEPSEEK_MODEL,
      temperature: 0,
      max_tokens: 300,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: q },
      ],
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`DeepSeek ${res.status}`);
  const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
  return parseConcepts(data.choices?.[0]?.message?.content ?? '');
}

export async function expandQuery(q: string): Promise<string[][] | null> {
  if (!config.DEEPSEEK_API_KEY || !/[\p{L}\p{N}]/u.test(q)) return null;
  const key = `watch:search-concepts:v3:${createHash('sha256').update(q.toLowerCase()).digest('hex')}`;
  const cached = await redis.get(key).catch(() => null);
  if (cached) return JSON.parse(cached) as string[][] | null;
  let concepts: string[][] | null = null;
  try {
    concepts = await askModel(q);
  } catch (err) {
    console.error(`[search] concetti non disponibili: ${(err as Error).message}`);
  }
  await redis.set(key, JSON.stringify(concepts), 'EX', concepts ? TTL_S : FAIL_TTL_S).catch(() => undefined);
  return concepts;
}

/**
 * Soggetto principale di un articolo (per "cerca simili"): dal titolo, il concetto portante nella
 * sua forma più specifica (es. "eurofighter typhoon"), così la ricerca trova gli altri articoli sullo
 * stesso tema e non il titolo identico. Se il modello non risponde, le parole chiave più lunghe del
 * titolo. null se non c'è un soggetto utile (titolo vuoto o solo parole generiche).
 */
export async function articleSubject(text: string): Promise<string | null> {
  const concepts = await expandQuery(text);
  if (concepts?.length) {
    const first = [...concepts[0]].sort((a, b) => b.length - a.length)[0];
    if (first) return first;
  }
  const kw = keywords(text, 2);
  return kw.length ? kw.join(' ') : null;
}
