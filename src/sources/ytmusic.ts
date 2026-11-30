import { Innertube } from 'youtubei.js';

export interface MusicResult {
  videoId: string;
  title: string;
  artists: string[];
  durationSec?: number;
  album?: string;
}

let client: Promise<Innertube> | undefined;

function yt(): Promise<Innertube> {
  // retrieve_player: false => pas besoin du lecteur JS, la recherche suffit (la lecture passe par yt-dlp).
  client ??= Innertube.create({ retrieve_player: false }).catch((e: unknown) => {
    client = undefined;
    throw e;
  });
  return client;
}

/** Recherche de morceaux sur YouTube Music (pistes officielles "song", pas les clips). */
export async function searchSongs(query: string, limit = 5): Promise<MusicResult[]> {
  const res = await (await yt()).music.search(query, { type: 'song' });
  const items = (res.songs?.contents ?? []) as unknown as Array<{
    id?: string;
    title?: string;
    artists?: Array<{ name: string }>;
    album?: { name?: string };
    duration?: { seconds?: number };
  }>;
  return items
    .filter((it) => it.id && it.title)
    .slice(0, limit)
    .map((it) => ({
      videoId: it.id!,
      title: it.title!,
      artists: it.artists?.map((a) => a.name) ?? [],
      durationSec: it.duration?.seconds,
      album: it.album?.name,
    }));
}

/** Radio YouTube Music à partir d'un morceau (pour l'autoplay). Le 1er élément est le morceau lui-même. */
export async function related(videoId: string, limit = 25): Promise<MusicResult[]> {
  const up = await (await yt()).music.getUpNext(videoId, true);
  const items = (up.contents ?? []) as unknown as Array<{
    video_id?: string;
    title?: unknown;
    artists?: Array<{ name: string }>;
    duration?: { seconds?: number };
  }>;
  return items
    .filter((it) => it.video_id && it.video_id !== videoId && it.title)
    .slice(0, limit)
    .map((it) => ({
      videoId: it.video_id!,
      title: String(it.title),
      artists: it.artists?.map((a) => a.name) ?? [],
      durationSec: it.duration?.seconds,
    }));
}

/** Extrait l'identifiant vidéo d'un lien YouTube / YouTube Music. */
export function videoIdFrom(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const u = new URL(url);
    if (u.hostname === 'youtu.be') return u.pathname.slice(1) || undefined;
    if (u.hostname.endsWith('youtube.com')) return u.searchParams.get('v') ?? undefined;
  } catch {
    /* ignore */
  }
  return undefined;
}

export function musicUrl(videoId: string): string {
  return `https://music.youtube.com/watch?v=${videoId}`;
}
