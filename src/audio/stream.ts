import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createAudioResource, StreamType, type AudioResource } from '@discordjs/voice';
import { config } from '../config.js';
import { spawnDownload } from '../sources/ytdlp.js';
import type { StreamInfo } from '../types.js';
import { buildFfmpegArgs, type Decision } from './pipeline.js';

export interface PlayableHandle<T> {
  resource: AudioResource<T>;
  ffmpeg: ChildProcessWithoutNullStreams;
  /** Dernières lignes d'erreur de yt-dlp/ffmpeg (diagnostic). */
  stderr: () => string;
  kill: () => void;
}

export interface PlayableInput {
  stream: StreamInfo;
  decision: Decision;
  bitrateKbps: number;
  seekSec?: number;
}

/**
 * yt-dlp (téléchargement) → ffmpeg (copie ou encodage unique) → Ogg Opus → @discordjs/voice,
 * qui démultiplexe sans jamais décoder l'audio.
 */
export function createPlayable<T extends object | null>(input: PlayableInput, metadata: T): PlayableHandle<T> {
  let err = '';
  const collect = (tag: string) => (d: string) => {
    err = (err + d.replace(/^/gm, `${tag} `)).slice(-4000);
  };

  const dl = spawnDownload(input.stream);
  const ffmpeg = spawn(
    config.ffmpegPath,
    buildFfmpegArgs({ input: 'pipe:0', seekSec: input.seekSec, decision: input.decision, bitrateKbps: input.bitrateKbps }),
    { windowsHide: true },
  );

  dl.stderr.setEncoding('utf8').on('data', (d: string) => {
    // « Broken pipe » est normal quand on arrête la lecture avant la fin.
    if (!/Broken pipe|Errno 32|Errno 22/.test(d)) collect('[yt-dlp]')(d);
  });
  ffmpeg.stderr.setEncoding('utf8').on('data', collect('[ffmpeg]'));
  dl.on('error', (e) => collect('[yt-dlp]')(e.message));
  ffmpeg.on('error', (e) => collect('[ffmpeg]')(e.message));

  // Pas de crash sur EPIPE quand l'un des deux s'arrête avant l'autre.
  dl.stdout.on('error', () => {});
  ffmpeg.stdin.on('error', () => {});
  ffmpeg.stdout.on('error', () => {});
  dl.stdout.pipe(ffmpeg.stdin);

  const resource = createAudioResource(ffmpeg.stdout, {
    inputType: StreamType.OggOpus,
    inlineVolume: false,
    metadata,
  }) as AudioResource<T>;

  const kill = () => {
    for (const p of [dl, ffmpeg]) if (p.exitCode === null && !p.killed) p.kill();
  };
  ffmpeg.on('exit', () => {
    if (dl.exitCode === null && !dl.killed) dl.kill();
  });
  return { resource, ffmpeg, stderr: () => err.trim(), kill };
}
