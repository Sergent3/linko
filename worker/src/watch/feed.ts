/**
 * Feed RSS 2.0, RSS 1.0 (RDF) e Atom: lettura e scoperta.
 */

import * as cheerio from 'cheerio';
import type { AnyNode } from 'domhandler';
import { paperOf, type Paper } from './paper';

export interface FeedItem {
  title: string;
  url: string;
  publishedAt?: string;
  /** Categorie del feed: usate dai termini #tag del filtro. */
  tags: string[];
  /** Identificativo stabile: guid/id se presente, altrimenti l'URL. */
  key: string;
  /** Copertina ricavata dal feed (enclosure/media/itunes o primo <img> del contenuto), assoluta. */
  image?: string;
  /** Paper accademico, se la voce porta abstract e (per le fonti note) un PDF. */
  paper?: Paper;
}

export interface ParsedFeed {
  title: string;
  items: FeedItem[];
}

/** Percorsi comuni da provare quando la pagina non dichiara un feed. */
export const COMMON_FEED_PATHS = ['/feed', '/rss', '/feed.xml', '/rss.xml', '/atom.xml', '/index.xml', '/feeds/posts/default'];

const MAX_ITEMS = 200;

function clean(s: string | undefined): string {
  return (s ?? '').replace(/\s+/g, ' ').trim();
}

function toIso(s: string | undefined): string | undefined {
  if (!s) return undefined;
  const t = Date.parse(s.trim());
  return Number.isNaN(t) ? undefined : new Date(t).toISOString();
}

function absolute(href: string | undefined, base: string): string | null {
  if (!href) return null;
  try {
    const u = new URL(href.trim(), base);
    return ['http:', 'https:'].includes(u.protocol) ? u.toString() : null;
  } catch {
    return null;
  }
}

/** true se il contenuto è un feed (e non una pagina HTML). */
export function looksLikeFeed(body: string): boolean {
  return /<(rss|feed|rdf:RDF)[\s>]/i.test(body.slice(0, 3_000));
}

/** Testo decodificato: i titoli nei feed sono spesso HTML con entità. */
function decodeHtml(s: string): string {
  return clean(cheerio.load(`<p>${s}</p>`)('p').text());
}

/**
 * Titolo per i post senza titolo (Mastodon, Bluesky): l'inizio del testo, fino a ~140 caratteri
 * a fine parola. Il "RE: <link>" delle citazioni non conta.
 */
