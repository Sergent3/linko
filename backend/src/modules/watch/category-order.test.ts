import { describe, expect, it } from 'vitest';
import { mergeCategoryOrder, positionsFor } from './category-order';

describe('mergeCategoryOrder', () => {
  it('riordina le categorie elencate', () => {
    expect(mergeCategoryOrder(['a', 'b', 'c'], ['c', 'a', 'b'])).toEqual(['c', 'a', 'b']);
  });
  it('lascia al loro posto quelle non elencate (sezioni nascoste)', () => {
    expect(mergeCategoryOrder(['a', 'H', 'b', 'c'], ['c', 'b', 'a'])).toEqual(['c', 'H', 'b', 'a']);
  });
  it('ignora nomi sconosciuti e ripetuti', () => {
    expect(mergeCategoryOrder(['a', 'b'], ['x', 'b', 'b', 'a'])).toEqual(['b', 'a']);
  });
  it('elenco parziale: le mancanti restano nei loro posti', () => {
    expect(mergeCategoryOrder(['a', 'b', 'c'], ['c'])).toEqual(['a', 'b', 'c']);
    expect(mergeCategoryOrder(['a', 'b', 'c'], ['c', 'a'])).toEqual(['c', 'b', 'a']);
  });
});

describe('positionsFor', () => {
  const src = [
    { id: '1', c: 'b' }, { id: '2', c: null }, { id: '3', c: 'a' }, { id: '4', c: 'b' }, { id: '5', c: 'z' },
  ];
  it('le fonti seguono la categoria, stabile dentro la categoria, senza categoria in fondo', () => {
    expect(positionsFor(src, (s) => s.c, ['a', 'b'])).toEqual(['3', '1', '4', '5', '2']);
  });
});
