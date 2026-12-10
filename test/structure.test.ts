import { describe, expect, it } from 'vitest';
import { analyzeStructure, phrasePhase, snapBar, trackEnergy } from '../src/audio/structure.js';

/** Morceau type : intro calme (16 mesures), couplet, refrain, break, refrain final, outro calme (12 mesures). */
const E = [...Array(16).fill(-21), ...Array(16).fill(-13), ...Array(16).fill(-9), ...Array(16).fill(-15), ...Array(16).fill(-9), ...Array(12).fill(-22)];

describe('structure : grille des phrases', () => {
  it('trouve la grille quand les sections tombent sur des multiples de 8', () => {
    expect(phrasePhase(E)).toBe(0);
  });

  it('se recale quand le morceau commence par une mesure de levée', () => {
    expect(phrasePhase([-30, ...E])).toBe(1);
    expect(phrasePhase([-30, -30, -30, ...E])).toBe(3);
  });

  it('ramène une mesure sur la grille de 4', () => {
    expect(snapBar(13, 0)).toBe(12);
    expect(snapBar(13, 1)).toBe(13);
    expect(snapBar(12, 1)).toBe(9);
    expect(snapBar(2, 3)).toBe(-1);
  });
});

describe('structure : sections', () => {
  it('repère la fin de l’intro et le début de l’outro', () => {
    const s = analyzeStructure(E)!;
    expect(s.introEndBar).toBe(16);
    expect(s.outroStartBar).toBe(80);
    expect(s.musicStartBar).toBe(0);
    expect(s.musicEndBar).toBe(92);
  });

  it('ignore le silence du début et le fondu de la fin', () => {
    const s = analyzeStructure([-60, -60, ...E, -30, -35, -40, -50])!;
    expect(s.musicStartBar).toBe(2);
    expect(s.phase).toBe(2);
    expect(s.introEndBar).toBe(18);
    // Outro calme gardée (−22 dB), fondu final (sous la médiane − 14 dB) écarté.
    expect(s.musicEndBar).toBe(94);
  });

  it('distingue une vraie intro calme d’un couplet à peine plus bas que le refrain', () => {
    expect(analyzeStructure(E)!.introQuiet).toBe(true);
    const pop = [...Array(16).fill(-14), ...Array(48).fill(-9)];
    expect(analyzeStructure(pop)!.introEndBar).toBe(16);
    expect(analyzeStructure(pop)!.introQuiet).toBe(false);
  });

  it('sans intro ni outro, elles coïncident avec le début et la fin de la musique', () => {
    const flat = Array(40).fill(-10);
    const s = analyzeStructure(flat)!;
    expect(s.introEndBar).toBe(0);
    expect(s.outroStartBar).toBe(40);
    expect(s.musicEndBar).toBe(40);
  });

  it('reste muette sur un morceau trop court', () => {
    expect(analyzeStructure(Array(10).fill(-10))).toBeUndefined();
    expect(trackEnergy(Array(5).fill(-10))).toBeUndefined();
    expect(trackEnergy(E)).toBe(-13);
  });
});
