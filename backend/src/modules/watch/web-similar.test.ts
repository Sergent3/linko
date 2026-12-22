import { describe, expect, it, vi } from 'vitest';

vi.mock('../../config', () => ({ config: { SEARXNG_URL: 'http://searxng:8080', DEEPSEEK_BASE_URL: 'https://api.deepseek.com' } }));
vi.mock('../../lib/redis', () => ({ redis: {} }));
import { feedLinks, parseSites, publicUrl } from './web-similar';

describe('publicUrl', () => {
  it('accetta siti pubblici, rifiuta indirizzi interni', () => {
    expect(publicUrl('https://www.navalnews.com/')?.hostname).toBe('www.navalnews.com');
    for (const bad of ['http://localhost:3001', 'http://searxng:8080', 'http://10.0.0.5/', 'http://192.168.1.1', 'http://127.0.0.1', 'ftp://example.com', 'http://user:pw@example.com']) {
      expect(publicUrl(bad)).toBeNull();
    }
  });
});

describe('parseSites', () => {
  it('tiene i siti validi, senza doppioni', () => {
    const sites = parseSites(JSON.stringify({ sites: [
      { name: 'Naval News', url: 'https://www.navalnews.com', why: 'Marine militari' },
      { name: 'Doppione', url: 'https://navalnews.com/x', why: '' },
      { name: 'Interno', url: 'http://localhost', why: '' },
      { name: 'USNI', url: 'news.usni.org', why: 'US Navy' },
    ] }));
    expect(sites.map((s) => s.name)).toEqual(['Naval News', 'USNI']);
    expect(sites[1].url).toBe('https://news.usni.org/');
  });
  it('risposta non valida: nessun sito', () => {
    expect(parseSites('non json')).toEqual([]);
  });
});

describe('feedLinks', () => {
  it('trova i feed dichiarati', () => {
    const html = '<link rel="alternate" type="application/rss+xml" href="/feed/"><link rel="stylesheet" href="/a.css"><link type="application/atom+xml" rel="alternate" href="https://x.org/atom.xml">';
    expect(feedLinks(html, 'https://x.org/')).toEqual(['https://x.org/feed/', 'https://x.org/atom.xml']);
  });
});

describe("parseJudgement", () => {
  it("tiene solo fatto/tema con indici validi", async () => {
    const { parseJudgement } = await import("./web-similar");
    const m = parseJudgement(JSON.stringify({ items: [{ i: 0, rel: "fatto" }, { i: 2, rel: "tema" }, { i: 9, rel: "fatto" }, { i: 1, rel: "no" }] }), 3)!;
    expect([...m]).toEqual([[0, "fatto"], [2, "tema"]]);
    expect(parseJudgement("x", 3)).toBeNull();
  });
});

describe("feedEntries", () => {
  it("legge RSS e Atom", async () => {
    const { feedEntries } = await import("./web-similar");
    const rss = '<rss><channel><item><title><![CDATA[Uno &amp; due]]></title><link>https://a.org/1</link><pubDate>Mon, 07 Dec 2026 10:00:00 GMT</pubDate></item><item><title>Due</title><link>/2</link></item></channel></rss>';
    expect(feedEntries(rss, "https://a.org/feed")).toEqual([
      { title: "Uno & due", url: "https://a.org/1", publishedAt: "2026-12-07T10:00:00.000Z" },
      { title: "Due", url: "https://a.org/2", publishedAt: null },
    ]);
    const atom = '<feed><entry><title type="html">Tre</title><link rel="alternate" href="https://b.org/3"/><updated>2026-12-01T00:00:00Z</updated></entry></feed>';
    expect(feedEntries(atom, "https://b.org/")[0]).toEqual({ title: "Tre", url: "https://b.org/3", publishedAt: "2026-12-01T00:00:00.000Z" });
  });
});
