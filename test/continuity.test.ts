import { describe, expect, it } from 'vitest';
import { artistNames, CLOSE, closePool, neighborhood, roomBoost, similarity } from '../src/player/continuity.js';
import { pickCandidate, type ScoreContext } from '../src/player/radioscore.js';

/** Voisinage de « Misery Business » (Paramore) selon YouTube Music. */
const hood = neighborhood('Paramore', [
  { videoId: 'fob', artists: ['Fall Out Boy'] },
  { videoId: 'mcr', artists: ['My Chemical Romance'] },
  { videoId: 'avril', artists: ['Avril Lavigne'] },
  { videoId: 'sws', artists: ['Sleeping With Sirens', 'Kellin Quinn'] },
]);
const ref = { bpm: 160, energy: -7 };

describe('radio : artistes', () => {
  it('sépare les collaborations et ignore la casse et « - Topic »', () => {
    expect(artistNames('Ben PLG, Gazo feat. Tiakola')).toEqual(['ben plg', 'gazo', 'tiakola']);
    expect(artistNames('Bigflo et Oli')).toEqual(['bigflo', 'oli']);
    expect(artistNames('Ninho x Jul')).toEqual(['ninho', 'jul']);
    expect(artistNames('Paramore - Topic')).toEqual(['paramore']);
    expect(artistNames(undefined)).toEqual([]);
  });
});

describe('radio : continuité avec le morceau courant', () => {
  it('un morceau de la liste « à suivre » est proche, d’autant plus qu’il est haut', () => {
    expect(similarity({ videoId: 'fob' }, hood)).toBe(1);
    expect(similarity({ videoId: 'sws' }, hood)).toBeGreaterThanOrEqual(CLOSE);
    expect(similarity({ videoId: 'fob' }, hood)).toBeGreaterThan(similarity({ videoId: 'sws' }, hood));
  });

  it('un autre titre d’un artiste du voisinage est proche aussi', () => {
    expect(similarity({ videoId: 'autre', artist: 'Paramore' }, hood)).toBe(0.6);
    expect(similarity({ videoId: 'autre', artist: 'Kellin Quinn' }, hood)).toBe(0.6);
  });

  it('du rap français après du pop-punk n’est pas proche, même au bon tempo', () => {
    expect(similarity({ videoId: 'plg', artist: 'Ben PLG', profile: { bpm: 130, energy: -8 } }, hood, ref)).toBe(0);
    expect(similarity({ videoId: 'x', artist: 'Inconnu', profile: { bpm: 80, energy: -7 } }, hood, ref)).toBeLessThan(CLOSE);
  });

  it('l’audio affine : tempo voisin en bonus, tempo et énergie éloignés en malus', () => {
    const same = similarity({ videoId: 'x', artist: 'Paramore', profile: { bpm: 158, energy: -7 } }, hood, ref);
    const far = similarity({ videoId: 'x', artist: 'Paramore', profile: { bpm: 100, energy: -16 } }, hood, ref);
    expect(same).toBeCloseTo(0.75, 5);
    expect(far).toBeCloseTo(0.3, 5);
  });
});

describe('radio du salon : choix', () => {
  const ctx: ScoreContext = { tracks: new Map(), artists: new Map(), followed: new Map(), recent: new Set() };
  const room = { artists: new Set(['paramore', 'ben plg']), welcome: new Set<string>(), underserved: new Set<string>() };
  const cands = [
    { key: 'plg', artist: 'Ben PLG', owners: ['léa'], sim: 0 },
    { key: 'clash', artist: 'The Clash', owners: ['max', 'léa'], sim: 0.1 },
    { key: 'fob', artist: 'Fall Out Boy', owners: [], sim: 1 },
    { key: 'paramore2', artist: 'Paramore', owners: ['max'], sim: 0.6 },
  ];

  it('reste dans l’ambiance quand au moins deux morceaux vont avec', () => {
    const { pool, jump } = closePool(cands);
    expect(jump).toBe(false);
    expect(pool.map((c) => c.key)).toEqual(['fob', 'paramore2']);
  });

  it('change d’ambiance seulement faute de mieux, en préférant le moins brutal', () => {
    const { pool, jump } = closePool(cands.slice(0, 2));
    expect(jump).toBe(true);
    const scored = pool.map((c) => ({ ...c, boost: roomBoost(c, room) }));
    // Sans exploration, sur 200 tirages, le plus proche l'emporte largement.
    let clash = 0;
    let seed = 1;
    const rng = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < 200; i++) if (pickCandidate(scored, ctx, rng, 0)?.candidate.key === 'clash') clash++;
    expect(clash).toBeGreaterThan(150);
  });

  it('favorise les favoris du salon, puis les nouveaux venus et ceux qu’on n’a pas servis', () => {
    const fav = { key: 'a', artist: 'Paramore', owners: ['max'], sim: 0.6 };
    const rel = { key: 'b', artist: 'Fall Out Boy', owners: [], sim: 0.6 };
    expect(roomBoost(fav, room)).toBeGreaterThan(roomBoost(rel, room));
    expect(roomBoost(fav, { ...room, welcome: new Set(['max']) })).toBeCloseTo(roomBoost(fav, room) * 3, 5);
    expect(roomBoost(fav, { ...room, underserved: new Set(['max']) })).toBeCloseTo(roomBoost(fav, room) * 1.5, 5);
    // Un favori sans rapport reste loin derrière un morceau proche.
    expect(roomBoost({ ...fav, sim: 0 }, room)).toBeLessThan(roomBoost(rel, room) / 3);
  });
});
