/**
 * Séparation voix / instrumental (htdemucs, `analysis/stems.py`), à la demande et par tranches :
 * raccord de DJ (voix de A coupée pendant l'entrée de B), karaoké sans la voix, manche a cappella.
 * Résultats en cache disque (`data/stems/`), un calcul à la fois.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { config } from '../config.js';
import { analysisEnabled } from './analysis.js';

export interface Stems {
  vocals: string;
  noVocals: string;
}

/** Activée avec l'analyse audio, sauf `STEMS=0` (demucs absent ou machine trop lente). */
export function stemsEnabled(): boolean {
  return analysisEnabled() && config.stems;
}

/** Dossier d'une tranche : morceau (hash de la page) puis début-durée ; durée 0 = jusqu'à la fin. */
export function stemsDir(dataDir: string, pageUrl: string, start: number, dur: number): string {
  const h = createHash('sha1').update(pageUrl).digest('hex').slice(0, 16);
  return join(dataDir, 'stems', h, `${start.toFixed(2)}-${dur.toFixed(2)}`);
}

export function cachedStems(pageUrl: string, start: number, dur: number): Stems | undefined {
  const d = stemsDir(config.dataDir, pageUrl, start, dur);
  const s = { vocals: join(d, 'vocals.flac'), noVocals: join(d, 'no_vocals.flac') };
  return existsSync(s.vocals) && existsSync(s.noVocals) ? s : undefined;
}

let chain: Promise<unknown> = Promise.resolve();
const inFlight = new Map<string, Promise<Stems | undefined>>();
const SCRIPT = resolve('analysis/stems.py');

/** Sépare une tranche du fichier (cache audio) ; undefined si indisponible ou en échec. */
export function separate(pageUrl: string, file: string, start: number, dur: number): Promise<Stems | undefined> {
  const hit = cachedStems(pageUrl, start, dur);
  if (hit || !stemsEnabled()) return Promise.resolve(hit);
  const dir = stemsDir(config.dataDir, pageUrl, start, dur);
  const pending = inFlight.get(dir);
  if (pending) return pending;
  const p = chain
    .then(() => run([config.stemsScript ?? SCRIPT, file, start.toFixed(3), dur.toFixed(3), dir], dur > 0 ? 3 * 60_000 : 10 * 60_000))
    .then((ok) => (ok ? cachedStems(pageUrl, start, dur) : undefined))
    .finally(() => inFlight.delete(dir));
  chain = p.catch(() => undefined);
  inFlight.set(dir, p);
  return p;
}

function run(args: string[], timeoutMs: number): Promise<boolean> {
  return new Promise((done) => {
    const child = spawn(config.analysisPython!, args, { windowsHide: true, env: { ...process.env, FFMPEG_PATH: config.ffmpegPath } });
    let err = '';
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout.resume();
    child.stderr.setEncoding('utf8').on('data', (d: string) => (err = (err + d).slice(-2000)));
    child.on('error', () => done(false));
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) console.warn(`[stems] échec (${code}) : ${err.trim().split('\n').at(-1) ?? ''}`);
      done(code === 0);
    });
  });
}
