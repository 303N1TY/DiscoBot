import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { config } from '../config.js';
import type { SourceKind, StreamInfo, TrackMeta } from '../types.js';

const infoDir = () => join(config.dataDir, 'info');

export function detectKind(url: string): SourceKind {
  let host = '';
  try {
    host = new URL(url).hostname.replace(/^www\.|^m\./, '');
  } catch {
    return 'other';
  }
  if (host === 'youtu.be' || host.endsWith('youtube.com')) return 'youtube';
  if (host === 'soundcloud.com' || host === 'on.soundcloud.com' || host.endsWith('.soundcloud.com')) return 'soundcloud';
  return 'other';
}

/** Arguments de sélection de format, adaptés à chaque plateforme. */
function formatArgs(kind: SourceKind): string[] {
  switch (kind) {
    // Opus natif (format 251, 48 kHz) => permet la transmission sans ré-encodage.
    case 'youtube':
      return ['-f', 'bestaudio[acodec=opus]/bestaudio/best'];
    // yt-dlp préfère Opus 64k à AAC 160k par défaut : on trie d'abord par débit.
    case 'soundcloud':
      return ['-f', 'bestaudio/best', '-S', 'abr'];
    default:
      return ['-f', 'bestaudio/best'];
  }
}

/**
 * Arguments de téléchargement vers stdout, à partir du JSON d'extraction en cache.
 * Les formats fragmentés (HLS/DASH) passent par des fichiers `--FragN.part` : on les place dans le dossier
 * temporaire, le répertoire courant n'étant pas forcément accessible en écriture (conteneur Docker).
 */
export function downloadArgs(s: StreamInfo): string[] {
  return ['--no-warnings', '--no-progress', '-q', '--load-info-json', s.infoPath, '-f', s.format, ...cookieArgs(s.kind), '--paths', `temp:${tmpdir()}`, '-o', '-'];
}

/** Lance yt-dlp en téléchargement continu vers stdout. */
export function spawnDownload(s: StreamInfo): ChildProcessWithoutNullStreams {
  // Dossier courant = dossier temporaire : yt-dlp y écrit les fragments quand la sortie est stdout.
  return spawn(config.ytdlpPath, downloadArgs(s), { cwd: tmpdir(), windowsHide: true });
}

/** Supprime les JSON d'extraction de plus de 12 h (les URLs média ont expiré). */
export function pruneInfoCache(maxAgeMs = 12 * 3600_000): void {
  const dir = infoDir();
  if (!existsSync(dir)) return;
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    try {
      if (Date.now() - statSync(p).mtimeMs > maxAgeMs) unlinkSync(p);
    } catch {
      /* ignore */
    }
  }
}

function cookieArgs(kind: SourceKind): string[] {
  const file = kind === 'youtube' ? config.cookies.youtube : kind === 'soundcloud' ? config.cookies.soundcloud : undefined;
  return file ? ['--cookies', file] : [];
}

export class YtDlpError extends Error {}

function run(args: string[], timeoutMs = 60_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(config.ytdlpPath, ['--no-warnings', '--no-progress', ...args], { windowsHide: true });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new YtDlpError(`yt-dlp: délai dépassé (${timeoutMs / 1000}s)`));
    }, timeoutMs);
    child.stdout.setEncoding('utf8').on('data', (d: string) => (out += d));
    child.stderr.setEncoding('utf8').on('data', (d: string) => (err += d));
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(new YtDlpError(`Impossible de lancer yt-dlp (${config.ytdlpPath}) : ${e.message}`));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(out);
      else reject(new YtDlpError(lastErrorLine(err) ?? `yt-dlp a échoué (code ${code})`));
    });
  });
}

function lastErrorLine(stderr: string): string | undefined {
  const lines = stderr.split(/\r?\n/).filter((l) => l.trim());
  const e = lines.reverse().find((l) => l.startsWith('ERROR'));
  return (e ?? lines[0])?.replace(/^ERROR:\s*/, '');
}

/** Date d'expiration d'une URL de média (paramètre `expire` de YouTube), sinon TTL court. */
export function urlExpiry(url: string, now = Date.now()): number {
  try {
    const u = new URL(url);
    const exp = Number(u.searchParams.get('expire') ?? u.searchParams.get('expires'));
    if (Number.isFinite(exp) && exp > 0) return exp * 1000;
  } catch {
    /* ignore */
  }
  return now + 15 * 60 * 1000;
}

function cleanArtist(a: unknown): string | undefined {
  return typeof a === 'string' && a ? a.replace(/\s+-\s+Topic$/, '') : undefined;
}

