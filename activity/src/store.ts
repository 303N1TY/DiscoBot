/** État global de l'écran : connexion, état du lecteur, horloge. Abonnement façon « store ». */
import { useEffect, useState } from 'preact/hooks';
import type { Backend, GameView, LyricsView, PlayerView, ReactionView, ResumeView } from './types';

export type Status = 'auth' | 'connecting' | 'open' | 'reconnecting' | 'error' | 'outside';

export interface AppState {
  status: Status;
  error?: string;
  user?: { id: string; name: string };
  guild?: { id: string; name: string };
  /** undefined : pas encore reçu ; null : aucun lecteur sur ce serveur. */
  player?: PlayerView | null;
  /** Session coupée par un redémarrage, à reprendre (seulement quand rien ne joue). */
  resume?: ResumeView | null;
  lyrics: LyricsView | null;
  /** Blind test en cours (ou podium de la partie qui vient de finir). */
  game: GameView | null;
  /** Réactions du morceau en cours (écoutes passées + direct). */
  reactions: { itemId: string | null; list: ReactionView[] };
  /** Forme d'onde du morceau en cours (0-255 par 1/rate s). */
  wave?: { itemId: string; rate: number; data: Uint8Array };
  /** heure serveur - heure locale (ms), estimée par ping. */
  offset: number;
  /** Date.now() locale à la réception du dernier état. */
  receivedAt: number;
}

let state: AppState = { status: 'auth', lyrics: null, game: null, reactions: { itemId: null, list: [] }, offset: 0, receivedAt: 0 };
const subs = new Set<() => void>();

export function getState(): AppState {
  return state;
}

export function setState(patch: Partial<AppState>): void {
  state = { ...state, ...patch };
  for (const f of subs) f();
}

export function useApp(): AppState {
  const [, force] = useState(0);
  useEffect(() => {
    const f = () => force((n) => n + 1);
    subs.add(f);
    return () => void subs.delete(f);
  }, []);
  return state;
}

let backend: Backend | undefined;
export function setBackend(b: Backend): void {
  backend = b;
}
export function api(): Backend {
  if (!backend) throw new Error('pas connecté');
  return backend;
}

// ------------------------------------------------------------------ latence audio

const LATENCY_KEY = 'discobot.latencyMs';
/** Le son de Discord arrive après l'état : on retarde l'affichage d'autant (réglable). */
export const DEFAULT_LATENCY_MS = 200;

function readLatency(): number {
  try {
    const v = Number(localStorage.getItem(LATENCY_KEY));
    return Number.isFinite(v) && localStorage.getItem(LATENCY_KEY) !== null ? v : DEFAULT_LATENCY_MS;
  } catch {
    return DEFAULT_LATENCY_MS;
  }
}

let latencyMs = readLatency();
export function getLatency(): number {
  return latencyMs;
}
export function setLatency(ms: number): void {
  latencyMs = ms;
  try {
    localStorage.setItem(LATENCY_KEY, String(ms));
  } catch {
    /* stockage indisponible dans l'iframe : réglage pour la session seulement */
  }
  setState({});
}

/** Position entendue maintenant (s), interpolée depuis le dernier état. */
export function positionNow(s: AppState = state): number {
  const c = s.player?.current;
  if (!c || !s.player) return 0;
  if (c.paused) return c.positionSec;
  const serverNow = Date.now() + s.offset;
  const pos = c.positionSec + (serverNow - s.player.ts) / 1000 - latencyMs / 1000;
  const max = c.durationSec ?? Infinity;
  return Math.max(0, Math.min(max, pos));
}

/** Re-rendu à chaque image (barre de progression, paroles). */
export function useFrame(active = true): number {
  const [t, setT] = useState(0);
  useEffect(() => {
    if (!active) return;
    let id = 0;
    const loop = () => {
      setT(performance.now());
      id = requestAnimationFrame(loop);
    };
    id = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(id);
  }, [active]);
  return t;
}

/** Heure serveur estimée maintenant (ms). */
export function serverNow(): number {
  return Date.now() + state.offset;
}

// ------------------------------------------------------------------ réactions flottantes

export interface Float {
  id: number;
  emoji: string;
  label?: string;
  ghost?: boolean;
}
let floatId = 0;
const floatSubs = new Set<(f: Float) => void>();
export function onFloat(f: (x: Float) => void): () => void {
  floatSubs.add(f);
  return () => void floatSubs.delete(f);
}
export function spawnFloat(emoji: string, label?: string, ghost = false): void {
  const f = { id: ++floatId, emoji, label, ghost };
  for (const s of floatSubs) s(f);
}

/** Une réaction arrive en direct (de soi ou d'une autre personne du salon). */
export function liveReaction(r: ReactionView & { itemId: string }): void {
  const cur = state.reactions;
  if (cur.itemId === r.itemId) setState({ reactions: { itemId: cur.itemId, list: [...cur.list, { ...r, live: true }].sort((a, b) => a.atSec - b.atSec) } });
  spawnFloat(r.emoji, r.userName);
}

/** Fenêtre du signal stéréo du morceau (G, D entrelacés, 8 bits signés), hors état pour ne pas re-rendre. */
export interface ScopeWindow {
  itemId: string;
  rate: number;
  /** Position (s) du premier échantillon. */
  from: number;
  data: Int8Array;
  /** Le serveur n'a pas de signal pour ce morceau. */
  none?: boolean;
}
let scope: ScopeWindow | undefined;
export function getScope(): ScopeWindow | undefined {
  return scope;
}
export function setScope(s: ScopeWindow): void {
  scope = s;
}

/** Niveau (0-1) de la forme d'onde à une position, interpolé. */
export function levelAt(w: AppState['wave'], sec: number): number {
  if (!w?.data.length) return 0;
  const x = sec * w.rate;
  const i = Math.floor(x);
  if (i < 0 || i >= w.data.length) return 0;
  const a = w.data[i]!;
  const b = w.data[Math.min(w.data.length - 1, i + 1)]!;
  return (a + (b - a) * (x - i)) / 255;
}
