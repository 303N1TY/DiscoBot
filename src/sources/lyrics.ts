/** Paroles via LRCLIB (https://lrclib.net) : gratuit, sans clé. */
import type { QueueItem } from '../types.js';

const UA = { 'User-Agent': 'DiscoBot (bot Discord personnel)' };

interface LrcLibTrack {
  trackName: string;
  artistName: string;
  duration?: number;
  instrumental?: boolean;
  plainLyrics?: string | null;
  syncedLyrics?: string | null;
}

export interface LyricLine {
  /** Début de la ligne, en secondes. */
  t: number;
  text: string;
}

export interface Lyrics {
  title: string;
  artist: string;
  text: string;
  instrumental: boolean;
  /** Paroles horodatées (karaoké), si LRCLIB les a. */
  synced?: LyricLine[];
}

/** Lit le format LRC : « [01:23.45] texte » (plusieurs horodatages possibles par ligne). */
export function parseLrc(lrc: string): LyricLine[] {
  const out: LyricLine[] = [];
  for (const raw of lrc.split(/\r?\n/)) {
    const stamps = [...raw.matchAll(/\[(\d+):(\d+(?:[.:]\d+)?)\]/g)];
    if (!stamps.length) continue;
    const text = raw.replace(/\[[^\]]*\]/g, '').trim();
    for (const m of stamps) out.push({ t: Number(m[1]) * 60 + Number(m[2]!.replace(':', '.')), text });
  }
  return out.sort((a, b) => a.t - b.t);
}

/** Indice de la ligne chantée à `sec` (-1 avant la première). */
export function lineAt(lines: LyricLine[], sec: number): number {
  let lo = 0;
  let hi = lines.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid]!.t <= sec) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}

/** Retire les mentions qui gênent la recherche : (feat. X), [Official Video], - Remastered... */
export function cleanForLyrics(title: string): string {
  return title
    .replace(/\s*[([][^)\]]*[)\]]/g, '')
    .replace(/\s+-\s+(\d{4}\s+)?remaster(ed)?.*$/i, '')
    .replace(/\s+(feat|ft)\.?\s.*$/i, '')
    .trim();
}

/** Devine artiste et titre, y compris pour un titre YouTube « Artiste - Titre ». */
export function lyricsQuery(item: QueueItem): { title: string; artist: string; duration?: number } {
  if (item.spotify) {
    return { title: cleanForLyrics(item.spotify.title), artist: item.spotify.artists[0] ?? '', duration: item.spotify.durationSec };
  }
  let title = item.meta.title;
  let artist = item.meta.artist?.split(',')[0]?.trim() ?? '';
  const dash = title.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  if (dash && (!artist || dash[1]!.toLowerCase().includes(artist.toLowerCase()) || artist.toLowerCase().includes(dash[1]!.toLowerCase()))) {
    artist = dash[1]!.trim();
    title = dash[2]!;
  }
  return { title: cleanForLyrics(title), artist, duration: item.meta.durationSec };
}

function toLyrics(t: LrcLibTrack): Lyrics | undefined {
  const text = t.plainLyrics ?? t.syncedLyrics?.replace(/^\[[^\]]*\]\s?/gm, '') ?? '';
  if (!text.trim() && !t.instrumental) return undefined;
  const synced = t.syncedLyrics ? parseLrc(t.syncedLyrics) : undefined;
  return {
    title: t.trackName,
    artist: t.artistName,
    text: text.trim(),
    instrumental: Boolean(t.instrumental),
    synced: synced?.length ? synced : undefined,
  };
}

export async function findLyrics(q: { title: string; artist: string; duration?: number }): Promise<Lyrics | undefined> {
  const params = new URLSearchParams({ track_name: q.title, artist_name: q.artist });
  if (q.duration) params.set('duration', String(Math.round(q.duration)));
  const exact = await fetch(`https://lrclib.net/api/get?${params}`, { headers: UA, signal: AbortSignal.timeout(8000) });
  if (exact.ok) {
    const l = toLyrics((await exact.json()) as LrcLibTrack);
    if (l) return l;
  }
  const search = await fetch(`https://lrclib.net/api/search?${new URLSearchParams({ track_name: q.title, artist_name: q.artist })}`, { headers: UA, signal: AbortSignal.timeout(8000) });
  if (!search.ok) return undefined;
  const results = (await search.json()) as LrcLibTrack[];
  // Préfère une durée proche quand on la connaît.
  if (q.duration) results.sort((a, b) => Math.abs((a.duration ?? 0) - q.duration!) - Math.abs((b.duration ?? 0) - q.duration!));
  // Pour le karaoké, une version horodatée de durée proche vaut mieux que la première venue.
  const close = (r: LrcLibTrack) => !q.duration || !r.duration || Math.abs(r.duration - q.duration) <= 3;
  const best = results.find((r) => r.syncedLyrics && close(r)) ?? results.find((r) => toLyrics(r));
  return best && toLyrics(best);
}
