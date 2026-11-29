import sanitizeHtml from 'sanitize-html';
import { config } from '../../config';
import { AppError } from '../../middleware/error.middleware';

/**
 * Riassunto a punti di un articolo con DeepSeek (API compatibile OpenAI).
 * Il testo è l'articolo estratto dal worker; se è lungo si tiene inizio e fine
 * (dove di solito stanno tesi e conclusioni) per non perdere i punti chiave.
 * Con articoli lunghi in un'altra lingua il modello a volte risponde in quella lingua:
 * l'istruzione è ripetuta dopo il testo e, se la risposta non sembra italiana, si fa tradurre.
 */

const MAX_CHARS = 50_000;
const TIMEOUT_MS = 60_000;

const SYSTEM_PROMPT = [
  'Sei un assistente che scrive sempre e solo in italiano.',
  'Riassumi l\'articolo in italiano, qualunque sia la sua lingua: se l\'articolo è in inglese, francese, spagnolo, russo o altro, traduci.',
  'Rispondi con 5-8 punti elenco, uno per riga, ciascuno che inizia con "- ".',
  'Copri i punti PIÙ IMPORTANTI dell\'articolo (tesi, fatti centrali, dati, conclusioni), non i dettagli marginali, e metti per primi i punti principali.',
  'Ogni punto deve essere specifico e verificabile nel testo: includi nomi, numeri, date, luoghi, cifre, versioni e termini concreti quando ci sono.',
  'Evita frasi generiche che potrebbero valere per qualsiasi articolo e formule come "l\'articolo parla di" o "si discute di": vai diretto al fatto.',
  'Attieniti al testo: non aggiungere nulla che non sia scritto nell\'articolo. Niente introduzioni né commenti.',
  'Se il testo è un post di forum o una discussione, riassumi la domanda e le risposte o soluzioni principali.',
  'Dopo i punti, aggiungi un\'ultima riga che inizia esattamente con "Conclusione: " seguita da una o due frasi che danno il senso complessivo, l\'esito o le implicazioni: una sintesi, non la ripetizione dei punti.',
].join(' ');

const FINAL_REMINDER = 'Ora scrivi il riassunto: prima i punti (specifici e fedeli al testo, i più importanti per primi), poi la riga "Conclusione: ". Scrivi in italiano, anche se l\'articolo è in un\'altra lingua.';

const TRANSLATE_PROMPT = 'Traduci in italiano queste righe. Mantieni una riga per punto, ciascuna che inizia con "- ", e lascia l\'eventuale riga finale che inizia con "Conclusione: " nello stesso formato. Rispondi solo con le righe tradotte.';

/** Testo semplice dall'HTML ripulito dell'anteprima. */
export function plainText(html: string): string {
  const text = sanitizeHtml(html, { allowedTags: [], allowedAttributes: {} });
  return text.replace(/&nbsp;/g, ' ').replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
}

/**
 * Tiene il testo entro il limite di caratteri. Con articoli più lunghi conserva
 * inizio e fine invece di tagliare solo la coda: tesi e conclusioni stanno spesso
 * in fondo, e scartarle fa perdere al riassunto i punti chiave.
 */
export function clampText(text: string): string {
  if (text.length <= MAX_CHARS) return text;
  const head = Math.floor(MAX_CHARS * 0.7);
  const tail = MAX_CHARS - head;
  return `${text.slice(0, head)}\n\n[... parte centrale omessa ...]\n\n${text.slice(text.length - tail)}`;
}

export interface Summary {
  bullets: string[];
  conclusion: string;
}

const CONCLUSION_RE = /^conclusion(?:e|i|s)?\s*[:：]\s*(.+)$/i;

/** Pulisce una riga: toglie segno di elenco iniziale e grassetto. */
function cleanLine(l: string): string {
  return l.trim().replace(/^([-*•·]|\d+[.)])\s+/, '').replace(/\*\*/g, '').trim();
}

