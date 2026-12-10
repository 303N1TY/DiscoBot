import { describe, expect, it } from 'vitest';
import { findDrops, introEnd, lastDrop, nextDrop, outroStart, trackEnergy } from '../src/audio/structure.js';

/** Morceau type : intro calme (16 mesures), couplet, drop, break, drop final, outro calme (12 mesures). */
const E = [...Array(16).fill(-21), ...Array(16).fill(-13), ...Array(16).fill(-9), ...Array(16).fill(-15), ...Array(16).fill(-9), ...Array(12).fill(-22)];
const downbeats = Array.from({ length: E.length + 1 }, (_, i) => i * 2);

describe('structure : drops et sections', () => {
  it('repère les drops (une seule fois par montée)', () => {
    expect(findDrops(downbeats, E)).toEqual([32, 64, 128]);
  });

  it('trouve la fin d’une intro trop longue et le début d’une outro trop longue', () => {
    expect(introEnd(downbeats, E)).toBe(32);
    expect(outroStart(downbeats, E)).toBe(160);
  });

  it('ne coupe pas une intro ou une outro courte', () => {
    const short = [...Array(4).fill(-20), ...Array(40).fill(-10), ...Array(4).fill(-20)];
    const db = Array.from({ length: short.length + 1 }, (_, i) => i * 2);
    expect(introEnd(db, short)).toBeUndefined();
    expect(outroStart(db, short)).toBeUndefined();
  });

  it('reste muet sur un morceau trop court ou plat', () => {
    expect(findDrops(downbeats, E.slice(0, 8))).toEqual([]);
    expect(findDrops(downbeats, Array(60).fill(-10))).toEqual([]);
    expect(trackEnergy([-10, -12])).toBeUndefined();
    expect(trackEnergy(E)).toBe(-13);
  });

  it('choisit le prochain drop et le dernier passé', () => {
    const d = [32, 64, 128];
    expect(nextDrop(d, 40)).toBe(64);
    expect(nextDrop(d, 63.5)).toBe(128);
    expect(nextDrop(d, 130)).toBeUndefined();
    expect(lastDrop(d, 70)).toBe(64);
    expect(lastDrop(d, 33)).toBeUndefined();
  });
});
