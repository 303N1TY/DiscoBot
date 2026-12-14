/**
 * Serveur de l'Activity Discord (« l'écran du salon ») : page web + WebSocket dans le même
 * process que le bot, pour lire l'état du lecteur en mémoire sans IPC.
 *
 * Discord sert l'Activity depuis <app_id>.discordsays.com et relaie tout vers ce serveur
 * (URL Mapping « / » -> l'URL Tailscale Funnel). Le préfixe /.proxy est accepté et retiré.
 *
 * Sécurité : le jeton OAuth2 de la personne est vérifié auprès de Discord (/users/@me),
 * l'instance d'Activity aussi (avec le jeton du bot), et chaque action revérifie que la
 * personne est dans le salon vocal du bot.
 */
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { extname, join } from 'node:path';
import { Readable } from 'node:stream';
import type { Client, Guild, GuildMember } from 'discord.js';
import { WebSocketServer, type WebSocket } from 'ws';
import { computeScope, scopeSlice } from '../audio/scope.js';
import { computeWaveform } from '../audio/waveform.js';
import { addReaction, favorites, isFavorite, reactionsFor, toSaved, trackKey } from '../cache/store.js';
import { loadSession } from '../cache/store.js';
import { isPrivileged, playQuery, resumeSession, sendable } from '../commands/shared.js';
import { activityEnabled, config } from '../config.js';
import { getScreenGame } from '../game/blindtest.js';
import { runAction, type PlayerAction } from '../player/actions.js';
import { coverUrl, getPlayer, type GuildPlayer } from '../player/GuildPlayer.js';
import { ALBUM_ID, ARTIST_ID, type ArtistTrack, albumPage, artistPage, searchArtists } from '../sources/artist.js';
import { musicUrl, searchSongs } from '../sources/ytmusic.js';
import { roomProfile } from '../stats/room.js';
import { allowedImage, frontBuild, staticPath, stripProxy } from './http.js';
import { favoriteToggleText } from '../commands/social.js';
import { favoriteView, lyricsView, proxied, snapshot } from './state.js';

const API = 'https://discord.com/api/v10';
/** Diffusion périodique de l'état : recale la position même sans changement. */
const STATE_EVERY_MS = 5000;
/** Actions autorisées par personne sur une fenêtre glissante. */
const RATE_MAX = 12;
const RATE_WINDOW_MS = 5000;
/** Réactions horodatées proposées sur l'écran. */
export const REACTIONS = ['🔥', '😍', '😂', '🤯', '💃', '👏'];
/** Une réaction par personne au plus toutes les… */
const REACT_EVERY_MS = 700;

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.json': 'application/json',
  '.ico': 'image/x-icon',
};

