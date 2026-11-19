/**
 * Traduzione nel browser con il servizio pubblico di Google Traduttore (lo stesso dei
 * traduttori delle pagine): niente chiave, niente passaggi dal server di Linko.
 * Accetta più testi per richiesta e li restituisce nello stesso ordine.
 */
const ENDPOINT = 'https://translate.googleapis.com/translate_a/t';
// Corpo della richiesta: oltre qualche migliaio di caratteri il servizio risponde con errore
const MAX_CHARS = 4000;

export interface Translated {
  texts: string[];
  /** Lingua riconosciuta del primo testo (es. "en"). */
  from: string | null;
  /** Lingua riconosciuta di ogni testo, nello stesso ordine (null = non indicata dal servizio). */
  langs: (string | null)[];
}

async function translateBatch(texts: string[], to: string): Promise<Translated> {
  const body = new URLSearchParams();
  for (const t of texts) body.append('q', t);
  // Corpo form-urlencoded: richiesta "semplice", senza preflight CORS
  const res = await fetch(`${ENDPOINT}?client=gtx&sl=auto&tl=${encodeURIComponent(to)}`, { method: 'POST', body });
  if (!res.ok) throw new Error(`il traduttore risponde HTTP ${res.status}`);
  const data: unknown = await res.json();
  // Di solito una riga per testo: [["traduzione","en"], …]. Con lingua già uguale può
  // arrivare ["traduzione", …]; per sicurezza si accetta anche una riga sola non racchiusa
  const rows = Array.isArray(data) && data.length === texts.length ? data : [data];
  if (!Array.isArray(rows) || rows.length !== texts.length) throw new Error('risposta del traduttore non valida');
  const langs: (string | null)[] = rows.map((r) => (Array.isArray(r) && typeof r[1] === 'string' ? r[1] : null));
  const out = rows.map((r, i) => {
    if (typeof r === 'string') return r;
    if (Array.isArray(r) && typeof r[0] === 'string') return r[0];
    return texts[i];
  });
  return { texts: out, from: langs.find((l) => l) ?? null, langs };
}

export async function translateTexts(texts: string[], to = 'it'): Promise<Translated> {
  const batches: string[][] = [];
  let size = 0;
  for (const t of texts) {
    const len = encodeURIComponent(t).length;
    if (batches.length === 0 || size + len > MAX_CHARS) { batches.push([]); size = 0; }
    batches[batches.length - 1].push(t);
    size += len;
  }
  const results = await Promise.all(batches.map((b) => translateBatch(b, to)));
  return {
    texts: results.flatMap((r) => r.texts),
    from: results.find((r) => r.from)?.from ?? null,
    langs: results.flatMap((r) => r.langs),
  };
}

// Testi da non tradurre: codice e testo preformattato
const SKIP = new Set(['CODE', 'PRE', 'SCRIPT', 'STYLE', 'KBD', 'SAMP']);

/**
 * Traduce i testi di un frammento HTML lasciando com'è il resto (link, immagini,
 * formattazione). Si sostituisce solo il contenuto dei nodi di testo: l'HTML
 * ripulito dal backend non acquista nuovi elementi né attributi.
 */
export async function translateHtml(html: string, to = 'it'): Promise<{ html: string; from: string | null }> {
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
  const nodes: Text[] = [];
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => {
      for (let p = n.parentElement; p && p !== doc.body; p = p.parentElement) if (SKIP.has(p.tagName)) return NodeFilter.FILTER_REJECT;
      return /\p{L}/u.test(n.nodeValue ?? '') ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
    },
  });
  for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n as Text);
  if (nodes.length === 0) return { html, from: null };
  const { texts, from } = await translateTexts(nodes.map((n) => n.nodeValue!.trim()), to);
  nodes.forEach((n, i) => {
    // Gli spazi ai bordi separano il testo dagli elementi vicini: si conservano
    const [, lead, , trail] = n.nodeValue!.match(/^(\s*)([\s\S]*?)(\s*)$/)!;
    n.nodeValue = `${lead}${texts[i]}${trail}`;
  });
  return { html: doc.body.innerHTML, from };
}

// Ricerca: la frase anche in inglese (quasi tutti i titoli lo sono). '' = già inglese o non serve
const queryAlts = new Map<string, string>();
export async function withEnglish<T extends { q?: string }>(query: T): Promise<T & { qAlt?: string }> {
  const q = query.q;
  if (!q || /["“«]/.test(q)) return query; // tra virgolette vale il testo scritto
  if (!queryAlts.has(q)) {
    try {
      const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 2000));
      const { texts, langs } = await Promise.race([translateTexts([q], 'en'), timeout]);
      const tr = texts[0]?.trim() ?? '';
      queryAlts.set(q, langs[0]?.startsWith('en') || tr.toLowerCase() === q.toLowerCase() ? '' : tr);
    } catch {
      return query; // traduttore non raggiungibile: si cerca solo la frase scritta, si riprova la prossima volta
    }
  }
  const alt = queryAlts.get(q);
  return alt ? { ...query, qAlt: alt } : query;
}
