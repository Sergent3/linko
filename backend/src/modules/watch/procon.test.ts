import { describe, expect, it, vi } from 'vitest';

vi.mock('../../config', () => ({ config: {} }));
import { parseProCon } from './procon';

describe('parseProCon', () => {
  it('legge la risposta e scarta i valori non validi', () => {
    const r = parseProCon(JSON.stringify({ thesis: 'T', pro: ['a', '', 3, 'b'], contro: ['c'], verify: 'x', counterQuery: '  critica   di X ' }))!;
    expect(r).toEqual({ thesis: 'T', pro: ['a', 'b'], contro: ['c'], verify: [], counterQuery: 'critica di X' });
  });
  it('senza argomenti o non JSON: null', () => {
    expect(parseProCon('{"thesis":"T","pro":[],"contro":[]}')).toBeNull();
    expect(parseProCon('boh')).toBeNull();
  });
});
