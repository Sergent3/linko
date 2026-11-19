import { describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/prisma', () => ({ prisma: {} }));
vi.mock('../../lib/queue', () => ({ watchQueue: {}, watchQueueEvents: {} }));
vi.mock('../../lib/redis', () => ({ redis: {} }));
vi.mock('../../config', () => ({ config: {} }));
vi.mock('../bookmarks/bookmarks.service', () => ({ createBookmark: vi.fn() }));
vi.mock('../../utils/secret-box', () => ({ encrypt: vi.fn(), loadKey: vi.fn() }));

import { closestBookmark, closestBookmarkFolder } from './watch.service';
import { bestTier, findMatches, hasQuotes, matchScore, searchTerms, stem, termPattern } from './search';
import { parseConcepts } from './search-expand';
import { listItemsSchema } from './watch.schema';

describe('ricerca negli aggiornamenti', () => {
  it('ignora le parole vuote e riduce le altre a radice', () => {
    expect(searchTerms('come si addestra un LLM?')).toEqual(['addestr', 'llm']);
    expect(searchTerms('How to train an LLM')).toEqual(['train', 'llm']);
    expect(searchTerms('addestramento dei modelli')).toEqual(['addestr', 'modell']);
  });

  it('toglie articolate elise e il modo di chiedere', () => {
    expect(searchTerms('voglio cercare le notizie dell\'ef2000 dell\'aeronautica')).toEqual(['ef2000', 'aeronautic']);
    expect(searchTerms('the Air Force\'s EF-2000')).toEqual(['air', 'forc', 'ef2000']);
  });

  it('tra virgolette: sequenza intera, senza radice', () => {
    expect(searchTerms('"Air Force" notizie')).toEqual(['air force']);
    expect(searchTerms('«aeronautica militare» eurofighter')).toEqual(['aeronautica militare', 'eurofighter']);
    expect(hasQuotes('«air force»')).toBe(true);
    expect(hasQuotes('ef2000')).toBe(false);
  });

  it('sigle e sequenze con ogni separatore', () => {
    expect(termPattern('ef2000')).toBe('\\mef[ _-]?2000');
    expect(termPattern('EF-2000')).toBe('\\mEF[ _-]?2000');
    expect(termPattern('f35')).toBe('\\mf[ _-]?35\\M');
    expect(termPattern('air force')).toBe('\\mair[ _-]*force');
  });

  it('concetti dalla risposta del modello: puliti e limitati', () => {
    expect(parseConcepts('{"concepts":[["F-35 "," Lightning II"],["marina","","navy"]]}')).toEqual([['f-35', 'lightning ii'], ['marina', 'navy']]);
    expect(parseConcepts('```json\n{"concepts":[["a1"]]}\n```')).toEqual([['a1']]);
    expect(parseConcepts('{"concepts":[["eurofighter","eurofighter typhoon","typhoon"]]}')).toEqual([['eurofighter', 'eurofighter typhoon']]);
    expect(parseConcepts('non è json')).toBeNull();
    expect(parseConcepts('{"concepts":[]}')).toBeNull();
    expect(parseConcepts('{"concepts":"x"}')).toBeNull();
    expect(parseConcepts(JSON.stringify({ concepts: Array(9).fill(Array(20).fill('parola')) }))?.flat()).toHaveLength(4);
  });

  it('solo punteggiatura: nessun risultato e nessuna query', async () => {
    const $queryRaw = vi.fn();
    expect((await findMatches({ $queryRaw } as never, 'u', '?!')).ids.size).toBe(0);
    expect($queryRaw).not.toHaveBeenCalled();
  });

  it('frase di sole parole vuote: si cercano quelle', () => {
    expect(searchTerms('come')).toEqual(['come']);
  });

  it('radice: non scende sotto quattro lettere', () => {
    expect(stem('news')).toBe('news');
    expect(stem('training')).toBe('train');
    expect(stem('attacchi')).toBe('attacch');
  });

  it('parole corte intere, lunghe come inizio di parola, caratteri speciali protetti', () => {
    expect(termPattern('llm')).toBe('\\mllm\\M');
    expect(termPattern('train')).toBe('\\mtrain');
    expect(termPattern('c++')).toBe('\\mc\\+\\+\\M');
  });

  it('punteggio: la migliore delle due frasi', () => {
    expect(matchScore([1, 2], [2, 2])).toBe(1);
    expect(matchScore([1], [3])).toBeCloseTo(1 / 3);
  });

  it('se qualcuno ha tutte le parole si tengono solo quelli', () => {
    const scores = new Map([['a', 1], ['b', 0.5], ['c', 1]]);
    expect(bestTier(scores, ['a', 'b', 'c'])).toEqual({ ids: ['a', 'c'], complete: true });
    expect(bestTier(scores, ['b'])).toEqual({ ids: ['b'], complete: false });
  });

  it('q vuoto o di soli spazi non filtra', () => {
    expect(listItemsSchema.parse({ q: '   ' }).q).toBeUndefined();
    expect(listItemsSchema.parse({}).q).toBeUndefined();
    expect(listItemsSchema.parse({ q: ' ciao ' }).q).toBe('ciao');
  });
});

describe('cartella ereditata dal segnalibro più simile', () => {
  const bookmarks = [
    { url: 'https://arxiv.org/', folder: 'Motori' },
    { url: 'https://arxiv.org/list/cs.AI/recent', folder: 'IA' },
    { url: 'https://community.openai.com/', folder: 'Forum' },
    { url: 'https://openai.com/news/', folder: 'IA' },
    { url: 'https://mirageswar.com/tags/', folder: 'News' },
  ];
  it('stesso host e parti dell\'indirizzo in comune', () => {
    expect(closestBookmarkFolder('https://openai.com/news/rss.xml', bookmarks)).toBe('IA');
    expect(closestBookmarkFolder('https://mirageswar.com/aircrafts/', bookmarks)).toBe('News');
  });
  it('sottodominio dello stesso sito', () => {
    expect(closestBookmarkFolder('https://rss.arxiv.org/rss/cs.AI', bookmarks)).toBe('IA');
  });
  it('nessun segnalibro del sito', () => {
    expect(closestBookmarkFolder('https://downmagaz.net/computer_magazine/', bookmarks)).toBeNull();
  });
});

describe('segnalibro padre di un elemento salvato', () => {
  const bookmarks = [
    { id: 'home', url: 'https://krebsonsecurity.com/' },
    { id: 'tag', url: 'https://krebsonsecurity.com/category/ransomware/' },
    { id: 'altro', url: 'https://example.com/' },
  ];

  it('sceglie il segnalibro dello stesso sito più simile all\'indirizzo della fonte', () => {
    expect(closestBookmark('https://krebsonsecurity.com/feed/', bookmarks)?.id).toBe('home');
    expect(closestBookmark('https://krebsonsecurity.com/category/ransomware/feed/', bookmarks)?.id).toBe('tag');
  });

  it('nessun padre se il sito non è tra i segnalibri', () => {
    expect(closestBookmark('https://bleepingcomputer.com/feed/', bookmarks)).toBeNull();
  });
});
