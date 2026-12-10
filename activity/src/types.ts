// Miroir des types envoyés par le serveur (src/activity/state.ts).

export type LoopMode = 'off' | 'track' | 'queue';
export type RadioMode = 'off' | 'similar' | 'room';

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
  history: TrackView[];
  settings: { loop: LoopMode; radio: RadioMode; karaoke: boolean; fair: boolean };
  activity?: string;
  lyricsKey?: string;
  listeners: { id: string; name: string; avatar: string }[];
  dj?: DjView;
}

export type DjSetting = 'transitions' | 'edit' | 'karaokeNoVocals';

export interface DjView {
  line: string;
  mixing: boolean;
  dropAhead: boolean;
  dropBehind: boolean;
  rewindVotes: number;
  settings: Record<DjSetting, boolean>;
}

export interface ResumeView {
  count: number;
  first: string;
}

export interface LyricsView {
  itemId: string;
  state: 'loading' | 'none' | 'ok';
  lines?: { t: number; text: string }[];
}

export interface SearchItem {
  url: string;
  title: string;
  artist: string;
  durationSec?: number;
  album?: string;
  cover?: string;
}

export type PlayerAction =
  | { type: 'toggle' }
  | { type: 'skip' }
  | { type: 'prev' }
  | { type: 'stop' }
  | { type: 'shuffle' }
  | { type: 'loop' }
  | { type: 'radio'; mode?: RadioMode }
  | { type: 'karaoke' }
  | { type: 'fair' }
  | { type: 'drop' }
  | { type: 'rewind' }
  | { type: 'dj'; setting: DjSetting }
  | { type: 'seek'; sec: number }
  | { type: 'move'; id: string; to: number }
  | { type: 'remove'; id: string }
  | { type: 'playNow'; id: string };

export interface Ack {
  reply?: string;
  error?: string;
}

export type GamePhase = 'intro' | 'loading' | 'playing' | 'reveal' | 'end';

export interface GameView {
  id: string;
  hostId: string;
  round: number;
  total: number;
  clipSec: number;
  phase: GamePhase;
  endsAt?: number;
  choices?: { title: string; artist?: string }[];
  answers: number;
  me: { choice?: number; typed?: string; peeked: boolean; answered: boolean; result?: { correct: boolean; points: number } };
  reveal?: {
    correct: number;
    title: string;
    artist?: string;
    cover?: string;
    results: { name: string; points: number; after: number; typed: boolean; first: boolean }[];
    wrong: number;
  };
  board: { id: string; name: string; points: number; found: number }[];
  stopped: boolean;
}

export type BlindtestMove = { kind: 'choice'; choice: number } | { kind: 'guess'; text: string } | { kind: 'peek' } | { kind: 'stop' };

export const REACTIONS = ['🔥', '😍', '😂', '🤯', '💃', '👏'] as const;

export interface ReactionView {
  emoji: string;
  atSec: number;
  userName: string;
  createdAt: number;
  /** Arrivée en direct pendant cette écoute (pas à rejouer). */
  live?: boolean;
}

export interface RoomProfile {
  tonight: {
    since: number;
    tracks: number;
    minutes: number;
    skipped: number;
    requesters: { name: string; n: number }[];
    timeline: { title: string; artist?: string; by: string; at: number; skipped: boolean }[];
  };
  people: { id: string; name: string; avatar: string; topArtists: string[]; plays: number }[];
  pairs: { a: string; b: string; score: number; shared: string[] }[];
  cohesion?: number;
}

export interface Backend {
  profile(): Promise<RoomProfile | undefined>;
  act(a: PlayerAction): Promise<Ack>;
  react(emoji: string, atSec: number): void;
  bt(m: BlindtestMove): Promise<Ack>;
  add(query: string, next?: boolean): Promise<Ack>;
  resume(): Promise<Ack>;
  search(q: string): Promise<SearchItem[]>;
}