export function postTitle(html: string): string {
  const $ = cheerio.load(`<div>${html.replace(/<br\s*\/?>|<\/p>/gi, ' ')}</div>`);
  const text = clean($('div').first().text()).replace(/^RE:\s*\S+\s*/i, '');
  if (text.length <= 140) return text;
  const cut = text.slice(0, 140);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), 80))}…`;
}

const IMG_EXT = /\.(jpe?g|png|webp|gif|avif)(?:[?#]|$)/i;

/** Decodifica le entità ampersand (&amp;, &#38;, &#038;, &#x26;) comuni negli URL presi da content:encoded. */
function decodeAmp(u: string): string {
  return u.replace(/&(?:amp|#0*38|#x0*26);/gi, '&');
}

/**
 * Copertina di una voce del feed: enclosure immagine, Media RSS (media:content/thumbnail),
 * itunes:image, oppure il primo <img> dentro content:encoded/description/summary.
 * Restituisce un URL assoluto http(s), o undefined.
 */
function entryImage($: cheerio.CheerioAPI, el: AnyNode, baseUrl: string): string | undefined {
  const $e = $(el);
  let raw: string | undefined;
  // enclosure (RSS) e link rel="enclosure" (Atom), solo se di tipo immagine
  $e.children('enclosure, link[rel="enclosure"]').each((_, c) => {
    if (raw) return;
    const type = ($(c).attr('type') ?? '').toLowerCase();
    const u = $(c).attr('url') ?? $(c).attr('href');
    if (u && (type.startsWith('image') || IMG_EXT.test(u))) raw = u;
  });
  // Media RSS: media:content (anche dentro media:group) e media:thumbnail
  if (!raw) {
    $e.find('media\\:content, media\\:thumbnail').each((_, c) => {
      if (raw) return;
      const type = ($(c).attr('type') ?? '').toLowerCase();
      const medium = ($(c).attr('medium') ?? '').toLowerCase();
      const u = $(c).attr('url');
      if (u && (medium === 'image' || type.startsWith('image') || IMG_EXT.test(u) || !type)) raw = u;
    });
  }
  // itunes:image
  if (!raw) raw = $e.find('itunes\\:image').first().attr('href');
  // Primo <img> nel contenuto HTML della voce
  if (!raw) {
    const html = $e.children('content\\:encoded').first().text()
      || $e.children('description').first().text()
      || $e.children('summary').first().text()
      || $e.children('content').first().text();
    const m = html.match(/<img[^>]+src=["']([^"']+)["']/i);
    if (m) raw = m[1];
  }
  return raw ? (absolute(decodeAmp(raw), baseUrl) ?? undefined) : undefined;
}

/** Legge un feed. Restituisce null se il contenuto non è un feed riconosciuto. */
export function parseFeed(xml: string, baseUrl: string): ParsedFeed | null {
  if (!looksLikeFeed(xml)) return null;
  const $ = cheerio.load(xml, { xml: true });

  const isAtom = $('feed').length > 0;
  const entries = isAtom ? $('feed > entry') : $('item');
  const feedTitle = decodeHtml(isAtom ? $('feed > title').first().text() : $('channel > title').first().text());

  const items: FeedItem[] = [];
  const seen = new Set<string>();
  entries.slice(0, MAX_ITEMS).each((_, el) => {
    const $e = $(el);
    let url: string | null;
    let key: string;
    let date: string | undefined;
    let tags: string[];

    if (isAtom) {
      // Preferisce rel="alternate" (o senza rel) rispetto a self/edit/replies
      const link =
        $e.children('link[rel="alternate"]').first().attr('href') ??
        $e.children('link:not([rel])').first().attr('href') ??
        $e.children('link').first().attr('href');
      url = absolute(link, baseUrl);
      key = clean($e.children('id').first().text()) || url || '';
      date = toIso($e.children('updated').first().text()) ?? toIso($e.children('published').first().text());
      tags = $e.children('category').map((_, c) => clean($(c).attr('term') ?? $(c).text())).get();
    } else {
      url = absolute(clean($e.children('link').first().text()) || $e.children('link').first().attr('href'), baseUrl);
      key = clean($e.children('guid').first().text()) || url || '';
      date = toIso($e.children('pubDate').first().text()) ?? toIso($e.children('dc\\:date').first().text());
      tags = $e.children('category').map((_, c) => clean($(c).text())).get();
    }

    const rawBody = $e.children('summary').first().text()
      || $e.children('description').first().text()
      || $e.children('content').first().text();
    // Mastodon e Bluesky: post senza titolo, si usa l'inizio del testo
    const title = decodeHtml($e.children('title').first().text()).replace(/^\[[a-z]+-\d+\]\s*/i, '') || postTitle(rawBody);
    if (!url || !title || seen.has(key)) return;
    seen.add(key);
    const image = entryImage($, el, url);
    const description = decodeHtml(rawBody);
    const authors = $e.children('author').map((_, a) => decodeHtml($(a).children('name').text() || $(a).text())).get();
    const creator = decodeHtml($e.children('dc\\:creator').first().text());
    if (creator && !/announce/i.test(creator)) authors.push(creator);
    const pdfUrls: string[] = [];
    $e.find('link, enclosure').each((__, c) => {
      const type = ($(c).attr('type') ?? '').toLowerCase();
      const label = ($(c).attr('title') ?? '').toLowerCase();
      const href = $(c).attr('href') ?? $(c).attr('url');
      if (href && (type === 'application/pdf' || label === 'pdf' || /\.pdf(?:$|[?#])/i.test(href))) {
        const abs = absolute(href, url);
        if (abs) pdfUrls.push(abs);
      }
    });
    const paper = paperOf({ url, tags, description, authors, pdfUrls }) ?? undefined;
    items.push({
      title: title.slice(0, 300), url, ...(date && { publishedAt: date }), tags: tags.filter(Boolean), key,
      ...(image && { image }),
      ...(paper && { paper }),
    });
  });

  return { title: feedTitle, items };
}

// ── Testo completo di una voce ────────────────────────────────────────────────

export interface FeedEntryContent {
  title: string;
  /** HTML grezzo dell'articolo, preso dal feed (il backend lo ripulisce prima di mostrarlo). */
  html: string;
  author?: string;
  publishedAt?: string;
  image?: string;
}

/** Sotto questa soglia il feed porta un estratto, non l'articolo: meglio la pagina vera. */
export const MIN_FEED_BODY_CHARS = 400;

/** Chiusure tipiche di un estratto troncato ("[…]", "Leggi tutto", "Read more"). */
const TRUNCATED_TAIL = /(?:\[\s*(?:…|\.{3}|&#8230;)\s*\]|…|\.{3}|read more|continue reading|continua a leggere|leggi tutto|leggi il resto|leggi l['’]articolo)\s*[»>\]]*\s*$/i;

/** Riga di coda che WordPress aggiunge ai feed: «The post X appeared first on Y», «L'articolo X proviene da Y». */
const FEED_FOOTER = /(?:appeared first on|proviene da|è apparso per primo su|è stato pubblicato (?:prima )?su|first appeared on)/i;

/** Forma confrontabile di un indirizzo: senza #frammento, "/" finale e maiuscole. */
function sameUrlKey(u: string): string {
  try {
    const x = new URL(u);
    return `${x.origin}${x.pathname.replace(/\/+$/, '')}${x.search}`.toLowerCase();
  } catch {
    return u.replace(/[#/]+$/, '').toLowerCase();
  }
}

/**
 * Testo completo di un articolo preso dal suo feed (content:encoded in RSS, content in Atom):
 * serve per i siti che bloccano il server sulle pagine ma lasciano leggere il feed.
 * null se la voce non c'è, se porta solo un estratto o se il testo è troncato.
 */
export function feedEntryContent(xml: string, baseUrl: string, targetUrl: string): FeedEntryContent | null {
  if (!looksLikeFeed(xml)) return null;
  const $ = cheerio.load(xml, { xml: true });
  const isAtom = $('feed').length > 0;
  const wanted = sameUrlKey(targetUrl);
  let found: FeedEntryContent | null = null;

  (isAtom ? $('feed > entry') : $('item')).slice(0, MAX_ITEMS).each((_, el) => {
    if (found) return;
    const $e = $(el);
    const link = isAtom
      ? ($e.children('link[rel="alternate"]').first().attr('href') ?? $e.children('link:not([rel])').first().attr('href') ?? $e.children('link').first().attr('href'))
      : (clean($e.children('link').first().text()) || $e.children('link').first().attr('href'));
    const url = absolute(link, baseUrl);
    if (!url || sameUrlKey(url) !== wanted) return;

    let html = $e.children('content\\:encoded').first().text() || (isAtom ? $e.children('content').first().text() : '');
    if (!html.trim()) return;
    const $body = cheerio.load(`<div id="b">${html}</div>`);
    // La riga di coda di WordPress non fa parte dell'articolo
    const last = $body('#b > p').last();
    if (last.length && FEED_FOOTER.test(last.text()) && last.text().length < 300) last.remove();
    html = $body('#b').html() ?? html;
    const text = clean($body('#b').text());
    if (text.length < MIN_FEED_BODY_CHARS || TRUNCATED_TAIL.test(text.slice(-80))) return;

    const author = decodeHtml($e.children('dc\\:creator').first().text() || $e.children('author').children('name').first().text() || $e.children('author').first().text());
    found = {
      title: decodeHtml($e.children('title').first().text()),
      html,
      ...(author && { author }),
      ...(toIso($e.children('pubDate').first().text() || $e.children('published').first().text() || $e.children('updated').first().text()) && {
        publishedAt: toIso($e.children('pubDate').first().text() || $e.children('published').first().text() || $e.children('updated').first().text()),
      }),
      ...(entryImage($, el, url) && { image: entryImage($, el, url) }),
    };
  });
  return found;
}

/** Feed dichiarati dalla pagina con <link rel="alternate" type="application/rss+xml|atom+xml">. */
export function declaredFeeds(html: string, baseUrl: string): Array<{ url: string; title: string }> {
  const $ = cheerio.load(html);
  const out: Array<{ url: string; title: string }> = [];
  $('link[rel~="alternate"]').each((_, el) => {
    const type = ($(el).attr('type') ?? '').toLowerCase();
    if (!/application\/(rss|atom)\+xml|application\/feed\+json/.test(type) || type.includes('json')) return;
    const url = absolute($(el).attr('href'), baseUrl);
    if (url && !out.some((f) => f.url === url)) out.push({ url, title: clean($(el).attr('title')) });
  });
  return out;
}

/**
 * URL da provare per trovare un feed: prima quelli dichiarati, poi i percorsi
 * comuni sulla radice del sito. Senza duplicati.
 */
export function feedCandidates(html: string, pageUrl: string, max = 6): string[] {
  const urls = declaredFeeds(html, pageUrl).map((f) => f.url);
  const origin = new URL(pageUrl).origin;
  for (const p of COMMON_FEED_PATHS) urls.push(origin + p);
  return [...new Set(urls)].slice(0, max);
}
