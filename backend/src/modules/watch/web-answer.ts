import { createHash } from 'crypto';
import { config } from '../../config';
import { redis } from '../../lib/redis';

/**
 * Cerca: data una domanda e un elenco numerato di risultati (web + archivio personale),
 * DeepSeek sceglie quelli pertinenti, li ordina e scrive una risposta breve con citazioni [n].
 * I numeri [n] restano quelli dell'elenco in ingresso: la UI li usa come riferimento stabile.
 * Se il modello non risponde in tempo, la ricerca procede senza risposta sintetica.
 */

const TIMEOUT_MS = 12_000;
const TTL_S = 3 * 3600;
const FAIL_TTL_S = 5 * 60;

export interface Candidate { ref: number; title: string; snippet: string; origin: 'web' | 'bookmark' | 'item' }
export interface Answer { answer: string; keep: number[] }

const SYSTEM_PROMPT = [
  'Ricevi una domanda e un elenco numerato di risultati: per ognuno il numero, la provenienza',
  '(web = pagina dal web, archivio = segnalibro o aggiornamento salvato dall\'utente), il titolo e un estratto.',
  '1) Scegli i risultati davvero pertinenti alla domanda e ordinali dal più utile al meno utile; scarta quelli fuori tema.',
  '2) Scrivi una risposta in italiano, chiara e sintetica (3-6 frasi), basata SOLO sugli estratti: non inventare nulla.',
  'Cita le fonti che usi con [n], dove n è il numero del risultato in ingresso (puoi citarne più di una: [2][5]).',
  'Se gli estratti non bastano a rispondere, dillo in una frase invece di inventare.',
  'Rispondi solo con JSON: {"answer":"testo con citazioni [n]","keep":[numeri dei risultati tenuti, in ordine di pertinenza]}.',
].join(' ');

/** Risposta dal modello; null se non utilizzabile. keep è ripulito dai numeri non validi. */
export function parseAnswer(raw: string, valid: Set<number>): Answer | null {
  let data: unknown;
  try {
    data = JSON.parse(raw.replace(/^\s*```(?:json)?|```\s*$/g, ''));
  } catch {
    return null;
  }
  const obj = data as { answer?: unknown; keep?: unknown } | null;
  if (!obj || typeof obj !== 'object') return null;
  const answer = typeof obj.answer === 'string' ? obj.answer.trim().slice(0, 2000) : '';
  if (!answer) return null;
  const seen = new Set<number>();
  const keep = Array.isArray(obj.keep)
    ? obj.keep
      .map((n) => Number(n))
      .filter((n) => Number.isInteger(n) && valid.has(n) && !seen.has(n) && (seen.add(n), true))
    : [];
  return { answer, keep };
}

async function askModel(query: string, candidates: Candidate[], context?: string): Promise<Answer | null> {
  const list = candidates
    .map((c) => `[${c.ref}] (${c.origin === 'web' ? 'web' : 'archivio'}) ${c.title}${c.snippet ? ` — ${c.snippet.slice(0, 240)}` : ''}`)
    .join('\n');
  // Il contesto (l'argomento dell'analisi in corso) serve solo a interpretare la domanda: la risposta resta basata sugli estratti
  const user = context
    ? `Contesto dell'analisi in corso: ${context}\n\nDomanda di approfondimento: ${query}\n\nRisultati:\n${list}`
    : `Domanda: ${query}\n\nRisultati:\n${list}`;
  const res = await fetch(`${config.DEEPSEEK_BASE_URL}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.DEEPSEEK_API_KEY}` },
    body: JSON.stringify({
      model: config.DEEPSEEK_MODEL,
      temperature: 0.2,
      max_tokens: 700,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: user },
      ],
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`DeepSeek ${res.status}`);
  const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
  return parseAnswer(data.choices?.[0]?.message?.content ?? '', new Set(candidates.map((c) => c.ref)));
}

/** Risposta sintetica con citazioni e ordine di pertinenza; null se DeepSeek non è configurato o non risponde. Con context la domanda è un approfondimento di un'analisi. */
export async function answerFromResults(query: string, candidates: Candidate[], context?: string): Promise<Answer | null> {
  if (!config.DEEPSEEK_API_KEY || candidates.length === 0) return null;
  const fingerprint = createHash('sha256')
    .update(query.toLowerCase())
    .update('\u0000')
    .update(context ?? '')
    .update('\u0000')
    .update(candidates.map((c) => c.title).join('\u0001'))
    .digest('hex');
  const key = `watch:search-answer:v1:${fingerprint}`;
  const cached = await redis.get(key).catch(() => null);
  if (cached) return JSON.parse(cached) as Answer | null;
  let answer: Answer | null = null;
  try {
    answer = await askModel(query, candidates, context);
  } catch (err) {
    console.error(`[search] risposta non disponibile: ${(err as Error).message}`);
  }
  await redis.set(key, JSON.stringify(answer), 'EX', answer ? TTL_S : FAIL_TTL_S).catch(() => undefined);
  return answer;
}
