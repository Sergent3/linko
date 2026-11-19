import { describe, expect, it } from 'vitest';
import { parseSearchQuery, escapeIlike } from './search-query';

describe('parseSearchQuery', () => {
  it('separa parole libere e #tag', () => {
    expect(parseSearchQuery('react hooks #dev #docs')).toEqual({ terms: ['react', 'hooks'], tags: ['dev', 'docs'] });
  });

  it('ignora "#" da sola, parole vuote e spazi extra', () => {
    expect(parseSearchQuery('  #   react   ')).toEqual({ terms: ['react'], tags: [] });
  });

  it('stringa vuota → niente da cercare', () => {
    expect(parseSearchQuery('')).toEqual({ terms: [], tags: [] });
    expect(parseSearchQuery('   ')).toEqual({ terms: [], tags: [] });
  });

  it('limita il numero di parole (protezione da query enormi)', () => {
    const q = Array.from({ length: 20 }, (_, i) => `w${i}`).join(' ');
    expect(parseSearchQuery(q).terms).toHaveLength(8);
  });
});

describe('escapeIlike', () => {
  it('rende letterali i jolly di ILIKE', () => {
    expect(escapeIlike('100%')).toBe('100\\%');
    expect(escapeIlike('a_b')).toBe('a\\_b');
    expect(escapeIlike('c:\\path')).toBe('c:\\\\path');
  });

  it('lascia intatto il testo normale', () => {
    expect(escapeIlike('react hooks')).toBe('react hooks');
  });
});
