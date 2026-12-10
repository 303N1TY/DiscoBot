/** Données « sociales » : écoutes, favoris, sessions, réglages par serveur, blind test, SponsorBlock. */
import type { QueueItem } from '../types.js';
import { database as open, type SavedTrack } from './db.js';

// ---------------------------------------------------------------- morceaux sérialisés

/** Clé stable d'un morceau : sa page (YouTube, SoundCloud...) ou son identifiant Spotify. */
export function trackKey(t: Pick<SavedTrack, 'meta' | 'pageUrl' | 'spotify'>): string {
  if (t.spotify) return `spotify:${t.spotify.id}`;
  return t.pageUrl ?? `title:${t.meta.title}|${t.meta.artist ?? ''}`;
}

export function toSaved(it: Pick<QueueItem, 'meta' | 'pageUrl' | 'spotify'>): SavedTrack {
  return { meta: { ...it.meta }, pageUrl: it.pageUrl, spotify: it.spotify };
}

// ---------------------------------------------------------------- écoutes

export interface PlayRecord {
  guildId: string;
  userId?: string;
  userName: string;
  track: SavedTrack;
  listenedSec: number;
  skipped: boolean;
  /** Personnes présentes casque ouvert pendant l'écoute. */
  listeners?: string[];
  /** Provenance : demande d'une personne ou radio. */
  source?: 'request' | 'radio';
  /** Clé du morceau précédent (enchaînements). */
  prevKey?: string;
}

export function recordPlay(r: PlayRecord): void {
  open()
    .prepare(
      'INSERT INTO plays (guild_id, user_id, user_name, track_key, title, artist, track, listened_sec, skipped, played_at, listeners, source, prev_key) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .run(
      r.guildId,
      r.userId ?? null,
      r.userName,
      trackKey(r.track),
      r.track.meta.title,
      r.track.meta.artist ?? null,
      JSON.stringify(r.track),
      r.listenedSec,
      r.skipped ? 1 : 0,
      Date.now(),
      r.listeners ? JSON.stringify(r.listeners) : null,
      r.source ?? null,
      r.prevKey ?? null,
    );
}

/** Écoutes et skips par morceau sur ce serveur (radio qui apprend). */
export function trackTallies(guildId: string, keys: string[]): Map<string, { n: number; skips: number }> {
  const out = new Map<string, { n: number; skips: number }>();
  if (!keys.length) return out;
  const rows = open()
    .prepare(`SELECT track_key AS k, COUNT(*) AS n, SUM(skipped) AS s FROM plays WHERE guild_id = ? AND track_key IN (${keys.map(() => '?').join(',')}) GROUP BY track_key`)
    .all(guildId, ...keys) as Array<{ k: string; n: number; s: number }>;
  for (const r of rows) out.set(r.k, { n: r.n, skips: r.s });
  return out;
}

/** Écoutes et skips par artiste (clé en minuscules). */
export function artistTallies(guildId: string, artists: string[]): Map<string, { n: number; skips: number }> {
  const out = new Map<string, { n: number; skips: number }>();
  const names = [...new Set(artists.map((a) => a.toLowerCase()))];
  if (!names.length) return out;
  const rows = open()
    .prepare(
      `SELECT LOWER(artist) AS a, COUNT(*) AS n, SUM(skipped) AS s FROM plays WHERE guild_id = ? AND LOWER(artist) IN (${names.map(() => '?').join(',')}) GROUP BY LOWER(artist)`,
    )
    .all(guildId, ...names) as Array<{ a: string; n: number; s: number }>;
  for (const r of rows) out.set(r.a, { n: r.n, skips: r.s });
  return out;
}

/** Morceaux qui ont suivi `prevKey` sans être passés, avec leur nombre. */
export function followers(guildId: string, prevKey: string): Map<string, number> {
  const rows = open()
    .prepare('SELECT track_key AS k, COUNT(*) AS n FROM plays WHERE guild_id = ? AND prev_key = ? AND skipped = 0 GROUP BY track_key')
    .all(guildId, prevKey) as Array<{ k: string; n: number }>;
  return new Map(rows.map((r) => [r.k, r.n]));
}

/** Écoutes terminées / passées et réactions depuis `since` (jauge du salon). */
export function recentMood(guildId: string, since: number): { full: number; skips: number; reactions: number } {
  const p = open().prepare('SELECT COUNT(*) AS n, COALESCE(SUM(skipped), 0) AS s FROM plays WHERE guild_id = ? AND played_at >= ?').get(guildId, since) as {
    n: number;
    s: number;
  };
  const r = open().prepare('SELECT COUNT(*) AS n FROM reactions WHERE guild_id = ? AND created_at >= ?').get(guildId, since) as { n: number };
  return { full: p.n - p.s, skips: p.s, reactions: r.n };
}

