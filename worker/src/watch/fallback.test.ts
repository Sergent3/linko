import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../config', () => ({
  config: {
    SCRAPING_TIMEOUT_MS: 1000,
    WATCH_BLOCKED_IPS: [],
    RESIDENTIAL_PROXY_URL: 'http://user:pass@proxy.example:5000',
    TOR_SOCKS_HOST: 'tor',
    TOR_SOCKS_PORT: 9050,
  },
}));
vi.mock('dns/promises', () => ({
  default: { lookup: vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]) },
}));
const get = vi.fn();
vi.mock('axios', () => ({ default: { get: (...args: unknown[]) => get(...args) } }));

type Route = 'direct' | 'proxy' | 'tor';
const routeOf = (opts: { httpsAgent?: object }): Route => {
  const name = opts.httpsAgent?.constructor.name;
  return name === 'HttpsProxyAgent' ? 'proxy' : name === 'SocksProxyAgent' ? 'tor' : 'direct';
};
const reply = (status: number, html = '') => ({ status, headers: {}, data: Buffer.from(html) });

/** Risposte per uscita; registra l'ordine dei tentativi. */
function routes(table: Partial<Record<Route, () => unknown>>): Route[] {
  const calls: Route[] = [];
  get.mockImplementation(async (_url: string, opts: { httpsAgent?: object }) => {
    const via = routeOf(opts);
    calls.push(via);
    const r = table[via];
    if (!r) throw new Error(`uscita inattesa: ${via}`);
    return r();
  });
  return calls;
}

async function load() {
  vi.resetModules();
  vi.doMock('./browser', () => ({ browserAvailable: () => false, isChallenge: () => false, fetchWithBrowser: vi.fn() }));
  const http = await import('./http');
  const proxy = await import('./proxy');
  return { ...http, ...proxy };
}

describe('fetchPage: uscite di riserva', () => {
  beforeEach(() => { get.mockReset(); vi.spyOn(console, 'log').mockImplementation(() => {}); vi.spyOn(console, 'warn').mockImplementation(() => {}); });

  it('proxy con 407: lo mette da parte e passa a Tor', async () => {
    const { fetchPage, proxyAvailable } = await load();
    const calls = routes({ direct: () => reply(403), proxy: () => reply(407), tor: () => reply(200, 'ok') });
    const page = await fetchPage('https://sito.example/');
    expect(page.status).toBe(200);
    expect(calls).toEqual(['direct', 'proxy', 'tor']);
    expect(proxyAvailable()).toBe(false);
    // Proxy fuori uso: la richiesta successiva non lo riprova, e Tor è ricordato per il dominio
    calls.length = 0;
    await fetchPage('https://sito.example/');
    expect(calls).toEqual(['tor']);
  });

  it('dominio ricordato sul proxy: con 407 torna alla diretta', async () => {
    const { fetchPage, rememberProxy } = await load();
    rememberProxy('sito.example');
    const calls = routes({ proxy: () => reply(407), direct: () => reply(200, 'ok') });
    const page = await fetchPage('https://sito.example/');
    expect(page.status).toBe(200);
    expect(calls).toEqual(['proxy', 'direct']);
  });

  it('nessuna uscita passa: restituisce la risposta della diretta', async () => {
    const { fetchPage } = await load();
    routes({ direct: () => reply(403, 'diretta'), proxy: () => reply(403), tor: () => reply(403) });
    const page = await fetchPage('https://sito.example/');
    expect(page.status).toBe(403);
    expect(page.html).toBe('diretta');
  });

  it('dominio ricordato sul proxy: un suo 502 non nasconde la verifica della diretta', async () => {
    const { fetchPage, rememberProxy } = await load();
    rememberProxy('sito.example');
    const calls = routes({ proxy: () => reply(502, 'proxy'), direct: () => reply(403, 'diretta'), tor: () => reply(403) });
    const page = await fetchPage('https://sito.example/');
    expect(calls).toEqual(['proxy', 'direct', 'tor']);
    expect(page.status).toBe(403);
    expect(page.html).toBe('diretta');
  });

  it('errore non di blocco sulla diretta: niente uscite di riserva', async () => {
    const { fetchPage } = await load();
    const calls = routes({ direct: () => { throw Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }); } });
    await expect(fetchPage('https://sito.example/')).rejects.toThrow('ENOTFOUND');
    expect(calls).toEqual(['direct']);
  });

  it('http in chiaro con cookie: mai via proxy o Tor', async () => {
    const { fetchPage } = await load();
    const calls = routes({ direct: () => reply(403) });
    const auth = { id: 'a', domain: 'sito.example', cookie: 's=1', userAgent: null };
    const page = await fetchPage('http://sito.example/', [auth as never]);
    expect(page.status).toBe(403);
    expect(calls).toEqual(['direct']);
  });
});

describe('fetchPage: siti .onion', () => {
  beforeEach(() => { get.mockReset(); vi.spyOn(console, 'log').mockImplementation(() => {}); });

  it('solo attraverso Tor, anche in http, senza DNS', async () => {
    const { fetchPage } = await load();
    const dns = (await import('dns/promises')).default;
    vi.mocked(dns.lookup).mockClear();
    const calls = routes({ tor: () => reply(200, '<rss></rss>') });
    const page = await fetchPage('http://abcdefabcdefabcdef.onion/feed');
    expect(page.status).toBe(200);
    expect(calls).toEqual(['tor']);
    expect(dns.lookup).not.toHaveBeenCalled();
  });

  it('assertPublicUrl li rifiuta ancora dove non si passa da Tor', async () => {
    const { assertPublicUrl } = await load();
    await expect(assertPublicUrl('http://abcdefabcdefabcdef.onion/')).rejects.toThrow(/onion/);
  });
});
