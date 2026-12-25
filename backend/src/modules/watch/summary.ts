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

// Chiusura di una frase: . ! ? … seguiti da eventuali virgolette/parentesi, poi spazio o fine testo
const SENTENCE_END = /[.!?…]["”»')\]]*(?=\s|$)/g;
const ENDS_CLEAN = /[.!?…:]["”»')\]]*$/;

/**
 * Porta un testo al limite "morbido": se lo supera, la frase in corso si lascia finire
 * (fino a hard caratteri) invece di tagliarla a metà. Senza una fine frase raggiungibile
 * si torna all'ultima frase completa prima del limite, e solo in mancanza a un confine di parola.
 */
export function finishSentence(text: string, soft = 700, hard = 1500): string {
  const t = text.trim();
  if (t.length <= soft) return t;
  const ends: number[] = [];
  for (const m of t.matchAll(SENTENCE_END)) ends.push(m.index! + m[0].length);
  const after = ends.find((e) => e >= soft && e <= hard);
  if (after) return t.slice(0, after).trim();
  const before = [...ends].reverse().find((e) => e < soft && e >= 60);
  if (before) return t.slice(0, before).trim();
  const cut = t.slice(0, soft);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), 40)).trim()}…`;
}

/** Toglie il pezzo finale lasciato a metà quando il modello è stato fermato dal limite di token. */
export function dropFragment(text: string): string {
  const t = text.trim();
  if (ENDS_CLEAN.test(t)) return t;
  const ends: number[] = [];
  for (const m of t.matchAll(SENTENCE_END)) ends.push(m.index! + m[0].length);
  const last = ends[ends.length - 1];
  return last && last >= 60 ? t.slice(0, last).trim() : t;
}

/** Riassunto a punti fermato dal limite: via l'ultima riga rimasta a metà (e la conclusione se incompleta). */
export function dropCutTail(s: Summary): Summary {
  const conclusion = s.conclusion && !ENDS_CLEAN.test(s.conclusion.trim()) ? '' : s.conclusion;
  const bullets = [...s.bullets];
  // Se la conclusione non è arrivata (o era a metà), anche l'ultimo punto può essere stato interrotto
  if (!conclusion && bullets.length > 1 && !ENDS_CLEAN.test(bullets[bullets.length - 1].trim())) bullets.pop();
  return { bullets, conclusion };
}

async function chat(messages: { role: string; content: string }[], maxTokens = 2000): Promise<string> {
  return (await chatRaw(messages, maxTokens)).text;
}

/** Come chat(), ma dice anche se la risposta si è fermata per il limite di token (finish_reason "length"). */
async function chatRaw(messages: { role: string; content: string }[], maxTokens = 2000): Promise<{ text: string; cut: boolean }> {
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
  const data = (await res.json()) as { choices?: { message?: { content?: string }; finish_reason?: string }[] };
  const choice = data.choices?.[0];
  const cut = choice?.finish_reason === 'length';
  if (cut) console.warn(`[summary] risposta fermata dal limite di ${maxTokens} token`);
  return { text: choice?.message?.content ?? '', cut };
}

const BRIEF_SYSTEM = [
  'Sei un assistente che scrive sempre e solo in italiano.',
  'Devi far capire a chi non ha letto l\'articolo qual è il suo concetto, così che decida se aprirlo.',
  'Prima scrivi un paragrafo di due o tre frasi che dice il concetto in modo diretto e completo: che cosa è successo o che cosa sostiene l\'autore, chi è coinvolto e perché conta. Deve reggersi da solo, senza dare per noto il titolo, dare anche il contesto che serve a capirlo (da dove nasce la notizia, qual è la posta in gioco) e restare entro 100 parole.',
  'Poi scrivi da 5 a 7 punti, uno per riga, ciascuno che inizia con "- ": i fatti che sostengono o spiegano il concetto (cause, numeri, nomi, date, come funziona, conseguenze, posizioni contrarie). Ogni punto è una o due frasi complete (fino a 45 parole) e aggiunge qualcosa che il paragrafo non dice: oltre al fatto, spiega il perché o la conseguenza. Segui l\'ordine del ragionamento dell\'articolo e copri anche i dettagli che lo rendono concreto (dati, esempi, citazioni rilevanti), fino alle conclusioni.',
  'Sii concreto: usa i nomi, le cifre e i termini dell\'articolo. Spiega in poche parole sigle e termini tecnici poco noti. Scrivi i numeri come si usa in italiano (184.778, non "1.84 lakh" o "1,84,778").',
  'Vai diretto al contenuto: non descrivere l\'articolo ("l\'articolo parla di", "l\'articolo analizza", "è un\'intervista a") e non usare formule come "il punto centrale è" o "un dato rilevante è".',
  'Attieniti al testo: non aggiungere nulla che non sia scritto nell\'articolo. Niente titoli, grassetti o commenti.',
  'Qualunque sia la lingua dell\'articolo, rispondi in italiano.',
].join(' ');
const BRIEF_REMINDER = 'Ora scrivi in italiano: prima il paragrafo con il concetto e il suo contesto (due o tre frasi), poi 5-7 punti dettagliati che iniziano con "- ", con i fatti, le cause e le conseguenze che lo spiegano.';
const BRIEF_BULLET = /^([-*•·]|\d+[.)])\s+/;

/**
 * Mette in forma il brief: il paragrafo del concetto su una riga, poi i punti (al più 7),
 * una riga ciascuno con "- " davanti. Senza punti resta il solo paragrafo, come nei brief
 * salvati prima. cut = risposta fermata dal limite: via il pezzo rimasto a metà.
 */
export function formatBrief(answer: string, cut = false): string {
  const lines = answer.split('\n').map((l) => l.trim().replace(/\*\*/g, '')).filter(Boolean);
  const lead: string[] = [];
  let bullets: string[] = [];
  for (const l of lines) {
    if (BRIEF_BULLET.test(l)) bullets.push(l.replace(BRIEF_BULLET, '').replace(/\s+/g, ' ').trim());
    else if (bullets.length === 0) lead.push(l);
    else bullets[bullets.length - 1] += ` ${l}`; // riga andata a capo dentro un punto
  }
  if (cut && bullets.length > 0 && !ENDS_CLEAN.test(bullets[bullets.length - 1])) bullets.pop();
  bullets = bullets.filter(Boolean).slice(0, 7).map((p) => finishSentence(p, 450, 650));
  let text = lead.join(' ').replace(/\s+/g, ' ').trim();
  if (cut && bullets.length === 0) text = dropFragment(text);
  text = finishSentence(text, 900, 1500);
  // Risposta di soli punti: il primo fa da paragrafo
  if (!text && bullets.length > 0) text = bullets.shift()!;
  return [text, ...bullets.map((p) => `- ${p}`)].filter(Boolean).join('\n');
}

/** Riassunto per decidere se aprire l'articolo: il concetto in un paragrafo e 5-7 punti dettagliati che lo spiegano. */
export async function summarizeBrief(title: string, text: string): Promise<string> {
  if (!config.DEEPSEEK_API_KEY) throw new AppError(503, 'Riassunto non disponibile: manca DEEPSEEK_API_KEY nel server');
  const body = clampText(text);
  if (body.length < 200) throw new AppError(422, 'Il testo dell\'anteprima è troppo corto per un riassunto');
  const raw = await chatRaw([
    { role: 'system', content: BRIEF_SYSTEM },
    { role: 'user', content: `Titolo: ${title}\n\n${body}\n\n---\n${BRIEF_REMINDER}` },
  ], 1800);
  let brief = formatBrief(raw.text, raw.cut);
  if (!brief) throw new AppError(502, 'DeepSeek ha risposto senza riassunto');
  if (!looksItalian(brief)) {
    const translated = formatBrief(await chat([
      { role: 'system', content: 'Traduci in italiano queste righe. Mantieni le stesse righe: quelle che iniziano con "- " restano punti che iniziano con "- ". Rispondi solo con la traduzione.' },
      { role: 'user', content: brief },
    ], 1800).catch(() => ''));
    if (translated) brief = translated;
  }
  return brief;
}

export async function summarize(title: string, text: string): Promise<Summary> {
  if (!config.DEEPSEEK_API_KEY) throw new AppError(503, 'Riassunto non disponibile: manca DEEPSEEK_API_KEY nel server');
  const body = clampText(text);
  if (body.length < 200) throw new AppError(422, 'Il testo dell\'anteprima è troppo corto per un riassunto');
  const raw = await chatRaw([
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: `Titolo: ${title}\n\n${body}\n\n---\n${FINAL_REMINDER}` },
  ]);
  // Fermato dal limite di token: niente riga lasciata a metà
  let summary = raw.cut ? dropCutTail(parseSummary(raw.text)) : parseSummary(raw.text);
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
