import { describe, expect, it } from 'vitest';
import { buildAnalysis, camelot, enqueue, estimateKey, estimateTempo, keyCompatibility, parseAnalyzerOutput, tempoGap } from '../src/audio/analysis.js';

const grid = (bpm: number, n: number, start = 0.5) => Array.from({ length: n }, (_, i) => start + (i * 60) / bpm);
/** Chroma synthétique : notes de la gamme de do majeur renforcées. */
const C_MAJOR_CHROMA = [1, 0.1, 0.5, 0.1, 0.7, 0.6, 0.1, 0.9, 0.1, 0.5, 0.1, 0.3];

describe('analyse : sortie du worker', () => {
  it('lit une sortie valide', () => {
    const r = parseAnalyzerOutput(JSON.stringify({ beats: [1, 2], downbeats: [1], chroma: C_MAJOR_CHROMA, duration: 200 }));
    expect(r?.duration).toBe(200);
  });

  it('ignore un message de bibliothèque avant le JSON (premier téléchargement du modèle)', () => {
    const json = JSON.stringify({ beats: [1, 2], downbeats: [1], chroma: C_MAJOR_CHROMA, duration: 200 });
    expect(parseAnalyzerOutput(`Downloading: "https://…/final0.ckpt" to /data/models\n${json}\n`)?.duration).toBe(200);
  });

  it('refuse une sortie incomplète ou illisible', () => {
    expect(parseAnalyzerOutput('pas du json')).toBeUndefined();
    expect(parseAnalyzerOutput(JSON.stringify({ beats: [1], downbeats: [], chroma: [1, 2], duration: 1 }))).toBeUndefined();
    expect(parseAnalyzerOutput(JSON.stringify({ beats: ['a'], downbeats: [], chroma: C_MAJOR_CHROMA, duration: 1 }))).toBeUndefined();
  });
});

describe('analyse : tempo', () => {
  it('retrouve le tempo d’une grille régulière', () => {
    const t = estimateTempo(grid(116, 200));
    expect(t?.bpm).toBeCloseTo(116, 1);
    expect(t?.beatJitterMs).toBeLessThan(1);
  });

  it('ignore un temps manqué et un temps parasite', () => {
    const beats = grid(120, 100);
    beats.splice(40, 1); // temps manqué
    beats.push(beats[70]! + 0.05); // détection parasite
    beats.sort((a, b) => a - b);
    expect(estimateTempo(beats)?.bpm).toBeCloseTo(120, 0);
  });

  it('ne conclut rien avec trop peu de temps', () => {
    expect(estimateTempo([0, 0.5, 1])).toBeUndefined();
  });
});

describe('analyse : tonalité', () => {
  it('reconnaît do majeur et sa transposition', () => {
    expect(estimateKey(C_MAJOR_CHROMA)).toMatchObject({ tonic: 0, mode: 'major' });
    const d = C_MAJOR_CHROMA.map((_, i) => C_MAJOR_CHROMA[(i + 10) % 12]!); // +2 demi-tons = ré
    expect(estimateKey(d)).toMatchObject({ tonic: 2, mode: 'major' });
  });

  it('ne devine rien sur un chroma plat', () => {
    expect(estimateKey(new Array(12).fill(0.5))).toBeUndefined();
  });

  it('place les tonalités sur la roue Camelot', () => {
    expect(camelot({ tonic: 0, mode: 'major' })).toEqual({ num: 8, letter: 'B' });
    expect(camelot({ tonic: 9, mode: 'minor' })).toEqual({ num: 8, letter: 'A' });
    expect(camelot({ tonic: 7, mode: 'major' })).toEqual({ num: 9, letter: 'B' });
    expect(camelot({ tonic: 5, mode: 'major' })).toEqual({ num: 7, letter: 'B' });
    expect(camelot({ tonic: 11, mode: 'major' })).toEqual({ num: 1, letter: 'B' });
  });

  it('juge la compatibilité harmonique', () => {
    const C = { tonic: 0, mode: 'major' as const };
    expect(keyCompatibility(C, C)).toBe(1);
    expect(keyCompatibility(C, { tonic: 9, mode: 'minor' })).toBe(0.8); // relative
    expect(keyCompatibility(C, { tonic: 7, mode: 'major' })).toBe(0.8); // quinte
    expect(keyCompatibility({ tonic: 11, mode: 'major' }, { tonic: 5, mode: 'major' })).toBe(0); // 1B / 7B
    expect(keyCompatibility({ tonic: 11, mode: 'major' }, { tonic: 4, mode: 'major' })).toBe(0.8); // 1B / 12B
  });
});

describe('analyse : compatibilité de tempo', () => {
  it('tient compte du demi et du double tempo', () => {
    expect(tempoGap(120, 120)).toBe(0);
    expect(tempoGap(140, 70)).toBe(0);
    expect(tempoGap(120, 126)).toBeCloseTo(0.05, 3);
  });

  it('assemble le résultat final', () => {
    const a = buildAnalysis({ beats: grid(122.7, 300), downbeats: [0.5], chroma: C_MAJOR_CHROMA, duration: 320 });
    expect(a?.bpm).toBeCloseTo(122.7, 1);
    expect(a?.key?.mode).toBe('major');
    expect(a?.durationSec).toBe(320);
    expect(a?.structure).toBeUndefined();
  });

  it('garde l’énergie des mesures et en tire la structure', () => {
    const E = [...Array(8).fill(-20), ...Array(48).fill(-10), ...Array(8).fill(-21)];
    const beats = grid(120, 4 * E.length + 1);
    const a = buildAnalysis({ beats, downbeats: beats.filter((_, i) => i % 4 === 0), chroma: C_MAJOR_CHROMA, duration: 140, barEnergy: E });
    expect(a?.barEnergy).toHaveLength(64);
    expect(a?.structure).toMatchObject({ introEndBar: 8, outroStartBar: 56 });
    expect(a).not.toHaveProperty('drops');
  });
});

describe('analyse : file d’attente', () => {
  const urgent = new Set(['cur', 'next']);
  const isUrgent = (j: string) => urgent.has(j);

  it('fait passer le morceau en cours et le suivant devant les analyses en masse', () => {
    const q = ['s1', 's2', 's3'];
    enqueue(q, 'next', true, isUrgent);
    enqueue(q, 'cur', true, isUrgent);
    expect(q).toEqual(['next', 'cur', 's1', 's2', 's3']);
  });

  it('remonte une analyse déjà en attente quand elle devient urgente, sans doublon', () => {
    const q = ['s1', 's2', 'next'];
    enqueue(q, 'next', true, isUrgent);
    expect(q).toEqual(['next', 's1', 's2']);
    enqueue(q, 's1', false, isUrgent);
    expect(q).toEqual(['next', 's1', 's2']);
    enqueue(q, 's4', false, isUrgent);
    expect(q.at(-1)).toBe('s4');
  });
});