// ------------------------------------------------------------------ HTTP

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage, max = 4096): Promise<string> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > max) throw new Error('corps trop gros');
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** Échange le code OAuth2 de l'Activity contre un jeton d'accès (le secret reste côté serveur). */
async function exchangeCode(req: IncomingMessage, res: ServerResponse): Promise<void> {
  let code: unknown;
  try {
    code = (JSON.parse(await readBody(req)) as { code?: unknown }).code;
  } catch {
    return json(res, 400, { error: 'requête invalide' });
  }
  if (typeof code !== 'string' || !code || code.length > 200) return json(res, 400, { error: 'code manquant' });
  const r = await fetch(`${API}/oauth2/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: config.discordAppId!,
      client_secret: config.activity.clientSecret!,
      grant_type: 'authorization_code',
      code,
    }),
  });
  const data = (await r.json().catch(() => ({}))) as { access_token?: string; error?: string };
  if (!r.ok || !data.access_token) return json(res, 401, { error: data.error ?? `Discord a refusé le code (${r.status})` });
  json(res, 200, { access_token: data.access_token });
}

/** Relais d'images : le proxy de Discord bloque les domaines non déclarés dans les URL Mappings. */
async function relayImage(u: URL, res: ServerResponse): Promise<void> {
  const target = allowedImage(u.searchParams.get('u'));
  if (!target) return json(res, 403, { error: 'image refusée' });
  // Pas de redirection suivie : elle pourrait mener hors des domaines autorisés.
  const r = await fetch(target, { redirect: 'error', signal: AbortSignal.timeout(8000) }).catch(() => undefined);
  const type = r?.headers.get('content-type') ?? '';
  if (!r?.ok || !r.body || !type.startsWith('image/')) return json(res, 502, { error: 'image indisponible' });
  res.writeHead(200, { 'content-type': type, 'cache-control': 'public, max-age=86400' });
  Readable.fromWeb(r.body as import('node:stream/web').ReadableStream).pipe(res);
}

/** Version du front servi : un écran resté ouvert pendant une mise à jour se recharge en la voyant changer. */
function currentBuild(): string | undefined {
  try {
    return frontBuild(readFileSync(join(config.activity.staticDir, 'index.html'), 'utf8'));
  } catch {
    return undefined;
  }
}

function serveStatic(u: URL, res: ServerResponse): void {
  const root = config.activity.staticDir;
  let path = staticPath(root, u.pathname);
  if (!path) return json(res, 403, { error: 'interdit' });
  let isAsset = true;
  if (!existsSync(path) || statSync(path).isDirectory()) {
    path = join(root, 'index.html');
    isAsset = false;
  }
  if (!existsSync(path)) {
    res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Front de l’Activity non compilé : lance « npm run activity:build ».');
    return;
  }
  const hashed = isAsset && /[-.][A-Za-z0-9_]{8,}\.(js|css)$/.test(path);
  res.writeHead(200, {
    'content-type': MIME[extname(path)] ?? 'application/octet-stream',
    'cache-control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  createReadStream(path).pipe(res);
}

async function onRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const u = stripProxy(req.url ?? '/');
  try {
    if (u.pathname === '/api/token' && req.method === 'POST') return await exchangeCode(req, res);
    if (u.pathname === '/img' && req.method === 'GET') return await relayImage(u, res);
    if (u.pathname === '/healthz') return json(res, 200, { ok: true });
    if (u.pathname === '/api/config') return json(res, 200, { clientId: config.discordAppId });
    if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(u, res);
    json(res, 405, { error: 'méthode refusée' });
  } catch (e) {
    console.warn(`[activity] ${req.method} ${u.pathname} : ${(e as Error).message}`);
    if (!res.headersSent) json(res, 500, { error: 'erreur serveur' });
    else res.destroy();
  }
}

// ------------------------------------------------------------------ WebSocket

interface Instance {
  location?: { guild_id?: string; channel_id?: string };
  users?: string[];
}

type ClientMsg =
  | { t: 'hello'; accessToken: string; instanceId: string }
  | { t: 'ping'; c: number }
  | { t: 'act'; rid: number; action: PlayerAction }
  | { t: 'resume'; rid: number }
  | { t: 'add'; rid: number; query: string; next?: boolean }
  | { t: 'search'; rid: number; q: string }
  | { t: 'artists'; rid: number; q: string }
  | { t: 'artist'; rid: number; id: string }
  | { t: 'album'; rid: number; id: string }
  | { t: 'react'; emoji: string; atSec?: number }
  | { t: 'scope'; itemId: string; from: number; len: number }
  | { t: 'profile'; rid: number }
  | { t: 'fav'; rid: number }
  | { t: 'favs'; rid: number }
  | { t: 'bt'; rid: number; kind: 'choice' | 'guess' | 'peek' | 'stop'; choice?: number; text?: string };

class Conn {
  private guild?: Guild;
  private userId?: string;
  private instanceChannelId?: string;
  private attached?: GuildPlayer;
  private sendTimer?: NodeJS.Timeout;
  private poll?: NodeJS.Timeout;
  private lyricsKey?: string;
  private reactKey?: string;
  private lastReact = 0;
  /** Une fenêtre du signal stéréo est en préparation : les demandes suivantes attendent. */
  private scopeBusy = false;
  private recent: number[] = [];
  private readonly onChange = () => this.scheduleState();
  private readonly onReaction = (r: unknown) => this.send({ t: 'reaction', r });

  constructor(
    private readonly ws: WebSocket,
    private readonly client: Client<true>,
  ) {
    ws.on('message', (raw) => void this.onMessage(raw.toString()));
    ws.on('close', () => this.close());
    ws.on('error', () => this.close());
    // Sans « hello » valide en 15 s, on coupe.
    setTimeout(() => {
      if (!this.userId) ws.close(4001, 'authentification manquante');
    }, 15_000).unref();
  }

  private send(msg: unknown): void {
    if (this.ws.readyState === this.ws.OPEN) this.ws.send(JSON.stringify(msg));
  }

  private async onMessage(raw: string): Promise<void> {
    let m: ClientMsg;
    try {
      m = JSON.parse(raw) as ClientMsg;
    } catch {
      return;
    }
    if (m.t === 'ping') return this.send({ t: 'pong', c: m.c, s: Date.now() });
    if (m.t === 'hello') return this.hello(m);
    if (!this.userId || !this.guild) return;
    if (m.t === 'react') return this.react(m.emoji, m.atSec);
    if (m.t === 'scope') return this.scope(m.itemId, m.from, m.len);
    if (!this.allow()) return this.send({ t: 'ack', rid: (m as { rid?: number }).rid, error: 'Doucement : trop d’actions d’un coup.' });
    try {
      if (m.t === 'act') return this.send({ t: 'ack', rid: m.rid, ...(await this.act(m.action)) });
      if (m.t === 'resume') return this.send({ t: 'ack', rid: m.rid, ...(await this.resume()) });
      if (m.t === 'add') return this.send({ t: 'ack', rid: m.rid, ...(await this.add(m.query, m.next)) });
      if (m.t === 'search') return this.send({ t: 'results', rid: m.rid, items: await this.search(m.q) });
      if (m.t === 'artists') return this.send({ t: 'page', rid: m.rid, page: await this.artists(m.q) });
      if (m.t === 'artist') return this.send({ t: 'page', rid: m.rid, page: await this.artist(m.id) });
      if (m.t === 'album') return this.send({ t: 'page', rid: m.rid, page: await this.album(m.id) });
      if (m.t === 'fav') return this.send({ t: 'ack', rid: m.rid, ...this.toggleFav() });
      if (m.t === 'favs') return this.send({ t: 'results', rid: m.rid, items: favorites(this.userId).slice(0, 50).map(favoriteView) });
      if (m.t === 'profile') return this.send({ t: 'profile', rid: m.rid, profile: await this.profile() });
      if (m.t === 'bt') return this.send({ t: 'ack', rid: m.rid, ...(await this.blindtest(m)) });
    } catch (e) {
      this.send({ t: 'ack', rid: (m as { rid?: number }).rid, error: (e as Error).message });
    }
  }

  private allow(): boolean {
    const now = Date.now();
    this.recent = this.recent.filter((t) => now - t < RATE_WINDOW_MS);
    if (this.recent.length >= RATE_MAX) return false;
    this.recent.push(now);
    return true;
  }

  private async hello(m: Extract<ClientMsg, { t: 'hello' }>): Promise<void> {
    if (this.userId) return;
    if (typeof m.accessToken !== 'string' || typeof m.instanceId !== 'string' || !/^[\w-]{1,100}$/.test(m.instanceId)) {
      return this.ws.close(4002, 'requête invalide');
    }
    // Qui est-ce ? (jeton OAuth2 de la personne)
    const me = await fetch(`${API}/users/@me`, { headers: { authorization: `Bearer ${m.accessToken}` } }).catch(() => undefined);
    const user = me?.ok ? ((await me.json()) as { id: string }) : undefined;
    if (!user?.id) return this.ws.close(4003, 'jeton refusé');
    // Où est-ce ? L'instance doit exister, être sur un serveur, et compter cette personne.
    const inst = (await this.client.rest.get(`/applications/${this.client.application.id}/activity-instances/${m.instanceId}`).catch(() => undefined)) as
      | Instance
      | undefined;
    const guildId = inst?.location?.guild_id;
    if (!inst || !guildId || !inst.users?.includes(user.id)) return this.ws.close(4004, 'instance inconnue');
    const guild = this.client.guilds.cache.get(guildId);
    if (!guild) return this.ws.close(4005, 'le bot n’est pas sur ce serveur');
    const member = await guild.members.fetch(user.id).catch(() => undefined);
    if (!member) return this.ws.close(4003, 'membre introuvable');

    this.userId = user.id;
    this.guild = guild;
    this.instanceChannelId = inst.location?.channel_id;
    this.send({ t: 'welcome', user: { id: member.id, name: member.displayName }, guild: { id: guild.id, name: guild.name }, build: currentBuild() });
    this.sync();
    // Aucun lecteur : sync() n'a rien envoyé, l'écran doit quand même sortir de l'attente.
    if (!this.attached) this.sendState();
    // Le lecteur peut naître ou mourir à tout moment : on vérifie chaque seconde.
    this.poll = setInterval(() => this.sync(), 1000);
    this.sendTimer = setInterval(() => this.sendState(), STATE_EVERY_MS);
  }

  /** Suit le lecteur du serveur (création, destruction). */
  private sync(): void {
    const p = this.guild ? getPlayer(this.guild.id) : undefined;
    if (p === this.attached) return;
    this.attached?.events.off('change', this.onChange);
    this.attached?.events.off('reaction', this.onReaction);
    this.attached = p;
    p?.events.on('change', this.onChange);
    p?.events.on('reaction', this.onReaction);
    this.sendState();
  }

  private pending = false;
  private scheduleState(): void {
    if (this.pending) return;
    this.pending = true;
    setTimeout(() => {
      this.pending = false;
      this.sendState();
    }, 50);
  }

  private sendState(): void {
    const p = this.attached;
    const g = this.guild && getScreenGame(this.guild.id);
    this.send({ t: 'game', game: g && this.userId ? g.view(this.userId, (it) => proxied(coverUrl(it))) : null });
    if (!p || p.isDestroyed) {
      this.lyricsKey = undefined;
      return this.send({ t: 'state', state: null, s: Date.now(), resume: this.resumable() });
    }
    p.ensureLyrics();
    const state = snapshot(p);
    if (state.current && p.current) state.current.liked = isFavorite(this.userId!, toSaved(p.current.item));
    this.send({ t: 'state', state, s: state.ts });
    // Nouveau morceau : les réactions laissées lors des écoutes précédentes.
    const cur = p.current && !p.current.clip ? p.current.item : undefined;
    if ((cur?.id ?? '') !== (this.reactKey ?? '')) {
      this.reactKey = cur?.id;
      const list = cur ? reactionsFor(this.guild!.id, trackKey(toSaved(cur))) : [];
      this.send({ t: 'reactions', itemId: cur?.id ?? null, list: list.map(({ userId: _u, ...r }) => r) });
      if (cur) this.sendWave(p, cur);
    }
    if (state.lyricsKey !== this.lyricsKey) {
      this.lyricsKey = state.lyricsKey;
      this.send({ t: 'lyrics', lyrics: lyricsView(p) ?? null });
    }
  }

  /** Même règle que les boutons : il faut être dans le salon vocal du bot. */
  private async member(): Promise<GuildMember> {
    const m = await this.guild!.members.fetch(this.userId!).catch(() => undefined);
    if (!m) throw new Error('Tu n’es plus sur ce serveur.');
    return m;
  }

  private async controllable(): Promise<{ p: GuildPlayer; m: GuildMember }> {
    const p = getPlayer(this.guild!.id);
    if (!p) throw new Error('Je ne joue rien en ce moment.');
    if (p.game) throw new Error('🎯 Un blind test est en cours : la musique reprendra à la fin.');
    const m = await this.member();
    if (p.channelId && m.voice.channelId !== p.channelId) throw new Error(`Rejoins le salon vocal du bot pour piloter la musique.`);
    return { p, m };
  }

  private async act(action: PlayerAction): Promise<{ reply?: string }> {
    if (!action || typeof action !== 'object' || typeof action.type !== 'string') throw new Error('action invalide');
    const { p, m } = await this.controllable();
    return runAction(p, { id: m.id, name: m.displayName, privileged: isPrivileged(m) }, action);
  }

  private async add(query: unknown, next?: unknown): Promise<{ reply?: string }> {
    if (typeof query !== 'string' || !query.trim() || query.length > 400) throw new Error('Recherche vide.');
    const m = await this.member();
    const p = getPlayer(this.guild!.id);
    if (p?.game) throw new Error('🎯 Un blind test est en cours.');
    // Les messages du lecteur vont dans le salon texte du panneau, sinon dans celui de l'Activity.
    const chId = p?.textChannelId ?? this.instanceChannelId;
    const ch = sendable(chId ? await this.client.channels.fetch(chId).catch(() => null) : null);
    const reply = await playQuery(m, ch!, query.trim(), { next: next === true });
    return { reply: reply.replace(/\*\*/g, '') };
  }

  /** Session coupée par un redémarrage (rien ne joue) : nombre de morceaux et premier titre. */
  private resumable(): { count: number; first: string } | null {
    const s = this.guild ? loadSession(this.guild.id) : undefined;
    const t = s?.tracks[0];
    if (!s || !t) return null;
    return { count: s.tracks.length, first: t.meta.artist ? `${t.meta.title} — ${t.meta.artist}` : t.meta.title };
  }

  /** « Reprendre » depuis l'écran : même chose que `/reprendre`. */
  private async resume(): Promise<{ reply?: string }> {
    const m = await this.member();
    if (!m.voice.channel) throw new Error('Rejoins un salon vocal pour reprendre la musique.');
    const p = getPlayer(this.guild!.id);
    const chId = p?.textChannelId ?? this.instanceChannelId;
    const ch = sendable(chId ? await this.client.channels.fetch(chId).catch(() => null) : null);
    const reply = await resumeSession(m, ch!);
    this.sync();
    return { reply: reply.replace(/\*\*/g, '') };
  }

  /** ❤️ sur le morceau en cours, comme le bouton du panneau. */
  private toggleFav(): { reply: string } {
    const cur = this.attached?.current;
    if (!cur || cur.clip) throw new Error('Rien à mettre en favori pour l’instant.');
    const reply = favoriteToggleText(this.userId!, cur.item).replace(/\*\*/g, '');
    this.sendState();
    return { reply };
  }

  /** Profil du salon : personnes du salon vocal du bot (ou du salon de la personne). */
  private async profile(): Promise<unknown> {
    const p = getPlayer(this.guild!.id);
    const me = await this.member();
    const channel = p?.channelId ? this.guild!.channels.cache.get(p.channelId) : me.voice.channel;
    const members = channel?.isVoiceBased() ? [...channel.members.filter((m) => !m.user.bot).values()] : [me];
    const people = members.map((m) => ({ id: m.id, name: m.displayName, avatar: proxied(m.displayAvatarURL({ size: 64, extension: 'webp' }))! }));
    return roomProfile(this.guild!.id, people, p?.createdAt ?? Date.now() - 6 * 3600_000);
  }

  /** Forme d'onde du morceau (calculée en arrière-plan la première fois). */
  private sendWave(p: GuildPlayer, item: NonNullable<GuildPlayer['current']>['item']): void {
    if (!item.pageUrl || !item.stream) return;
    void computeWaveform(item.pageUrl, item.stream).then((w) => {
      if (!w || p.current?.item.id !== item.id) return;
      this.send({ t: 'wave', itemId: item.id, rate: w.rate, data: Buffer.from(w.data).toString('base64') });
    });
  }

  /** Fenêtre du signal stéréo (oscilloscope X-Y) du morceau en cours, demandée en continu par l'écran. */
  private scope(itemId: unknown, from: unknown, len: unknown): void {
    if (this.scopeBusy || typeof itemId !== 'string' || typeof from !== 'number' || typeof len !== 'number' || !Number.isFinite(from + len)) return;
    const item = getPlayer(this.guild!.id)?.current?.item;
    if (!item || item.id !== itemId || !item.pageUrl || !item.stream) return;
    this.scopeBusy = true;
    void computeScope(item.pageUrl, item.stream)
      .then((sc) => {
        if (!sc) return this.send({ t: 'scope', itemId, none: true });
        const w = scopeSlice(sc, from, len);
        this.send({ t: 'scope', itemId, rate: sc.rate, from: w.from, data: Buffer.from(w.data.buffer, w.data.byteOffset, w.data.byteLength).toString('base64') });
      })
      .finally(() => {
        this.scopeBusy = false;
      });
  }

  /** Réaction horodatée : enregistrée, puis montrée en direct à tous les écrans du salon. */
  private react(emoji: unknown, atSec: unknown): void {
    const now = Date.now();
    if (typeof emoji !== 'string' || !REACTIONS.includes(emoji) || now - this.lastReact < REACT_EVERY_MS) return;
    const p = getPlayer(this.guild!.id);
    const cur = p?.current;
    if (!p || !cur || cur.clip || p.game) return;
    // On garde la position entendue par la personne (latence compensée) si elle est plausible.
    const pos = p.elapsedSec();
    const at = typeof atSec === 'number' && Number.isFinite(atSec) && Math.abs(atSec - pos) < 15 ? atSec : pos;
    const member = this.guild!.members.cache.get(this.userId!);
    if (!member || member.voice.channelId !== p.channelId) return;
    this.lastReact = now;
    const r = addReaction(this.guild!.id, trackKey(toSaved(cur.item)), { userId: member.id, userName: member.displayName, emoji, atSec: Math.max(0, at) });
    p.events.emit('reaction', { itemId: cur.item.id, emoji, atSec: r.atSec, userName: r.userName, createdAt: r.createdAt });
  }

  private async blindtest(m: Extract<ClientMsg, { t: 'bt' }>): Promise<{ reply?: string }> {
    const g = getScreenGame(this.guild!.id);
    if (!g || g.isStopped) throw new Error('Pas de blind test en cours.');
    const member = await this.member();
    switch (m.kind) {
      case 'peek':
        g.peek(member.id);
        return {};
      case 'choice':
        g.peek(member.id);
        return { reply: g.submit(member.id, member.displayName, { choice: Number(m.choice) }).replace(/\*\*/g, '') };
      case 'guess':
        if (typeof m.text !== 'string') throw new Error('Réponse vide.');
        return { reply: g.submit(member.id, member.displayName, { guess: m.text }) };
      case 'stop':
        if (g.hostId !== member.id && !isPrivileged(member)) throw new Error('Seule la personne qui a lancé la partie (ou un modérateur) peut l’arrêter.');
        g.stop();
        return { reply: '⏹️ Partie arrêtée.' };
      default:
        throw new Error('action inconnue');
    }
  }

  private async search(q: unknown): Promise<unknown[]> {
    if (typeof q !== 'string' || q.trim().length < 2 || q.length > 200) return [];
    const results = await Promise.race([searchSongs(q.trim(), 25).catch(() => []), new Promise<[]>((r) => setTimeout(() => r([]), 4000))]);
    return results.map((s) => ({
      url: musicUrl(s.videoId),
      title: s.title,
      artist: s.artists.join(', '),
      durationSec: s.durationSec,
      album: s.album,
      cover: proxied(`https://i.ytimg.com/vi/${s.videoId}/mqdefault.jpg`),
    }));
  }

  /** Artistes correspondant à la saisie (pour proposer leur page au-dessus des morceaux). */
  private async artists(q: unknown): Promise<unknown[]> {
    if (typeof q !== 'string' || q.trim().length < 2 || q.length > 200) return [];
    const hits = await withTimeout(searchArtists(q.trim()), 4000, []);
    return hits.map((h) => ({ ...h, thumb: proxied(h.thumb) }));
  }

  private async artist(id: unknown): Promise<unknown> {
    if (typeof id !== 'string' || !ARTIST_ID.test(id)) throw new Error('Artiste inconnu.');
    const a = await artistPage(id).catch(() => {
      throw new Error('Page de l’artiste indisponible.');
    });
    const card = (c: { cover?: string }) => ({ ...c, cover: proxied(c.cover) });
    return {
      ...a,
      banner: proxied(a.banner),
      top: a.top.map(trackItem),
      albums: a.albums.map(card),
      singles: a.singles.map(card),
      similar: a.similar.map((h) => ({ ...h, thumb: proxied(h.thumb) })),
    };
  }

  private async album(id: unknown): Promise<unknown> {
    if (typeof id !== 'string' || !ALBUM_ID.test(id)) throw new Error('Album inconnu.');
    const l = await albumPage(id).catch(() => {
      throw new Error('Album indisponible.');
    });
    return { ...l, cover: proxied(l.cover), tracks: l.tracks.map(trackItem) };
  }

  private close(): void {
    if (this.poll) clearInterval(this.poll);
    if (this.sendTimer) clearInterval(this.sendTimer);
    this.attached?.events.off('change', this.onChange);
    this.attached?.events.off('reaction', this.onReaction);
    this.attached = undefined;
  }
}

