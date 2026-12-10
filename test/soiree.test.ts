import { describe, expect, it } from 'vitest';
import { arcTarget, parseDuration, planSoiree, type SoireeTrack } from '../src/player/soiree.js';

describe('mode Soirée', () => {
  it('lit les durées courantes', () => {
    expect(parseDuration('3h')).toBe(10800);
    expect(parseDuration('1h30')).toBe(5400);
    expect(parseDuration('90min')).toBe(5400);
    expect(parseDuration('45')).toBe(2700);
    expect(parseDuration('1,5h')).toBe(5400);
    expect(parseDuration('demain')).toBeUndefined();
    expect(parseDuration('')).toBeUndefined();
  });

  it('dessine les arcs (pic de la montée vers 70 %)', () => {
    expect(arcTarget('montee', 0)).toBeLessThan(arcTarget('montee', 0.5));
    expect(arcTarget('montee', 0.7)).toBeCloseTo(1);
    expect(arcTarget('montee', 1)).toBeLessThan(1);
    expect(arcTarget('descente', 0)).toBeGreaterThan(arcTarget('descente', 1));
    expect(arcTarget('plateau', 0.3)).toBe(arcTarget('plateau', 0.9));
  });

  it('fait monter l’énergie en montée', () => {
    const tracks: SoireeTrack[] = [-6, -14, -8, -18, -10, -12].map((e, i) => ({ id: `t${i}`, energy: e, durationSec: 200, bpm: 120 }));
    const order = planSoiree(tracks, 'montee');
    const energy = (id: string) => tracks.find((t) => t.id === id)!.energy!;
    // Début calme (arc à 25 %), pic vers 70 % de la soirée.
    expect(energy(order[0]!)).toBeLessThanOrEqual(-14);
    expect(order.map(energy).indexOf(-6)).toBeGreaterThanOrEqual(3);
    expect(order.slice(0, 4).map(energy)).toEqual([...order.slice(0, 4).map(energy)].sort((a, b) => a - b));
    expect(new Set(order).size).toBe(tracks.length);
  });

  it('évite deux choix de suite de la même personne', () => {
    const tracks: SoireeTrack[] = [
      { id: 'a1', requesterId: 'A', energy: -10 },
      { id: 'a2', requesterId: 'A', energy: -10 },
      { id: 'a3', requesterId: 'A', energy: -10 },
      { id: 'b1', requesterId: 'B', energy: -10 },
      { id: 'b2', requesterId: 'B', energy: -10 },
    ];
    const order = planSoiree(tracks, 'plateau');
    expect(order.slice(0, 4).map((id) => id[0])).toEqual(['a', 'b', 'a', 'b']);
  });

  it('garde les morceaux sans analyse', () => {
    expect(planSoiree([{ id: 'x' }, { id: 'y', energy: -10 }], 'vagues').sort()).toEqual(['x', 'y']);
  });
});