/** Derniers morceaux distincts demandés par quelqu'un (le plus récent d'abord). */
export function recentByUser(userId: string, limit: number): SavedTrack[] {
  const rows = open()
    .prepare('SELECT track, MAX(played_at) AS t FROM plays WHERE user_id = ? GROUP BY track_key ORDER BY t DESC LIMIT ?')
    .all(userId, limit) as Array<{ track: string }>;
  return rows.map((r) => JSON.parse(r.track) as SavedTrack);
}

/** Morceaux distincts écoutés sur le serveur (au moins 30 s), les plus joués d'abord. */
export function guildTracks(guildId: string, limit: number): SavedTrack[] {
  const rows = open()
    .prepare('SELECT track, COUNT(*) AS n FROM plays WHERE guild_id = ? AND listened_sec >= 30 GROUP BY track_key ORDER BY n DESC LIMIT ?')
    .all(guildId, limit) as Array<{ track: string }>;
  return rows.map((r) => JSON.parse(r.track) as SavedTrack);
}

export interface PlayRow {
  userId: string | null;
  userName: string;
  trackKey: string;
  title: string;
  artist: string | null;
  listenedSec: number;
  skipped: boolean;
  playedAt: number;
}

export function playsSince(guildId: string, since: number): PlayRow[] {
  const rows = open()
    .prepare(
      'SELECT user_id, user_name, track_key, title, artist, listened_sec, skipped, played_at FROM plays WHERE guild_id = ? AND played_at >= ? ORDER BY played_at',
    )
    .all(guildId, since) as Array<{
    user_id: string | null;
    user_name: string;
    track_key: string;
    title: string;
    artist: string | null;
    listened_sec: number;
    skipped: number;
    played_at: number;
  }>;
  return rows.map((r) => ({
    userId: r.user_id,
    userName: r.user_name,
    trackKey: r.track_key,
    title: r.title,
    artist: r.artist,
    listenedSec: r.listened_sec,
    skipped: r.skipped === 1,
    playedAt: r.played_at,
  }));
}

/** Morceaux déjà écoutés sur le serveur avant une date (pour repérer les découvertes). */
export function knownBefore(guildId: string, before: number): Set<string> {
  const rows = open().prepare('SELECT DISTINCT track_key FROM plays WHERE guild_id = ? AND played_at < ?').all(guildId, before) as Array<{
    track_key: string;
  }>;
  return new Set(rows.map((r) => r.track_key));
}

/** Artistes demandés par chaque personne sur ce serveur (écoutes d'au moins 30 s). */
export function artistCounts(guildId: string, userIds: string[]): Map<string, Map<string, number>> {
  const out = new Map<string, Map<string, number>>();
  if (!userIds.length) return out;
  const rows = open()
    .prepare(
      `SELECT user_id, artist, COUNT(*) AS n FROM plays WHERE guild_id = ? AND artist IS NOT NULL AND listened_sec >= 30
       AND user_id IN (${userIds.map(() => '?').join(',')}) GROUP BY user_id, lower(artist)`,
    )
    .all(guildId, ...userIds) as Array<{ user_id: string; artist: string; n: number }>;
  for (const r of rows) {
    const m = out.get(r.user_id) ?? new Map<string, number>();
    m.set(r.artist, (m.get(r.artist) ?? 0) + r.n);
    out.set(r.user_id, m);
  }
  return out;
}

// ---------------------------------------------------------------- favoris

/** Ajoute ou retire un favori. Renvoie true si le morceau est désormais en favori. */
export function toggleFavorite(userId: string, track: SavedTrack): boolean {
  const key = trackKey(track);
  const d = open();
  const removed = Number(d.prepare('DELETE FROM favorites WHERE user_id = ? AND track_key = ?').run(userId, key).changes) > 0;
  if (removed) return false;
  d.prepare('INSERT INTO favorites (user_id, track_key, track, created_at) VALUES (?, ?, ?, ?)').run(userId, key, JSON.stringify(track), Date.now());
  return true;
}

export function favorites(userId: string): SavedTrack[] {
  const rows = open().prepare('SELECT track FROM favorites WHERE user_id = ? ORDER BY created_at DESC').all(userId) as Array<{ track: string }>;
  return rows.map((r) => JSON.parse(r.track) as SavedTrack);
}

