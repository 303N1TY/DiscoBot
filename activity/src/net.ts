/** Authentification Discord (Embedded App SDK) puis WebSocket vers le serveur du bot. */
import { DiscordSDK } from '@discord/embedded-app-sdk';
import { getState, liveReaction, setBackend, setScope, setState } from './store';
import type { Ack, AlbumPage, ArtistHit, ArtistPage, Backend, BlindtestMove, GameView, LyricsView, PlayerAction, PlayerView, ReactionView, ResumeView, RoomProfile, SearchItem } from './types';

/** Codes de fermeture définitifs (authentification refusée) : pas de reconnexion. */
const FATAL: Record<number, string> = {
  4002: 'Requête refusée par le serveur.',
  4003: 'Discord n’a pas validé ton identité.',
  4004: 'Cette Activity n’est pas reconnue par le bot.',
  4005: 'Le bot n’est pas sur ce serveur.',
};

export function insideDiscord(): boolean {
  return new URLSearchParams(location.search).has('frame_id');
}

async function authenticate(): Promise<{ accessToken: string; instanceId: string }> {
  const cfg = (await (await fetch('/.proxy/api/config')).json()) as { clientId?: string };
  if (!cfg.clientId) throw new Error('Serveur mal configuré (DISCORD_APP_ID).');
  const sdk = new DiscordSDK(cfg.clientId);
  await sdk.ready();
  const { code } = await sdk.commands.authorize({
    client_id: cfg.clientId,
    response_type: 'code',
    state: '',
    prompt: 'none',
    scope: ['identify'],
  });
  const r = await fetch('/.proxy/api/token', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code }),
  });
  const body = (await r.json().catch(() => ({}))) as { access_token?: string; error?: string };
  if (!r.ok || !body.access_token) throw new Error(body.error ?? 'Échange du code refusé.');
  await sdk.commands.authenticate({ access_token: body.access_token });
  return { accessToken: body.access_token, instanceId: sdk.instanceId };
}

type ServerMsg =
  | { t: 'welcome'; user: { id: string; name: string }; guild: { id: string; name: string }; build?: string }
  | { t: 'state'; state: PlayerView | null; s: number; resume?: ResumeView | null }
  | { t: 'lyrics'; lyrics: LyricsView | null }
  | { t: 'game'; game: GameView | null }
  | { t: 'reactions'; itemId: string | null; list: ReactionView[] }
  | { t: 'reaction'; r: ReactionView & { itemId: string } }
  | { t: 'wave'; itemId: string; rate: number; data: string }
  | { t: 'scope'; itemId: string; none?: boolean; rate?: number; from?: number; data?: string }
  | { t: 'pong'; c: number; s: number }
  | ({ t: 'ack'; rid: number } & Ack)
  | { t: 'results'; rid: number; items: SearchItem[] }
  | { t: 'page'; rid: number; page: unknown }
  | { t: 'profile'; rid: number; profile: RoomProfile };

class Socket implements Backend {
  private ws?: WebSocket;
  private rid = 0;
  private readonly waiting = new Map<number, (m: ServerMsg) => void>();
  private samples: { rtt: number; offset: number }[] = [];
  private pingTimer?: number;
  private retry = 0;

  constructor(private readonly creds: { accessToken: string; instanceId: string }) {}

