/** Instantané du lecteur envoyé à l'écran de l'Activity (JSON, sans objet Discord). */
import { guildSettings } from '../cache/store.js';
import { djLine } from '../player/panel.js';
import { coverUrl, type GuildPlayer, type LoopMode, type RadioMode } from '../player/GuildPlayer.js';
import type { QueueItem } from '../types.js';

export interface TrackView {
  id: string;
  title: string;
  artist?: string;
  durationSec?: number;
  cover?: string;
  requestedBy: string;
  requesterId?: string;
  url?: string;
}

export interface PlayerView {
  /** Heure serveur (ms) à laquelle `positionSec` était juste. */
  ts: number;
  channelId?: string;
  game: boolean;
  current?: TrackView & {
    positionSec: number;
    paused: boolean;
    bitPerfect: boolean;
    badge: string;
    accent?: number;
    skipVotes: number;
    skipNeeded: number;
  };
  queue: TrackView[];
  /** Les derniers morceaux joués, le plus récent en premier. */
  history: TrackView[];
  settings: { loop: LoopMode; radio: RadioMode; karaoke: boolean; fair: boolean };
  activity?: string;
  lyricsKey?: string;
  listeners: { id: string; name: string; avatar: string }[];
  /** Mode DJ : absent si l'analyse audio n'est pas installée. */
  dj?: DjView;
}

export interface DjView {
  /** Ce que fait le DJ (tempo, tonalité, transition prévue). */
  line: string;
  /** Transition en cours de lecture. */
  mixing: boolean;
  /** Un drop plus loin dans le morceau / un drop déjà passé. */
  dropAhead: boolean;
  dropBehind: boolean;
  rewindVotes: number;
  settings: { transitions: boolean; edit: boolean; karaokeNoVocals: boolean };
}

/** Session coupée par un redémarrage, que l'écran peut proposer de reprendre. */
export interface ResumeView {
  count: number;
  first: string;
}

export interface LyricsView {
  itemId: string;
  state: 'loading' | 'none' | 'ok';
  lines?: { t: number; text: string }[];
}

/** Les pochettes passent par notre serveur : le proxy Discord bloque les domaines non déclarés. */
export function proxied(url: string | undefined): string | undefined {
  return url ? `/.proxy/img?u=${encodeURIComponent(url)}` : undefined;
}

function track(it: QueueItem): TrackView {
  return {
    id: it.id,
    title: it.meta.title,
    artist: it.meta.artist,
    durationSec: it.meta.durationSec,
    cover: proxied(coverUrl(it)),
    requestedBy: it.requestedBy,
    requesterId: it.requesterId,
    url: it.pageUrl,
  };
}

const QUEUE_MAX = 200;

export function snapshot(p: GuildPlayer): PlayerView {
  const s = p.current;
  const listeners = p.listeners();
  const voting = listeners.length >= 3;
  let current: PlayerView['current'];
  if (s && !s.clip) {
    const copy = s.decision.mode === 'copy';
    const abr = s.item.stream?.abrKbps;
    current = {
      ...track(s.item),
      positionSec: p.elapsedSec(),
      paused: p.paused,
      bitPerfect: copy,
      badge: s.transitionUntil && p.elapsedSec() < s.transitionUntil
        ? 'Transition DJ · raccord calé sur les temps'
        : s.instrumental
          ? `Karaoké sans la voix · Opus ${s.bitrateKbps} kbps`
          : copy
            ? `Bit-perfect · Opus${abr ? ` ${abr} kbps` : ''}`
            : `Encodé une fois · Opus ${s.bitrateKbps} kbps`,
      accent: s.accent,
      skipVotes: p.skipVotes.size,
      skipNeeded: voting ? Math.ceil(listeners.length / 2) : 0,
    };
  }
  const recent = p.activity && Date.now() - p.activity.at < 10 * 60_000 ? p.activity.text : undefined;
  return {
    ts: Date.now(),
    channelId: p.channelId,
    game: Boolean(p.game),
    current,
    queue: p.queue.slice(0, QUEUE_MAX).map(track),
    history: p.history.slice(-10).reverse().map(track),
    settings: { loop: p.settings.loop, radio: p.settings.radio, karaoke: p.settings.karaoke, fair: p.settings.fair },
    activity: recent,
    lyricsKey: p.lyrics ? `${p.lyrics.itemId}:${p.lyrics.loading ? 'l' : p.lyrics.lines ? 'ok' : 'none'}` : undefined,
    dj: djView(p),
    listeners: listeners.map((m) => ({ id: m.id, name: m.displayName, avatar: proxied(m.displayAvatarURL({ size: 64, extension: 'webp' }))! })),
  };
}

function djView(p: GuildPlayer): DjView | undefined {
  const info = p.djInfo();
  if (!info.enabled) return undefined;
  const s = p.current;
  const t = p.elapsedSec();
  const drops = s && !s.clip ? p.drops() : [];
  const g = guildSettings(p.guildId);
  return {
    line: djLine(info).replace(/^🎧 DJ · /, ''),
    mixing: Boolean(s?.transitionUntil && t < s.transitionUntil),
    dropAhead: drops.some((d) => d > t + 1),
    dropBehind: drops.some((d) => d <= t - 2),
    rewindVotes: s?.rewindVotes?.size ?? 0,
    settings: { transitions: g.transitions, edit: g.edit, karaokeNoVocals: g.karaokeNoVocals },
  };
}

export function lyricsView(p: GuildPlayer): LyricsView | undefined {
  const l = p.lyrics;
  if (!l) return undefined;
  if (l.loading) return { itemId: l.itemId, state: 'loading' };
  return l.lines ? { itemId: l.itemId, state: 'ok', lines: l.lines } : { itemId: l.itemId, state: 'none' };
}