/** Nombre de personnes (parmi userIds) qui ont ce morceau en favori. */
export function favoriteCount(track: SavedTrack, userIds: string[]): number {
  if (!userIds.length) return 0;
  const row = open()
    .prepare(`SELECT COUNT(*) AS n FROM favorites WHERE track_key = ? AND user_id IN (${userIds.map(() => '?').join(',')})`)
    .get(trackKey(track), ...userIds) as { n: number };
  return row.n;
}

/** Favoris de plusieurs personnes, avec qui les a aimés. */
export function favoritesOf(userIds: string[]): Array<{ userId: string; track: SavedTrack }> {
  if (!userIds.length) return [];
  const rows = open()
    .prepare(`SELECT user_id, track FROM favorites WHERE user_id IN (${userIds.map(() => '?').join(',')})`)
    .all(...userIds) as Array<{ user_id: string; track: string }>;
  return rows.map((r) => ({ userId: r.user_id, track: JSON.parse(r.track) as SavedTrack }));
}

// ---------------------------------------------------------------- sessions (reprise après redémarrage)

export type SessionTrack = SavedTrack & { requestedBy: string; requesterId?: string; startAtSec?: number };

export interface SavedSession {
  voiceChannelId: string;
  textChannelId: string;
  /** Morceau en cours (avec startAtSec) puis la file. */
  tracks: SessionTrack[];
  updatedAt: number;
}

export function saveSession(guildId: string, s: Omit<SavedSession, 'updatedAt'>): void {
  open().prepare('INSERT OR REPLACE INTO sessions (guild_id, data, updated_at) VALUES (?, ?, ?)').run(guildId, JSON.stringify(s), Date.now());
}

export function loadSession(guildId: string): SavedSession | undefined {
  const row = open().prepare('SELECT data, updated_at FROM sessions WHERE guild_id = ?').get(guildId) as
    | { data: string; updated_at: number }
    | undefined;
  return row && { ...(JSON.parse(row.data) as Omit<SavedSession, 'updatedAt'>), updatedAt: row.updated_at };
}

export function listSessions(): Array<{ guildId: string; session: SavedSession }> {
  const rows = open().prepare('SELECT guild_id, data, updated_at FROM sessions').all() as Array<{ guild_id: string; data: string; updated_at: number }>;
  return rows.map((r) => ({
    guildId: r.guild_id,
    session: { ...(JSON.parse(r.data) as Omit<SavedSession, 'updatedAt'>), updatedAt: r.updated_at },
  }));
}

export function deleteSession(guildId: string): void {
  open().prepare('DELETE FROM sessions WHERE guild_id = ?').run(guildId);
}

// ---------------------------------------------------------------- réglages du serveur

export type RadioMode = 'off' | 'similar' | 'room';

export interface GuildSettings {
  /** Salon où tout message est ajouté à la file. */
  requestChannelId?: string;
  /** Salon du bilan hebdomadaire. */
  recapChannelId?: string;
  lastRecapAt?: number;
  voteSkip: boolean;
  sponsorblock: boolean;
  fairQueue: boolean;
  karaoke: boolean;
  radio: RadioMode;
  /** Transitions de DJ calées sur les temps (si l'analyse audio est disponible). */
  transitions: boolean;
  /** Mode Edit : intros et outros trop longues raccourcies (morceaux analysés). */
  edit: boolean;
  /** Karaoké sans la voix (séparation demucs). */
  karaokeNoVocals: boolean;
}

export const DEFAULT_GUILD_SETTINGS: GuildSettings = { voteSkip: true, sponsorblock: true, fairQueue: false, karaoke: false, radio: 'off', transitions: true, edit: false, karaokeNoVocals: false };

export function guildSettings(guildId: string): GuildSettings {
  const row = open().prepare('SELECT data FROM guild_settings WHERE guild_id = ?').get(guildId) as { data: string } | undefined;
  return { ...DEFAULT_GUILD_SETTINGS, ...(row ? (JSON.parse(row.data) as Partial<GuildSettings>) : {}) };
}

export function updateGuildSettings(guildId: string, patch: Partial<GuildSettings>): GuildSettings {
  const next = { ...guildSettings(guildId), ...patch };
  open().prepare('INSERT OR REPLACE INTO guild_settings (guild_id, data) VALUES (?, ?)').run(guildId, JSON.stringify(next));
  return next;
}

