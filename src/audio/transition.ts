/**
 * Transitions de DJ calées sur les phrases. Fonctions pures, testées (`test/transition.test.ts`).
 *
 * Seul le raccord est encodé : A est transmis tel quel jusqu'au point de coupe, puis on joue le raccord
 * (A étiré au tempo de B, mixé avec l'entrée de B, échange des basses au milieu), puis B tel quel.
 *
 *   A ───────────────[cutA ····· A étiré ·····]
 *                    [entryB ··· B ··········][resumeB ─────────── B
 *                     ←────── raccord (lenB) ─→
 */
import type { TrackAnalysis } from './analysis.js';

/** Écart de tempo maximal pour un raccord calé ; au-delà, enchaînement normal. */
export const MAX_TEMPO_GAP = 0.06;
/** Longueur du raccord en temps (8 mesures de 4 temps). */
export const TRANSITION_BEATS = 32;
/** Fréquence de séparation graves / aigus pour l'échange des basses. */
export const BASS_SPLIT_HZ = 200;

export interface TransitionPlan {
  /** Instant de A où commence le raccord (s), sur un temps fort. */
  cutA: number;
  /** Durée de A utilisée dans le raccord, à son tempo d'origine (s). */
  lenA: number;
  /** Instant de B où il entre (s), sur un temps fort. */
  entryB: number;
  /** Durée du raccord = durée de B utilisée (s). */
  lenB: number;
  /** Facteur de vitesse appliqué à A (atempo) pour qu'il dure lenB. */
  tempoA: number;
  /** Instant du raccord où graves de A et de B s'échangent (s). */
  bassSwapAt: number;
  /** Instant de B où sa lecture directe reprend après le raccord (s). */
  resumeB: number;
}

/** Indice du temps le plus proche de `t` (tolérance 60 ms), sinon -1. */
function beatIndex(beats: number[], t: number): number {
  let best = -1;
  let gap = 0.06;
  for (let i = 0; i < beats.length; i++) {
    const d = Math.abs(beats[i]! - t);
    if (d <= gap) {
      gap = d;
      best = i;
    }
  }
  return best;
}

/**
 * Temps forts candidats pour couper A, du plus tardif au plus précoce : d'abord les débuts de phrase
 * (toutes les 8 mesures depuis le premier temps fort), puis toutes les 4 mesures, puis n'importe lequel.
 */
function cutCandidates(downbeats: number[]): number[] {
  const tiers = [8, 4, 1].map((step) => downbeats.filter((_, i) => i % step === 0).reverse());
  return [...new Set(tiers.flat())];
}

export interface PlanInput {
  a: Pick<TrackAnalysis, 'bpm' | 'beats' | 'downbeats'>;
  b: Pick<TrackAnalysis, 'bpm' | 'beats' | 'downbeats' | 'durationSec'>;
  /** Fin utile de A (durée, ou début de l'outro coupée par SponsorBlock). */
  aEndSec: number;
  /** Position actuelle dans A : on ne coupe pas dans le passé (marge comprise). */
  aNowSec?: number;
  beats?: number;
  /** Mode Edit : B n'entre pas avant cet instant (fin de son intro). */
  bEntryMin?: number;
}

/** Prépare un raccord calé, ou undefined si les morceaux ne s'y prêtent pas (tempo, analyse incomplète). */
export function planTransition(i: PlanInput): TransitionPlan | undefined {
  const n = i.beats ?? TRANSITION_BEATS;
  const { a, b } = i;
  if (!(a.bpm > 0 && b.bpm > 0) || Math.abs(a.bpm - b.bpm) / a.bpm > MAX_TEMPO_GAP) return undefined;

  // Entrée de B : premier temps fort suivi d'assez de temps pour tout le raccord.
  let entryB: number | undefined;
  let lenB = 0;
  for (const d of b.downbeats) {
    if (i.bEntryMin !== undefined && d < i.bEntryMin - 0.05) continue;
    const j = beatIndex(b.beats, d);
    if (j >= 0 && j + n < b.beats.length) {
      entryB = b.beats[j]!;
      lenB = b.beats[j + n]! - entryB;
      break;
    }
  }
  if (entryB === undefined || lenB <= 0 || entryB + lenB > b.durationSec - 10) return undefined;

  const earliest = Math.max(i.aEndSec * 0.5, (i.aNowSec ?? 0) + 20);
  for (const d of cutCandidates(a.downbeats)) {
    const k = beatIndex(a.beats, d);
    if (k < 0 || k + n >= a.beats.length) continue;
    const cutA = a.beats[k]!;
    const lenA = a.beats[k + n]! - cutA;
    if (cutA < earliest || cutA + lenA > i.aEndSec - 0.5) continue;
    const r = (x: number) => Math.round(x * 1000) / 1000;
    return {
      cutA: r(cutA),
      lenA: r(lenA),
      entryB: r(entryB),
      lenB: r(lenB),
      tempoA: Math.round((lenA / lenB) * 10000) / 10000,
      bassSwapAt: r(lenB / 2),
      resumeB: r(entryB + lenB),
    };
  }
  return undefined;
}

