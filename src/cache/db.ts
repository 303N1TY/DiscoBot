import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config } from '../config.js';
import type { TrackAnalysis } from '../audio/analysis.js';
import type { Loudness, QueueItem, StreamInfo } from '../types.js';

let db: DatabaseSync | undefined;

function open(): DatabaseSync {
  if (db) return db;
  mkdirSync(config.dataDir, { recursive: true });
  db = new DatabaseSync(join(config.dataDir, 'cache.db'));
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS matches (
      spotify_id TEXT PRIMARY KEY,
      page_url   TEXT NOT NULL,
      title      TEXT,
      score      REAL,
      info       TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS loudness (
      page_url   TEXT PRIMARY KEY,
      integrated REAL NOT NULL,
      true_peak  REAL NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS analysis (
      page_url   TEXT PRIMARY KEY,
      version    INTEGER NOT NULL,
      data       TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS streams (
      page_url   TEXT PRIMARY KEY,
      data       TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS playlists (
      guild_id   TEXT NOT NULL,
      name       TEXT NOT NULL,
      owner      TEXT NOT NULL,
      items      TEXT NOT NULL,
      count      INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (guild_id, name)
    );
    CREATE TABLE IF NOT EXISTS plays (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id     TEXT NOT NULL,
      user_id      TEXT,
      user_name    TEXT NOT NULL,
      track_key    TEXT NOT NULL,
      title        TEXT NOT NULL,
      artist       TEXT,
      track        TEXT NOT NULL,
      listened_sec REAL NOT NULL,
      skipped      INTEGER NOT NULL,
      played_at    INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS plays_guild_time ON plays (guild_id, played_at);
    CREATE INDEX IF NOT EXISTS plays_user_time ON plays (user_id, played_at);
    CREATE TABLE IF NOT EXISTS favorites (
      user_id    TEXT NOT NULL,
      track_key  TEXT NOT NULL,
      track      TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, track_key)
    );
    CREATE TABLE IF NOT EXISTS sessions (
      guild_id   TEXT PRIMARY KEY,
      data       TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS guild_settings (
      guild_id TEXT PRIMARY KEY,
      data     TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS blindtest_scores (
      guild_id  TEXT NOT NULL,
      user_id   TEXT NOT NULL,
      user_name TEXT NOT NULL,
      points    INTEGER NOT NULL,
      found     INTEGER NOT NULL,
      games     INTEGER NOT NULL,
      wins      INTEGER NOT NULL,
      PRIMARY KEY (guild_id, user_id)
    );
    CREATE TABLE IF NOT EXISTS reactions (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id   TEXT NOT NULL,
      track_key  TEXT NOT NULL,
      user_id    TEXT NOT NULL,
      user_name  TEXT NOT NULL,
      emoji      TEXT NOT NULL,
      at_sec     REAL NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS reactions_track ON reactions (guild_id, track_key);
    CREATE TABLE IF NOT EXISTS waveforms (
      page_url   TEXT PRIMARY KEY,
      rate       INTEGER NOT NULL,
      data       BLOB NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sponsor_segments (
      video_id   TEXT PRIMARY KEY,
      data       TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
  `);
  migrate(db);
  return db;
}

/** Colonnes ajoutées après coup (bases existantes). */
function migrate(d: DatabaseSync): void {
  const cols = new Set((d.prepare('PRAGMA table_info(plays)').all() as Array<{ name: string }>).map((c) => c.name));
  // Radio qui apprend : qui écoutait vraiment, d'où venait le morceau, ce qui le précédait.
  if (!cols.has('listeners')) d.exec('ALTER TABLE plays ADD COLUMN listeners TEXT');
  if (!cols.has('source')) d.exec('ALTER TABLE plays ADD COLUMN source TEXT');
  if (!cols.has('prev_key')) d.exec('ALTER TABLE plays ADD COLUMN prev_key TEXT');
  d.exec('CREATE INDEX IF NOT EXISTS plays_guild_prev ON plays (guild_id, prev_key)');
}

// ---------------------------------------------------------------- playlists

export interface SavedTrack {
  meta: QueueItem['meta'];
  pageUrl?: string;
  spotify?: QueueItem['spotify'];
}

export interface PlaylistSummary {
  name: string;
  owner: string;
  count: number;
  updatedAt: number;
}

export function savePlaylist(guildId: string, name: string, owner: string, tracks: SavedTrack[]): void {
  open()
    .prepare('INSERT OR REPLACE INTO playlists (guild_id, name, owner, items, count, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(guildId, name, owner, JSON.stringify(tracks), tracks.length, Date.now());
}

export function loadPlaylist(guildId: string, name: string): SavedTrack[] | undefined {
  const row = open().prepare('SELECT items FROM playlists WHERE guild_id = ? AND name = ?').get(guildId, name) as
    | { items: string }
    | undefined;
  return row && (JSON.parse(row.items) as SavedTrack[]);
}

export function listPlaylists(guildId: string): PlaylistSummary[] {
  const rows = open()
    .prepare('SELECT name, owner, count, updated_at FROM playlists WHERE guild_id = ? ORDER BY name')
    .all(guildId) as Array<{ name: string; owner: string; count: number; updated_at: number }>;
  return rows.map((r) => ({ name: r.name, owner: r.owner, count: r.count, updatedAt: r.updated_at }));
}

export function deletePlaylist(guildId: string, name: string): boolean {
  return Number(open().prepare('DELETE FROM playlists WHERE guild_id = ? AND name = ?').run(guildId, name).changes) > 0;
}

export interface CachedMatch {
  pageUrl: string;
  title: string | null;
  score: number | null;
  info: string | null;
}

export function getMatch(spotifyId: string): CachedMatch | undefined {
  const row = open()
    .prepare('SELECT page_url, title, score, info FROM matches WHERE spotify_id = ?')
    .get(spotifyId) as { page_url: string; title: string | null; score: number | null; info: string | null } | undefined;
  return row && { pageUrl: row.page_url, title: row.title, score: row.score, info: row.info };
}

export function putMatch(spotifyId: string, m: CachedMatch): void {
  open()
    .prepare('INSERT OR REPLACE INTO matches (spotify_id, page_url, title, score, info, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(spotifyId, m.pageUrl, m.title, m.score, m.info, Date.now());
}

export function deleteMatch(spotifyId: string): void {
  open().prepare('DELETE FROM matches WHERE spotify_id = ?').run(spotifyId);
}

export function getLoudness(pageUrl: string): Loudness | undefined {
  const row = open()
    .prepare('SELECT integrated, true_peak FROM loudness WHERE page_url = ?')
    .get(pageUrl) as { integrated: number; true_peak: number } | undefined;
  return row && { integrated: row.integrated, truePeak: row.true_peak };
}

export function putLoudness(pageUrl: string, l: Loudness): void {
  open()
    .prepare('INSERT OR REPLACE INTO loudness (page_url, integrated, true_peak, created_at) VALUES (?, ?, ?, ?)')
    .run(pageUrl, l.integrated, l.truePeak, Date.now());
}

/** Marge de sécurité : une URL qui expire dans moins de 10 min est considérée périmée. */
const STREAM_MARGIN_MS = 10 * 60 * 1000;

/** Analyse musicale en cache (la version est vérifiée par l'appelant). */
export function getAnalysis(pageUrl: string): TrackAnalysis | undefined {
  const r = open().prepare('SELECT version, data FROM analysis WHERE page_url = ?').get(pageUrl) as { version: number; data: string } | undefined;
  if (!r) return undefined;
  try {
    return { ...(JSON.parse(r.data) as TrackAnalysis), version: r.version };
  } catch {
    return undefined;
  }
}

export function putAnalysis(pageUrl: string, a: TrackAnalysis): void {
  open()
    .prepare('INSERT OR REPLACE INTO analysis (page_url, version, data, created_at) VALUES (?, ?, ?, ?)')
    .run(pageUrl, a.version, JSON.stringify(a), Date.now());
}

export function getStream(pageUrl: string): StreamInfo | undefined {
  const row = open()
    .prepare('SELECT data, expires_at FROM streams WHERE page_url = ?')
    .get(pageUrl) as { data: string; expires_at: number } | undefined;
  if (!row || row.expires_at - STREAM_MARGIN_MS < Date.now()) return undefined;
  const s = JSON.parse(row.data) as Partial<StreamInfo>;
  // Ancien format ou JSON d'extraction supprimé : à ré-extraire.
  if (!s.infoPath || !existsSync(s.infoPath)) return undefined;
  return s as StreamInfo;
}

export function putStream(pageUrl: string, s: StreamInfo): void {
  open()
    .prepare('INSERT OR REPLACE INTO streams (page_url, data, expires_at) VALUES (?, ?, ?)')
    .run(pageUrl, JSON.stringify(s), s.expiresAt);
}

export function deleteStream(pageUrl: string): void {
  open().prepare('DELETE FROM streams WHERE page_url = ?').run(pageUrl);
}

/** Accès à la base pour les autres modules de stockage (store.ts). */
export const database = open;