export function allGuildSettings(): Array<{ guildId: string; settings: GuildSettings }> {
  const rows = open().prepare('SELECT guild_id, data FROM guild_settings').all() as Array<{ guild_id: string; data: string }>;
  return rows.map((r) => ({ guildId: r.guild_id, settings: { ...DEFAULT_GUILD_SETTINGS, ...(JSON.parse(r.data) as Partial<GuildSettings>) } }));
}

// ---------------------------------------------------------------- blind test

export interface ScoreRow {
  userId: string;
  userName: string;
  points: number;
  found: number;
  games: number;
  wins: number;
}

export function addBlindtestResult(guildId: string, r: { userId: string; userName: string; points: number; found: number; won: boolean }): void {
  open()
    .prepare(
      `INSERT INTO blindtest_scores (guild_id, user_id, user_name, points, found, games, wins) VALUES (?, ?, ?, ?, ?, 1, ?)
       ON CONFLICT (guild_id, user_id) DO UPDATE SET user_name = excluded.user_name, points = points + excluded.points,
       found = found + excluded.found, games = games + 1, wins = wins + excluded.wins`,
    )
    .run(guildId, r.userId, r.userName, r.points, r.found, r.won ? 1 : 0);
}

export function blindtestLeaderboard(guildId: string, limit = 10): ScoreRow[] {
  const rows = open()
    .prepare('SELECT user_id, user_name, points, found, games, wins FROM blindtest_scores WHERE guild_id = ? ORDER BY points DESC LIMIT ?')
    .all(guildId, limit) as Array<{ user_id: string; user_name: string; points: number; found: number; games: number; wins: number }>;
  return rows.map((r) => ({ userId: r.user_id, userName: r.user_name, points: r.points, found: r.found, games: r.games, wins: r.wins }));
}

// ---------------------------------------------------------------- SponsorBlock

export type Segment = [start: number, end: number];

export function getSegments(videoId: string, maxAgeMs: number): Segment[] | undefined {
  const row = open().prepare('SELECT data, created_at FROM sponsor_segments WHERE video_id = ?').get(videoId) as
    | { data: string; created_at: number }
    | undefined;
  if (!row || Date.now() - row.created_at > maxAgeMs) return undefined;
  return JSON.parse(row.data) as Segment[];
}

export function putSegments(videoId: string, segments: Segment[]): void {
  open().prepare('INSERT OR REPLACE INTO sponsor_segments (video_id, data, created_at) VALUES (?, ?, ?)').run(videoId, JSON.stringify(segments), Date.now());
}

// ---------------------------------------------------------------- réactions horodatées (écran)

export interface Reaction {
  userId: string;
  userName: string;
  emoji: string;
  atSec: number;
  createdAt: number;
}

export function addReaction(guildId: string, key: string, r: Omit<Reaction, 'createdAt'>): Reaction {
  const createdAt = Date.now();
  open()
    .prepare('INSERT INTO reactions (guild_id, track_key, user_id, user_name, emoji, at_sec, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(guildId, key, r.userId, r.userName, r.emoji, r.atSec, createdAt);
  return { ...r, createdAt };
}

/** Réactions déjà laissées sur un morceau dans ce serveur (les plus récentes, dans l'ordre du morceau). */
export function reactionsFor(guildId: string, key: string, limit = 300): Reaction[] {
  const rows = open()
    .prepare('SELECT user_id, user_name, emoji, at_sec, created_at FROM reactions WHERE guild_id = ? AND track_key = ? ORDER BY created_at DESC LIMIT ?')
    .all(guildId, key, limit) as Array<{ user_id: string; user_name: string; emoji: string; at_sec: number; created_at: number }>;
  return rows
    .map((r) => ({ userId: r.user_id, userName: r.user_name, emoji: r.emoji, atSec: r.at_sec, createdAt: r.created_at }))
    .sort((a, b) => a.atSec - b.atSec);
}

// ---------------------------------------------------------------- forme d'onde (visualiseur de l'écran)

export function getWaveform(pageUrl: string): { rate: number; data: Uint8Array } | undefined {
  const row = open().prepare('SELECT rate, data FROM waveforms WHERE page_url = ?').get(pageUrl) as { rate: number; data: Uint8Array } | undefined;
  return row ? { rate: row.rate, data: new Uint8Array(row.data) } : undefined;
}

export function putWaveform(pageUrl: string, rate: number, data: Uint8Array): void {
  open().prepare('INSERT OR REPLACE INTO waveforms (page_url, rate, data, created_at) VALUES (?, ?, ?, ?)').run(pageUrl, rate, data, Date.now());
}