/**
 * Graphe ffmpeg du raccord. Entrées : 0 = A (coupé à cutA), 1 = B (coupé à entryB) ;
 * avec `vocalsA`, 0 = instrumental de A et 2 = voix de A (tranches qui commencent à cutA).
 * Graves et aigus séparés (Linkwitz-Riley, somme à plat) : les aigus se croisent en fondu,
 * les graves s'échangent net sur le temps fort du milieu ; la voix de A s'efface sur le premier quart.
 */
export function transitionFilter(p: TransitionPlan, gainA = 0, gainB = 0, vocalsA = false): string {
  const L = p.lenB.toFixed(3);
  const M = p.bassSwapAt.toFixed(3);
  const half = (p.lenB / 2).toFixed(3);
  const prep = (src: number, len: number, extra: string, gain: number) =>
    `[${src}:a]atrim=0:${len.toFixed(3)},asetpts=PTS-STARTPTS${extra},aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo${gain ? `,volume=${gain}dB` : ''}`;
  const quarter = (p.lenB / 4).toFixed(3);
  const aChain = vocalsA
    ? [
        `${prep(0, p.lenA, `,atempo=${p.tempoA}`, gainA)}[aI]`,
        `${prep(2, p.lenA, `,atempo=${p.tempoA}`, gainA)},volume='max(0,1-t/${quarter})':eval=frame[aV]`,
        `[aI][aV]amix=inputs=2:normalize=0,atrim=0:${L},acrossover=split=${BASS_SPLIT_HZ}[aL][aH]`,
      ]
    : [`${prep(0, p.lenA, `,atempo=${p.tempoA}`, gainA)},atrim=0:${L},acrossover=split=${BASS_SPLIT_HZ}[aL][aH]`];
  return [
    ...aChain,
    `${prep(1, p.lenB, '', gainB)},acrossover=split=${BASS_SPLIT_HZ}[bL][bH]`,
    `[aL]volume='if(lt(t,${M}),1,0)':eval=frame[aL2]`,
    `[bL]volume='if(lt(t,${M}),0,1)':eval=frame[bL2]`,
    // Aigus : A reste plein jusqu'au milieu puis s'efface ; B monte sur la première moitié.
    `[aH]volume='if(lt(t,${M}),1,max(0,1-(t-${M})/${half}))':eval=frame[aH2]`,
    `[bH]volume='min(1,t/${half})':eval=frame[bH2]`,
    `[aL2][aH2][bL2][bH2]amix=inputs=4:normalize=0:duration=longest,atrim=0:${L},alimiter=limit=0.95:level=0[out]`,
  ].join(';');
}

/** Arguments ffmpeg : rendu du raccord en Ogg Opus 20 ms vers stdout. */
export function transitionArgs(
  p: TransitionPlan,
  fileA: string,
  fileB: string,
  opts: { gainA?: number; gainB?: number; bitrateKbps: number; stemsA?: { vocals: string; noVocals: string } },
): string[] {
  // Tranches de stems : elles commencent déjà à cutA.
  const a = opts.stemsA ? ['-i', opts.stemsA.noVocals] : ['-ss', p.cutA.toFixed(3), '-i', fileA];
  return [
    '-hide_banner', '-loglevel', 'error', '-nostdin',
    ...a,
    '-ss', p.entryB.toFixed(3), '-i', fileB,
    ...(opts.stemsA ? ['-i', opts.stemsA.vocals] : []),
    '-filter_complex', transitionFilter(p, opts.gainA, opts.gainB, Boolean(opts.stemsA)),
    '-map', '[out]',
    '-c:a', 'libopus', '-b:a', `${opts.bitrateKbps}k`, '-vbr', 'on', '-compression_level', '10',
    '-application', 'audio', '-frame_duration', '20', '-ar', '48000', '-ac', '2',
    '-f', 'ogg', 'pipe:1',
  ];
}

/** Paquets Opus (20 ms) à sauter quand la bascule arrive en retard sur le point de coupe. */
export function packetsToSkip(lateSec: number): number {
  return Math.max(0, Math.round(lateSec / 0.02));
}
