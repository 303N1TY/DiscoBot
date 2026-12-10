/**
 * Enchaînements de DJ. Fonctions pures, testées (`test/transition.test.ts`).
 *
 * Comme en cabine, le choix de la technique dépend de la paire de morceaux :
 * - `blend` : tempos proches et grilles fiables → mix calé sur les temps, avec un égaliseur 3 bandes
 *   (B entre par les aigus, échange des basses sur un temps fort, A s'efface) ; 2, 4 ou 8 mesures
 *   selon la tonalité et la place laissée par l'outro de A et l'intro de B ;
 * - `echo` : tempos trop éloignés (ou grille douteuse) → A finit sa phrase, sa dernière mesure part en écho
 *   (graves coupés) et B démarre pile sur le temps fort suivant ;
 * - `fade` : pas d'analyse → fondu enchaîné à puissance constante de quelques secondes.
 *
 * Les points de sortie et d'entrée suivent la structure (`structure.ts`) : on sort de A au début de son outro,
 * sur la grille des phrases, et B entre de façon que sa première phrase pleine tombe quand A s'en va.
 *
 * Seul le raccord est encodé : A est transmis tel quel jusqu'au point de coupe, puis le raccord, puis B tel quel.
 *
 *   A ───────────────[cutA ····· A ·····]
 *                    [preB][entryB ··· B ···][resumeB ─────────── B
 *                     ←──── raccord (preB + lenB) ──→
 */
import { keyCompatibility, type TrackAnalysis } from './analysis.js';
import { analyzeStructure, snapBar, type TrackStructure } from './structure.js';

/** Écart de tempo maximal pour un mix calé (les DJ bougent rarement plus le tempo d'un morceau). */
export const MAX_TEMPO_GAP = 0.06;
/** Au-delà de cette irrégularité des temps (ms), la grille n'est pas assez sûre pour superposer deux morceaux. */
export const MAX_JITTER_MS = 35;
/** Écart minimal de corrélation pour croire à la tonalité détectée (sinon on ne la juge pas). */
const KEY_SURE = 0.03;
/** On ne saute jamais plus que ça de la fin de A (s) : une structure mal lue ne doit pas amputer le morceau. */
export const MAX_SKIP_SEC = 60;
/** Durée du fondu enchaîné sans analyse (s). */
export const FADE_SEC = 6;
/** Répétitions de l'écho (un par temps de A). */
const ECHO_REPEATS = 6;
const ECHO_DECAYS = [0.6, 0.4, 0.26, 0.17, 0.11, 0.07];
/** Fréquences de coupure de l'égaliseur 3 bandes (comme une table de mixage). */
export const EQ_SPLIT_HZ = [180, 3000] as const;

export type MixStyle = 'blend' | 'echo' | 'fade';

export interface MixPlan {
  style: MixStyle;
  /** Instant de A où commence le raccord (s). */
  cutA: number;
  /** Durée de A utilisée dans le raccord, à son tempo d'origine (s). */
  lenA: number;
  /** Facteur de vitesse appliqué à A (atempo) pour se caler sur B (1 hors `blend`). */
  tempoA: number;
  /** Instant de B où il entre (s). */
  entryB: number;
  /** Temps du raccord avant l'entrée de B (s) : la dernière mesure de A pour `echo`, 0 sinon. */
  preB: number;
  /** Durée de B utilisée dans le raccord (s). */
  lenB: number;
  /** Instant de B où sa lecture directe reprend après le raccord (s). */
  resumeB: number;
  /** `blend` : longueur en mesures, et instant du raccord où les basses s'échangent (s). */
  bars?: number;
  swapAt?: number;
  /** `echo` : durée d'un temps de A (s). */
  beatA?: number;
}

export type Deck = Pick<TrackAnalysis, 'bpm' | 'beats' | 'downbeats' | 'beatJitterMs' | 'durationSec'> &
  Partial<Pick<TrackAnalysis, 'key' | 'structure' | 'barEnergy'>>;

