import { describe, expect, it } from 'vitest';
import { scoreSimilar } from './similar-score';

describe('scoreSimilar', () => {
  // concetti: 0 = nome raro, 1 = parola comune, 2 = parola comune
  const common = Array.from({ length: 500 }, (_, i) => ({ id: `c${i}`, hits: [0, 2, 2] }));
  it('due parole comuni non bastano', () => {
    const r = scoreSimilar([...common, { id: 'rare', hits: [2, 2, 0] }], 3, 50_000);
    expect(r.map((x) => x.id)).toEqual(['rare']);
  });
  it('serve un concetto nel titolo', () => {
    const r = scoreSimilar([...common, { id: 'abs', hits: [1, 1, 1] }, { id: 'tit', hits: [2, 1, 0] }], 3, 50_000);
    expect(r.map((x) => x.id)).toEqual(['tit']);
  });
  it('con un solo concetto presente basta quello, nel titolo', () => {
    expect(scoreSimilar([{ id: 'a', hits: [2, 0] }, { id: 'b', hits: [1, 0] }], 2, 1000).map((x) => x.id)).toEqual(['a']);
  });
});
