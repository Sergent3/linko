import { describe, expect, it } from 'vitest';
import { cleanImageUrl, duplicateKeys, knownImage, pickForMagazine } from './magazine';

const row = (id: string, sourceId: string, vol: number, hoursAgo: number) => ({ id, sourceId, vol, listedAt: new Date(Date.UTC(2026, 10, 14, 12) - hoursAgo * 3_600_000) });

describe('pickForMagazine', () => {
  it('mette prima le fonti che pubblicano meno, una scheda per fonte a giro', () => {
    const rows = [
      row('big1', 'big', 5000, 0), row('big2', 'big', 5000, 1),
      row('mid1', 'mid', 40, 2), row('mid2', 'mid', 40, 3),
      row('rare1', 'rare', 2, 20),
    ];
    expect(pickForMagazine(rows, 10).map((r) => r.id)).toEqual(['rare1', 'mid1', 'big1', 'mid2', 'big2']);
  });

  it('con poco spazio la fonte grande resta fuori, non quella rara', () => {
    const rows = [row('big1', 'big', 5000, 0), row('rare1', 'rare', 2, 20), row('mid1', 'mid', 40, 2)];
    expect(pickForMagazine(rows, 2).map((r) => r.id)).toEqual(['rare1', 'mid1']);
  });

  it('a parità di volume vince la più recente, e dentro la fonte il più recente', () => {
    const rows = [row('a-old', 'a', 3, 9), row('a-new', 'a', 3, 5), row('b', 'b', 3, 1)];
    expect(pickForMagazine(rows, 3).map((r) => r.id)).toEqual(['b', 'a-new', 'a-old']);
  });

  it('lo stesso articolo arrivato da due fonti compare una volta sola, e la fonte passa al suo successivo', () => {
    const t = (r: ReturnType<typeof row>, key: string, title: string) => ({ ...r, key, title });
    const rows = [
      t(row('a1', 'a', 3, 1), 'k1', 'ARTEX and beyond: AI-enabled penetration testing'),
      t(row('b1', 'b', 4, 2), 'k2', 'Artex and  beyond: AI-enabled penetration testing '),
      t(row('b2', 'b', 4, 5), 'k3', 'Un altro articolo della seconda fonte'),
      t(row('c1', 'c', 9, 3), 'k1', 'Titolo diverso, stesso indirizzo'),
    ];
    expect(pickForMagazine(rows, 10, duplicateKeys).map((r) => r.id)).toEqual(['a1', 'b2']);
  });

  it('i titoli corti e generici non contano come doppioni', () => {
    expect(duplicateKeys({ key: 'k', title: 'Update' })).toEqual(['k:k']);
    const rows = [{ ...row('a1', 'a', 1, 1), key: 'k1', title: 'Update' }, { ...row('b1', 'b', 2, 1), key: 'k2', title: 'Update' }];
    expect(pickForMagazine(rows, 10, duplicateKeys).map((r) => r.id)).toEqual(['a1', 'b1']);
  });

  it('con l\'ordine invertito partono le fonti che pubblicano di più', () => {
    const rows = [row('big1', 'big', 5000, 0), row('rare1', 'rare', 2, 20), row('mid1', 'mid', 40, 2)];
    expect(pickForMagazine(rows, 2, () => [], 'busy').map((r) => r.id)).toEqual(['big1', 'mid1']);
  });

  it('in ordine recente prende le novità più nuove, una per fonte a giro, dalla più recente', () => {
    const rows = [
      row('rare-old', 'rare', 2, 30), row('big1', 'big', 5000, 0), row('big2', 'big', 5000, 1),
      row('mid1', 'mid', 40, 2), row('big3', 'big', 5000, 3),
    ];
    // Prima un giro su tutte le fonti (big, mid, rare), poi il secondo di big: in tutto 4, dal più nuovo
    expect(pickForMagazine(rows, 4, () => [], 'recent').map((r) => r.id)).toEqual(['big1', 'big2', 'mid1', 'rare-old']);
    expect(pickForMagazine(rows, 2, () => [], 'recent').map((r) => r.id)).toEqual(['big1', 'mid1']);
  });

  it('senza elementi non restituisce nulla', () => {
    expect(pickForMagazine([], 5)).toEqual([]);
  });
});

describe('knownImage', () => {
  it('ricava la miniatura dei video di YouTube', () => {
    expect(knownImage('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBe('https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg');
    expect(knownImage('https://www.youtube.com/watch?feature=x&v=dQw4w9WgXcQ&t=3')).toBe('https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg');
    expect(knownImage('https://youtu.be/dQw4w9WgXcQ')).toBe('https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg');
    expect(knownImage('https://www.youtube.com/shorts/dQw4w9WgXcQ')).toBe('https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg');
  });

  it('per gli altri siti non inventa nulla', () => {
    expect(knownImage('https://example.org/watch?v=dQw4w9WgXcQ')).toBeNull();
    expect(knownImage('https://www.youtube.com/@canale')).toBeNull();
  });
});

describe('cleanImageUrl', () => {
  it('rende assoluti gli indirizzi relativi', () => {
    expect(cleanImageUrl('/img/c.jpg', 'https://ex.org/a/b')).toBe('https://ex.org/img/c.jpg');
    expect(cleanImageUrl('//cdn.ex.org/c.jpg', 'https://ex.org/a')).toBe('https://cdn.ex.org/c.jpg');
  });

  it('scarta ciò che non è http(s), vuoto o troppo lungo', () => {
    expect(cleanImageUrl('data:image/png;base64,xx', 'https://ex.org/')).toBeNull();
    expect(cleanImageUrl('javascript:alert(1)', 'https://ex.org/')).toBeNull();
    expect(cleanImageUrl('  ', 'https://ex.org/')).toBeNull();
    expect(cleanImageUrl(undefined, 'https://ex.org/')).toBeNull();
    expect(cleanImageUrl(`https://ex.org/${'a'.repeat(2100)}`, 'https://ex.org/')).toBeNull();
  });
});
