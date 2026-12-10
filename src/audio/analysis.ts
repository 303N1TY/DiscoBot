/**
 * Analyse musicale (tempo, temps forts, tonalité) pour le mode DJ.
 * Le worker Python (`analysis/analyze.py`) ne fournit que les temps détectés et le chroma moyen ;
 * tout le reste est calculé ici, en fonctions pures testées. Résultats en cache SQLite (table `analysis`).
 */
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { resolve } from 'node:path';
import * as cache from '../cache/db.js';
import { config } from '../config.js';
import { analyzeStructure, trackEnergy, type TrackStructure } from './structure.js';

/** À incrémenter si le calcul change : les anciennes analyses sont alors refaites. */
export const ANALYSIS_VERSION = 4;

export interface RawAnalysis {
  beats: number[];
  downbeats: number[];
  chroma: number[];
  duration: number;
  /** Énergie RMS de chaque mesure (dB), entre deux temps forts consécutifs. */
  barEnergy?: number[];
  /** Détecteur de temps utilisé par le worker (beat_this, ou librosa en secours). */
  tracker?: string;
}

export type KeyMode = 'major' | 'minor';

export interface MusicalKey {
  /** Tonique, 0 = do … 11 = si. */
  tonic: number;
  mode: KeyMode;
  /** Écart de corrélation avec la 2e tonalité candidate (0 = indécis). */
  confidence: number;
}

export interface TrackAnalysis {
  version: number;
  bpm: number;
  /** Écart-type des intervalles entre temps retenus (ms) : régularité du tempo. */
  beatJitterMs: number;
  beats: number[];
  downbeats: number[];
  key?: MusicalKey;
  durationSec: number;
  /** Énergie typique (dB, médiane des mesures) : mode Soirée. */
  energy?: number;
  /** Énergie de chaque mesure (dB) : gardée pour recalculer la structure sans relancer le worker. */
  barEnergy?: number[];
  /** Phrases, intro, outro, début et fin de la musique : points d'entrée et de sortie du DJ. */
  structure?: TrackStructure;
}

const isNumArray = (v: unknown): v is number[] => Array.isArray(v) && v.every((x) => typeof x === 'number' && Number.isFinite(x));

/** Lit la ligne JSON du worker ; undefined si elle est incomplète ou invalide. */
export function parseAnalyzerOutput(stdout: string): RawAnalysis | undefined {
  try {
    // Dernière ligne seulement : un message de bibliothèque peut précéder le JSON.
    const last = stdout.trim().split('\n').at(-1) ?? '';
    const j = JSON.parse(last) as Partial<RawAnalysis> & { bar_energy?: unknown };
    if (!isNumArray(j.beats) || !isNumArray(j.downbeats) || !isNumArray(j.chroma) || j.chroma.length !== 12) return undefined;
    if (typeof j.duration !== 'number') return undefined;
    const barEnergy = isNumArray(j.bar_energy) ? j.bar_energy : undefined;
    const tracker = typeof j.tracker === 'string' ? j.tracker : undefined;
    return { beats: j.beats, downbeats: j.downbeats, chroma: j.chroma, duration: j.duration, barEnergy, tracker };
  } catch {
    return undefined;
  }
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/**
 * Tempo à partir des temps détectés : on écarte les intervalles à plus de 15 % de la médiane
 * (temps manqués, breaks), puis on moyenne le reste.
 */
export function estimateTempo(beats: number[]): { bpm: number; beatJitterMs: number } | undefined {
  if (beats.length < 8) return undefined;
  const iv: number[] = [];
  for (let i = 1; i < beats.length; i++) iv.push(beats[i]! - beats[i - 1]!);
  const m = median(iv);
  if (m <= 0) return undefined;
  const kept = iv.filter((d) => Math.abs(d - m) <= 0.15 * m);
  const mean = kept.reduce((a, b) => a + b, 0) / kept.length;
  const sd = Math.sqrt(kept.reduce((a, d) => a + (d - mean) ** 2, 0) / kept.length);
  return { bpm: Math.round((60 / mean) * 100) / 100, beatJitterMs: Math.round(sd * 10000) / 10 };
}

/** Profils de Krumhansl-Kessler (majeur, mineur), tonique en position 0. */
const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

function pearson(a: number[], b: number[]): number {
  const ma = a.reduce((x, y) => x + y, 0) / a.length;
  const mb = b.reduce((x, y) => x + y, 0) / b.length;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < a.length; i++) {
    num += (a[i]! - ma) * (b[i]! - mb);
    da += (a[i]! - ma) ** 2;
    db += (b[i]! - mb) ** 2;
  }
  return da && db ? num / Math.sqrt(da * db) : 0;
}

