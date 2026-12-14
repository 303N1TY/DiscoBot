/**
 * Signal stéréo d'un morceau pour l'oscilloscope X-Y de l'Activity (gauche → X, droite → Y).
 * Décodé une fois en arrière-plan (16 kHz, 8 bits par voie), gardé en mémoire pour les derniers morceaux
 * et servi par fenêtres de quelques secondes. N'a aucun effet sur le son joué.
 */
import { spawn } from 'node:child_process';
import { config } from '../config.js';
import { spawnDownload } from '../sources/ytdlp.js';
import type { StreamInfo } from '../types.js';

/** Échantillons par seconde et par voie. */
export const SCOPE_RATE = 16_000;
/** Plus longue fenêtre servie d'un coup (s). */
export const SCOPE_MAX_WINDOW = 4;
/** Au-delà (s de musique), on ne garde pas le signal : ~30 Mo par morceau en mémoire au plus. */
const MAX_SEC = 15 * 60;
/** Morceaux gardés en mémoire (le courant et le suivant). */
const KEEP = 2;

export interface Scope {
  rate: number;
  /** Échantillons entrelacés G, D en 8 bits signés, normalisés sur le morceau. */
  data: Int8Array;
}

const memory = new Map<string, Scope>();
const inFlight = new Map<string, Promise<Scope | undefined>>();

/**
 * s16le stéréo entrelacé → 8 bits signés, normalisés pour que le pic du morceau vaille ±127
 * (les morceaux mastérisés bas remplissent quand même l'écran).
 */
export function toInt8Stereo(samples: Int16Array): Int8Array {
  const n = samples.length - (samples.length % 2);
  let peak = 1;
  for (let k = 0; k < n; k++) {
    const v = Math.abs(samples[k]!);
    if (v > peak) peak = v;
  }
  const out = new Int8Array(n);
  const g = 127 / peak;
  for (let k = 0; k < n; k++) out[k] = Math.round(samples[k]! * g);
  return out;
}

/** Fenêtre [from, from + len[ (s) du signal, bornée au morceau et à SCOPE_MAX_WINDOW. */
export function scopeSlice(s: Scope, from: number, len: number): { from: number; data: Int8Array } {
  const frames = s.data.length / 2;
  const a = Math.max(0, Math.min(frames, Math.floor(from * s.rate)));
  const b = Math.max(a, Math.min(frames, a + Math.floor(Math.min(SCOPE_MAX_WINDOW, Math.max(0, len)) * s.rate)));
  return { from: a / s.rate, data: s.data.subarray(a * 2, b * 2) };
}

export function computeScope(pageUrl: string, stream: StreamInfo): Promise<Scope | undefined> {
  const kept = memory.get(pageUrl);
  if (kept) {
    // Remis en tête de l'ordre LRU.
    memory.delete(pageUrl);
    memory.set(pageUrl, kept);
    return Promise.resolve(kept);
  }
  const pending = inFlight.get(pageUrl);
  if (pending) return pending;

  const p = new Promise<Scope | undefined>((resolve) => {
    const dl = spawnDownload(stream);
    const ff = spawn(
      config.ffmpegPath,
      ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-vn', '-map', '0:a:0', '-ac', '2', '-ar', String(SCOPE_RATE), '-f', 's16le', 'pipe:1'],
      { windowsHide: true },
    );
    dl.stdout.on('error', () => {});
    ff.stdin.on('error', () => {});
    dl.stdout.pipe(ff.stdin);
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLong = false;
    ff.stdout.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_SEC * SCOPE_RATE * 4) {
        tooLong = true;
        ff.kill();
      } else chunks.push(c);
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
      if (tooLong || code !== 0 || buf.length < SCOPE_RATE * 4) return resolve(undefined);
      const len = Math.floor(buf.length / 4) * 4;
      const scope: Scope = { rate: SCOPE_RATE, data: toInt8Stereo(new Int16Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + len))) };
      memory.set(pageUrl, scope);
      while (memory.size > KEEP) memory.delete(memory.keys().next().value!);
      resolve(scope);
    });
  }).finally(() => inFlight.delete(pageUrl));

  inFlight.set(pageUrl, p);
  return p;
}