  connect(): void {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/.proxy/ws`);
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      ws.send(JSON.stringify({ t: 'hello', ...this.creds }));
      // Rafale de pings pour estimer vite le décalage d'horloge, puis un toutes les 15 s.
      for (let k = 0; k < 5; k++) setTimeout(() => this.ping(), k * 250);
      this.pingTimer = window.setInterval(() => this.ping(), 15_000);
    };
    ws.onmessage = (e) => this.onMessage(JSON.parse(String(e.data)) as ServerMsg);
    ws.onclose = (e) => {
      clearInterval(this.pingTimer);
      for (const [, f] of this.waiting) f({ t: 'ack', rid: -1, error: 'Connexion perdue.' });
      this.waiting.clear();
      if (FATAL[e.code]) return setState({ status: 'error', error: FATAL[e.code] });
      setState({ status: 'reconnecting' });
      const delay = Math.min(10_000, 500 * 2 ** this.retry++);
      setTimeout(() => this.connect(), delay);
    };
  }

  private ping(): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ t: 'ping', c: Date.now() }));
  }

  private onMessage(m: ServerMsg): void {
    switch (m.t) {
      case 'welcome':
        // Le bot a été mis à jour pendant que l'écran était ouvert : on recharge pour avoir le nouveau front.
        if (m.build && import.meta.url.includes('/assets/') && !import.meta.url.endsWith(`/${m.build}`) && sessionStorage.getItem('reloadedFor') !== m.build) {
          // Une seule fois par version : jamais de boucle si un cache sert encore l'ancienne page.
          sessionStorage.setItem('reloadedFor', m.build);
          return location.reload();
        }
        return setState({ status: 'open', user: m.user, guild: m.guild });
      case 'state':
        return setState({ player: m.state, resume: m.resume ?? null, receivedAt: Date.now() });
      case 'lyrics':
        return setState({ lyrics: m.lyrics });
      case 'game':
        return setState({ game: m.game });
      case 'reactions':
        return setState({ reactions: { itemId: m.itemId, list: m.list } });
      case 'reaction':
        return liveReaction(m.r);
      case 'wave':
        return setState({ wave: { itemId: m.itemId, rate: m.rate, data: Uint8Array.from(atob(m.data), (ch) => ch.charCodeAt(0)) } });
      case 'scope': {
        const bytes = Uint8Array.from(atob(m.data ?? ''), (ch) => ch.charCodeAt(0));
        return setScope({ itemId: m.itemId, rate: m.rate ?? 1, from: m.from ?? 0, data: new Int8Array(bytes.buffer), none: m.none });
      }
      case 'pong': {
        const now = Date.now();
        const rtt = now - m.c;
        this.samples.push({ rtt, offset: m.s - (m.c + rtt / 2) });
        if (this.samples.length > 10) this.samples.shift();
        // L'échantillon au plus petit aller-retour est le plus fiable.
        const best = this.samples.reduce((a, b) => (b.rtt < a.rtt ? b : a));
        if (Math.abs(best.offset - getState().offset) > 5) setState({ offset: best.offset });
        return;
      }
      case 'ack':
      case 'results':
      case 'page':
      case 'profile':
        this.waiting.get(m.rid)?.(m);
        this.waiting.delete(m.rid);
        return;
    }
  }

  private request(msg: Record<string, unknown>): Promise<ServerMsg> {
    const rid = ++this.rid;
    return new Promise((resolve) => {
      if (this.ws?.readyState !== WebSocket.OPEN) return resolve({ t: 'ack', rid, error: 'Pas connecté.' });
      this.waiting.set(rid, resolve);
      this.ws.send(JSON.stringify({ ...msg, rid }));
      setTimeout(() => {
        if (this.waiting.delete(rid)) resolve({ t: 'ack', rid, error: 'Pas de réponse du bot.' });
      }, 30_000);
    });
  }

  async act(action: PlayerAction): Promise<Ack> {
    const m = await this.request({ t: 'act', action });
    return m.t === 'ack' ? m : {};
  }

  async profile(): Promise<RoomProfile | undefined> {
    const m = await this.request({ t: 'profile' });
    return m.t === 'profile' ? m.profile : undefined;
  }

  react(emoji: string, atSec: number): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ t: 'react', emoji, atSec }));
  }

  async bt(move: BlindtestMove): Promise<Ack> {
    const m = await this.request({ t: 'bt', ...move });
    return m.t === 'ack' ? m : {};
  }

  async resume(): Promise<Ack> {
    const m = await this.request({ t: 'resume' });
    return m.t === 'ack' ? m : {};
  }

  async add(query: string, next = false): Promise<Ack> {
    const m = await this.request({ t: 'add', query, next });
    return m.t === 'ack' ? m : {};
  }

  async search(q: string): Promise<SearchItem[]> {
    const m = await this.request({ t: 'search', q });
    return m.t === 'results' ? m.items : [];
  }

  async artists(q: string): Promise<ArtistHit[]> {
    const m = await this.request({ t: 'artists', q });
    return m.t === 'page' && Array.isArray(m.page) ? (m.page as ArtistHit[]) : [];
  }

  async artist(id: string): Promise<ArtistPage | undefined> {
    const m = await this.request({ t: 'artist', id });
    return m.t === 'page' ? (m.page as ArtistPage) : undefined;
  }

  async album(id: string): Promise<AlbumPage | undefined> {
    const m = await this.request({ t: 'album', id });
    return m.t === 'page' ? (m.page as AlbumPage) : undefined;
  }

  scope(itemId: string, from: number, len: number): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ t: 'scope', itemId, from, len }));
  }

  async fav(): Promise<Ack> {
    const m = await this.request({ t: 'fav' });
    return m.t === 'ack' ? m : {};
  }

  async favorites(): Promise<SearchItem[]> {
    const m = await this.request({ t: 'favs' });
    return m.t === 'results' ? m.items : [];
  }
}

export async function start(): Promise<void> {
  if (!insideDiscord()) return setState({ status: 'outside' });
  try {
    setState({ status: 'auth' });
    const creds = await authenticate();
    setState({ status: 'connecting' });
    const s = new Socket(creds);
    setBackend(s);
    s.connect();
  } catch (e) {
    setState({ status: 'error', error: (e as Error).message || 'Authentification impossible.' });
  }
}
