import { describe, expect, it } from 'vitest';
import { foldersUnder, outsideFolders } from './hidden-folders';

const f = (id: string, name: string, parentId: string | null = null) => ({ id, name, parentId });

describe('foldersUnder', () => {
  const folders = [
    f('a', 'Adulti'), f('a1', 'Video', 'a'), f('a2', 'Foto', 'a1'),
    f('m', 'Militare'), f('m1', 'Video', 'm'),
    f('x', 'Adulti', 'm'),
  ];

  it('nasconde la cartella della sezione e tutte le sue discendenti', () => {
    expect(foldersUnder(folders, new Set(['Adulti'])).sort()).toEqual(['a', 'a1', 'a2', 'x']);
  });

  it('non tocca le cartelle omonime di altre sezioni né le madri', () => {
    const out = foldersUnder(folders, new Set(['Adulti']));
    expect(out).not.toContain('m');
    expect(out).not.toContain('m1');
  });

  it('senza sezioni nascoste non nasconde nulla', () => {
    expect(foldersUnder(folders, new Set())).toEqual([]);
  });

  it('regge una gerarchia con un ciclo', () => {
    expect(foldersUnder([f('p', 'S', 'q'), f('q', 'T', 'p')], new Set(['S'])).sort()).toEqual(['p', 'q']);
  });
});

describe('outsideFolders', () => {
  it('lascia passare i segnalibri senza cartella', () => {
    expect(outsideFolders(['a'])).toEqual({ OR: [{ folderId: null }, { folderId: { notIn: ['a'] } }] });
    expect(outsideFolders([])).toEqual({});
  });
});
