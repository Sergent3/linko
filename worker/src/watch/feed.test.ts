import { describe, expect, it } from 'vitest';
import { declaredFeeds, feedCandidates, feedEntryContent, looksLikeFeed, parseFeed } from './feed';

const RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel>
  <title>Blog &amp; Notizie</title>
  <item>
    <title>Primo articolo &lt;b&gt;importante&lt;/b&gt;</title>
    <link>https://blog.example/primo</link>
    <guid isPermaLink="false">post-1</guid>
    <pubDate>Mon, 12 Oct 2026 08:00:00 GMT</pubDate>
    <category>Docker</category><category>Linux</category>
  </item>
  <item>
    <title><![CDATA[Secondo: CDATA & co]]></title>
    <link>/secondo</link>
    <dc:date>2026-10-11T10:00:00Z</dc:date>
  </item>
  <item><title>Senza link</title></item>
  <item><title>Duplicato</title><link>https://blog.example/primo</link><guid>post-1</guid></item>
</channel></rss>`;

const ATOM = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Forum · Ultimi thread</title>
  <entry>
    <title type="html">Cluster &amp;amp; Ceph</title>
    <link rel="replies" href="https://forum.example/t/1/replies"/>
    <link rel="alternate" href="https://forum.example/t/1"/>
    <id>tag:forum.example,2026:thread-1</id>
    <updated>2026-10-12T07:30:00Z</updated>
    <category term="proxmox"/>
  </entry>
  <entry>
    <title>Solo link senza rel</title>
    <link href="/t/2"/>
    <published>2026-10-10T07:30:00Z</published>
  </entry>
</feed>`;

const RDF = `<?xml version="1.0"?>
<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/">
  <channel><title>Vecchio RSS 1.0</title></channel>
  <item><title>Elemento RDF</title><link>https://rdf.example/a</link></item>
</rdf:RDF>`;

describe('looksLikeFeed', () => {
  it('riconosce RSS, Atom e RDF ma non le pagine HTML', () => {
    expect(looksLikeFeed(RSS)).toBe(true);
    expect(looksLikeFeed(ATOM)).toBe(true);
    expect(looksLikeFeed(RDF)).toBe(true);
    expect(looksLikeFeed('<!doctype html><html><body>feed</body></html>')).toBe(false);
  });
});

describe('parseFeed', () => {
  it('RSS 2.0: titoli decodificati, link relativi, guid, date, categorie, niente duplicati', () => {
    const feed = parseFeed(RSS, 'https://blog.example/feed')!;
    expect(feed.title).toBe('Blog & Notizie');
    expect(feed.items).toEqual([
      {
        title: 'Primo articolo importante', url: 'https://blog.example/primo', key: 'post-1',
        publishedAt: '2026-10-12T08:00:00.000Z', tags: ['Docker', 'Linux'],
      },
      {
        title: 'Secondo: CDATA & co', url: 'https://blog.example/secondo', key: 'https://blog.example/secondo',
        publishedAt: '2026-10-11T10:00:00.000Z', tags: [],
      },
    ]);
  });

  it('Atom: link alternate, id come chiave, updated, category term', () => {
    const feed = parseFeed(ATOM, 'https://forum.example/forums/-/index.rss')!;
    expect(feed.title).toBe('Forum · Ultimi thread');
    expect(feed.items[0]).toEqual({
      title: 'Cluster & Ceph', url: 'https://forum.example/t/1', key: 'tag:forum.example,2026:thread-1',
      publishedAt: '2026-10-12T07:30:00.000Z', tags: ['proxmox'],
    });
    expect(feed.items[1]).toMatchObject({ url: 'https://forum.example/t/2', publishedAt: '2026-10-10T07:30:00.000Z' });
  });

  it('RSS 1.0 (RDF)', () => {
    expect(parseFeed(RDF, 'https://rdf.example/')!.items).toEqual([
      { title: 'Elemento RDF', url: 'https://rdf.example/a', key: 'https://rdf.example/a', tags: [] },
    ]);
  });

  it('contenuto non feed → null', () => {
    expect(parseFeed('<html><body>no</body></html>', 'https://x.example/')).toBeNull();
  });
});

describe('copertina dalle voci', () => {
  it('estrae immagine da enclosure, media:*, itunes e content:encoded (con entità)', () => {
    const xml = `<?xml version="1.0"?>
      <rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel>
      <title>F</title>
      <item><title>enc</title><link>https://s.example/a</link><enclosure url="https://s.example/a.jpg" type="image/jpeg"/></item>
      <item><title>media</title><link>https://s.example/b</link><media:content url="https://s.example/b.png" medium="image"/></item>
      <item><title>itunes</title><link>https://s.example/c</link><itunes:image href="https://s.example/c.webp"/></item>
      <item><title>inline</title><link>https://s.example/d</link><content:encoded>&lt;p&gt;&lt;img src="https://s.example/d.jpg?x=1&amp;#038;y=2"&gt;&lt;/p&gt;</content:encoded></item>
      <item><title>relativo</title><link>https://s.example/sez/e</link><description>&lt;img src="/img/e.png"&gt;</description></item>
      <item><title>senza</title><link>https://s.example/f</link><description>solo testo</description></item>
      </channel></rss>`;
    const feed = parseFeed(xml, 'https://s.example/');
    const img = (t: string) => feed!.items.find((i) => i.title === t)?.image;
    expect(img('enc')).toBe('https://s.example/a.jpg');
    expect(img('media')).toBe('https://s.example/b.png');
    expect(img('itunes')).toBe('https://s.example/c.webp');
    expect(img('inline')).toBe('https://s.example/d.jpg?x=1&y=2');
    expect(img('relativo')).toBe('https://s.example/img/e.png');
    expect(img('senza')).toBeUndefined();
  });
});

