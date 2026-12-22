import { describe, expect, it } from 'vitest';
import { buildProfile, paperBaseId, rankPapers, rankTokens } from './paper-rank';

const p = (id: string, title: string, abstract: string, h = 1, baseId: string | null = id) => ({ id, baseId, title, abstract, listedAt: new Date(Date.UTC(2026, 11, 6) - h * 3_600_000) });

describe('paperBaseId', () => {
  it('toglie la versione arXiv', () => {
    expect(paperBaseId('2611.24549v2')).toBe('2611.24549');
    expect(paperBaseId(undefined)).toBeNull();
  });
});

describe('rankTokens', () => {
  it('radici senza parole vuote', () => {
    expect(rankTokens('We propose a novel Prompt Injection defense for LLM agents')).toEqual(['prompt', 'injecti', 'defense', 'llm', 'agents']);
  });
});

describe('rankPapers', () => {
  const filler = Array.from({ length: 20 }, (_, i) => p(`f${i}`, `Graph coloring bound ${i}`, 'We study chromatic numbers of sparse graphs and planar embeddings.'));
  const target = p('t', 'Prompt injection attacks on LLM agents', 'We analyze prompt injection against tool-using LLM agents and propose a defense.');
  const profile = buildProfile([{ text: 'prompt injection', weight: 4 }, { text: 'LLM security agents', weight: 1 }]);

  it('mette in cima il paper vicino ai tuoi interessi, con le parole trovate', () => {
    const [top] = rankPapers([...filler, target], profile, () => 0, () => 0, 5);
    expect(top.paper.id).toBe('t');
    expect(top.terms.map((t) => t.toLowerCase())).toContain('injection');
  });
  it('le segnalazioni da altre fonti contano anche senza interessi', () => {
    const ranked = rankPapers([...filler], new Map(), (x) => (x.id === 'f3' ? 2 : 0), () => 0, 5);
    expect(ranked.map((r) => r.paper.id)).toEqual(['f3']);
  });
  it('un paper per id arXiv (versioni o liste diverse)', () => {
    const a = p('a1', 'Prompt injection attacks on LLM agents', target.abstract, 1, '2611.1');
    const b = p('a2', 'Prompt injection attacks on LLM agents', target.abstract, 2, '2611.1');
    expect(rankPapers([a, b, ...filler], profile, () => 0, () => 0, 5).filter((r) => r.paper.baseId === '2611.1')).toHaveLength(1);
  });
});
