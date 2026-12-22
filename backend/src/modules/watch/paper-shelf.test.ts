import { describe, expect, it } from 'vitest';
import { compareShelf, mergeTaste, paperBoost, parseStoredTaste, personNames, tasteFrom } from './paper-shelf';

describe('paper shelf', () => {
  it('spezza una lista di autori finita in un solo campo, accenti TeX compresi', () => {
    expect(personNames(["Antonio Andrea Gargiulo, Emanuele Rodol\\`a"])).toEqual([
      'Antonio Andrea Gargiulo',
      'Emanuele Rodol\\`a',
    ]);
  });

  it('fa salire lo stesso autore o lo stesso tema, non un omonimo', () => {
    const taste = tasteFrom(mergeTaste(
      { authors: [], categories: [] },
      { authors: ['Yann LeCun, Ilya Sutskever'], categories: ['cs.LG'] },
    ));
    expect(paperBoost({ authors: ['Y. LeCun'], categories: ['cs.AI'] }, taste)).toBe('author');
    expect(paperBoost({ authors: ['Xiang Wang'], categories: ['cs.LG'] }, taste)).toBe('topic');
    expect(paperBoost({ authors: ['Yann LeCun'], categories: ['cs.LG'] }, taste)).toBe('both');
    expect(paperBoost({ authors: ['Li Wang'], categories: ['cs.CL'] }, taste)).toBeNull();
    expect(paperBoost({ authors: ["Emanuele Rodol\\`a"], categories: [] }, tasteFrom({
      authors: ['Emanuele Rodolà'],
      categories: [],
    }))).toBe('author');
  });

  it('tiene per primi i paper salvati simili, poi i più recenti', () => {
    const rows = [
      { boost: null as const, listedAt: '2026-11-30T10:00:00Z' },
      { boost: 'topic' as const, listedAt: '2026-11-30T08:00:00Z' },
      { boost: 'author' as const, listedAt: '2026-11-30T07:00:00Z' },
    ].sort(compareShelf);
    expect(rows.map((row) => row.boost)).toEqual(['author', 'topic', null]);
  });

  it('ignora un gusto illeggibile', () => {
    expect(parseStoredTaste(null)).toEqual({ authors: [], categories: [] });
    expect(parseStoredTaste({ authors: ['A'], categories: [1] })).toEqual({ authors: [], categories: [] });
  });
});