/** Morceau d'une page artiste/album, sous la forme des résultats de recherche de l'écran. */
function trackItem(t: ArtistTrack): unknown {
  return { url: musicUrl(t.videoId), title: t.title, artist: t.artists.join(', '), durationSec: t.durationSec, album: t.album, cover: proxied(t.thumb) };
}

function withTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([p.catch(() => fallback), new Promise<T>((r) => setTimeout(() => r(fallback), ms))]);
}

// ------------------------------------------------------------------ démarrage

export function startActivityServer(client: Client<true>): void {
  if (!activityEnabled()) return;
  const server = createServer((req, res) => void onRequest(req, res));
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });
  server.on('upgrade', (req, socket, head) => {
    if (stripProxy(req.url ?? '/').pathname !== '/ws') return socket.destroy();
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
      new Conn(ws, client);
    });
  });
  // Ping WebSocket : détecte les écrans fermés sans « close » (mobile en veille).
  const alive = new WeakSet<WebSocket>();
  wss.on('connection', (ws) => {
    alive.add(ws);
    ws.on('pong', () => alive.add(ws));
  });
  setInterval(() => {
    for (const ws of wss.clients) {
      if (!alive.has(ws)) ws.terminate();
      else {
        alive.delete(ws);
        ws.ping();
      }
    }
  }, 30_000).unref();
  server.on('error', (e) => console.error(`[activity] ${e.message}`));
  server.listen(config.activity.port, () => console.log(`Écran (Activity) servi sur http://localhost:${config.activity.port}`));
}
