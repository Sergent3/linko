import { describe, expect, it } from 'vitest';
import { clusterStories, scoreStory, splitOutlet, titleTokens } from './stories';

const at = (h: number) => new Date(Date.UTC(2026, 11, 6, 12) - h * 3_600_000);
const row = (id: string, sourceId: string, title: string, h: number, outlet = sourceId) => ({ id, sourceId, title, listedAt: at(h), outlet });

describe('splitOutlet', () => {
  it('toglie la testata di Google News', () => {
    expect(splitOutlet('Porter Airlines Pilots Vote 93% In Favor Of Strike - Simple Flying')).toEqual({ text: 'Porter Airlines Pilots Vote 93% In Favor Of Strike', outlet: 'Simple Flying' });
  });
  it('lascia i titoli senza testata', () => {
    expect(splitOutlet('Rust 2.0 released').outlet).toBeNull();
  });
});

describe('titleTokens', () => {
  it('parole significative, radice a 6 lettere, senza accenti', () => {
    expect(titleTokens('La Marina italiana schiera la nuova fregata - ANSA')).toEqual(['marina', 'italia', 'schier', 'fregat']);
  });
});

describe('clusterStories', () => {
  it('unisce lo stesso fatto da testate diverse', () => {
    const stories = clusterStories([
      row('1', 's1', 'CIA chief warns Cuba of Maduro-style operation - Hindustan Times', 3),
      row('2', 's2', 'CIA chief warns Cuba of a Maduro-style operation, accuses Havana - Reuters', 2),
      row('3', 's3', 'Porter Airlines pilots vote in favor of strike - Simple Flying', 1),
      row('4', 's4', 'Cuba warned by CIA chief over Maduro style operation - BBC', 1),
    ]);
    expect(stories).toHaveLength(2);
    const cia = stories.find((s) => s.members.length === 3)!;
    expect(cia.lead.id).toBe('1');
    expect(cia.outlets).toBe(3);
  });
  it('non unisce titoli che condividono poche parole', () => {
    expect(clusterStories([
      row('1', 's1', 'Apple releases new iPhone security update', 2),
      row('2', 's2', 'Google releases new Chrome security patch', 1),
    ])).toHaveLength(2);
  });
});

describe('scoreStory', () => {
  const signals = { halfLifeH: 8, now: at(0).getTime(), affinity: () => 0, rare: () => false, isNew: () => false };
  it('più testate = più importante; a parità, più recente', () => {
    const [big] = clusterStories([row('1', 'a', 'Alpha beta gamma delta', 2), row('2', 'b', 'Alpha beta gamma delta epsilon', 2), row('3', 'c', 'Alpha beta gamma delta zeta', 2)]);
    const [small] = clusterStories([row('4', 'd', 'Omega sigma kappa lambda', 2)]);
    const [old] = clusterStories([row('5', 'e', 'Omega sigma kappa lambda', 20)]);
    expect(scoreStory(big, signals).score).toBeGreaterThan(scoreStory(small, signals).score);
    expect(scoreStory(small, signals).score).toBeGreaterThan(scoreStory(old, signals).score);
    expect(scoreStory(big, signals).reasons).toEqual([{ kind: 'coverage', outlets: 3 }]);
  });
});
