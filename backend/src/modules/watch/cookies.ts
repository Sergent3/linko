/**
 * Lettura dei cookie incollati dall'utente, in uno dei formati più comuni:
 *   - intestazione:  "Cookie: a=1; b=2"  oppure  "a=1; b=2"
 *   - cookies.txt (Netscape): righe separate da tab, 7 campi
 *   - JSON delle estensioni (Cookie-Editor e simili): [{ name, value, domain }]
 *   - comando curl ("Copia come cURL" degli strumenti per sviluppatori)
 * Il risultato è il valore dell'intestazione Cookie da inviare al sito.
 */

const MAX_HEADER = 8_192;
// Nome cookie secondo RFC 6265 (token): niente spazi, separatori o controlli
const NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

export class CookieInputError extends Error {}

export interface ParsedCookies {
  header: string;
  names: string[];
  /** Solo dal comando curl: lo User-Agent del browser che ha fatto la richiesta */
  userAgent?: string;
}

/** "https://www.Esempio.it/x" o "esempio.it" → "esempio.it" */
export function domainOf(input: string): string {
  const raw = input.trim().toLowerCase();
  let host: string;
  try {
    host = new URL(raw.includes('://') ? raw : `https://${raw}`).hostname;
  } catch {
    throw new CookieInputError('Dominio non valido');
  }
  host = host.replace(/^www\./, '').replace(/\.$/, '');
  if (!host.includes('.') || !/^[a-z0-9.-]+$/.test(host)) throw new CookieInputError('Dominio non valido');
  return host;
}

/** Il cookie di un file/estensione vale per questo dominio? (".esempio.it" vale anche per i sottodomini) */
function cookieDomainMatches(cookieDomain: string, domain: string): boolean {
  const d = cookieDomain.trim().toLowerCase().replace(/^\./, '').replace(/^www\./, '');
  return d === domain || domain.endsWith(`.${d}`) || d.endsWith(`.${domain}`);
}

function fromPairs(pairs: Array<[string, string]>): ParsedCookies {
  const map = new Map<string, string>();
  for (const [rawName, rawValue] of pairs) {
    const name = rawName.trim();
    const value = rawValue.trim();
    if (!name) continue;
    if (!NAME_RE.test(name)) throw new CookieInputError(`Nome di cookie non valido: "${name.slice(0, 40)}"`);
    // Il valore non può contenere separatori o caratteri di controllo (niente header injection)
    if (/[;\r\n\u0000-\u001f\u007f]/.test(value)) throw new CookieInputError(`Valore non valido nel cookie "${name}"`);
    map.set(name, value);
  }
  if (map.size === 0) throw new CookieInputError('Nessun cookie trovato nel testo incollato');
  const header = [...map].map(([n, v]) => `${n}=${v}`).join('; ');
  if (header.length > MAX_HEADER) throw new CookieInputError('Cookie troppo lunghi (massimo 8 KB)');
  return { header, names: [...map.keys()] };
}

const ANSI_ESCAPES: Record<string, string> = { n: '\n', r: '\r', t: '\t' };

/** Divide un comando in argomenti come la shell: virgolette, $'…', backslash e righe spezzate con \ */
function shellWords(command: string): string[] {
  const words: string[] = [];
  let word = '';
  let started = false;
  let i = 0;
  const unterminated = () => new CookieInputError('Comando curl incompleto: ricopialo per intero');

  while (i < command.length) {
    const c = command[i];
    if (/\s/.test(c)) {
      if (started) words.push(word);
      word = '';
      started = false;
      i++;
    } else if (c === '\\') {
      if (i + 1 >= command.length) throw unterminated();
      const next = command[i + 1];
      if (next === '\r' && command[i + 2] === '\n') i += 3;
      else if (next === '\n') i += 2;
      else { word += next; started = true; i += 2; }
    } else if (c === "'") {
      const end = command.indexOf("'", i + 1);
      if (end === -1) throw unterminated();
      word += command.slice(i + 1, end);
      started = true;
      i = end + 1;
    } else if (c === '"' || (c === '$' && command[i + 1] === "'")) {
      // Tra "…" il backslash vale per pochi caratteri, in $'…' introduce le sequenze di escape
      const ansi = c === '$';
      const quote = ansi ? "'" : '"';
      i += ansi ? 2 : 1;
      for (;;) {
        if (i >= command.length) throw unterminated();
        const q = command[i];
        if (q === quote) break;
        if (q !== '\\') { word += q; i++; continue; }
        const e = command[i + 1];
        if (e === undefined) throw unterminated();
        if (ansi && e === 'x') {
          const hex = /^[0-9a-f]{1,2}/i.exec(command.slice(i + 2))?.[0] ?? '';
          word += String.fromCharCode(parseInt(hex || '0', 16));
          i += 2 + hex.length;
        } else if (ansi && e === 'u') {
          const hex = /^[0-9a-f]{1,4}/i.exec(command.slice(i + 2))?.[0] ?? '';
          word += String.fromCharCode(parseInt(hex || '0', 16));
          i += 2 + hex.length;
        } else {
          if (ansi) word += ANSI_ESCAPES[e] ?? e;
          else if ('"\\$`'.includes(e)) word += e;
          else if (e !== '\n') word += `\\${e}`;
          i += 2;
        }
      }
      started = true;
      i++;
    } else {
      word += c;
      started = true;
      i++;
    }
  }
  if (started) words.push(word);
  return words;
}

