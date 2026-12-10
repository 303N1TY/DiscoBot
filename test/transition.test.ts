import { describe, expect, it } from 'vitest';
import type { MusicalKey } from '../src/audio/analysis.js';
import {
  beatsPerBar,
  type Deck,
  MAX_SKIP_SEC,
  mixDuration,
  packetsToSkip,
  planBlend,
  planEcho,
  planFade,
  planMix,
  transitionArgs,
  transitionFilter,
  type MixPlan,
} from '../src/audio/transition.js';

const r = (x: number) => Math.round(x * 10000) / 10000;

/**
 * Morceau synthétique régulier à 4 temps : `sections` = [mesures, énergie dB] dans l'ordre.
 * Le premier temps tombe à `start`.
 */
function deck(bpm: number, sections: Array<[number, number]>, opts: { start?: number; key?: MusicalKey; jitter?: number } = {}): Deck {
  const barEnergy = sections.flatMap(([n, e]) => Array<number>(n).fill(e));
  const beat = 60 / bpm;
  const start = opts.start ?? 0.2;
  const beats = Array.from({ length: barEnergy.length * 4 + 1 }, (_, i) => r(start + i * beat));
  return {
    bpm,
    beats,
    downbeats: beats.filter((_, i) => i % 4 === 0),
    beatJitterMs: opts.jitter ?? 8,
    durationSec: r(beats.at(-1)! + 2),
    barEnergy,
    key: opts.key,
  };
}

const A_MIN: MusicalKey = { tonic: 9, mode: 'minor', confidence: 0.1 }; // 8A
const E_MIN: MusicalKey = { tonic: 4, mode: 'minor', confidence: 0.1 }; // 9A, voisine
const F_MAJ: MusicalKey = { tonic: 5, mode: 'major', confidence: 0.1 }; // 7B, incompatible avec 9A

/** A : intro 8, morceau, outro calme de 8 mesures. B : intro calme de 16 mesures puis le morceau. */
const A = deck(124, [[8, -20], [56, -10], [8, -22]], { key: A_MIN });
const B = deck(126, [[16, -21], [48, -10], [8, -20]], { key: E_MIN });
const aEnd = A.durationSec;

