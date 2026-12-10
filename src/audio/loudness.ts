import { spawn } from 'node:child_process';
import * as cache from '../cache/db.js';
import { config } from '../config.js';
import { spawnDownload } from '../sources/ytdlp.js';
import { ensureCached } from './filecache.js';
import type { Loudness, StreamInfo } from '../types.js';

const inFlight = new Map<string, Promise<Loudness | undefined>>();

/** Extrait le JSON imprimé par le filtre loudnorm (print_format=json). */
export function parseLoudnormOutput(stderr: string): Loudness | undefined {
  const start = stderr.lastIndexOf('{');
  const end = stderr.lastIndexOf('}');
  if (start < 0 || end < start) return undefined;
  try {
    const j = JSON.parse(stderr.slice(start, end + 1)) as { input_i?: string; input_tp?: string };
    const integrated = Number(j.input_i);
    const truePeak = Number(j.input_tp);
    if (!Number.isFinite(integrated) || !Number.isFinite(truePeak)) return undefined;
    return { integrated, truePeak };
  } catch {
    return undefined;
  }
}

/** Mesure EBU R128 du morceau entier (en arrière-plan). Résultat mis en cache. */
export function measureLoudness(pageUrl: string, stream: StreamInfo): Promise<Loudness | undefined> {
  const cached = cache.getLoudness(pageUrl);
  if (cached) {
    // Loudness déjà connue : le fichier doit quand même entrer dans le cache (seek local, analyse du mode DJ).
    void ensureCached(pageUrl, stream);
    return Promise.resolve(cached);
  }
  const pending = inFlight.get(pageUrl);
  if (pending) return pending;

  const p = ensureCached(pageUrl, stream).then((file) => measureFrom(pageUrl, stream, file));
  inFlight.set(pageUrl, p.finally(() => inFlight.delete(pageUrl)));
  return p;
}

/** Lance la mesure depuis le fichier en cache, sinon depuis un téléchargement yt-dlp dédié. */
function measureFrom(pageUrl: string, stream: StreamInfo, file: string | undefined): Promise<Loudness | undefined> {
  return new Promise<Loudness | undefined>((resolve) => {
    const dl = file ? undefined : spawnDownload(stream);
    const ff = spawn(
      config.ffmpegPath,
      ['-hide_banner', '-loglevel', 'info', ...(file ? ['-nostdin'] : []), '-i', file ?? 'pipe:0', '-vn', '-map', '0:a:0', '-af', 'loudnorm=print_format=json', '-f', 'null', '-'],
      { windowsHide: true },
    );
    if (dl) {
      dl.stdout.on('error', () => {});
      ff.stdin.on('error', () => {});
      dl.stdout.pipe(ff.stdin);
      dl.on('error', () => ff.kill());
    }
    let err = '';
    ff.stderr.setEncoding('utf8').on('data', (d: string) => {
      err += d;
      if (err.length > 64_000) err = err.slice(-16_000);
    });
    const timer = setTimeout(() => {
      dl?.kill();
      ff.kill();
    }, 5 * 60_000);
    ff.on('error', () => resolve(undefined));
    ff.on('close', () => {
      clearTimeout(timer);
      if (dl && dl.exitCode === null) dl.kill();
      const l = parseLoudnormOutput(err);
      if (l) cache.putLoudness(pageUrl, l);
      resolve(l);
    });
  });
}
