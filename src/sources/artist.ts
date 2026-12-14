/**
 * Pages artiste et album de YouTube Music (pour l'écran du salon) : recherche d'artistes, titres populaires,
 * discographie, liste des pistes d'un album. Les réponses de youtubei.js sont ramenées à des types simples par
 * des fonctions pures (`parseArtistHits`, `parseArtistPage`, `parseAlbumPage`) testées sans réseau.
 */
import { Innertube } from 'youtubei.js';

export interface ArtistHit {
  id: string;
  name: string;
  thumb?: string;
  /** Ex. « 71.8M monthly audience ». */
  subtitle?: string;
}

export interface ArtistTrack {
  videoId: string;
  title: string;
  artists: string[];
  album?: string;
  durationSec?: number;
  thumb?: string;
}

export interface AlbumCard {
  id: string;
  title: string;
  /** Ex. « Single • 2024 » ou « 2023 ». */
  subtitle?: string;
  year?: string;
  cover?: string;
}

export interface ArtistPage {
  id: string;
  name: string;
  description?: string;
  banner?: string;
  top: ArtistTrack[];
  albums: AlbumCard[];
  singles: AlbumCard[];
  similar: ArtistHit[];
}

export interface AlbumPage {
  id: string;
  title: string;
  artist?: string;
  /** Ex. « Album • 2023 ». */
  subtitle?: string;
  /** Ex. « 13 songs • 1 hour, 14 minutes ». */
  info?: string;
  cover?: string;
  /** Lien de la playlist de l'album (pour tout ajouter d'un coup). */
  url?: string;
  tracks: ArtistTrack[];
}

/** Identifiants acceptés depuis l'écran (canal « UC… », album « MPRE… »). */
export const ARTIST_ID = /^UC[\w-]{10,40}$/;
export const ALBUM_ID = /^MPRE[\w-]{5,40}$/;

// ------------------------------------------------------------------ conversion (pur)

type Loose = Record<string, unknown> | undefined;

function str(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined;
  const s = typeof v === 'string' ? v : String(v);
  return s && s !== '[object Object]' ? s : undefined;
}

function arr(v: unknown): Loose[] {
  return Array.isArray(v) ? (v as Loose[]) : [];
}

/** Plus grande vignette d'une liste `[{ url, width }]` (ou d'un objet `{ contents: [...] }`). */
export function bestThumb(v: unknown): string | undefined {
  const list = Array.isArray(v) ? v : arr((v as Loose)?.contents);
  let best: { url?: string; width?: number } | undefined;
  for (const t of list as Array<{ url?: string; width?: number }>) {
    if (t?.url && (!best || (t.width ?? 0) > (best.width ?? 0))) best = t;
  }
  return best?.url;
}

function names(v: unknown): string[] {
  return arr(v)
    .map((a) => str(a?.name))
    .filter((n): n is string => Boolean(n));
}

function track(it: Loose, albumFallback?: string): ArtistTrack | undefined {
  const id = str(it?.id);
  const title = str(it?.title);
  if (!id || !title) return undefined;
  const cols = arr(it?.flex_columns).map((c) => str((c?.title as Loose)?.toString?.() ?? c?.title));
  const album = str((it?.album as Loose)?.name) ?? albumFallback ?? (cols.length > 3 ? cols[3] : undefined);
  return {
    videoId: id,
    title,
    artists: names(it?.artists).length ? names(it?.artists) : names(it?.authors),
    album,
    durationSec: (it?.duration as { seconds?: number } | undefined)?.seconds || undefined,
    thumb: bestThumb(it?.thumbnail ?? it?.thumbnails),
  };
}

function card(it: Loose): AlbumCard | undefined {
  const id = str(it?.id);
  const title = str(it?.title);
  if (!id || !title || !ALBUM_ID.test(id)) return undefined;
  return { id, title, subtitle: str(it?.subtitle), year: str(it?.year), cover: bestThumb(it?.thumbnail ?? it?.thumbnails) };
}

function hit(it: Loose): ArtistHit | undefined {
  const id = str(it?.id);
  const name = str(it?.name) ?? str(it?.title);
  if (!id || !name || !ARTIST_ID.test(id)) return undefined;
  const subtitle = str(it?.subtitle)?.replace(/^(artist|artiste)\s*•\s*/i, '');
  return { id, name, thumb: bestThumb(it?.thumbnail ?? it?.thumbnails), subtitle };
}

