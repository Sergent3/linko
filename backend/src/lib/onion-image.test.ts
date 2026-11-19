import { describe, expect, it, vi } from 'vitest';

vi.mock('../config', () => ({ config: { JWT_SECRET: 'x'.repeat(40), TOR_SOCKS_HOST: 'tor', TOR_SOCKS_PORT: 9050 } }));

const { publicImage, rewriteOnionImages, validSignature, ONION_IMAGE_PATH } = await import('./onion-image');

const ONION = 'https://www.bbcnewsd73hkzno2ini43t4gblxvycyac5aw4gnv7t2rccijh7745uqd.onion/img/a.jpg?w=1&h=2';

describe('copertine .onion', () => {
  it('lascia com\'erano le immagini normali e i valori vuoti', () => {
    expect(publicImage('https://example.com/a.jpg')).toBe('https://example.com/a.jpg');
    expect(publicImage(null)).toBeNull();
    expect(publicImage(undefined)).toBeUndefined();
  });

  it('le .onion passano da un indirizzo firmato, valido solo per quell\'immagine', () => {
    const out = new URL(String(publicImage(ONION)), 'http://linko');
    expect(out.pathname).toBe(ONION_IMAGE_PATH);
    expect(out.searchParams.get('u')).toBe(ONION);
    const sig = out.searchParams.get('s')!;
    expect(validSignature(ONION, sig)).toBe(true);
    expect(validSignature(ONION.replace('a.jpg', 'b.jpg'), sig)).toBe(false);
    expect(validSignature(ONION, sig.slice(1))).toBe(false);
    expect(validSignature(ONION, '')).toBe(false);
  });

  it('nell\'HTML riscrive src delle .onion e toglie i loro srcset', () => {
    const html = `<p>x.onion</p><img src="${ONION.replace(/&/g, '&amp;')}" srcset="${ONION} 2x" alt="a"><img src="https://example.com/b.png">`;
    const out = rewriteOnionImages(html);
    expect(out).not.toContain('srcset');
    expect(out).toContain('src="/api/v1/onion-image?u=');
    expect(out).toContain('<img src="https://example.com/b.png">');
    const src = out.match(/src="([^"]+)"/)![1].replace(/&amp;/g, '&');
    expect(new URL(src, 'http://linko').searchParams.get('u')).toBe(ONION);
  });
});