describe('DJ : mix calé', () => {
  it('sort au début de l’outro de A et fait tomber la première phrase pleine de B à la fin du mix', () => {
    const p = planBlend({ a: A, b: B, aEndSec: aEnd, aNowSec: 30 })!;
    expect(p.style).toBe('blend');
    expect(p.bars).toBe(8);
    expect(p.cutA).toBeCloseTo(A.downbeats[64]!, 3);
    // B entre 8 mesures avant sa mesure 16 (fin de l'intro) : le refrain arrive quand A s'en va.
    expect(p.entryB).toBeCloseTo(B.downbeats[8]!, 3);
    expect(p.resumeB).toBeCloseTo(B.downbeats[16]!, 3);
    expect(p.lenB).toBeCloseTo((32 * 60) / 126, 2);
    expect(p.tempoA).toBeCloseTo(126 / 124, 3);
    expect(p.swapAt).toBeCloseTo(p.lenB / 2, 3);
    expect(p.preB).toBe(0);
    expect(mixDuration(p)).toBeCloseTo(p.lenB, 3);
  });

  it('raccourcit le mix quand les tonalités se heurtent', () => {
    const p = planBlend({ a: A, b: { ...B, key: F_MAJ }, aEndSec: aEnd, aNowSec: 30 })!;
    expect(p.bars).toBe(2);
    expect(p.entryB).toBeCloseTo(B.downbeats[14]!, 3);
  });

  it('ne saute pas le couplet d’un morceau pop pris pour une intro (à peine plus bas que le refrain)', () => {
    const pop = deck(126, [[16, -15], [48, -10]], { key: E_MIN });
    const p = planBlend({ a: A, b: pop, aEndSec: aEnd, aNowSec: 30 })!;
    expect(p.entryB).toBeCloseTo(pop.downbeats[0]!, 3);
    const e = planEcho({ a: A, b: deck(95, [[24, -15], [48, -10]]), aEndSec: aEnd, aNowSec: 30 })!;
    expect(e.entryB).toBeCloseTo(0.2, 3);
  });

  it('cale l’arrivée sur la fin de l’intro en temps, même si un temps fort a été manqué', () => {
    // Le détecteur a raté le temps fort de la mesure 3 : les « mesures » ne font plus toutes 4 temps.
    const b = { ...B, downbeats: B.downbeats.filter((_, i) => i !== 3), barEnergy: [-21, -21, -21, ...B.barEnergy!.slice(4)] };
    const p = planBlend({ a: A, b, aEndSec: aEnd, aNowSec: 30 })!;
    expect(p.resumeB).toBeCloseTo(B.downbeats[16]!, 3);
  });

  it('mixe sur 4 mesures quand ni l’outro de A ni l’intro de B ne laissent de place', () => {
    const a = deck(124, [[4, -20], [64, -10], [4, -22]]);
    const b = deck(124, [[4, -21], [64, -10]]);
    const p = planBlend({ a, b, aEndSec: a.durationSec, aNowSec: 30 })!;
    expect(p.bars).toBe(4);
    // A doit tenir jusqu'à l'échange des basses : sortie 2 mesures avant la fin de sa musique.
    expect(p.cutA).toBeCloseTo(a.downbeats[68]!, 3);
    expect(p.entryB).toBeCloseTo(b.downbeats[0]!, 3);
  });

  it('ne coupe pas dans le passé : déjà dans l’outro, il sort plus loin sur la grille', () => {
    const p = planBlend({ a: A, b: B, aEndSec: aEnd, aNowSec: A.downbeats[65]! })!;
    expect(p.cutA).toBeGreaterThanOrEqual(A.downbeats[65]!);
    expect(p.cutA + p.lenA).toBeLessThanOrEqual(aEnd - 0.2);
  });

  it('respecte le début utile de B (intro parlée coupée par SponsorBlock)', () => {
    const p = planBlend({ a: A, b: B, aEndSec: aEnd, aNowSec: 30, bStartSec: B.downbeats[10]! - 0.3 })!;
    expect(p.entryB).toBeGreaterThanOrEqual(B.downbeats[10]! - 0.3);
  });

  it('refuse les tempos trop éloignés, une grille irrégulière ou des mesures différentes', () => {
    expect(planBlend({ a: A, b: deck(134, [[64, -10]]), aEndSec: aEnd, aNowSec: 30 })).toBeUndefined();
    expect(planBlend({ a: A, b: { ...B, beatJitterMs: 60 }, aEndSec: aEnd, aNowSec: 30 })).toBeUndefined();
    const valse = { ...B, downbeats: B.beats.filter((_, i) => i % 3 === 0) };
    expect(beatsPerBar(valse)).toBe(3);
    expect(planBlend({ a: A, b: valse, aEndSec: aEnd, aNowSec: 30 })).toBeUndefined();
  });

  it('n’ampute jamais la fin de A de plus d’une minute, même si la structure se trompe', () => {
    // « Outro » détectée très tôt (long passage calme), puis encore 2 minutes de musique.
    const a = deck(124, [[8, -20], [40, -10], [70, -22]]);
    const p = planBlend({ a, b: B, aEndSec: a.durationSec, aNowSec: 30 })!;
    expect(a.durationSec - (p.cutA + p.lenA)).toBeLessThanOrEqual(MAX_SKIP_SEC);
  });
});

describe('DJ : sortie en écho', () => {
  const far = deck(95, [[4, -20], [48, -10], [8, -20]]);

  it('termine la dernière phrase pleine de A et fait entrer B sur le temps fort suivant', () => {
    const p = planMix({ a: A, b: far, aEndSec: aEnd, aNowSec: 30 })!;
    expect(p.style).toBe('echo');
    // La mesure qui précède l'outro part en écho.
    expect(p.cutA).toBeCloseTo(A.downbeats[63]!, 2);
    expect(p.lenA).toBeCloseTo(A.downbeats[64]! - A.downbeats[63]!, 3);
    expect(p.preB).toBeCloseTo(p.lenA, 3);
    expect(p.beatA).toBeCloseTo(60 / 124, 3);
    expect(p.entryB).toBeCloseTo(far.downbeats[0]!, 3);
    // B continue jusqu'à un de ses temps, après les 6 répétitions de l'écho.
    expect(p.lenB).toBeGreaterThanOrEqual(6 * (60 / 124));
    expect(far.beats.some((t) => Math.abs(t - p.resumeB) < 0.001)).toBe(true);
  });

  it('écourte une intro calme interminable de B', () => {
    const b = deck(95, [[24, -22], [48, -10]]);
    const p = planEcho({ a: A, b, aEndSec: aEnd, aNowSec: 30 })!;
    expect(p.entryB).toBeCloseTo(b.downbeats[20]!, 3);
  });

  it('se contente de la grille de A quand B n’est pas analysé', () => {
    const p = planMix({ a: A, aEndSec: aEnd, aNowSec: 30, bStartSec: 3, bDurationSec: 200 })!;
    expect(p.style).toBe('echo');
    expect(p.entryB).toBe(3);
  });
});

