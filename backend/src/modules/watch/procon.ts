import { config } from '../../config';

/**
 * "Pro e contro" di un articolo (DeepSeek, su richiesta): la tesi, gli argomenti a favore,
 * le obiezioni di chi la pensa diversamente e cosa resta da verificare; più una ricerca
 * per trovare sul web articoli con la posizione opposta.
 */
export interface ProCon {
  thesis: string;
  pro: string[];
  contro: string[];
  verify: string[];
  /** Ricerca (nella lingua dell'articolo) per trovare la posizione opposta sul web. */
  counterQuery: string;
}

const PROMPT = [
  'Sei un analista imparziale. Ricevi il titolo e il testo di un articolo.',
  'Rispondi in italiano, anche se l\'articolo è in un\'altra lingua.',
  'thesis: la tesi o la notizia principale dell\'articolo, in una frase.',
  'pro: 3-5 argomenti più forti a sostegno della tesi (presi dall\'articolo o noti e pertinenti), una frase ciascuno.',
  'contro: 3-5 obiezioni serie, punti deboli, rischi o il punto di vista di chi la pensa diversamente, una frase ciascuno. Non inventare fatti: se un\'obiezione è un\'ipotesi, dillo.',
  'verify: 1-4 affermazioni non dimostrate, numeri senza fonte, conflitti di interesse o informazioni che mancano.',
  'counterQuery: una ricerca web di 4-8 parole per trovare articoli con la posizione opposta o critica sullo stesso argomento, SCRITTA NELLA LINGUA DEL TITOLO ORIGINALE (inglese se il titolo è in inglese, italiano se è in italiano): è l\'unico campo da non tradurre.',
  'Se il testo è solo un annuncio o una notizia senza tesi, valuta pro e contro della decisione o del fatto raccontato.',
  'Rispondi solo con JSON: {"thesis":"","pro":[],"contro":[],"verify":[],"counterQuery":""}.',
].join(' ');

const list = (v: unknown, max: number) =>
  (Array.isArray(v) ? v : []).filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map((x) => x.trim().slice(0, 400)).slice(0, max);

export function parseProCon(answer: string): ProCon | null {
  let data: Record<string, unknown>;
  try { data = JSON.parse(answer.replace(/^\s*```(?:json)?|```\s*$/g, '')) as Record<string, unknown>; } catch { return null; }
  if (!data || typeof data !== 'object') return null;
  const out: ProCon = {
    thesis: typeof data.thesis === 'string' ? data.thesis.trim().slice(0, 400) : '',
    pro: list(data.pro, 6),
    contro: list(data.contro, 6),
    verify: list(data.verify, 5),
    counterQuery: typeof data.counterQuery === 'string' ? data.counterQuery.replace(/\s+/g, ' ').trim().slice(0, 160) : '',
  };
  return out.pro.length + out.contro.length > 0 ? out : null;
}

export async function askProCon(title: string, text: string): Promise<ProCon> {
  if (!config.DEEPSEEK_API_KEY) throw new Error('DeepSeek non configurato');
  const res = await fetch(`${config.DEEPSEEK_BASE_URL}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.DEEPSEEK_API_KEY}` },
    body: JSON.stringify({
      model: config.DEEPSEEK_MODEL,
      temperature: 0.3,
      max_tokens: 1400,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: PROMPT },
        { role: 'user', content: `Titolo: ${title}\n\nTesto:\n${text.replace(/\s+/g, ' ').slice(0, 14_000)}` },
      ],
    }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new Error(`DeepSeek ${res.status}`);
  const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
  const out = parseProCon(data.choices?.[0]?.message?.content ?? '');
  if (!out) throw new Error('risposta non valida');
  return out;
}