export interface MixInput {
  /** Analyses (undefined si indisponibles : fondu enchaîné). */
  a?: Deck;
  b?: Deck;
  /** Fin utile de A (durée, ou début de l'outro parlée coupée par SponsorBlock). */
  aEndSec: number;
  /** Plus tôt possible pour couper A : position actuelle + temps de préparation. */
  aNowSec: number;
  /** Début utile de B (intro parlée du clip coupée par SponsorBlock). */
  bStartSec?: number;
  /** Durée de B quand il n'est pas analysé. */
  bDurationSec?: number;
}

/** Durée totale du raccord encodé (s). */
export function mixDuration(p: MixPlan): number {
  return p.preB + p.lenB;
}

const r3 = (x: number) => Math.round(x * 1000) / 1000;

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

/** Temps par mesure (médiane entre temps forts) : 4 la plupart du temps, 3 pour une valse. */
export function beatsPerBar(d: Pick<Deck, 'beats' | 'downbeats'>): number {
  const counts: number[] = [];
  let prev = -1;
  for (const db of d.downbeats) {
    const i = beatIndex(d.beats, db);
    if (i < 0) continue;
    if (prev >= 0) counts.push(i - prev);
    prev = i;
  }
  if (!counts.length) return 4;
  counts.sort((x, y) => x - y);
  return counts[counts.length >> 1]! || 4;
}

/** Structure stockée, recalculée depuis l'énergie, ou neutre (toute la grille est utilisable). */
function structureOf(d: Deck): TrackStructure {
  const s = d.structure ?? (d.barEnergy ? analyzeStructure(d.barEnergy) : undefined);
  if (s) return s;
  const n = Math.max(0, d.downbeats.length - 1);
  return { phase: 0, musicStartBar: 0, musicEndBar: n, introEndBar: 0, outroStartBar: n, introQuiet: false };
}

/** Mesures candidates pour sortir : la préférée, puis les suivantes sur la grille, puis les précédentes. */
function cutBars(pref: number, s: TrackStructure, last: number): number[] {
  const out = [pref];
  for (let c = snapBar(pref, s.phase) + 4; c <= last; c += 4) out.push(c);
  for (let c = snapBar(pref - 1, s.phase); c >= 0; c -= 4) out.push(c);
  return [...new Set(out)].filter((c) => c >= 0 && c <= last);
}

/** Premier temps fort de B à partir de la mesure voulue, en respectant le début utile. */
function entryBar(b: Deck, wanted: number, bStartSec = 0): number {
  let bar = Math.max(0, wanted);
  while (bar < b.downbeats.length && b.downbeats[bar]! < bStartSec - 0.05) bar++;
  return bar;
}

/** Indice du temps qui porte le temps fort d'une mesure, ou -1. */
function beatAt(d: Deck, bar: number): number {
  const t = d.downbeats[bar];
  return t === undefined ? -1 : beatIndex(d.beats, t);
}

