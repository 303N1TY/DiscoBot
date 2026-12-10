/**
 * Forme d'onde d'un morceau pour l'écran de l'Activity (barre de lecture, visualiseur).
 * Calculée une seule fois en arrière-plan (téléchargement + décodage mono à 2 kHz), puis en cache.
 * N'a aucun effet sur le son joué.
 */
import { spawn } from 'node:child_process';
import { getWaveform, putWaveform } from '../cache/store.js';
import { config } from '../config.js';
import { spawnDownload } from '../sources/ytdlp.js';
import type { StreamInfo } from '../types.js';

/** Valeurs par seconde de musique. */
export const WAVE_RATE = 20;
const SAMPLE_RATE = 2000;

const inFlight = new Map<string, Promise<Wave | undefined>>();

export interface Wave {
  rate: number;
  /** Une valeur 0-255 par tranche de 1/rate s (RMS, normalisée sur le morceau). */
  data: Uint8Array;
}

/** RMS par tranche, normalisé pour que le passage le plus fort vaille 255. */
export function envelope(samples: Int16Array, perBucket: number): Uint8Array {
  const n = Math.floor(samples.length / perBucket);
  const rms = new Float64Array(n);
  let max = 0;
  for (let b = 0; b < n; b++) {
    let acc = 0;
    for (let k = b * perBucket; k < (b + 1) * perBucket; k++) acc += samples[k]! * samples[k]!;
    rms[b] = Math.sqrt(acc / perBucket);
    if (rms[b]! > max) max = rms[b]!;
  }
  const out = new Uint8Array(n);
  if (max > 0) for (let b = 0; b < n; b++) out[b] = Math.round((rms[b]! / max) * 255);
  return out;
}

export function computeWaveform(pageUrl: string, stream: StreamInfo): Promise<Wave | undefined> {
  const cached = getWaveform(pageUrl);
  if (cached) return Promise.resolve(cached);
  const pending = inFlight.get(pageUrl);
  if (pending) return pending;

  const p = new Promise<Wave | undefined>((resolve) => {
    const dl = spawnDownload(stream);
    const ff = spawn(
      config.ffmpegPath,
      ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-vn', '-map', '0:a:0', '-ac', '1', '-ar', String(SAMPLE_RATE), '-f', 's16le', 'pipe:1'],
      { windowsHide: true },
    );
    dl.stdout.on('error', () => {});
    ff.stdin.on('error', () => {});
    dl.stdout.pipe(ff.stdin);
    const chunks: Buffer[] = [];
    let size = 0;
    ff.stdout.on('data', (c: Buffer) => {
      // 2 h de musique au maximum (~29 Mo) : au-delà on abandonne.
      size += c.length;
      if (size > 2 * 3600 * SAMPLE_RATE * 2) ff.kill();
      else chunks.push(c);
    });
    const timer = setTimeout(() => {
      dl.kill();
      ff.kill();
    }, 5 * 60_000);
    dl.on('error', () => ff.kill());
    ff.on('error', () => resolve(undefined));
    ff.on('close', (code) => {
      clearTimeout(timer);
      if (dl.exitCode === null) dl.kill();
      const buf = Buffer.concat(chunks);
      if (code !== 0 || buf.length < SAMPLE_RATE * 2) return resolve(undefined);
      const len = Math.floor(buf.length / 2) * 2;
      // Copie alignée (Int16Array exige un décalage pair).
      const samples = new Int16Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + len));
      const data = envelope(samples, SAMPLE_RATE / WAVE_RATE);
      try {
        putWaveform(pageUrl, WAVE_RATE, data);
      } catch (e) {
        console.warn(`[waveform] ${(e as Error).message}`);
      }
      resolve({ rate: WAVE_RATE, data });
    });
  }).finally(() => inFlight.delete(pageUrl));

  inFlight.set(pageUrl, p);
  return p;
}
