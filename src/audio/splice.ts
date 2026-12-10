/**
 * Splicer Opus : Discord ne lit qu'une ressource à la fois, donc le raccord et la suite de B forment
 * un seul flux de paquets Opus (StreamType.Opus) : paquets du raccord encodé, puis paquets de B copiés.
 */
import { spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import { createAudioResource, StreamType, type AudioResource } from '@discordjs/voice';
import prism from 'prism-media';
import { config } from '../config.js';
import { buildFfmpegArgs, type Decision } from './pipeline.js';
import type { PlayableHandle } from './stream.js';
import { transitionArgs, type TransitionPlan } from './transition.js';

/** Rend le raccord (≈ 0,7 s pour 30 s de musique) et le découpe en paquets Opus de 20 ms. */
export function renderTransition(
  plan: TransitionPlan,
  fileA: string,
  fileB: string,
  opts: { gainA?: number; gainB?: number; bitrateKbps: number; stemsA?: { vocals: string; noVocals: string } },
): Promise<Buffer[]> {
  return new Promise((resolve, reject) => {
    const ff = spawn(config.ffmpegPath, transitionArgs(plan, fileA, fileB, opts), { windowsHide: true });
    const demux = new prism.opus.OggDemuxer();
    const packets: Buffer[] = [];
    let err = '';
    const timer = setTimeout(() => ff.kill(), 30_000);
    ff.stderr.setEncoding('utf8').on('data', (d: string) => (err = (err + d).slice(-2000)));
    ff.on('error', (e) => reject(e));
    ff.stdout.pipe(demux);
    demux.on('data', (p: Buffer) => packets.push(p));
    demux.on('error', (e) => reject(e));
    demux.on('end', () => {
      clearTimeout(timer);
      if (ff.exitCode && ff.exitCode !== 0) reject(new Error(err.trim() || `ffmpeg code ${ff.exitCode}`));
      else if (!packets.length) reject(new Error(err.trim() || 'raccord vide'));
      else resolve(packets);
    });
  });
}

export interface SplicedInput {
  /** Paquets du raccord déjà rendus. */
  transition: Buffer[];
  /** Fichier de B (cache audio), relu à partir de `resumeSec`. */
  fileB: string;
  resumeSec: number;
  decision: Decision;
  bitrateKbps: number;
}

/**
 * Prépare la ressource « raccord puis B ». ffmpeg démarre tout de suite (B est en tampon au moment
 * de la bascule) ; `start(skip)` saute les premiers paquets du raccord si la bascule est en retard.
 */
export function createSplicedPlayable<T extends object | null>(
  input: SplicedInput,
  metadata: T,
): { start: (skip: number) => PlayableHandle<T>; kill: () => void } {
  let err = '';
  const ffmpeg = spawn(config.ffmpegPath, buildFfmpegArgs({ input: input.fileB, seekSec: input.resumeSec, decision: input.decision, bitrateKbps: input.bitrateKbps }), {
    windowsHide: true,
  });
  ffmpeg.stderr.setEncoding('utf8').on('data', (d: string) => (err = (err + d).slice(-4000)));
  ffmpeg.on('error', (e) => (err += e.message));
  ffmpeg.stdout.on('error', () => {});
  const demux = new prism.opus.OggDemuxer();
  ffmpeg.stdout.pipe(demux);
  const kill = () => {
    if (ffmpeg.exitCode === null && !ffmpeg.killed) ffmpeg.kill();
    demux.destroy();
  };

  const start = (skip: number): PlayableHandle<T> => {
    const head = input.transition.slice(Math.min(skip, input.transition.length));
    async function* packets() {
      yield* head;
      for await (const p of demux) yield p as Buffer;
    }
    const stream = Readable.from(packets(), { objectMode: true });
    const resource = createAudioResource(stream, { inputType: StreamType.Opus, inlineVolume: false, metadata }) as AudioResource<T>;
    return { resource, ffmpeg, stderr: () => err.trim(), kill };
  };
  return { start, kill };
}
