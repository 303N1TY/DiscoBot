import { config } from '../config.js';
import type { SpotifyTrack } from '../types.js';

export interface SpotifyRef {
  type: 'track' | 'album' | 'playlist';
  id: string;
}

/** Reconnaît open.spotify.com/(intl-xx/)track|album|playlist/ID et spotify:track:ID. */
export function parseSpotifyUrl(input: string): SpotifyRef | undefined {
  const uri = input.match(/^spotify:(track|album|playlist):([A-Za-z0-9]{22})$/);
  if (uri) return { type: uri[1] as SpotifyRef['type'], id: uri[2]! };
  const m = input.match(/^https?:\/\/open\.spotify\.com\/(?:intl-[a-z-]+\/)?(?:embed\/)?(track|album|playlist)\/([A-Za-z0-9]{22})/i);
  if (m) return { type: m[1]!.toLowerCase() as SpotifyRef['type'], id: m[2]! };
  return undefined;
}

export interface SpotifyCollection {
  title: string;
  tracks: SpotifyTrack[];
  /** Source des métadonnées, pour informer l'utilisateur. */
  via: 'api' | 'embed';
}

// ---------------------------------------------------------------------------
// Web API (si des identifiants sont fournis) : donne l'ISRC.
// Mode développement (fév. 2026) : pas d'endpoints "batch", contenu de playlist
// uniquement pour les playlists de l'utilisateur => playlists via l'embed.
// ---------------------------------------------------------------------------

let token: { value: string; expiresAt: number } | undefined;

export function hasApi(): boolean {
  return Boolean(config.spotify.clientId && config.spotify.clientSecret);
}

async function accessToken(): Promise<string> {
  if (token && token.expiresAt - 60_000 > Date.now()) return token.value;
  const basic = Buffer.from(`${config.spotify.clientId}:${config.spotify.clientSecret}`).toString('base64');
  const res = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: { Authorization: `Basic ${basic}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=client_credentials',
  });
  if (!res.ok) throw new Error(`Spotify : authentification refusée (${res.status})`);
  const j = (await res.json()) as { access_token: string; expires_in: number };
  token = { value: j.access_token, expiresAt: Date.now() + j.expires_in * 1000 };
  return token.value;
}

async function api<T>(path: string): Promise<T> {
  const url = path.startsWith('http') ? path : `https://api.spotify.com/v1${path}`;
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${await accessToken()}` } });
    if (res.status === 429) {
      const wait = Number(res.headers.get('retry-after') ?? '1');
      await new Promise((r) => setTimeout(r, Math.min(wait, 10) * 1000));
      continue;
    }
    if (!res.ok) throw new Error(`Spotify API ${res.status} sur ${path}`);
    return (await res.json()) as T;
  }
  throw new Error('Spotify API : trop de requêtes');
}

interface ApiTrack {
  id: string;
  name: string;
  duration_ms: number;
  artists: Array<{ name: string }>;
  external_ids?: { isrc?: string };
}

function fromApi(t: ApiTrack): SpotifyTrack {
  return {
    id: t.id,
    title: t.name,
    artists: t.artists.map((a) => a.name),
    durationSec: t.duration_ms / 1000,
    isrc: t.external_ids?.isrc,
  };
}

/** Récupère un morceau complet (avec ISRC). Utilisé paresseusement, juste avant la lecture. */
export async function apiTrack(id: string): Promise<SpotifyTrack> {
  return fromApi(await api<ApiTrack>(`/tracks/${id}`));
}

async function apiAlbum(id: string): Promise<SpotifyCollection> {
  const album = await api<{ name: string; tracks: { items: ApiTrack[]; next: string | null } }>(`/albums/${id}`);
  const tracks = album.tracks.items.map(fromApi);
  let next = album.tracks.next;
  while (next) {
    const page = await api<{ items: ApiTrack[]; next: string | null }>(next);
    tracks.push(...page.items.map(fromApi));
    next = page.next;
  }
  return { title: album.name, tracks, via: 'api' };
}

// ---------------------------------------------------------------------------
// Page "embed" publique : aucun compte nécessaire. Pas d'ISRC.
// ---------------------------------------------------------------------------

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36';

interface EmbedTrack {
  uri?: string;
  title?: string;
  subtitle?: string;
  artists?: Array<{ name: string }>;
  duration?: number;
}

interface EmbedEntity extends EmbedTrack {
  name?: string;
  trackList?: EmbedTrack[];
}

export function parseEmbedHtml(html: string): EmbedEntity {
  const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) throw new Error('Spotify : page embed illisible (format changé ?)');
  const entity = (JSON.parse(m[1]!) as { props?: { pageProps?: { state?: { data?: { entity?: EmbedEntity } } } } }).props
    ?.pageProps?.state?.data?.entity;
  if (!entity) throw new Error('Spotify : contenu introuvable (lien privé ou supprimé ?)');
  return entity;
}

export function embedTrackToSpotify(t: EmbedTrack, fallbackId?: string): SpotifyTrack | undefined {
  const id = t.uri?.split(':').pop() ?? fallbackId;
  if (!id || !t.title) return undefined;
  const artists = t.artists?.map((a) => a.name) ?? (t.subtitle ? t.subtitle.split(/,\s*/) : []);
  return { id, title: t.title, artists, durationSec: t.duration ? t.duration / 1000 : undefined };
}

async function embed(ref: SpotifyRef): Promise<SpotifyCollection> {
  const res = await fetch(`https://open.spotify.com/embed/${ref.type}/${ref.id}`, { headers: { 'user-agent': BROWSER_UA } });
  if (!res.ok) throw new Error(`Spotify embed ${res.status}`);
  const e = parseEmbedHtml(await res.text());
  if (ref.type === 'track') {
    const t = embedTrackToSpotify(e, ref.id);
    if (!t) throw new Error('Spotify : morceau introuvable');
    return { title: t.title, tracks: [t], via: 'embed' };
  }
  const tracks = (e.trackList ?? []).map((t) => embedTrackToSpotify(t)).filter((t): t is SpotifyTrack => !!t);
  return { title: e.name ?? e.title ?? 'Spotify', tracks, via: 'embed' };
}

/** Résout un lien Spotify en liste de morceaux (métadonnées uniquement). */
export async function resolveSpotify(ref: SpotifyRef): Promise<SpotifyCollection> {
  if (hasApi()) {
    try {
      if (ref.type === 'track') {
        const t = await apiTrack(ref.id);
        return { title: t.title, tracks: [t], via: 'api' };
      }
      if (ref.type === 'album') return await apiAlbum(ref.id);
      // Playlists : l'API en mode dev ne renvoie le contenu que des playlists de l'utilisateur.
    } catch (e) {
      console.warn(`[spotify] API indisponible, repli sur l'embed : ${(e as Error).message}`);
    }
  }
  return embed(ref);
}
