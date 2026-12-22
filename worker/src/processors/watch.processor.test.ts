import { describe, expect, it, vi } from 'vitest';

vi.mock('../lib/prisma', () => ({ prisma: {} }));
vi.mock('../watch/domain-limit', () => ({}));
vi.mock('../config', () => ({ config: { SCRAPING_TIMEOUT_MS: 1000, WATCH_BLOCKED_IPS: [] } }));

import { nextInterval, providedPage, shortError, swapHost, swapInText } from './watch.processor';

describe('nextInterval', () => {
  it('primo controllo o nessun elemento: invariato', () => {
    expect(nextInterval(360, 360, 20, 20, true)).toBe(360);
    expect(nextInterval(360, 90, 0, 0, false)).toBe(90);
  });

  it('tutti gli elementi nuovi: dimezza, non sotto 10 minuti', () => {
    expect(nextInterval(360, 360, 20, 20, false)).toBe(180);
    expect(nextInterval(360, 15, 20, 20, false)).toBe(10);
    expect(nextInterval(30, 30, 20, 20, false)).toBe(15);
  });

  it('niente di nuovo: torna verso la base senza superarla', () => {
    expect(nextInterval(360, 60, 20, 0, false)).toBe(90);
    expect(nextInterval(360, 300, 20, 0, false)).toBe(360);
  });

  it('alcuni nuovi: accorcia di un quarto, non sotto 10 minuti', () => {
    expect(nextInterval(360, 120, 20, 3, false)).toBe(90);
    expect(nextInterval(60, 12, 20, 3, false)).toBe(10);
  });
});

describe('providedPage', () => {
  const page = { url: 'https://esempio.it/', status: 200, html: '<ul></ul>' };

  it('restituisce la pagina dell\'estensione una sola volta', async () => {
    const fetch = providedPage(page);
    await expect(fetch('https://esempio.it/')).resolves.toBe(page);
    await expect(fetch('https://esempio.it/feed')).rejects.toThrow(/estensione/);
  });
});

describe('trasloco di dominio', () => {
  it('swapHost cambia solo il dominio vecchio, con o senza www', () => {
    expect(swapHost('https://www.eurekaddl.living/movies/feed/', 'eurekaddl.living', 'eurekaddl.beer')).toBe('https://eurekaddl.beer/movies/feed/');
    expect(swapHost('https://altro.com/x', 'eurekaddl.living', 'eurekaddl.beer')).toBe('https://altro.com/x');
  });
  it('swapInText sostituisce il dominio nei guid e nei nomi, avanti e indietro', () => {
    const guid = 'https://eurekaddl.beer/?p=3690164';
    expect(swapInText(guid, 'eurekaddl.beer', 'eurekaddl.living')).toBe('https://eurekaddl.living/?p=3690164');
    expect(swapInText('eurekaddl.living · Movies', 'eurekaddl.living', 'eurekaddl.beer')).toBe('eurekaddl.beer · Movies');
  });
});

describe('shortError', () => {
  it('di un errore Prisma tiene la causa in fondo, non i dati inviati', () => {
    const msg = '\nInvalid `prisma.watchItem.createMany()` invocation:\n\n{\n  data: [' + 'x'.repeat(2000) + ']\n}\n\nUnique constraint failed on the fields: (`key`)';
    expect(shortError(new Error(msg))).toBe('Errore del database: Unique constraint failed on the fields: (`key`)');
  });
  it('gli altri errori restano com\'erano, entro 500 caratteri', () => {
    expect(shortError(new Error('Proxy connection timed out'))).toBe('Proxy connection timed out');
    expect(shortError(new Error('a'.repeat(900)))).toHaveLength(500);
  });
});

describe('withDeadline', () => {
  it('lascia passare un controllo veloce', async () => {
    const { withDeadline } = await import('./watch.processor');
    await expect(withDeadline(Promise.resolve(7), 50)).resolves.toBe(7);
  });
  it('interrompe un controllo appeso', async () => {
    const { withDeadline, CheckTimeout } = await import('./watch.processor');
    await expect(withDeadline(new Promise(() => undefined), 20)).rejects.toBeInstanceOf(CheckTimeout);
  });
  it('non nasconde gli errori veri', async () => {
    const { withDeadline } = await import('./watch.processor');
    await expect(withDeadline(Promise.reject(new Error('404')), 50)).rejects.toThrow('404');
  });
});

describe('partitionWhere', () => {
  it('la corsia principale include le fonti senza categoria', async () => {
    const { partitionWhere } = await import('./watch.processor');
    expect(partitionWhere('main', 'Adulti')).toEqual({ OR: [{ category: null }, { category: { not: 'Adulti' } }] });
    expect(partitionWhere('adult', 'Adulti')).toEqual({ category: 'Adulti' });
  });
});
