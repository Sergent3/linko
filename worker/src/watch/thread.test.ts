import { describe, expect, it } from 'vitest';
import { latestUrl, parseThread, previousPageUrl, threadBase } from './thread';

const post = (id: number, author: string, body: string, time = '2026-10-12T10:00:00+0200') => `
  <article class="message message--post js-post" data-author="${author}" data-content="post-${id}" id="js-post-${id}">
    <div class="message-attribution"><time class="u-dt" datetime="${time}">oggi</time></div>
    <div class="message-body"><div class="bbWrapper">${body}</div></div>
  </article>`;

const PAGE = `<html><head><title>Italian Babes Megathread | Page 12 | Forum</title></head><body>
  <h1 class="p-title-value">Italian Babes Megathread</h1>
  ${post(101, 'mario', 'Ciao a tutti, <blockquote>citazione da ignorare</blockquote> ecco le nuove foto')}
  ${post(102, 'luigi', '<img src="a.jpg"><img src="b.jpg">')}
</body></html>`;

describe('threadBase', () => {
  it('riconosce i thread XenForo con e senza slug, pagina o ancora', () => {
    expect(threadBase('https://simpcity.cr/threads/italian-babes-megathread.133162')).toBe('https://simpcity.cr/threads/italian-babes-megathread.133162');
    expect(threadBase('https://simpcity.cr/threads/italian-babes-megathread.133162/page-12#post-9')).toBe('https://simpcity.cr/threads/italian-babes-megathread.133162');
    expect(threadBase('https://forum.example.org/community/threads/133162/')).toBe('https://forum.example.org/community/threads/133162');
  });
  it('non confonde altre pagine', () => {
    expect(threadBase('https://simpcity.cr/')).toBeNull();
    expect(threadBase('https://simpcity.cr/forums/italian.12/')).toBeNull();
    expect(threadBase('https://example.org/threads-guide')).toBeNull();
  });
  it('latestUrl punta all\'ultima pagina', () => {
    expect(latestUrl('https://simpcity.cr/threads/x.1')).toBe('https://simpcity.cr/threads/x.1/latest');
  });
});

describe('parseThread', () => {
  it('estrae i post con permalink stabile, autore, testo e data', () => {
    const t = parseThread(PAGE, 'https://simpcity.cr/threads/italian-babes-megathread.133162/page-12')!;
    expect(t.title).toBe('Italian Babes Megathread');
    expect(t.posts).toHaveLength(2);
    expect(t.posts[0]).toEqual({
      url: 'https://simpcity.cr/threads/italian-babes-megathread.133162/post-101',
      title: 'mario: Ciao a tutti, ecco le nuove foto',
      publishedAt: '2026-10-12T08:00:00.000Z',
    });
  });
  it('per i post con sole immagini descrive i contenuti', () => {
    const t = parseThread(PAGE, 'https://simpcity.cr/threads/x.1/')!;
    expect(t.posts[1].title).toBe('luigi: 2 contenuti multimediali o link');
  });
  it('salva la prima immagine vera, anche relativa o in data-src, e salta le emoticon', () => {
    const html = `<html><body><h1 class="p-title-value">T</h1>
      ${post(7, 'anna', '<img class="smilie" src="/smilies/smile.png"><img src="data:image/gif;base64,R0" data-src="/data/attachments/0/9.jpg">')}
      ${post(8, 'bea', '<img width="16" height="16" src="https://cdn.example/dot.gif"><blockquote><img src="https://cdn.example/quoted.jpg"></blockquote>solo testo')}
    </body></html>`;
    const t = parseThread(html, 'https://forum.example/threads/t.7/page-2')!;
    expect(t.posts[0].image).toBe('https://forum.example/data/attachments/0/9.jpg');
    expect(t.posts[1].image).toBeUndefined();
  });
  it('null se la pagina non ha post (es. login richiesto) o non è un thread', () => {
    expect(parseThread('<html><body>Devi accedere</body></html>', 'https://simpcity.cr/threads/x.1/')).toBeNull();
    expect(parseThread(PAGE, 'https://simpcity.cr/')).toBeNull();
  });
});

describe('previousPageUrl', () => {
  it('dalla pagina N alla N-1, e dalla 2 alla prima', () => {
    expect(previousPageUrl('https://forum.example/threads/nome.123/page-12')).toBe('https://forum.example/threads/nome.123/page-11');
    expect(previousPageUrl('https://forum.example/threads/nome.123/page-12#post-9')).toBe('https://forum.example/threads/nome.123/page-11');
    expect(previousPageUrl('https://forum.example/threads/nome.123/page-2')).toBe('https://forum.example/threads/nome.123/');
  });
  it('prima pagina o indirizzo che non è una discussione: nessuna', () => {
    expect(previousPageUrl('https://forum.example/threads/nome.123/')).toBeNull();
    expect(previousPageUrl('https://forum.example/forums/sezione.4/page-3')).toBeNull();
  });
});
