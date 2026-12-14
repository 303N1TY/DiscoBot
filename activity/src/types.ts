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
    liked?: boolean;
  };
  queue: TrackView[];
  history: TrackView[];
  settings: { loop: LoopMode; radio: RadioMode; karaoke: boolean; fair: boolean };
  activity?: string;
  lyricsKey?: string;
  listeners: { id: string; name: string; avatar: string }[];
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

export interface ArtistHit {
  id: string;
  name: string;
  thumb?: string;
  subtitle?: string;
}

export interface AlbumCard {
  id: string;
  title: string;
  subtitle?: string;
  year?: string;
  cover?: string;
}

export interface ArtistPage {
  id: string;
  name: string;
  description?: string;
  banner?: string;
  top: SearchItem[];
  albums: AlbumCard[];
  singles: AlbumCard[];
  similar: ArtistHit[];
}

export interface AlbumPage {
  id: string;
  title: string;
  artist?: string;
  subtitle?: string;
  info?: string;
  cover?: string;
  /** Playlist de l'album : l'ajouter met tout l'album en file. */
  url?: string;
  tracks: SearchItem[];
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
  /** Artistes dont le nom correspond à la saisie. */
  artists(q: string): Promise<ArtistHit[]>;
  /** Page d'un artiste (titres populaires, discographie) ; undefined si indisponible. */
  artist(id: string): Promise<ArtistPage | undefined>;
  album(id: string): Promise<AlbumPage | undefined>;
  /** ❤️ sur le morceau en cours. */
  fav(): Promise<Ack>;
  /** Mes favoris, prêts à être ajoutés. */
  favorites(): Promise<SearchItem[]>;
  /** Demande une fenêtre du signal stéréo (oscilloscope X-Y) ; la réponse arrive par setScope. */
  scope(itemId: string, from: number, len: number): void;
}