/** Mix calé sur les temps, ou undefined si la paire ne s'y prête pas. */
export function planBlend(i: MixInput): MixPlan | undefined {
  const { a, b } = i;
  if (!a || !b || !(a.bpm > 0 && b.bpm > 0) || Math.abs(a.bpm - b.bpm) / a.bpm > MAX_TEMPO_GAP) return undefined;
  if (a.beatJitterMs > MAX_JITTER_MS || b.beatJitterMs > MAX_JITTER_MS) return undefined;
  const bpb = beatsPerBar(a);
  if (bpb !== beatsPerBar(b)) return undefined;
  const sa = structureOf(a);
  const sb = structureOf(b);

  // Longueur : courte si les tonalités se heurtent, longue si l'outro de A ou une vraie intro de B laisse de la place.
  const comp = a.key && b.key ? keyCompatibility(a.key, b.key) : undefined;
  const clash = comp === 0 && a.key!.confidence >= KEY_SURE && b.key!.confidence >= KEY_SURE;
  const introBars = sb.introQuiet ? sb.introEndBar - sb.musicStartBar : 0;
  const room = Math.max(introBars, sa.musicEndBar - sa.outroStartBar);
  const first = clash ? 2 : room >= 8 ? 8 : 4;
  const startB = beatAt(b, entryBar(b, sb.musicStartBar, i.bStartSec));
  const introEndB = beatAt(b, sb.introEndBar);

  for (const bars of [8, 4, 2].filter((x) => x <= first)) {
    const n = bars * bpb;
    // B : avec une vraie intro, sa première phrase pleine arrive quand le mix se termine ; sinon il part du début.
    // Compté en temps (et non en mesures) : un temps fort manqué par le détecteur ne décale pas l'arrivée.
    if (startB < 0) break;
    const j = sb.introQuiet && introEndB >= 0 ? Math.max(startB, introEndB - n) : startB;
    if (j + n >= b.beats.length) continue;
    const entryB = b.beats[j]!;
    const lenB = b.beats[j + n]! - entryB;
    if (entryB + lenB > b.durationSec - 10) continue;
    const swapAt = b.beats[j + n / 2]! - entryB;

    // A : début de l'outro, ou assez tôt pour que A tienne jusqu'à l'échange des basses.
    const pref = Math.min(sa.outroStartBar, snapBar(sa.musicEndBar - bars / 2, sa.phase));
    for (const c of cutBars(pref, sa, sa.musicEndBar - 1)) {
      const k = beatIndex(a.beats, a.downbeats[c]!);
      if (k < 0 || k + n >= a.beats.length) continue;
      const cutA = a.beats[k]!;
      const lenA = a.beats[k + n]! - cutA;
      if (cutA < i.aNowSec || cutA + lenA > i.aEndSec - 0.2 || i.aEndSec - (cutA + lenA) > MAX_SKIP_SEC) continue;
      return {
        style: 'blend',
        cutA: r3(cutA),
        lenA: r3(lenA),
        tempoA: Math.round((lenA / lenB) * 10000) / 10000,
        entryB: r3(entryB),
        preB: 0,
        lenB: r3(lenB),
        resumeB: r3(entryB + lenB),
        bars,
        swapAt: r3(swapAt),
      };
    }
  }
  return undefined;
}

/** Sortie en écho : seule la grille de A est nécessaire. */
export function planEcho(i: MixInput): MixPlan | undefined {
  const { a, b } = i;
  if (!a || a.downbeats.length < 2 || !(a.bpm > 0)) return undefined;
  const sa = structureOf(a);
  const bpb = beatsPerBar(a);

  // B : sur sa musique ; une intro calme interminable (> 16 mesures) est écourtée à sa dernière phrase.
  let entryB = i.bStartSec ?? 0;
  if (b) {
    const sb = structureOf(b);
    const wanted = sb.introQuiet && sb.introEndBar - sb.musicStartBar > 16 ? sb.introEndBar - 4 : sb.musicStartBar;
    const eb = entryBar(b, wanted, i.bStartSec);
    if (eb < b.downbeats.length) entryB = b.downbeats[eb]!;
  }

  // A : fin de sa dernière phrase pleine (la mesure qui la termine part en écho).
  for (const e of cutBars(sa.outroStartBar, sa, Math.min(sa.musicEndBar, a.downbeats.length - 1))) {
    if (e < 1) continue;
    const cutA = a.downbeats[e - 1]!;
    const end = a.downbeats[e]!;
    if (cutA < i.aNowSec || end > i.aEndSec - 0.1 || i.aEndSec - end > MAX_SKIP_SEC) continue;
    const lenA = end - cutA;
    const beatA = lenA / bpb;
    const tail = ECHO_REPEATS * beatA;
    // B jusqu'au premier de ses temps après la fin de l'écho (ou la durée de l'écho sans analyse).
    const next = b?.beats.find((t) => t >= entryB + tail);
    const lenB = next !== undefined ? next - entryB : tail;
    const bDur = b?.durationSec ?? i.bDurationSec ?? Number.POSITIVE_INFINITY;
    if (entryB + lenB > bDur - 10) return undefined;
    return { style: 'echo', cutA: r3(cutA), lenA: r3(lenA), tempoA: 1, entryB: r3(entryB), preB: r3(lenA), lenB: r3(lenB), resumeB: r3(entryB + lenB), beatA: r3(beatA) };
  }
  return undefined;
}