describe('scoperta feed', () => {
  const PAGE = `<html><head>
    <link rel="alternate" type="application/rss+xml" title="Articoli" href="/feed/">
    <link rel="alternate" type="application/atom+xml" href="https://site.example/atom.xml">
    <link rel="alternate" type="application/feed+json" href="/feed.json">
    <link rel="alternate" hreflang="en" href="/en/">
  </head><body></body></html>`;

  it('legge solo i feed RSS/Atom dichiarati, con URL assoluti', () => {
    expect(declaredFeeds(PAGE, 'https://site.example/blog/')).toEqual([
      { url: 'https://site.example/feed/', title: 'Articoli' },
      { url: 'https://site.example/atom.xml', title: '' },
    ]);
  });

  it('candidati: prima i dichiarati, poi i percorsi comuni, senza duplicati', () => {
    expect(feedCandidates(PAGE, 'https://site.example/blog/', 5)).toEqual([
      'https://site.example/feed/',
      'https://site.example/atom.xml',
      'https://site.example/feed',
      'https://site.example/rss',
      'https://site.example/feed.xml',
    ]);
  });
});

describe('post senza titolo (Mastodon, Bluesky)', () => {
  it('usa l\'inizio del testo come titolo', async () => {
    const { parseFeed, postTitle } = await import('./feed');
    const xml = `<?xml version="1.0"?><rss version="2.0"><channel><title>t</title>
      <item><guid>https://m.social/@a/1</guid><link>https://m.social/@a/1</link><pubDate>Mon, 07 Dec 2026 20:32:51 +0000</pubDate>
      <description>&lt;p&gt;The operator of South African ports declares force majeure&lt;/p&gt;&lt;p&gt;more&lt;/p&gt;</description></item>
    </channel></rss>`;
    const feed = parseFeed(xml, 'https://m.social/@a.rss');
    expect(feed?.items[0].title).toBe('The operator of South African ports declares force majeure more');
    expect(postTitle('<p>RE: <a href="x">https://x/y</a></p><p>Ciao</p>')).toBe('Ciao');
    expect(postTitle(`<p>${'parola '.repeat(40)}</p>`).endsWith('…')).toBe(true);
  });
});

describe('feedEntryContent', () => {
  const body = 'Il testo completo dell\'articolo, con molte parole utili da leggere. '.repeat(10);
  const wp = (content: string, link = 'https://sito.example/articolo-uno/') => `<?xml version="1.0"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel><title>S</title>
  <item><title>Articolo uno</title><link>${link}</link><dc:creator><![CDATA[Mario Rossi]]></dc:creator>
    <pubDate>Mon, 12 Oct 2026 08:00:00 GMT</pubDate>
    <description><![CDATA[Un breve estratto]]></description>
    <content:encoded><![CDATA[${content}]]></content:encoded></item>
</channel></rss>`;

  it('prende il testo completo da content:encoded e toglie la riga di coda di WordPress', () => {
    const xml = wp(`<p>${body}</p><p>L'articolo <a href="https://sito.example/articolo-uno/">Articolo uno</a> proviene da <a href="https://sito.example">Sito</a>.</p>`);
    const c = feedEntryContent(xml, 'https://sito.example/feed/', 'https://sito.example/articolo-uno/');
    expect(c).not.toBeNull();
    expect(c!.title).toBe('Articolo uno');
    expect(c!.author).toBe('Mario Rossi');
    expect(c!.publishedAt).toBe('2026-10-12T08:00:00.000Z');
    expect(c!.html).toContain('Il testo completo');
    expect(c!.html).not.toContain('proviene da');
  });

  it('riconosce la voce anche se l\'indirizzo cambia per la barra finale o il frammento', () => {
    const xml = wp(`<p>${body}</p>`);
    expect(feedEntryContent(xml, 'https://sito.example/feed/', 'https://sito.example/articolo-uno#commenti')).not.toBeNull();
    expect(feedEntryContent(xml, 'https://sito.example/feed/', 'https://sito.example/articolo-uno')).not.toBeNull();
    expect(feedEntryContent(xml, 'https://sito.example/feed/', 'https://sito.example/altro/')).toBeNull();
  });

  it('con un estratto breve non sostituisce la pagina', () => {
    expect(feedEntryContent(wp('<p>Solo un riassunto di poche parole.</p>'), 'https://sito.example/feed/', 'https://sito.example/articolo-uno/')).toBeNull();
  });

  it('scarta il testo troncato ("Leggi tutto", "[…]")', () => {
    expect(feedEntryContent(wp(`<p>${body}</p><p>Leggi tutto</p>`), 'https://sito.example/feed/', 'https://sito.example/articolo-uno/')).toBeNull();
    expect(feedEntryContent(wp(`<p>${body.trim()} [&#8230;]</p>`), 'https://sito.example/feed/', 'https://sito.example/articolo-uno/')).toBeNull();
  });

  it('legge anche Atom (content) e ignora ciò che non è un feed', () => {
    const atom = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>F</title>
      <entry><title>Voce</title><link rel="alternate" href="https://sito.example/voce"/><updated>2026-10-11T10:00:00Z</updated>
      <content type="html">&lt;p&gt;${body.replace(/'/g, '&#39;')}&lt;/p&gt;</content></entry></feed>`;
    const c = feedEntryContent(atom, 'https://sito.example/atom.xml', 'https://sito.example/voce');
    expect(c?.html).toContain('Il testo completo');
    expect(feedEntryContent('<html><body>no</body></html>', 'https://sito.example/', 'https://sito.example/voce')).toBeNull();
  });
});