/** Minuscules sans accents ni ponctuation, pour comparer un nom à la saisie. */
function norm(s: string): string {
  return s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/**
 * Artistes dont le nom ressemble vraiment à la saisie : YouTube Music complète toujours la liste
 * (« daft punk » renvoie aussi The Weeknd), on n'affiche que ceux qu'on cherchait.
 */
export function relevantArtists(query: string, hits: ArtistHit[]): ArtistHit[] {
  const q = norm(query);
  if (!q) return [];
  return hits.filter((h) => {
    const n = norm(h.name);
    return n === q || n.startsWith(q) || (q.length >= 4 && q.includes(n) && n.length >= 3);
  });
}

function defined<T>(list: Array<T | undefined>): T[] {
  return list.filter((x): x is T => x !== undefined);
}

/** Résultats d'une recherche « artist ». */
export function parseArtistHits(items: unknown, limit = 5): ArtistHit[] {
  return defined(arr(items).map(hit)).slice(0, limit);
}

/** Étagère dont le titre correspond (« Albums », « Singles & EPs »… en anglais comme en français). */
function shelf(sections: Loose[], re: RegExp): Loose[] {
  const s = sections.find((x) => re.test(str((x?.header as Loose)?.title) ?? ''));
  return arr(s?.contents);
}

/** Page artiste complète à partir de la réponse de `music.getArtist`. */
export function parseArtistPage(id: string, raw: unknown): ArtistPage {
  const r = raw as Loose;
  const header = r?.header as Loose;
  const sections = arr(r?.sections);
  // Les titres populaires : la première étagère de morceaux (sans titre dans certaines réponses).
  const songs = sections.find((s) => s?.type === 'MusicShelf') ?? shelf(sections, /songs|titres/i)[0];
  const top = defined(arr((songs as Loose)?.contents).map((it) => (it?.item_type === 'song' || it?.item_type === undefined ? track(it) : undefined)));
  return {
    id,
    name: str(header?.title) ?? 'Artiste',
    description: str(header?.description),
    banner: bestThumb(header?.thumbnail),
    top,
    albums: defined(shelf(sections, /^albums?$/i).map(card)),
    singles: defined(shelf(sections, /single/i).map(card)),
    similar: defined(shelf(sections, /might also like|similar|pourraient|aussi aimer/i).map(hit)).slice(0, 12),
  };
}

/** Page album à partir de la réponse de `music.getAlbum`. */
export function parseAlbumPage(id: string, raw: unknown): AlbumPage {
  const r = raw as Loose;
  const header = r?.header as Loose;
  const title = str(header?.title) ?? 'Album';
  const cover = bestThumb(header?.thumbnail);
  const tracks = defined(arr(r?.contents).map((it) => track(it, title))).map((t) => ({ ...t, thumb: t.thumb ?? cover }));
  return {
    id,
    title,
    artist: str(header?.strapline_text_one),
    subtitle: str(header?.subtitle),
    info: str(header?.second_subtitle),
    cover,
    url: str(r?.url),
    tracks,
  };
}

// ------------------------------------------------------------------ réseau

let client: Promise<Innertube> | undefined;

function yt(): Promise<Innertube> {
  client ??= Innertube.create({ retrieve_player: false }).catch((e: unknown) => {
    client = undefined;
    throw e;
  });
  return client;
}

/** Petit cache mémoire : ces pages changent rarement et l'écran y revient souvent (retour arrière). */
const CACHE_TTL_MS = 60 * 60_000;
const CACHE_MAX = 100;
const cache = new Map<string, { at: number; value: Promise<unknown> }>();

function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
  const hitEntry = cache.get(key);
  if (hitEntry && Date.now() - hitEntry.at < CACHE_TTL_MS) return hitEntry.value as Promise<T>;
  const value = load();
  value.catch(() => cache.delete(key));
  cache.delete(key);
  cache.set(key, { at: Date.now(), value });
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
  return value;
}

export function searchArtists(query: string, limit = 3): Promise<ArtistHit[]> {
  return cached(`s:${query.toLowerCase()}:${limit}`, async () => {
    const res = await (await yt()).music.search(query, { type: 'artist' });
    return relevantArtists(query, parseArtistHits(res.artists?.contents, 10)).slice(0, limit);
  });
}

export function artistPage(id: string): Promise<ArtistPage> {
  return cached(`a:${id}`, async () => parseArtistPage(id, await (await yt()).music.getArtist(id)));
}

export function albumPage(id: string): Promise<AlbumPage> {
  return cached(`l:${id}`, async () => parseAlbumPage(id, await (await yt()).music.getAlbum(id)));
}