/** Fondu enchaîné : sans analyse, ou quand rien d'autre ne passe. */
export function planFade(i: MixInput): MixPlan | undefined {
  const { a, b } = i;
  // Fin audible de A si l'analyse la connaît (fondu de fin, silence), sinon un peu avant la fin du fichier.
  let endA = i.aEndSec - 1.5;
  if (a) {
    const t = a.downbeats[structureOf(a).musicEndBar];
    if (t !== undefined && t > i.aEndSec - MAX_SKIP_SEC) endA = Math.min(i.aEndSec, t);
  }
  const len = Math.min(FADE_SEC, endA - i.aNowSec);
  if (len < 2) return undefined;
  let entryB = i.bStartSec ?? 0;
  if (b) {
    const t = b.downbeats[structureOf(b).musicStartBar];
    if (t !== undefined && t > entryB) entryB = t;
  }
  const bDur = b?.durationSec ?? i.bDurationSec ?? Number.POSITIVE_INFINITY;
  if (entryB + len > bDur - 10) return undefined;
  return { style: 'fade', cutA: r3(endA - len), lenA: r3(len), tempoA: 1, entryB: r3(entryB), preB: 0, lenB: r3(len), resumeB: r3(entryB + len) };
}

/** Le meilleur enchaînement possible pour cette paire : mix calé, sinon écho, sinon fondu. */
export function planMix(i: MixInput): MixPlan | undefined {
  return planBlend(i) ?? planEcho(i) ?? planFade(i);
}

// ------------------------------------------------------------------ rendu ffmpeg

const f3 = (x: number) => Math.max(0, x).toFixed(3);
/** Délai en échantillons à 48 kHz (adelay en ms n'accepte pas toujours les décimales). */
const delay = (sec: number) => `adelay=${Math.round(Math.max(0, sec) * 48000)}S:all=1`;
/**
 * Garde-fou contre les dépassements de la somme A + B, plafonné à +3 dBFS et non à 0 : un master actuel décodé dépasse
 * déjà 0 dBFS (crêtes à +2 dB) et passe tel quel en copie juste avant la coupe ; le limiter à 0 dBFS l'écraserait de
 * 1 à 2 dB, un creux audible à la jonction. Opus encode sans problème les échantillons au-delà de 1.
 */
const LIMITER = 'volume=-3dB,alimiter=limit=1:level=0:latency=1,volume=3dB';

function prep(src: number, len: number, extra: string, gain: number): string {
  return `[${src}:a]atrim=0:${f3(len)},asetpts=PTS-STARTPTS${extra},aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo${gain ? `,volume=${gain}dB` : ''}`;
}

/**
 * Graphe ffmpeg du raccord. Entrées : 0 = A (coupé à cutA), 1 = B (coupé à entryB) ;
 * avec `vocalsA` (mix calé), 0 = instrumental de A et 2 = voix de A (tranches qui commencent à cutA).
 */
export function transitionFilter(p: MixPlan, gainA = 0, gainB = 0, vocalsA = false): string {
  if (p.style === 'echo') return echoFilter(p, gainA, gainB);
  if (p.style === 'fade') return fadeFilter(p, gainA, gainB);
  return blendFilter(p, gainA, gainB, vocalsA);
}

/**
 * Mix calé, égaliseur 3 bandes (Linkwitz-Riley, somme à plat) et courbes à puissance constante :
 * aigus de B sur la première moitié, médiums à partir du quart, basses échangées net sur le temps fort du milieu,
 * puis médiums et aigus de A qui s'effacent. Pas de creux d'énergie au milieu, pas de basses qui se superposent.
 */
