import { describe, expect, it } from 'vitest';
import { acceptance, heatGauge, pickCandidate, roomHeat, scoreCandidate, type ScoreContext } from '../src/player/radioscore.js';

const ctx = (over: Partial<ScoreContext> = {}): ScoreContext => ({ tracks: new Map(), artists: new Map(), followed: new Map(), recent: new Set(), ...over });

describe('radio : taux d’acceptation', () => {
  it('retombe sur l’a priori sans données', () => {
    expect(acceptance(undefined)).toBeCloseTo(0.7);
  });

  it('apprend des skips, sans sur-réagir à une seule écoute', () => {
    expect(acceptance({ n: 1, skips: 1 })).toBeGreaterThan(0.4);
    expect(acceptance({ n: 10, skips: 10 })).toBeLessThan(0.2);
    expect(acceptance({ n: 10, skips: 0 })).toBeGreaterThan(0.9);
  });
});

describe('radio : score des candidats', () => {
  it('préfère ce qui a bien suivi, les favoris et le tempo compatible', () => {
    const base = scoreCandidate({ key: 'a' }, ctx());
    expect(scoreCandidate({ key: 'a' }, ctx({ followed: new Map([['a', 2]]) }))).toBeGreaterThan(base);
    expect(scoreCandidate({ key: 'a', fans: 2 }, ctx())).toBeGreaterThan(base);
    expect(scoreCandidate({ key: 'a' }, ctx({ tempoGap: () => 0.02 }))).toBeGreaterThan(scoreCandidate({ key: 'a' }, ctx({ tempoGap: () => 0.3 })));
  });

  it('pénalise un artiste souvent passé et les répétitions', () => {
    const base = scoreCandidate({ key: 'a', artist: 'X' }, ctx());
    expect(scoreCandidate({ key: 'a', artist: 'X' }, ctx({ artists: new Map([['x', { n: 8, skips: 8 }]]) }))).toBeLessThan(base);
    expect(scoreCandidate({ key: 'a' }, ctx({ recent: new Set(['a']) }))).toBeLessThan(base / 5);
  });

  it('choisit le meilleur hors exploration et évite le déjà joué', () => {
    const c = ctx({ tracks: new Map([['bon', { n: 20, skips: 0 }], ['mauvais', { n: 20, skips: 20 }]]), recent: new Set(['joué']) });
    const cands = [{ key: 'bon' }, { key: 'mauvais' }, { key: 'joué' }];
    let wins = 0;
    let seed = 1;
    const rng = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < 200; i++) {
      const p = pickCandidate(cands, c, rng, 0)!;
      expect(p.candidate.key).not.toBe('joué');
      if (p.candidate.key === 'bon') wins++;
    }
    expect(wins).toBeGreaterThan(190);
    expect(pickCandidate([], c)).toBeUndefined();
  });
});

describe('jauge du salon', () => {
  it('chaud quand tout le monde écoute et ne passe rien', () => {
    const h = roomHeat({ present: 4, deafened: 0, recentFull: 6, recentSkips: 0, reactions: 5 });
    expect(h.label).toBe('chaud');
    expect(heatGauge(h)).toMatch(/^🔥 ▰+▱* chaud$/);
  });

  it('ça décroche quand les casques sont coupés et que ça skippe', () => {
    expect(roomHeat({ present: 4, deafened: 3, recentFull: 1, recentSkips: 5, reactions: 0 }).label).toBe('ça décroche');
    expect(roomHeat({ present: 0, deafened: 0, recentFull: 0, recentSkips: 0, reactions: 0 }).score).toBe(0);
  });
});