describe('DJ : fondu enchaîné', () => {
  it('sans analyse, fond A dans B sur les dernières secondes', () => {
    const p = planMix({ aEndSec: 200, aNowSec: 150, bStartSec: 4, bDurationSec: 180 })!;
    expect(p.style).toBe('fade');
    expect(p.cutA).toBeCloseTo(200 - 1.5 - 6, 3);
    expect(p.entryB).toBe(4);
    expect(p.resumeB).toBe(10);
  });

  it('sans analyse de A, part de la musique de B (pas de son silence)', () => {
    const b = deck(124, [[2, -60], [40, -10]]);
    const p = planFade({ b, aEndSec: 200, aNowSec: 150 })!;
    expect(p.entryB).toBeCloseTo(b.downbeats[2]!, 3);
  });

  it('abandonne quand il ne reste plus le temps', () => {
    expect(planMix({ aEndSec: 200, aNowSec: 197, bDurationSec: 180 })).toBeUndefined();
  });
});

describe('DJ : rendu ffmpeg', () => {
  const blend: MixPlan = { style: 'blend', cutA: 215.3, lenA: 16.56, tempoA: 1.0602, entryB: 0.1, preB: 0, lenB: 15.62, resumeB: 15.72, bars: 8, swapAt: 7.81 };

  it('mix calé : A étiré, égaliseur 3 bandes, basses échangées net sur le temps fort du milieu', () => {
    const f = transitionFilter(blend, -2, 0);
    expect(f).toContain('atempo=1.0602');
    expect(f).toContain('acrossover=split=180 3000[aL][aM][aH]');
    expect(f).toContain('[aL]afade=t=out:st=7.795:d=0.030');
    expect(f).toContain('[bL]afade=t=in:st=7.795:d=0.030');
    expect(f).toContain('[bH]afade=t=in:st=0:d=7.810:curve=qsin');
    expect(f).toContain('volume=-2dB');
    // Garde-fou au-dessus de 0 dBFS : A seul (crêtes d'un master actuel) n'est pas touché à la jonction.
    expect(f).toMatch(/amix=inputs=6:normalize=0.*atrim=0:15\.620,volume=-3dB,alimiter=limit=1:.*latency=1,volume=3dB/);
  });

  it('mix calé avec stems : la voix de A s’efface avant l’échange des basses', () => {
    const f = transitionFilter(blend, 0, 0, true);
    expect(f).toContain('[2:a]atrim=0:16.560');
    expect(f).toContain('afade=t=out:st=0:d=3.905[aV]');
    const args = transitionArgs(blend, 'a.webm', 'b.webm', { bitrateKbps: 256, stemsA: { vocals: 'v.flac', noVocals: 'nv.flac' } });
    const inputs = args.flatMap((x, k) => (x === '-i' ? [args[k + 1]] : []));
    expect(inputs).toEqual(['nv.flac', 'b.webm', 'v.flac']);
    expect(args.filter((x) => x === '-ss')).toHaveLength(1);
  });

  it('écho : dernier temps répété au tempo de A, graves coupés, B décalé d’une mesure', () => {
    const p: MixPlan = { style: 'echo', cutA: 120, lenA: 2, tempoA: 1, entryB: 1, preB: 2, lenB: 3.1, resumeB: 4.1, beatA: 0.5 };
    const f = transitionFilter(p);
    expect(f).toContain('highpass=f=300');
    expect(f).toContain('aecho=0:1:500|1000|1500|2000|2500|3000:');
    expect(f).toContain('adelay=72000S:all=1');
    expect(f).toContain('adelay=96000S:all=1[bb]');
    expect(f).toContain('atrim=0:5.100');
    // Pas de stems hors mix calé : A est relu depuis le fichier.
    const args = transitionArgs(p, 'a.webm', 'b.webm', { bitrateKbps: 128, stemsA: { vocals: 'v.flac', noVocals: 'nv.flac' } });
    expect(args.slice(args.indexOf('-ss'), args.indexOf('-ss') + 4)).toEqual(['-ss', '120.000', '-i', 'a.webm']);
    expect(args).not.toContain('v.flac');
  });

  it('fondu : courbes à puissance constante', () => {
    const p: MixPlan = { style: 'fade', cutA: 190, lenA: 6, tempoA: 1, entryB: 0, preB: 0, lenB: 6, resumeB: 6 };
    const f = transitionFilter(p);
    expect(f).toContain('afade=t=out:st=0:d=6.000:curve=qsin[a]');
    expect(f).toContain('afade=t=in:st=0:d=6.000:curve=qsin[b]');
  });

  it('encode le raccord en Opus 20 ms, une seule fois', () => {
    const args = transitionArgs(blend, 'a.webm', 'b.webm', { bitrateKbps: 256 });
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