/** Tonalité la plus probable (Krumhansl sur chroma). Fiable à ~70 % : à n'utiliser que comme bonus. */
export function estimateKey(chroma: number[]): MusicalKey | undefined {
  if (chroma.length !== 12 || chroma.every((c) => c === chroma[0])) return undefined;
  const scores: { tonic: number; mode: KeyMode; r: number }[] = [];
  for (let t = 0; t < 12; t++) {
    const rot = chroma.map((_, i) => chroma[(i + t) % 12]!);
    scores.push({ tonic: t, mode: 'major', r: pearson(rot, MAJOR) }, { tonic: t, mode: 'minor', r: pearson(rot, MINOR) });
  }
  scores.sort((a, b) => b.r - a.r);
  const [best, second] = scores;
  return { tonic: best!.tonic, mode: best!.mode, confidence: Math.round((best!.r - second!.r) * 1000) / 1000 };
}

/** Notation Camelot (roue des DJ) : do majeur = 8B, la mineur = 8A. */
export function camelot(k: Pick<MusicalKey, 'tonic' | 'mode'>): { num: number; letter: 'A' | 'B' } {
  const majorTonic = k.mode === 'major' ? k.tonic : (k.tonic + 3) % 12;
  return { num: ((majorTonic * 7 + 7) % 12) + 1, letter: k.mode === 'major' ? 'B' : 'A' };
}

/** Compatibilité harmonique : 1 même case, 0,8 case voisine ou relative, 0 sinon. */
export function keyCompatibility(a: Pick<MusicalKey, 'tonic' | 'mode'>, b: Pick<MusicalKey, 'tonic' | 'mode'>): number {
  const ca = camelot(a);
  const cb = camelot(b);
  if (ca.num === cb.num) return ca.letter === cb.letter ? 1 : 0.8;
  const d = Math.abs(ca.num - cb.num);
  return ca.letter === cb.letter && (d === 1 || d === 11) ? 0.8 : 0;
}

/**
 * Écart relatif de tempo entre deux morceaux, en tenant compte du demi/double tempo
 * (un 70 BPM se cale sur un 140). 0 = identique.
 */
export function tempoGap(a: number, b: number): number {
  return Math.min(...[b, b * 2, b / 2].map((x) => Math.abs(a - x) / a));
}

/** Construit le résultat final à partir de la sortie brute du worker. */
export function buildAnalysis(raw: RawAnalysis): TrackAnalysis | undefined {
  const t = estimateTempo(raw.beats);
  if (!t) return undefined;
  const E = raw.barEnergy ?? [];
  return {
    version: ANALYSIS_VERSION,
    ...t,
    beats: raw.beats,
    downbeats: raw.downbeats,
    key: estimateKey(raw.chroma),
    durationSec: raw.duration,
    energy: trackEnergy(E),
    barEnergy: E.length ? E : undefined,
    structure: analyzeStructure(E),
  };
}

export function analysisEnabled(): boolean {
  return Boolean(config.analysisPython);
}

/** Analyse en cache, si elle est à jour. */
export function getAnalysis(pageUrl: string): TrackAnalysis | undefined {
  const a = cache.getAnalysis(pageUrl);
  return a && a.version === ANALYSIS_VERSION ? a : undefined;
}

/** « done » (pageUrl) à la fin de chaque analyse, réussie ou non : le panneau se met à jour tout de suite. */
export const analysisEvents = new EventEmitter().setMaxListeners(100);

/** Morceaux dont l'analyse a échoué deux fois (depuis le démarrage) : le panneau le dit au lieu d'attendre indéfiniment. */
const failed = new Set<string>();
const SCRIPT = resolve('analysis/analyze.py');
/** Un échec ponctuel (machine chargée, délai dépassé) a droit à un second essai. */
const MAX_ATTEMPTS = 2;

/** L'analyse de ce morceau a échoué (voir le journal `[dj]`). */
export function analysisFailed(pageUrl: string): boolean {
  return failed.has(pageUrl);
}

/** Analyse en attente ou en cours pour ce morceau. */
export function analysisPending(pageUrl: string): boolean {
  return byUrl.has(pageUrl);
}

interface Job {
  pageUrl: string;
  file: string;
  attempts: number;
  promise: Promise<TrackAnalysis | undefined>;
  settle: (a: TrackAnalysis | undefined) => void;
}

/**
 * File d'analyses : une seule à la fois (~10 s de CPU sur 4 threads), mais le morceau en cours et le suivant
 * passent devant celles lancées en masse (`/soiree`) : sans ça, le raccord attend derrière quinze morceaux.
 */
