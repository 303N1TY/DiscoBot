import { randomUUID } from 'node:crypto';
import * as cache from '../cache/db.js';
import type { QueueItem, SpotifyTrack, StreamInfo } from '../types.js';
import { pickBest, queryCoverage, type Candidate } from './matcher.js';
import { apiTrack, hasApi, parseSpotifyUrl, resolveSpotify } from './spotify.js';
import * as ytdlp from './ytdlp.js';
import { musicUrl, searchSongs } from './ytmusic.js';

export interface ResolveResult {
  items: QueueItem[];
  /** Titre de la playlist/album s'il y en a un. */
  collection?: string;
  note?: string;
}

/** Limite de l'embed Spotify : au-delà, les morceaux suivants ne sont pas visibles sans API. */
export const SPOTIFY_EMBED_MAX = 100;

export interface ResolveOptions {
  /** Ne garder que les N derniers ajouts d'une playlist, du plus récent au plus ancien. */
  last?: number;
}

/** N derniers éléments, le plus récent en premier. */
export function takeLast<T>(items: T[], n: number): T[] {
  return items.slice(-n).reverse();
}

/** Transforme ce que l'utilisateur tape (/play) en éléments de file d'attente. */
export async function resolveQuery(input: string, requestedBy: string, opts: ResolveOptions = {}): Promise<ResolveResult> {
  const q = input.trim();
  const item = (partial: Omit<QueueItem, 'id' | 'requestedBy'>): QueueItem => ({ id: randomUUID(), requestedBy, ...partial });
  const notes: string[] = [];

  const sp = parseSpotifyUrl(q);
  if (sp) {
    const col = await resolveSpotify(sp);
    let tracks = col.tracks;
    if (opts.last && sp.type !== 'track') {
      if (sp.type === 'playlist' && col.via === 'embed' && tracks.length >= SPOTIFY_EMBED_MAX) {
        notes.push(
          `⚠️ Spotify ne montre que les ${SPOTIFY_EMBED_MAX} premiers morceaux d’une playlist : si elle en contient plus, ce ne sont pas ses vrais derniers ajouts.`,
        );
      }
      tracks = takeLast(tracks, opts.last);
    } else if (opts.last) {
      notes.push('`derniers` ignoré : ce lien n’est pas une playlist.');
    }
    const items = tracks.map((t) =>
      item({ meta: { title: t.title, artist: t.artists.join(', '), durationSec: t.durationSec }, spotify: t }),
    );
    if (col.via === 'embed' && !hasApi()) {
      notes.push('Spotify sans clé API : association par titre/artiste/durée (ajoute SPOTIFY_CLIENT_ID/SECRET pour l’ISRC).');
    }
    const collection = sp.type === 'track' ? undefined : opts.last ? `${col.title} — ${items.length} derniers ajouts` : col.title;
    return { items, collection, note: notes.join('\n') || undefined };
  }

  if (/^https?:\/\//i.test(q)) {
    if (ytdlp.isPlaylistUrl(q)) {
      const pl = await ytdlp.flatPlaylist(q, { last: opts.last });
      const entries = opts.last ? [...pl.entries].reverse() : pl.entries;
      const items = entries.map((e) => item({ meta: e.meta, pageUrl: e.url }));
      await fillMissingTitles(items);
      return {
        items,
        collection: opts.last ? `${pl.title ?? 'Playlist'} — ${entries.length} derniers ajouts${pl.total ? ` sur ${pl.total}` : ''}` : pl.title,
      };
    }
    const p = await ytdlp.probe(q);
    cache.putStream(p.pageUrl, p.stream);
    if (opts.last) notes.push('`derniers` ignoré : ce lien n’est pas une playlist.');
    return { items: [item({ meta: p.meta, pageUrl: p.pageUrl, stream: p.stream })], note: notes.join('\n') || undefined };
  }

  // Recherche texte : YouTube Music d'abord (pistes officielles), YouTube si aucun de ses résultats ne colle à la requête.
  const songs = await searchSongs(q, 5).catch(() => []);
  const s = bestBy(songs, (x) => queryCoverage(q, x.title, x.artists));
  const songItem = s && item({ meta: { title: s.it.title, artist: s.it.artists.join(', '), durationSec: s.it.durationSec }, pageUrl: musicUrl(s.it.videoId) });
  if (songItem && s.score >= GOOD_COVERAGE) return { items: [songItem] };
  const yts = await ytdlp.search('ytsearch', q, 5).catch(() => []);
  const yt = bestBy(yts, (x) => queryCoverage(q, x.meta.title, x.meta.artist ? [x.meta.artist] : []));
  if (songItem && (!yt || s.score >= yt.score)) return { items: [songItem] };
  if (!yt) throw new Error(`Aucun résultat pour « ${q} »`);
  return { items: [item({ meta: yt.it.meta, pageUrl: yt.it.url })] };
}

/** Part des mots de la requête à retrouver pour garder le résultat YouTube Music sans consulter YouTube. */
const GOOD_COVERAGE = 0.75;