/** Punti del riassunto: righe che iniziano con un segno di elenco, senza il segno. */
export function parseBullets(answer: string): string[] {
  return answer
    .split('\n')
    .map(cleanLine)
    .filter(Boolean)
    .slice(0, 10);
}

/**
 * Separa i punti dalla conclusione: la riga che inizia con "Conclusione:" (in
 * qualsiasi lingua latina vicina) diventa la conclusione, le altre sono i punti.
 */
export function parseSummary(answer: string): Summary {
  const bullets: string[] = [];
  let conclusion = '';
  for (const raw of answer.split('\n')) {
    const line = cleanLine(raw);
    if (!line) continue;
    const m = line.match(CONCLUSION_RE);
    if (m) conclusion = m[1].trim();
    else bullets.push(line);
  }
  return { bullets: bullets.slice(0, 10), conclusion };
}

/** Impacchetta per lo storage (String[]): i punti, poi la conclusione come riga finale "Conclusione: …". */
export function packSummary(s: Summary): string[] {
  return s.conclusion ? [...s.bullets, `Conclusione: ${s.conclusion}`] : [...s.bullets];
}

/** Legge dallo storage separando l'eventuale riga finale di conclusione. */
export function unpackSummary(stored: string[]): Summary {
  const bullets: string[] = [];
  let conclusion = '';
  for (const el of stored) {
    const m = el.match(CONCLUSION_RE);
    if (m) conclusion = m[1].trim();
    else bullets.push(el);
  }
  return { bullets, conclusion };
}

const ITALIAN_WORDS = new Set(['il', 'lo', 'gli', 'della', 'delle', 'dei', 'degli', 'del', 'che', 'per', 'con', 'sono', 'è', 'una', 'nel', 'nella', 'di', 'e', 'non', 'ha', 'hanno', 'alla', 'al', 'dal', 'anche', 'come', 'più', 'tra', 'su', 'ai', 'questo', 'essere', 'stato']);
const OTHER_WORDS = new Set(['the', 'and', 'of', 'with', 'is', 'are', 'for', 'that', 'to', 'was', 'has', 'der', 'die', 'das', 'und', 'ist', 'nicht', 'el', 'los', 'las', 'que', 'y', 'por', 'como', 'les', 'et', 'est', 'des', 'du', 'au', 'pour', 'avec', 'dans', 'sur', 'une', 'qui', 'pas', 'en', 'ce', 'cette', 'son', 'sa', 'ses', 'sont', 'ont', 'leur', 'aux', 'más', 'para', 'sus', 'fue']);