function blendFilter(p: MixPlan, gainA: number, gainB: number, vocalsA: boolean): string {
  const L = p.lenB;
  const S = p.swapAt ?? L / 2;
  const split = `acrossover=split=${EQ_SPLIT_HZ.join(' ')}`;
  const aChain = vocalsA
    ? [
        `${prep(0, p.lenA, `,atempo=${p.tempoA}`, gainA)}[aI]`,
        // Voix de A partie avant que celle de B ne puisse arriver.
        `${prep(2, p.lenA, `,atempo=${p.tempoA}`, gainA)},afade=t=out:st=0:d=${f3(S / 2)}[aV]`,
        `[aI][aV]amix=inputs=2:normalize=0,atrim=0:${f3(L)},${split}[aL][aM][aH]`,
      ]
    : [`${prep(0, p.lenA, `,atempo=${p.tempoA}`, gainA)},atrim=0:${f3(L)},${split}[aL][aM][aH]`];
  return [
    ...aChain,
    `${prep(1, p.lenB, '', gainB)},${split}[bL][bM][bH]`,
    `[aL]afade=t=out:st=${f3(S - 0.015)}:d=0.030[aL2]`,
    `[bL]afade=t=in:st=${f3(S - 0.015)}:d=0.030[bL2]`,
    `[aM]afade=t=out:st=${f3(S)}:d=${f3(L - S)}:curve=qsin[aM2]`,
    `[aH]afade=t=out:st=${f3(S)}:d=${f3((L - S) * 0.75)}:curve=qsin[aH2]`,
    `[bM]afade=t=in:st=${f3(S / 2)}:d=${f3(S / 2)}:curve=qsin[bM2]`,
    `[bH]afade=t=in:st=0:d=${f3(S)}:curve=qsin[bH2]`,
    `[aL2][aM2][aH2][bL2][bM2][bH2]amix=inputs=6:normalize=0:duration=longest,atrim=0:${f3(L)},${LIMITER},atrim=0:${f3(L)}[out]`,
  ].join(';');
}

/**
 * Écho : la dernière mesure de A joue normalement, son dernier temps (graves coupés) se répète en s'éteignant,
 * calé sur le tempo de A ; B entre net sur le temps fort qui aurait suivi.
 */
function echoFilter(p: MixPlan, gainA: number, gainB: number): string {
  const D = p.lenA;
  const bt = p.beatA ?? D / 4;
  const T = mixDuration(p);
  const delays = ECHO_DECAYS.map((_, k) => Math.round(bt * (k + 1) * 1000)).join('|');
  return [
    `${prep(0, D, '', gainA)},asplit=2[ad][aw]`,
    `[ad]afade=t=out:st=${f3(D - 0.01)}:d=0.010[dry]`,
    `[aw]atrim=start=${f3(D - bt)},asetpts=PTS-STARTPTS,highpass=f=300,apad=whole_dur=${f3(T)},aecho=0:1:${delays}:${ECHO_DECAYS.join('|')},${delay(D - bt)},atrim=0:${f3(T)}[wet]`,
    `${prep(1, p.lenB, '', gainB)},afade=t=in:st=0:d=0.010,${delay(p.preB)}[bb]`,
    `[dry][wet][bb]amix=inputs=3:normalize=0:duration=longest,apad=whole_dur=${f3(T)},atrim=0:${f3(T)},${LIMITER},atrim=0:${f3(T)}[out]`,
  ].join(';');
}

/** Fondu enchaîné à puissance constante (cosinus / sinus). */
function fadeFilter(p: MixPlan, gainA: number, gainB: number): string {
  const L = f3(p.lenB);
  return [
    `${prep(0, p.lenA, '', gainA)},afade=t=out:st=0:d=${L}:curve=qsin[a]`,
    `${prep(1, p.lenB, '', gainB)},afade=t=in:st=0:d=${L}:curve=qsin[b]`,
    `[a][b]amix=inputs=2:normalize=0:duration=longest,atrim=0:${L},${LIMITER},atrim=0:${L}[out]`,
  ].join(';');
}

/** Arguments ffmpeg : rendu du raccord en Ogg Opus 20 ms vers stdout. */
export function transitionArgs(
  p: MixPlan,
  fileA: string,
  fileB: string,
  opts: { gainA?: number; gainB?: number; bitrateKbps: number; stemsA?: { vocals: string; noVocals: string } },
): string[] {
  // Les voix séparées ne servent qu'au mix calé (seul cas où A et B se superposent longtemps).
  const stems = p.style === 'blend' ? opts.stemsA : undefined;
  // Tranches de stems : elles commencent déjà à cutA.
  const a = stems ? ['-i', stems.noVocals] : ['-ss', p.cutA.toFixed(3), '-i', fileA];
  return [
    '-hide_banner', '-loglevel', 'error', '-nostdin',
    ...a,
    '-ss', p.entryB.toFixed(3), '-i', fileB,
    ...(stems ? ['-i', stems.vocals] : []),
    '-filter_complex', transitionFilter(p, opts.gainA, opts.gainB, Boolean(stems)),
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