/** Premier élément ayant le meilleur score (l'ordre de pertinence de la plateforme départage). */
function bestBy<T>(list: T[], score: (x: T) => number): { it: T; score: number } | undefined {
  let best: { it: T; score: number } | undefined;
  for (const it of list) {
    const v = score(it);
    if (!best || v > best.score) best = { it, score: v };
  }
  return best;
}

const UNTITLED = 'Sans titre';

/**
 * Les sets SoundCloud listés « à plat » n'ont que des URLs d'API, sans titre.
 * Pour une petite sélection, on résout tout de suite (5 en parallèle) : la file s'affiche correctement
 * et les flux sont déjà en cache.
 */
async function fillMissingTitles(items: QueueItem[], max = 25): Promise<void> {
  const missing = items.filter((it) => it.meta.title === UNTITLED);
  if (!missing.length || missing.length > max) return;
  for (let k = 0; k < missing.length; k += 5) {
    await Promise.all(missing.slice(k, k + 5).map((it) => prepareItem(it).catch(() => undefined)));
  }
}

/** Associe un morceau Spotify à une source lisible (YouTube Music, puis SoundCloud, puis YouTube). */
export async function matchSpotify(track: SpotifyTrack): Promise<{ pageUrl: string; info: string }> {
  const cached = cache.getMatch(track.id);
  if (cached) return { pageUrl: cached.pageUrl, info: cached.info ?? 'cache' };

  // ISRC à la demande : un seul appel /tracks/{id}, autorisé en mode dev.
  if (!track.isrc && hasApi()) {
    try {
      track.isrc = (await apiTrack(track.id)).isrc;
    } catch (e) {
      console.warn(`[spotify] ISRC indisponible pour ${track.id} : ${(e as Error).message}`);
    }
  }

  const target = { title: track.title, artists: track.artists, durationSec: track.durationSec };
  const text = `${track.artists[0] ?? ''} ${track.title}`.trim();
  const candidates: Candidate[] = [];

  const fromYtm = (isrc: boolean) => (r: Awaited<ReturnType<typeof searchSongs>>) =>
    r.map((s, i): Candidate => ({
      url: musicUrl(s.videoId),
      title: s.title,
      artists: s.artists,
      durationSec: s.durationSec,
      source: 'ytmusic',
      isrcHit: isrc && i === 0,
    }));

  const [byIsrc, byText] = await Promise.all([
    track.isrc ? searchSongs(track.isrc, 3).then(fromYtm(true)).catch(() => []) : Promise.resolve([]),
    searchSongs(text, 5).then(fromYtm(false)).catch(() => []),
  ]);
  candidates.push(...byIsrc, ...byText);

  let best = pickBest(target, candidates);

  if (!best) {
    const flat = (source: Candidate['source']) => (r: ytdlp.FlatEntry[]) =>
      r.map((e): Candidate => ({
        url: e.url,
        title: e.meta.title,
        artists: e.meta.artist ? [e.meta.artist] : [],
        durationSec: e.meta.durationSec,
        source,
      }));
    const more = await Promise.all([
      ytdlp.search('scsearch', text, 5).then(flat('soundcloud')).catch(() => []),
      ytdlp.search('ytsearch', text, 5).then(flat('youtube')).catch(() => []),
    ]);
    best = pickBest(target, [...candidates, ...more.flat()]);
  }

  if (!best) throw new Error(`Aucune source fiable trouvée pour « ${track.artists[0] ?? ''} – ${track.title} »`);

  const info = `${best.candidate.source} · score ${best.score.toFixed(0)} (${best.reasons.join(', ')})`;
  cache.putMatch(track.id, { pageUrl: best.candidate.url, title: best.candidate.title, score: best.score, info });
  return { pageUrl: best.candidate.url, info };
}

/** Garantit qu'un élément est lisible : association Spotify + URL de flux valide. */
export async function prepareItem(item: QueueItem, opts: { forceRefresh?: boolean } = {}): Promise<StreamInfo> {
  if (!item.pageUrl && item.spotify) {
    const m = await matchSpotify(item.spotify);
    item.pageUrl = m.pageUrl;
    item.matchInfo = m.info;
  }
  if (!item.pageUrl) throw new Error('Élément sans source');

  if (opts.forceRefresh) {
    cache.deleteStream(item.pageUrl);
    item.stream = undefined;
  }
  if (item.stream && item.stream.expiresAt - 5 * 60_000 > Date.now()) return item.stream;

  const cached = cache.getStream(item.pageUrl);
  if (cached) return (item.stream = cached);

  const p = await ytdlp.probe(item.pageUrl);
  cache.putStream(item.pageUrl, p.stream);
  // Les entrées de playlist "flat" n'ont pas toujours toutes leurs infos.
  if (!item.spotify) item.meta = { ...item.meta, ...dropUndefined(p.meta) };
  item.meta.thumbnail ??= p.meta.thumbnail;
  return (item.stream = p.stream);
}

function dropUndefined<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}
