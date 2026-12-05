import { describe, expect, it } from 'vitest';
import { extractContent, firstUsefulImage } from './content';
import * as cheerio from 'cheerio';

const THREAD = `<html><head><title>Thread | Forum</title></head><body>
  <h1 class="p-title-value">Italian Babes Megathread</h1>
  <article class="message" data-author="mario" data-content="post-101" id="js-post-101">
    <time datetime="2026-10-12T10:00:00+0200"></time>
    <div class="message-body"><div class="bbWrapper">Primo <img src="data:image/gif;base64,R0" data-src="https://img.example/a.jpg"></div></div>
  </article>
  <article class="message" data-author="luigi" data-content="post-102" id="js-post-102">
    <div class="message-body"><div class="bbWrapper">
      <blockquote data-quote="mario"><div class="bbCodeBlock-title">mario said:</div>Primo</blockquote>
      Risposta <iframe src="https://video.example/embed/1"></iframe><script>x()</script>
    </div></div>
  </article>
</body></html>`;

describe('extractContent', () => {
  it('estrae il singolo post richiesto, con immagini differite e iframe come link', () => {
    const c = extractContent(THREAD, 'https://f.example/threads/x.1/page-3', 'https://f.example/threads/x.1/post-102');
    expect(c.title).toBe('Italian Babes Megathread');
    expect(c.author).toBe('luigi');
    expect(c.html).toContain('Risposta');
    expect(c.html).not.toContain('Primo <img');
    expect(c.html).toContain('data-author="mario"');
    expect(c.html).toContain('<a href="https://video.example/embed/1">Contenuto incorporato: apri</a>');
    expect(c.html).not.toContain('<script');
    const first = extractContent(THREAD, 'https://f.example/threads/x.1/page-3', 'https://f.example/threads/x.1/post-101');
    expect(first.html).toContain('src="https://img.example/a.jpg"');
    expect(first.image).toBe('https://img.example/a.jpg');
    expect(first.publishedAt).toBe('2026-10-12T08:00:00.000Z');
  });

  it('preferisce l\'allegato relativo del post al logo del forum', () => {
    const html = `<html><head><meta property="og:image" content="https://f.example/logo.png"></head><body>
      <article class="message" data-content="post-5" id="js-post-5">
        <div class="message-body"><div class="bbWrapper"><blockquote><img src="https://f.example/quoted.jpg"></blockquote><img class="bbImage" src="/attachments/foto.5/"></div></div>
      </article></body></html>`;
    const c = extractContent(html, 'https://f.example/threads/x.1/page-2', 'https://f.example/threads/x.1/post-5');
    expect(c.image).toBe('https://f.example/attachments/foto.5/');
    const $ = cheerio.load('<div><img class="emoji" src="https://f.example/e.png"><img data-lazy-src="//cdn.example/p.webp"></div>');
    expect(firstUsefulImage($, $('div'), 'https://f.example/threads/x.1/')).toBe('https://cdn.example/p.webp');
  });

  it('estrae il corpo di un articolo senza menu, condivisioni e script', () => {
    const body = 'Testo del pezzo abbastanza lungo. '.repeat(12);
    const html = `<html><head><meta property="og:title" content="Titolo"><meta property="og:image" content="https://ex.org/c.jpg"></head><body>
      <nav><a href="/">Home</a></nav>
      <article><h1>Titolo</h1><p>${body}</p><div class="share">Condividi</div><script>x()</script></article>
      <footer>Copyright</footer></body></html>`;
    const c = extractContent(html, 'https://ex.org/a', 'https://ex.org/a');
    expect(c.title).toBe('Titolo');
    expect(c.image).toBe('https://ex.org/c.jpg');
    expect(c.html).toContain('Testo del pezzo');
    expect(c.html).not.toMatch(/Home|Condividi|Copyright|<script|<h1/);
  });

  it('con Readability unisce i paragrafi dell\'articolo e scarta menu e barra laterale', () => {
    const p = 'Contenuto reale dell articolo con parecchie parole utili da leggere. '.repeat(6);
    const html = `<html><head><meta property="og:title" content="Pezzo"></head><body>
      <header><nav>Menu</nav></header>
      <main><article>
        <h1>Pezzo</h1>
        <p>${p}</p>
        <aside class="related"><a href="/x">Leggi anche</a></aside>
        <p>${p}</p>
      </article></main>
      <div class="social">Seguici</div></body></html>`;
    const c = extractContent(html, 'https://news.example/pezzo', 'https://news.example/pezzo');
    expect(c.title).toBe('Pezzo');
    expect(c.html).toContain('Contenuto reale');
    expect(c.html).not.toMatch(/Menu|Leggi anche|Seguici|<h1/);
  });

  it('su pagine forum XenForo senza post-id non usa Readability (evita il banner ospite)', () => {
    const guest = 'Welcome to the forum. You are viewing as a guest with limited access. Register now to see more. '.repeat(4);
    const post = 'Contenuto vero del primo messaggio della discussione con parecchi dettagli. '.repeat(5);
    const html = `<html><head><title>Discussione | Forum</title></head><body>
      <div class="p-body"><div class="notice">${guest}</div>
      <article class="message"><div class="message-body"><div class="bbWrapper"><p>${post}</p></div></div></article>
      </div></body></html>`;
    const c = extractContent(html, 'https://f.example/threads/x.123/', 'https://f.example/threads/x.123/');
    expect(c.html).not.toContain('readability-page-1');
    expect(c.html).not.toContain('Welcome to the forum');
    expect(c.html).toContain('Contenuto vero del primo messaggio');
  });

  it('non prova Readability su contenuto non-HTML (es. file scaricato)', () => {
    const torrentish = 'd8:announce39:http://tracker.example:8888/announce13:announce-listll39:http://tracker.example/announceee'.repeat(50);
    const c = extractContent(torrentish, 'https://x.example/file.torrent', 'https://x.example/file.torrent');
    expect(c.html).not.toContain('readability-page-1');
    expect(c.html).not.toContain('announce');
  });

  it('senza corpo leggibile usa la descrizione della pagina', () => {
    const c = extractContent('<html><head><meta name="description" content="Breve riassunto & altro"></head><body><div>x</div></body></html>', 'https://ex.org/', 'https://ex.org/');
    expect(c.html).toBe('<p>Breve riassunto &amp; altro</p>');
  });
});