/** Euristica: il testo è in italiano? Conta le parole funzionali tipiche contro quelle di altre lingue. */
export function looksItalian(text: string): boolean {
  const letters = text.match(/\p{L}/gu) ?? [];
  if (letters.length === 0) return true;
  const latin = letters.filter((c) => /[a-zA-ZÀ-ÿ]/.test(c)).length;
  if (latin / letters.length < 0.7) return false; // cirillico, arabo, cinese…
  const words = text.toLowerCase().match(/[a-zà-ÿ']+/g) ?? [];
  let it = 0;
  let other = 0;
  for (const w of words) {
    if (ITALIAN_WORDS.has(w)) it++;
    else if (OTHER_WORDS.has(w)) other++;
  }
  if (it + other < 3) return true; // troppo poco per giudicare
  return it > other;
}

async function chat(messages: { role: string; content: string }[], maxTokens = 1100): Promise<string> {
  let res: Response;
  try {
    res = await fetch(`${config.DEEPSEEK_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.DEEPSEEK_API_KEY}` },
      body: JSON.stringify({ model: config.DEEPSEEK_MODEL, temperature: 0.2, max_tokens: maxTokens, messages }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    const timedOut = (err as Error).name === 'TimeoutError';
    throw new AppError(504, timedOut ? 'DeepSeek non ha risposto in tempo' : `DeepSeek non raggiungibile: ${(err as Error).message}`);
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    const reason = res.status === 401 ? 'chiave non valida' : res.status === 402 ? 'credito esaurito' : res.status === 429 ? 'troppe richieste, riprova tra poco' : `errore ${res.status}`;
    console.error(`[summary] DeepSeek ${res.status}: ${detail.slice(0, 300)}`);
    throw new AppError(502, `DeepSeek: ${reason}`);
  }
  const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
  return data.choices?.[0]?.message?.content ?? '';
}

const BRIEF_SYSTEM = [
  'Sei un assistente che scrive sempre e solo in italiano.',
  'In due o tre frasi dici di cosa tratta l\'articolo: l\'argomento, il punto principale e un dettaglio o dato rilevante, così che il lettore capisca subito se gli interessa e cosa ci troverà.',
  'Resta un riassunto breve e scorrevole, non un elenco di tutti i punti.',
  'Qualunque sia la lingua dell\'articolo, rispondi in italiano. Niente elenco, niente formule come "l\'articolo parla di": vai diretto al contenuto.',
].join(' ');
const BRIEF_REMINDER = 'Ora scrivi in italiano, in due o tre frasi, di cosa tratta e qual è il punto principale.';

/** Ripulisce il brief: niente elenchi/grassetto, una riga sola, lunghezza contenuta. */
function cleanBrief(answer: string): string {
  return answer
    .split('\n').map((l) => l.trim().replace(/^([-*•·]|\d+[.)])\s+/, '')).filter(Boolean).join(' ')
    .replace(/\*\*/g, '').replace(/\s+/g, ' ').trim().slice(0, 700);
}

/** Riassunto breve "di cosa tratta" (2-3 frasi). Più corto ed economico di summarize(). */
export async function summarizeBrief(title: string, text: string): Promise<string> {
  if (!config.DEEPSEEK_API_KEY) throw new AppError(503, 'Riassunto non disponibile: manca DEEPSEEK_API_KEY nel server');
  const body = clampText(text);
  if (body.length < 200) throw new AppError(422, 'Il testo dell\'anteprima è troppo corto per un riassunto');
  let brief = cleanBrief(await chat([
    { role: 'system', content: BRIEF_SYSTEM },
    { role: 'user', content: `Titolo: ${title}\n\n${body}\n\n---\n${BRIEF_REMINDER}` },
  ], 400));
  if (!brief) throw new AppError(502, 'DeepSeek ha risposto senza riassunto');
  if (!looksItalian(brief)) {
    const translated = cleanBrief(await chat([
      { role: 'system', content: 'Traduci in italiano, nelle stesse frasi. Rispondi solo con la traduzione.' },
      { role: 'user', content: brief },
    ], 400).catch(() => ''));
    if (translated) brief = translated;
  }
  return brief;
}

export async function summarize(title: string, text: string): Promise<Summary> {
  if (!config.DEEPSEEK_API_KEY) throw new AppError(503, 'Riassunto non disponibile: manca DEEPSEEK_API_KEY nel server');
  const body = clampText(text);
  if (body.length < 200) throw new AppError(422, 'Il testo dell\'anteprima è troppo corto per un riassunto');
  let summary = parseSummary(await chat([
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: `Titolo: ${title}\n\n${body}\n\n---\n${FINAL_REMINDER}` },
  ]));
  if (summary.bullets.length === 0) throw new AppError(502, 'DeepSeek ha risposto senza riassunto');
  if (!looksItalian([...summary.bullets, summary.conclusion].join(' '))) {
    const lines = summary.bullets.map((b) => `- ${b}`);
    if (summary.conclusion) lines.push(`Conclusione: ${summary.conclusion}`);
    const translated = parseSummary(await chat([
      { role: 'system', content: TRANSLATE_PROMPT },
      { role: 'user', content: lines.join('\n') },
    ]).catch(() => ''));
    if (translated.bullets.length > 0) summary = translated;
  }
  return summary;
}
