import { describe, expect, it } from 'vitest';
import { packetsToSkip, planTransition, transitionArgs, transitionFilter } from '../src/audio/transition.js';

/** Morceau synthétique régulier : temps à partir de `start`, un temps fort toutes les 4. */
function track(bpm: number, durationSec: number, start = 0.2) {
  const beats: number[] = [];
  for (let t = start; t < durationSec - 0.5; t += 60 / bpm) beats.push(Math.round(t * 10000) / 10000);
  return { bpm, beats, downbeats: beats.filter((_, i) => i % 4 === 0), durationSec };
}

describe('transition : plan', () => {
  const a = track(116, 240);
  const b = track(122, 300, 0.1);

  it('coupe A sur un début de phrase et fait entrer B sur son premier temps fort', () => {
    const p = planTransition({ a, b, aEndSec: 240 })!;
    expect(p).toBeDefined();
    // Début de phrase : multiple de 8 mesures depuis le premier temps fort.
    const k = a.downbeats.findIndex((d) => Math.abs(d - p.cutA) < 0.001);
    expect(k % 8).toBe(0);
    expect(p.cutA + p.lenA).toBeLessThanOrEqual(240 - 0.5);
    expect(p.entryB).toBeCloseTo(0.1, 3);
    // 32 temps de B à 122 BPM.
    expect(p.lenB).toBeCloseTo((32 * 60) / 122, 1);
    expect(p.tempoA).toBeCloseTo(122 / 116, 2);
    expect(p.bassSwapAt).toBeCloseTo(p.lenB / 2, 3);
    expect(p.resumeB).toBeCloseTo(p.entryB + p.lenB, 3);
  });

  it('respecte une fin anticipée et ne coupe pas dans le passé', () => {
    const p = planTransition({ a, b, aEndSec: 200, aNowSec: 150 })!;
    expect(p.cutA + p.lenA).toBeLessThanOrEqual(199.5);
    expect(p.cutA).toBeGreaterThanOrEqual(170);
  });

  it('refuse un écart de tempo de plus de 6 %', () => {
    expect(planTransition({ a, b: track(130, 300), aEndSec: 240 })).toBeUndefined();
  });

  it('refuse quand il ne reste plus la place', () => {
    expect(planTransition({ a, b, aEndSec: 240, aNowSec: 230 })).toBeUndefined();
    expect(planTransition({ a, b: track(122, 20), aEndSec: 240 })).toBeUndefined();
    expect(planTransition({ a: { ...a, downbeats: [] }, b, aEndSec: 240 })).toBeUndefined();
  });
});

describe('transition : ffmpeg', () => {
  const p = { cutA: 215.3, lenA: 16.56, entryB: 0.1, lenB: 15.62, tempoA: 1.0602, bassSwapAt: 7.81, resumeB: 15.72 };

  it('étire A, sépare graves et aigus et échange les basses au milieu', () => {
    const f = transitionFilter(p, -2, 0);
    expect(f).toContain('atempo=1.0602');
    expect(f).toContain('acrossover=split=200');
    expect(f).toContain("[aL]volume='if(lt(t,7.810),1,0)'");
    expect(f).toContain("[bL]volume='if(lt(t,7.810),0,1)'");
    expect(f).toContain('volume=-2dB');
    expect(f).toMatch(/amix=inputs=4:normalize=0.*atrim=0:15\.620/);
  });

  it('encode le raccord en Opus 20 ms, une seule fois', () => {
    const args = transitionArgs(p, 'a.webm', 'b.webm', { bitrateKbps: 256 });
    expect(args.slice(args.indexOf('-ss'), args.indexOf('-ss') + 4)).toEqual(['-ss', '215.300', '-i', 'a.webm']);
    expect(args).toContain('libopus');
    expect(args[args.indexOf('-frame_duration') + 1]).toBe('20');
    expect(args.filter((x) => x === '-c:a')).toHaveLength(1);
  });

  it('rattrape une bascule en retard au paquet près', () => {
    expect(packetsToSkip(-0.1)).toBe(0);
    expect(packetsToSkip(0.031)).toBe(2);
  });
});

describe('transition : voix de A coupée (stems)', () => {
  const p = { cutA: 215.3, lenA: 16.56, entryB: 0.1, lenB: 15.62, tempoA: 1.0602, bassSwapAt: 7.81, resumeB: 15.72 };

  it('mixe instrumental et voix de A, la voix s’effaçant sur le premier quart', () => {
    const f = transitionFilter(p, 0, 0, true);
    expect(f).toContain('[2:a]atrim=0:16.560');
    expect(f).toContain("volume='max(0,1-t/3.905)'");
    expect(f).toContain('[aI][aV]amix=inputs=2');
  });

  it('lit les tranches de stems depuis leur début', () => {
    const args = transitionArgs(p, 'a.webm', 'b.webm', { bitrateKbps: 256, stemsA: { vocals: 'v.flac', noVocals: 'nv.flac' } });
    const inputs = args.flatMap((x, k) => (x === '-i' ? [args[k + 1]] : []));
    expect(inputs).toEqual(['nv.flac', 'b.webm', 'v.flac']);
    expect(args.filter((x) => x === '-ss')).toHaveLength(1);
  });
});
