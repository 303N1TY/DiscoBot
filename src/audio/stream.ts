import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createAudioResource, StreamType, type AudioResource } from '@discordjs/voice';
import { config } from '../config.js';
import { cachedFile } from './filecache.js';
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
  /** Page du morceau : clé du cache de fichiers audio. */
  pageUrl?: string;
  /** Fichier à lire à la place de la source (instrumental, voix seule…). */
  inputFile?: string;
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

  // Fichier en cache : ffmpeg le lit directement (seek instantané, pas d'appel à yt-dlp).
  const file = input.inputFile ?? (input.pageUrl ? cachedFile(input.pageUrl, input.stream.acodec) : undefined);
  const ffmpeg = spawn(
    config.ffmpegPath,
    buildFfmpegArgs({ input: file ?? 'pipe:0', seekSec: input.seekSec, decision: input.decision, bitrateKbps: input.bitrateKbps }),
    { windowsHide: true },
  );
  ffmpeg.stderr.setEncoding('utf8').on('data', collect('[ffmpeg]'));
  ffmpeg.on('error', (e) => collect('[ffmpeg]')(e.message));
  ffmpeg.stdout.on('error', () => {});
  const resource = createAudioResource(ffmpeg.stdout, { inputType: StreamType.OggOpus, inlineVolume: false, metadata }) as AudioResource<T>;
  if (file) {
    const kill = () => {
      if (ffmpeg.exitCode === null && !ffmpeg.killed) ffmpeg.kill();
    };
    return { resource, ffmpeg, stderr: () => err.trim(), kill };
  }

  const dl = spawnDownload(input.stream);

  dl.stderr.setEncoding('utf8').on('data', (d: string) => {
    // « Broken pipe » est normal quand on arrête la lecture avant la fin.
    if (!/Broken pipe|Errno 32|Errno 22/.test(d)) collect('[yt-dlp]')(d);
  });
  dl.on('error', (e) => collect('[yt-dlp]')(e.message));

  // Pas de crash sur EPIPE quand l'un des deux s'arrête avant l'autre.
  dl.stdout.on('error', () => {});
  ffmpeg.stdin.on('error', () => {});
  dl.stdout.pipe(ffmpeg.stdin);

  const kill = () => {
    for (const p of [dl, ffmpeg]) if (p.exitCode === null && !p.killed) p.kill();
  };
  ffmpeg.on('exit', () => {
    if (dl.exitCode === null && !dl.killed) dl.kill();
  });
  return { resource, ffmpeg, stderr: () => err.trim(), kill };
}
