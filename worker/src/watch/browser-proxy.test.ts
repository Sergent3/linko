import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../config', () => ({
  config: {
    SCRAPING_TIMEOUT_MS: 1000,
    WATCH_BLOCKED_IPS: [],
    BROWSER_WS_URL: 'ws://browser:3000',
    RESIDENTIAL_PROXY_URL: 'http://proxy-pool:8899',
  },
}));
vi.mock('dns/promises', () => ({
  default: { lookup: vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]) },
}));

const proxy = vi.hoisted(() => ({ usable: true, remembered: false, remember: vi.fn() }));
vi.mock('./proxy', () => ({
  proxyUsable: async () => proxy.usable,
  rememberedProxy: () => proxy.remembered,
  rememberProxy: proxy.remember,
  browserProxy: () => ({ server: 'http://proxy-pool:8899' }),
}));

type Outcome = { title: string; status?: number } | Error;
/** Esito della navigazione per uscita: diretta (VPS) o proxy. */
const outcomes: { direct: Outcome; proxy: Outcome } = { direct: { title: 'DDoS-Guard' }, proxy: { title: 'DDoS-Guard' } };

function fakePage(outcome: Outcome) {
  const title = outcome instanceof Error ? '' : outcome.title;
  return {
    on: () => {},
    mainFrame: () => null,
    url: () => 'https://sito.example/',
    goto: async () => {
      if (outcome instanceof Error) throw outcome;
      return { status: () => outcome.status ?? 403, headers: () => ({}), text: async () => '' };
    },
    content: async () => `<html><title>${title}</title></html>`,
    title: async () => title,
    // La verifica non si risolve mai: basta far passare il tempo
    waitForTimeout: async () => { vi.setSystemTime(Date.now() + 25_000); },
    waitForLoadState: async () => {},
  };
}

vi.mock('playwright-core', () => ({
  chromium: {
    connect: async () => ({
      on: () => {},
      version: () => '130.0.0.0',
      newContext: async (opts: { proxy?: unknown }) => ({
        addCookies: async () => {},
        route: async () => {},
        close: async () => {},
        newPage: async () => fakePage(opts.proxy ? outcomes.proxy : outcomes.direct),
      }),
    }),
  },
}));

import { fetchWithBrowser } from './browser';

describe('fetchWithBrowser: proxy che non regge', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    proxy.usable = true;
    proxy.remembered = false;
    proxy.remember.mockReset();
    outcomes.direct = { title: 'DDoS-Guard' };
  });
  afterEach(() => { vi.useRealTimers(); });

  it('timeout sul proxy: resta una verifica irrisolta (la fonte va all\'estensione)', async () => {
    outcomes.proxy = new Error('page.goto: Timeout 30000ms exceeded.\nCall log: …');
    const err = await fetchWithBrowser('https://sito.example/').catch((e) => e);
    expect(err.name).toBe('ChallengeError');
    expect(err.message).toContain('Timeout 30000ms');
    expect(err.message).not.toContain('Call log');
    expect(proxy.remember).not.toHaveBeenCalled();
  });

  it('tunnel del proxy caduto, dominio già ricordato sul proxy: verifica irrisolta', async () => {
    proxy.remembered = true;
    outcomes.proxy = new Error('page.goto: net::ERR_TUNNEL_CONNECTION_FAILED at https://sito.example/');
    await expect(fetchWithBrowser('https://sito.example/')).rejects.toMatchObject({ name: 'ChallengeError' });
  });

  it('502 dal proxy: verifica irrisolta e dominio non ricordato', async () => {
    outcomes.proxy = { title: 'Bad gateway', status: 502 };
    await expect(fetchWithBrowser('https://sito.example/')).rejects.toMatchObject({ name: 'ChallengeError' });
    expect(proxy.remember).not.toHaveBeenCalled();
  });

  it('il proxy passa: pagina restituita e dominio ricordato', async () => {
    outcomes.proxy = { title: 'Discussione', status: 200 };
    const page = await fetchWithBrowser('https://sito.example/');
    expect(page.status).toBe(200);
    expect(proxy.remember).toHaveBeenCalledWith('sito.example');
  });

  it('errore senza verifica dal VPS: invariato, niente proxy', async () => {
    outcomes.direct = new Error('page.goto: net::ERR_NAME_NOT_RESOLVED');
    outcomes.proxy = { title: 'Discussione', status: 200 };
    await expect(fetchWithBrowser('https://sito.example/')).rejects.toThrow('ERR_NAME_NOT_RESOLVED');
  });
});