interface YtDlpInfo {
  _type?: string;
  title?: string;
  artist?: string;
  artists?: string[];
  creator?: string;
  uploader?: string;
  channel?: string;
  duration?: number;
  thumbnail?: string;
  webpage_url?: string;
  url?: string;
  format_id?: string;
  acodec?: string;
  abr?: number;
  http_headers?: Record<string, string>;
  requested_formats?: YtDlpInfo[];
  entries?: YtDlpInfo[];
}

function metaFrom(j: YtDlpInfo): TrackMeta {
  return {
    title: j.title ?? 'Sans titre',
    artist: cleanArtist(j.artists?.join(', ') ?? j.artist ?? j.creator ?? j.uploader ?? j.channel),
    durationSec: typeof j.duration === 'number' ? j.duration : undefined,
    thumbnail: j.thumbnail,
  };
}

export interface ProbeResult {
  meta: TrackMeta;
  stream: StreamInfo;
  pageUrl: string;
}

/** Résout une page (vidéo YouTube, morceau SoundCloud...) en flux audio lisible. */
export async function probe(pageUrl: string): Promise<ProbeResult> {
  const kind = detectKind(pageUrl);
  const fmt = formatArgs(kind);
  const out = await run(['-J', '--no-playlist', ...fmt, ...cookieArgs(kind), pageUrl]);
  const j = JSON.parse(out) as YtDlpInfo;
  // Si yt-dlp combine plusieurs formats, on prend la piste audio.
  const f = j.url ? j : j.requested_formats?.find((r) => r.acodec && r.acodec !== 'none');
  if (!f?.url) throw new YtDlpError('Aucun flux audio trouvé pour ce lien');

  mkdirSync(infoDir(), { recursive: true });
  const infoPath = join(infoDir(), `${createHash('sha1').update(pageUrl).digest('hex')}.json`);
  writeFileSync(infoPath, out);

  return {
    pageUrl: j.webpage_url ?? pageUrl,
    meta: metaFrom(j),
    stream: {
      kind,
      infoPath,
      // Le tri (-S) est déjà appliqué : on fige le format choisi.
      format: f.format_id ?? fmt[1]!,
      acodec: (f.acodec ?? 'unknown').toLowerCase(),
      abrKbps: typeof f.abr === 'number' ? Math.round(f.abr) : undefined,
      expiresAt: urlExpiry(f.url),
    },
  };
}

export interface FlatEntry {
  url: string;
  meta: TrackMeta;
}

function entriesFrom(j: YtDlpInfo): FlatEntry[] {
  return (j.entries ?? [])
    .map((e) => ({ url: e.webpage_url ?? e.url ?? '', meta: metaFrom(e) }))
    .filter((e) => e.url.startsWith('http'));
}

/**
 * Liste le contenu d'une playlist (YouTube, set SoundCloud...) sans résoudre chaque flux.
 * `last` : uniquement les N derniers éléments (= les derniers ajoutés, dans l'ordre de la playlist).
 */
export async function flatPlaylist(
  url: string,
  opts: { limit?: number; last?: number } = {},
): Promise<{ title?: string; total?: number; entries: FlatEntry[] }> {
  const kind = detectKind(url);
  const range = opts.last ? ['-I', `-${opts.last}:`] : ['--playlist-end', String(opts.limit ?? 200)];
  const out = await run(['-J', '--flat-playlist', ...range, ...cookieArgs(kind), url], 120_000);
  const j = JSON.parse(out) as YtDlpInfo & { playlist_count?: number };
  return { title: j.title, total: j.playlist_count, entries: entriesFrom(j) };
}

/** Recherche via yt-dlp : `scsearch` (SoundCloud) ou `ytsearch` (YouTube). */
export async function search(provider: 'scsearch' | 'ytsearch', query: string, n = 5): Promise<FlatEntry[]> {
  const out = await run(['-J', '--flat-playlist', `${provider}${n}:${query}`]);
  return entriesFrom(JSON.parse(out) as YtDlpInfo);
}

/** Un lien est-il une playlist (et pas un morceau dans une playlist) ? */
export function isPlaylistUrl(url: string): boolean {
  try {
    const u = new URL(url);
    const kind = detectKind(url);
    if (kind === 'youtube') return u.searchParams.has('list') && !u.searchParams.has('v') && !u.hostname.includes('youtu.be');
    if (kind === 'soundcloud') {
      const parts = u.pathname.split('/').filter(Boolean);
      // /artiste/sets/nom, ou /artiste (page profil), ou /artiste/tracks|likes|reposts
      return parts[1] === 'sets' || parts.length === 1 || ['tracks', 'likes', 'reposts', 'popular-tracks'].includes(parts[1] ?? '');
    }
  } catch {
    /* ignore */
  }
  return false;
}
