import { describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/prisma', () => ({ prisma: {} }));

const { tagName, flatTags } = await import('./item-tags');

describe('tag da una parola selezionata', () => {
  it('toglie punteggiatura ai bordi e spazi in più, in minuscolo', () => {
    expect(tagName('  «Hezbollah», ')).toBe('hezbollah');
    expect(tagName('(Stretto di   Hormuz)')).toBe('stretto di hormuz');
    expect(tagName('#OSINT')).toBe('osint');
    expect(tagName('F-35')).toBe('f-35');
  });
  it('tiene al massimo 60 caratteri', () => {
    expect(tagName('a'.repeat(100))).toHaveLength(60);
  });
  it('rende i tag dell\'elemento una lista piatta', () => {
    expect(flatTags({ id: 'x', tags: [{ tag: { id: 't', name: 'iran' } }] })).toEqual({ id: 'x', tags: [{ id: 't', name: 'iran' }] });
    expect(flatTags({ id: 'y' })).toEqual({ id: 'y', tags: [] });
  });
});