const jobs: Job[] = [];
const byUrl = new Map<string, Job>();
/** Analyse en cours d'exécution. */
let active: Job | undefined;

/** Ordre de passage : les urgences d'abord, dans l'ordre d'arrivée. Pur, testé. */
export function enqueue<T>(list: T[], job: T, urgent: boolean, isUrgent: (j: T) => boolean): void {
  const i = list.indexOf(job);
  if (i >= 0) {
    if (!urgent) return;
    list.splice(i, 1);
  }
  if (!urgent) {
    list.push(job);
    return;
  }
  const firstNormal = list.findIndex((j) => !isUrgent(j));
  list.splice(firstNormal < 0 ? list.length : firstNormal, 0, job);
}

const urgentJobs = new WeakSet<Job>();

/**
 * Analyse un fichier du cache audio en arrière-plan ; résultat mis en cache.
 * `urgent` : morceau en cours ou suivant, analysé avant les autres.
 */
export function analyzeTrack(pageUrl: string, file: string, opts: { urgent?: boolean } = {}): Promise<TrackAnalysis | undefined> {
  const done = getAnalysis(pageUrl);
  if (done || !analysisEnabled() || failed.has(pageUrl)) return Promise.resolve(done);
  let job = byUrl.get(pageUrl);
  if (!job) {
    let settle!: (a: TrackAnalysis | undefined) => void;
    const promise = new Promise<TrackAnalysis | undefined>((r) => (settle = r));
    job = { pageUrl, file, attempts: 0, promise, settle };
    byUrl.set(pageUrl, job);
  }
  if (opts.urgent) urgentJobs.add(job);
  if (job !== active) enqueue(jobs, job, Boolean(opts.urgent), (j) => urgentJobs.has(j));
  pump();
  return job.promise;
}

function pump(): void {
  if (active) return;
  const job = jobs.shift();
  if (!job) return;
  active = job;
  job.attempts++;
  void runWorker(job.file)
    .then((out) => {
      const raw = out ? parseAnalyzerOutput(out) : undefined;
      const a = raw ? buildAnalysis(raw) : undefined;
      if (out && !raw) console.warn(`[dj] sortie d'analyse illisible pour ${job.pageUrl}`);
      else if (raw && !a) console.warn(`[dj] trop peu de temps détectés pour ${job.pageUrl} (${raw.beats.length})`);
      if (a) {
        failed.delete(job.pageUrl);
        cache.putAnalysis(job.pageUrl, a);
        const k = a.key ? ` ${camelot(a.key).num}${camelot(a.key).letter}` : '';
        console.log(`[dj] analysé : ${job.pageUrl} → ${a.bpm} BPM${k}${raw?.tracker && raw.tracker !== 'beat_this' ? ` (${raw.tracker})` : ''}`);
        return finish(job, a);
      }
      if (job.attempts < MAX_ATTEMPTS) {
        console.warn(`[dj] nouvel essai d'analyse pour ${job.pageUrl}`);
        jobs.unshift(job);
        return;
      }
      failed.add(job.pageUrl);
      finish(job, undefined);
    })
    .catch((e: Error) => {
      console.warn(`[dj] analyse interrompue (${job.pageUrl}) : ${e.message}`);
      failed.add(job.pageUrl);
      finish(job, undefined);
    })
    .finally(() => {
      active = undefined;
      pump();
    });
}

function finish(job: Job, a: TrackAnalysis | undefined): void {
  byUrl.delete(job.pageUrl);
  job.settle(a);
  analysisEvents.emit('done', job.pageUrl);
}

function runWorker(file: string): Promise<string | undefined> {
  return new Promise((done) => {
    const child = spawn(config.analysisPython!, [config.analysisScript ?? SCRIPT, file], { windowsHide: true, env: { ...process.env, FFMPEG_PATH: config.ffmpegPath } });
    let out = '';
    let err = '';
    const timer = setTimeout(() => child.kill(), 3 * 60_000);
    child.stdout.setEncoding('utf8').on('data', (d: string) => (out += d));
    child.stderr.setEncoding('utf8').on('data', (d: string) => (err = (err + d).slice(-2000)));
    child.on('error', (e) => {
      console.warn(`[dj] analyse impossible (${config.analysisPython}) : ${e.message}`);
      done(undefined);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) console.warn(`[dj] analyse échouée (code ${code}) : ${err.trim().split('\n').slice(-3).join(' | ')}`);
      done(code === 0 ? out : undefined);
    });
  });
}