/** Comando curl: cookie da -b/--cookie e -H "cookie: …", User-Agent da -A o -H, indirizzo per il controllo del sito */
function parseCurl(text: string, domain: string): ParsedCookies {
  // "Copia come cURL (cmd)" di Windows: ^ fa da carattere di escape
  const command = /\s\^"/.test(text) ? text.replace(/\^([\s\S])/g, '$1') : text;
  const words = shellWords(command).slice(1);

  const cookies: string[] = [];
  let userAgent: string | undefined;
  let url = words.find((w) => /^https?:\/\//i.test(w));
  words.forEach((word, i) => {
    const value = words[i + 1] ?? '';
    if (word === '--url') url = value;
    else if (word === '-A' || word === '--user-agent') userAgent = value;
    // Senza "=" il valore di -b è il nome di un file di cookie, che qui non esiste
    else if ((word === '-b' || word === '--cookie') && value.includes('=')) cookies.push(value);
    else if (word === '-H' || word === '--header') {
      const colon = value.indexOf(':');
      const name = value.slice(0, Math.max(colon, 0)).trim().toLowerCase();
      if (name === 'cookie') cookies.push(value.slice(colon + 1));
      else if (name === 'user-agent') userAgent = value.slice(colon + 1).trim();
    }
  });

  if (url) {
    let host: string;
    try { host = new URL(url).hostname; } catch { throw new CookieInputError('Indirizzo non valido nel comando curl'); }
    if (!cookieDomainMatches(host, domain)) throw new CookieInputError(`Il comando curl è per ${host}, non per ${domain}`);
  }
  if (cookies.length === 0) throw new CookieInputError('Nel comando curl non ci sono cookie: copialo da una richiesta fatta dopo il login');

  const parsed = parseCookieInput(cookies.join('; '), domain);
  return userAgent ? { ...parsed, userAgent } : parsed;
}

export function parseCookieInput(input: string, domain: string): ParsedCookies {
  const text = input.trim();
  if (!text) throw new CookieInputError('Incolla i cookie del sito');

  if (/^curl(\.exe)?\s/i.test(text)) return parseCurl(text, domain);

  // JSON delle estensioni
  if (text.startsWith('[') || text.startsWith('{')) {
    let data: unknown;
    try { data = JSON.parse(text); } catch { throw new CookieInputError('JSON dei cookie non valido'); }
    const list = (Array.isArray(data) ? data : [data]) as Array<Record<string, unknown>>;
    const pairs = list
      .filter((c) => typeof c?.name === 'string' && typeof c?.value === 'string')
      .filter((c) => typeof c.domain !== 'string' || cookieDomainMatches(c.domain, domain))
      .map((c) => [c.name as string, c.value as string] as [string, string]);
    if (pairs.length === 0) throw new CookieInputError(`Nel JSON non ci sono cookie per ${domain}`);
    return fromPairs(pairs);
  }

  // cookies.txt (Netscape): dominio \t flag \t path \t secure \t scadenza \t nome \t valore
  // "#HttpOnly_dominio" è una riga di dati, gli altri "#" sono commenti
  const isComment = (l: string) => l.startsWith('#') && !/^#HttpOnly_/i.test(l);
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !isComment(l));
  const tabbed = lines.filter((l) => l.split('\t').length >= 7);
  if (tabbed.length > 0 && tabbed.length === lines.length) {
    const pairs = tabbed
      .map((l) => l.split('\t'))
      .filter((f) => cookieDomainMatches(f[0].replace(/^#HttpOnly_/i, ''), domain))
      .map((f) => [f[5], f.slice(6).join('\t')] as [string, string]);
    if (pairs.length === 0) throw new CookieInputError(`Nel file non ci sono cookie per ${domain}`);
    return fromPairs(pairs);
  }

  // Intestazione Cookie, anche su più righe
  const header = text.replace(/^cookie\s*:\s*/i, '').replace(/\r?\n/g, ';');
  const pairs = header
    .split(';')
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      const i = p.indexOf('=');
      if (i <= 0) throw new CookieInputError(`Formato non riconosciuto vicino a "${p.slice(0, 30)}"`);
      return [p.slice(0, i), p.slice(i + 1)] as [string, string];
    });
  return fromPairs(pairs);
}

/** User-Agent facoltativo: una sola riga, lunghezza ragionevole. */
export function cleanUserAgent(ua: string | undefined): string | null {
  const v = (ua ?? '').trim();
  if (!v) return null;
  if (v.length > 512 || /[\r\n\u0000-\u001f\u007f]/.test(v)) throw new CookieInputError('User-Agent non valido');
  return v;
}
