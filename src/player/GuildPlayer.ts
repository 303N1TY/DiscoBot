import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import {
  AudioPlayerStatus,
  createAudioPlayer,
  entersState,
  joinVoiceChannel,
  NoSubscriberBehavior,
  VoiceConnectionStatus,
  type AudioPlayer,
  type VoiceConnection,
} from '@discordjs/voice';
import { MessageFlags, type GuildMember, type Message, type SendableChannels, type VoiceBasedChannel } from 'discord.js';
import * as cache from '../cache/db.js';
import * as store from '../cache/store.js';
import { config, type QualityMode } from '../config.js';
import { ensureCached } from '../audio/filecache.js';
import { measureLoudness } from '../audio/loudness.js';
import { decide, pickBitrateKbps, type Decision } from '../audio/pipeline.js';
import { createPlayable, type PlayableHandle } from '../audio/stream.js';
import { findLyrics, lineAt, lyricsQuery, type LyricLine } from '../sources/lyrics.js';
import { prepareItem } from '../sources/resolve.js';
import { offtopicSegments, planSkips, type SkipPlan } from '../sources/sponsorblock.js';
import { musicUrl, related, searchSongs, videoIdFrom } from '../sources/ytmusic.js';
import type { QueueItem } from '../types.js';
import { accentColor } from '../util/color.js';
import { fmtTime } from '../util/format.js';
import { fairInsert } from './fair.js';
import { heatGauge, pickCandidate, roomHeat, type Candidate, type ScoreContext } from './radioscore.js';
import { artistNames, closePool, neighborhood, roomBoost, similarity } from './continuity.js';
import { renderClosedPanel, renderPanel } from './panel.js';
import { showTrack, setVoiceStatus } from './presence.js';

/** Secondes avant la fin du morceau où l'on démarre déjà ffmpeg pour le suivant. */
const PRELOAD_BEFORE_END_SEC = 8;
/** Un morceau qui s'arrête avant ce délai est considéré comme un échec de lecture. */
const EARLY_FAILURE_SEC = 3;
const LEAVE_WHEN_IDLE_MS = 3 * 60_000;
const LEAVE_WHEN_ALONE_MS = 2 * 60_000;
const PANEL_REFRESH_MS = 15_000;
const SESSION_SAVE_MS = 30_000;
const HISTORY_SIZE = 50;
/** Avance des paroles : l'édition du message prend quelques centaines de ms. */
const LYRICS_LEAD_SEC = 0.4;
/** Nombre de personnes à partir duquel ⏭️ devient un vote. */
export const VOTE_SKIP_MIN_LISTENERS = 3;

export type LoopMode = 'off' | 'track' | 'queue';
export type RadioMode = store.RadioMode;
export type DestroyReason = 'user' | 'idle' | 'alone' | 'shutdown' | 'disconnected';

export interface PlayerSettings {
  volume: number;
  mode: QualityMode;
  /** 0 = auto. */
  bitrateKbps: number;
  loop: LoopMode;
  radio: RadioMode;
  karaoke: boolean;
  fair: boolean;
}

export interface Session {
  item: QueueItem;
  handle: PlayableHandle<QueueItem>;
  decision: Decision;
  bitrateKbps: number;
  startOffsetSec: number;
  retried: boolean;
  /** Arrêt volontaire (skip) : pas un échec, et pas de répétition en boucle « morceau ». */
  stopped?: boolean;
  /** Arrêt pour revenir au morceau précédent : ni historique ni boucle. */
  back?: boolean;
  /** Fin anticipée (outro coupée par SponsorBlock) : fin normale du morceau. */
  cut?: boolean;
  /** Extrait de blind test : ni panneau, ni historique, ni statistiques. */
  clip?: boolean;
  skips?: SkipPlan;
  /** Passages du milieu déjà sautés. */
  skipped?: Set<number>;
  accent?: number;
}

export interface Activity {
  text: string;
  at: number;
}

export class GuildPlayer {
  readonly queue: QueueItem[] = [];
  /** Morceaux déjà joués, le plus récent à la fin. */
  readonly history: QueueItem[] = [];
  /** Nouveaux arrivants à accueillir avec un de leurs favoris (prioritaires sur les 3 prochains choix de la radio). */
  private welcome: Array<{ id: string; picks: number }> = [];
  /** Radio du salon : à qui appartenaient les favoris joués (équité entre les goûts). */
  private radioServed: string[][] = [];
  /** Listes « à suivre » de YouTube Music déjà demandées (par identifiant vidéo). */
  private readonly relatedCache = new Map<string, Awaited<ReturnType<typeof related>>>();
  readonly settings: PlayerSettings;
  current?: Session;
  /** Dernière action, affichée en bas du panneau (remplace les messages de confirmation). */
  activity?: Activity;
  /** Votes pour passer le morceau en cours (identifiants Discord). */
  readonly skipVotes = new Set<string>();
  /** Paroles horodatées du morceau en cours (karaoké). */
  lyrics?: { itemId: string; lines?: LyricLine[]; loading: boolean };
  lyricIndex = -1;
  /** Partie en cours (blind test) : le lecteur ne gère plus la file lui-même. */
  game?: { name: string; stash: QueueItem[] };
  /** « change » à chaque changement visible (écran de l'Activity), « destroy » à la fin. */
  readonly events = new EventEmitter();
  /** Début de la session (profil du salon : « ce soir »). */
  readonly createdAt = Date.now();

  private readonly player: AudioPlayer;
  private connection?: VoiceConnection;
  private voice?: VoiceBasedChannel;
  private textChannel?: SendableChannels;
  private preloaded?: Session;
  private preloading = false;
  private advancing = false;
  private seeking = false;
  private tick?: NodeJS.Timeout;
  private idleTimer?: NodeJS.Timeout;
  private aloneTimer?: NodeJS.Timeout;
  private pausedBecauseAlone = false;
  private destroyed = false;

  private panel?: Message;
  private panelTimer?: NodeJS.Timeout;
  private panelDebounce?: NodeJS.Timeout;
  private lastPanelEdit = 0;
  private sessionTimer?: NodeJS.Timeout;
  private sessionDebounce?: NodeJS.Timeout;

  constructor(
    readonly guildId: string,
    private readonly onDestroy: (guildId: string) => void,
  ) {
    const g = store.guildSettings(guildId);
    this.settings = {
      volume: 1,
      mode: config.audio.defaultMode,
      bitrateKbps: config.audio.defaultBitrateKbps,
      loop: 'off',
      radio: g.radio,
      karaoke: g.karaoke,
      fair: g.fairQueue,
    };
    this.events.setMaxListeners(100);
    this.player = createAudioPlayer({ behaviors: { noSubscriber: NoSubscriberBehavior.Pause } });
    this.player.on('error', (e) => console.error(`[player ${guildId}] ${e.message}`));
    this.player.on('stateChange', (oldState, newState) => {
      if (oldState.status !== AudioPlayerStatus.Idle && newState.status === AudioPlayerStatus.Idle) {
        void this.onTrackEnd();
      }
    });
  }

  // ------------------------------------------------------------------ connexion

  get channelId(): string | undefined {
    const c = this.connection;
    return c && c.state.status !== VoiceConnectionStatus.Destroyed ? (c.joinConfig.channelId ?? undefined) : undefined;
  }

  get textChannelId(): string | undefined {
    return this.textChannel && 'id' in this.textChannel ? this.textChannel.id : undefined;
  }

  get isDestroyed(): boolean {
    return this.destroyed;
  }

  /** Personnes (hors bots) présentes dans le salon vocal. */
  listeners(): GuildMember[] {
    return this.voice ? [...this.voice.members.filter((m) => !m.user.bot).values()] : [];
  }

  /** Personnes qui écoutent vraiment : présentes et casque ouvert. */
  activeListeners(): GuildMember[] {
    return this.listeners().filter((m) => !m.voice.selfDeaf && !m.voice.serverDeaf);
  }

  /** Jauge d'ambiance (casques ouverts, skips et réactions des 30 dernières minutes). */
  roomGauge(): string | undefined {
    const present = this.listeners();
    if (!present.length) return undefined;
    let mood = { full: 0, skips: 0, reactions: 0 };
    try {
      mood = store.recentMood(this.guildId, Date.now() - 30 * 60_000);
    } catch {
      /* base indisponible : jauge sur la seule présence */
    }
    const deafened = present.length - this.activeListeners().length;
    return heatGauge(roomHeat({ present: present.length, deafened, recentFull: mood.full, recentSkips: mood.skips, reactions: mood.reactions }));
  }

  /** Quelqu'un vient d'arriver : la radio du salon lui passera bientôt un de ses favoris. */
  memberJoined(userId: string): void {
    if (!this.welcome.some((w) => w.id === userId)) this.welcome.push({ id: userId, picks: 0 });
  }

  async join(channel: VoiceBasedChannel, text: SendableChannels): Promise<void> {
    this.textChannel = text;
    this.voice = channel;
    if (this.channelId === channel.id) return;

    this.connection?.destroy();
    const connection = joinVoiceChannel({
      channelId: channel.id,
      guildId: channel.guild.id,
      adapterCreator: channel.guild.voiceAdapterCreator,
      selfDeaf: true,
      // DAVE (chiffrement de bout en bout) est actif par défaut, obligatoire depuis mars 2026.
    });
    this.connection = connection;

    connection.on(VoiceConnectionStatus.Disconnected, async () => {
      try {
        // Déplacement de salon / reconnexion réseau : Discord nous renvoie en Signalling/Connecting.
        await Promise.race([
          entersState(connection, VoiceConnectionStatus.Signalling, 5_000),
          entersState(connection, VoiceConnectionStatus.Connecting, 5_000),
        ]);
      } catch {
        if (connection.state.status !== VoiceConnectionStatus.Destroyed) connection.destroy();
      }
    });
    connection.on(VoiceConnectionStatus.Destroyed, () => {
      if (this.connection === connection) this.destroy('disconnected');
    });
    connection.on('error', (e) => console.error(`[voice ${this.guildId}] ${e.message}`));

    try {
      await entersState(connection, VoiceConnectionStatus.Ready, 20_000);
    } catch (e) {
      connection.destroy();
      throw new Error(`Connexion vocale impossible : ${(e as Error).message}`);
    }
    connection.subscribe(this.player);
    if (!this.sessionTimer) this.sessionTimer = setInterval(() => this.saveSessionNow(), SESSION_SAVE_MS);
  }

  /** Appelé quand le nombre d'humains dans le salon change. */
  setAlone(alone: boolean): void {
    if (alone) {
      if (this.aloneTimer) return;
      if (this.current && !this.paused) {
        this.pausedBecauseAlone = this.player.pause(true);
        this.note('⏸️ Plus personne dans le salon : pause');
      }
      this.aloneTimer = setTimeout(() => {
        void this.say('👋 Plus personne dans le salon depuis 2 minutes, je m’en vais.');
        this.destroy('alone');
      }, LEAVE_WHEN_ALONE_MS);
    } else {
      if (this.aloneTimer) clearTimeout(this.aloneTimer);
      this.aloneTimer = undefined;
      if (this.pausedBecauseAlone) {
        this.pausedBecauseAlone = false;
        this.player.unpause();
        this.note('▶️ Re-bonjour ! Reprise de la lecture');
      }
    }
  }

  /** Note une action dans le panneau (« ⏭️ Léa a passé le morceau »). */
  note(text: string): void {
    this.activity = { text, at: Date.now() };
    this.refreshPanel();
  }

  // ------------------------------------------------------------------ file

  enqueue(items: QueueItem[], opts: { next?: boolean; keepOrder?: boolean } = {}): void {
    if (opts.next) this.queue.unshift(...items);
    else if (this.settings.fair && !opts.keepOrder) fairInsert(this.queue, items, requesterKey, this.current && requesterKey(this.current.item));
    else this.queue.push(...items);
    this.clearIdleTimer();
    if (!this.current && !this.advancing && !this.game) void this.advance();
    else this.queueChanged();
  }

  /** Retire l'élément à la position (1 = prochain). */
  remove(position: number): QueueItem | undefined {
    const [it] = this.queue.splice(position - 1, 1);
    if (it) this.queueChanged();
    return it;
  }

  indexOf(itemId: string): number {
    return this.queue.findIndex((q) => q.id === itemId);
  }

  move(from: number, to: number): QueueItem | undefined {
    const [it] = this.queue.splice(from - 1, 1);
    if (!it) return undefined;
    this.queue.splice(Math.max(0, Math.min(this.queue.length, to - 1)), 0, it);
    this.queueChanged();
    return it;
  }

  /** Saute directement à la position donnée (les morceaux intermédiaires sont retirés). */
  skipTo(position: number): QueueItem | undefined {
    const target = this.queue[position - 1];
    if (!target) return undefined;
    const skipped = this.queue.splice(0, position - 1);
    if (this.settings.loop === 'queue') this.queue.push(...skipped);
    this.queueChanged();
    if (this.current) this.skip();
    else void this.advance();
    return target;
  }

  /** Joue tout de suite un morceau de la file, sans retirer les autres. */
  playNow(position: number): QueueItem | undefined {
    const it = this.move(position, 1);
    if (!it) return undefined;
    if (this.current) this.skip();
    else void this.advance();
    return it;
  }

  shuffle(): number {
    const q = this.queue;
    for (let k = q.length - 1; k > 0; k--) {
      const j = Math.floor(Math.random() * (k + 1));
      [q[k], q[j]] = [q[j]!, q[k]!];
    }
    this.queueChanged();
    return q.length;
  }

  clear(): number {
    const n = this.queue.length;
    this.queue.length = 0;
    this.queueChanged();
    return n;
  }

  skip(): boolean {
    if (!this.current) return false;
    this.current.stopped = true;
    this.player.stop(true); // => Idle => morceau suivant
    return true;
  }

  /**
   * Demande à passer le morceau. À partir de 3 personnes dans le salon (et si le vote est activé),
   * il faut l'accord de la moitié d'entre elles, sauf pour la personne qui l'a demandé ou un modérateur.
   */
  requestSkip(userId: string, privileged: boolean): { skipped: true } | { skipped: false; votes: number; needed: number } {
    const cur = this.current;
    if (!cur) return { skipped: false, votes: 0, needed: 0 };
    const listeners = this.listeners();
    const voting = store.guildSettings(this.guildId).voteSkip && listeners.length >= VOTE_SKIP_MIN_LISTENERS;
    if (!voting || privileged || cur.item.requesterId === userId) {
      this.skip();
      return { skipped: true };
    }
    this.skipVotes.add(userId);
    const present = new Set(listeners.map((m) => m.id));
    const votes = [...this.skipVotes].filter((id) => present.has(id)).length;
    const needed = Math.ceil(listeners.length / 2);
    if (votes >= needed) {
      this.skip();
      return { skipped: true };
    }
    this.refreshPanel();
    return { skipped: false, votes, needed };
  }

  /** Revient au morceau précédent (ou au début du morceau si on y est depuis plus de 5 s). */
  async previous(): Promise<'restart' | 'previous' | 'none'> {
    const s = this.current;
    if (s && this.elapsedSec() > 5) {
      await this.seek(0);
      return 'restart';
    }
    const prev = this.history.pop();
    if (!prev) {
      if (s) await this.seek(0);
      return s ? 'restart' : 'none';
    }
    if (s) {
      this.queue.unshift(s.item);
      s.back = true;
      s.stopped = true;
    }
    this.queue.unshift(prev);
    this.dropPreloaded();
    if (s) this.player.stop(true);
    else void this.advance();
    return 'previous';
  }

  pause(): boolean {
    this.pausedBecauseAlone = false;
    const ok = this.player.pause(true);
    this.refreshPanel();
    return ok;
  }

  resume(): boolean {
    const ok = this.player.unpause();
    this.refreshPanel();
    return ok;
  }

  togglePause(): boolean {
    return this.paused ? this.resume() : this.pause();
  }

  get paused(): boolean {
    const st = this.player.state.status;
    return st === AudioPlayerStatus.Paused || st === AudioPlayerStatus.AutoPaused;
  }

  setLoop(mode: LoopMode): void {
    this.settings.loop = mode;
    this.refreshPanel();
  }

  cycleLoop(): LoopMode {
    const next: Record<LoopMode, LoopMode> = { off: 'queue', queue: 'track', track: 'off' };
    this.setLoop(next[this.settings.loop]);
    return this.settings.loop;
  }

  setRadio(mode: RadioMode): void {
    this.settings.radio = mode;
    store.updateGuildSettings(this.guildId, { radio: mode });
    if (mode !== 'off' && !this.current && !this.advancing && !this.game) void this.advance();
    else this.refreshPanel();
  }

  cycleRadio(): RadioMode {
    const next: Record<RadioMode, RadioMode> = { off: 'similar', similar: 'room', room: 'off' };
    this.setRadio(next[this.settings.radio]);
    return this.settings.radio;
  }

  setFair(on: boolean): void {
    this.settings.fair = on;
    store.updateGuildSettings(this.guildId, { fairQueue: on });
    if (on && this.queue.length > 1) {
      // Réordonne la file existante selon les tours.
      const items = this.queue.splice(0);
      fairInsert(this.queue, items, requesterKey, this.current && requesterKey(this.current.item));
      this.queueChanged();
    } else this.refreshPanel();
  }

  setKaraoke(on: boolean): void {
    this.settings.karaoke = on;
    store.updateGuildSettings(this.guildId, { karaoke: on });
    if (on && this.current && !this.current.clip) void this.loadLyrics(this.current.item);
    this.refreshPanel();
  }

  elapsedSec(): number {
    const s = this.current;
    return s ? s.startOffsetSec + s.handle.resource.playbackDuration / 1000 : 0;
  }

  totalQueueSec(): number {
    return this.queue.reduce((acc, it) => acc + (it.meta.durationSec ?? 0), 0);
  }

  /** Va à une position du morceau en cours. */
  async seek(sec: number): Promise<void> {
    await this.restartAt(Math.max(0, sec));
  }

  /** Applique un nouveau réglage (volume, mode, débit) au morceau en cours, à la même position. */
  async applySettings(patch: Partial<Pick<PlayerSettings, 'volume' | 'mode' | 'bitrateKbps'>>): Promise<void> {
    Object.assign(this.settings, patch);
    this.dropPreloaded();
    if (this.current) await this.restartAt(this.elapsedSec());
    this.refreshPanel();
  }

  destroy(reason: DestroyReason = 'user'): void {
    if (this.destroyed) return;
    if (reason === 'shutdown') this.saveSessionNow();
    else store.deleteSession(this.guildId);
    this.destroyed = true;
    this.stopTick();
    this.clearIdleTimer();
    if (this.aloneTimer) clearTimeout(this.aloneTimer);
    if (this.sessionTimer) clearInterval(this.sessionTimer);
    if (this.sessionDebounce) clearTimeout(this.sessionDebounce);
    this.recordCurrent(this.current);
    this.queue.length = 0;
    this.dropPreloaded();
    const cur = this.current;
    this.current = undefined;
    cur?.handle.kill();
    this.player.stop(true);
    showTrack(this.guildId, this.channelId, undefined);
    if (this.connection && this.connection.state.status !== VoiceConnectionStatus.Destroyed) this.connection.destroy();
    void this.closePanel();
    this.onDestroy(this.guildId);
    this.events.emit('destroy');
    this.events.removeAllListeners();
  }

  // ------------------------------------------------------------------ blind test

  /** Met la musique de côté pour une partie. */
  beginGame(name: string): void {
    const stash = [...(this.current && !this.current.clip ? [{ ...this.current.item, startAtSec: this.elapsedSec() }] : []), ...this.queue.splice(0)];
    this.game = { name, stash };
    this.dropPreloaded();
    const cur = this.current;
    if (cur) {
      this.recordCurrent(cur);
      cur.stopped = true;
      cur.back = true; // ni historique ni boucle
    }
    this.current = undefined;
    cur?.handle.kill();
    this.player.stop(true);
    this.stopTick();
    this.clearIdleTimer();
    void this.closePanel();
    showTrack(this.guildId, undefined, undefined);
    void setVoiceStatus(this.channelId, `🎯 ${name}`);
  }

  /** Joue un extrait (sans rien révéler : pas de panneau, pas de statut). */
  async playClip(item: QueueItem, startSec: number): Promise<void> {
    const s = await this.createSession(item, startSec, { clip: true });
    if (this.destroyed || !this.game) {
      s.handle.kill();
      return;
    }
    const old = this.current;
    this.current = s;
    this.player.play(s.handle.resource);
    old?.handle.kill();
    // Le chrono de la manche ne doit partir qu'une fois le son réellement audible.
    await entersState(this.player, AudioPlayerStatus.Playing, 20_000).catch(() => {
      throw new Error('l’extrait n’a pas démarré');
    });
  }

  stopClip(): void {
    const s = this.current;
    if (!s?.clip) return;
    s.stopped = true;
    this.player.stop(true);
  }

  /** Fin de partie : la musique mise de côté reprend. */
  endGame(): void {
    const g = this.game;
    if (!g) return;
    this.stopClip();
    this.game = undefined;
    this.current = undefined;
    this.queue.unshift(...g.stash);
    void setVoiceStatus(this.channelId, '');
    if (this.queue.length || this.settings.radio !== 'off') void this.advance();
    else this.startIdleTimer();
  }

  // ------------------------------------------------------------------ lecture

  private async createSession(item: QueueItem, seekSec: number, opts: { forceRefresh?: boolean; clip?: boolean; fresh?: boolean } = {}): Promise<Session> {
    const stream = await prepareItem(item, { forceRefresh: opts.forceRefresh });
    let skips: SkipPlan | undefined;
    const vid = videoIdFrom(item.pageUrl);
    if (!opts.clip && vid && store.guildSettings(this.guildId).sponsorblock) {
      skips = planSkips(await offtopicSegments(vid), item.meta.durationSec);
      // Intro parlée du clip : on démarre directement après (seulement en début de morceau).
      if (opts.fresh && seekSec < skips.startAt) seekSec = skips.startAt;
    }
    const decision = decide({
      acodec: stream.acodec,
      volume: this.settings.volume,
      qualityMode: this.settings.mode,
      loudness: cache.getLoudness(item.pageUrl!),
      targetLufs: config.audio.targetLufs,
    });
    const bitrateKbps = pickBitrateKbps({ guildKbps: this.settings.bitrateKbps, channelBitrate: this.voice?.bitrate });
    const handle = createPlayable({ stream, seekSec, decision, bitrateKbps, pageUrl: item.pageUrl }, item);
    return { item, handle, decision, bitrateKbps, startOffsetSec: seekSec, retried: false, clip: opts.clip, skips, skipped: new Set() };
  }

  /** Relance le morceau courant à une position (seek, volume, qualité). */
  private async restartAt(sec: number): Promise<void> {
    const s = this.current;
    if (!s || s.clip) return;
    const next = await this.createSession(s.item, sec);
    if (this.current !== s) {
      next.handle.kill();
      return;
    }
    next.accent = s.accent;
    next.skipped = s.skipped;
    this.current = next;
    // play() remplace la ressource sans passer par Idle : pas d'avance dans la file.
    this.player.play(next.handle.resource);
    s.handle.kill();
    this.lyricIndex = -1;
    this.refreshPanel();
  }

  private play(s: Session): void {
    this.current = s;
    this.pausedBecauseAlone = false;
    this.skipVotes.clear();
    this.lyricIndex = -1;
    this.player.play(s.handle.resource);
    this.startTick();
    this.prefetchNext();
    // Mesure de loudness du morceau courant pour les prochaines écoutes (cache).
    if (s.item.pageUrl && s.item.stream) {
      if (this.settings.mode !== 'pure' && !cache.getLoudness(s.item.pageUrl)) void measureLoudness(s.item.pageUrl, s.item.stream);
      else void ensureCached(s.item.pageUrl, s.item.stream);
    }
    const m = s.item.meta;
    showTrack(this.guildId, this.channelId, m.artist ? `${m.title} — ${m.artist}` : m.title);
    if (s.startOffsetSec > 0 && s.skips?.startAt === s.startOffsetSec) this.note(`✂️ Intro parlée du clip coupée (${fmtTime(s.startOffsetSec)})`);
    void accentColor(coverUrl(s.item)).then((c) => {
      if (this.current?.item === s.item) {
        this.current.accent = c;
        this.refreshPanel();
      }
    });
    if (this.settings.karaoke) void this.loadLyrics(s.item);
    this.scheduleSessionSave();
    void this.postPanel();
  }

  /** Charge les paroles du morceau en cours même sans karaoké (écran de l'Activity). */
  ensureLyrics(): void {
    const s = this.current;
    if (s && !s.clip) void this.loadLyrics(s.item);
  }

  private async loadLyrics(item: QueueItem): Promise<void> {
    if (this.lyrics?.itemId === item.id) return;
    this.lyrics = { itemId: item.id, loading: true };
    this.refreshPanel();
    const l = await findLyrics(lyricsQuery(item)).catch(() => undefined);
    if (this.lyrics?.itemId !== item.id) return;
    this.lyrics = { itemId: item.id, lines: l?.synced, loading: false };
    this.lyricIndex = -1;
    this.refreshPanel();
  }

  /** Lignes de karaoké à afficher pour le morceau en cours. */
  karaokeLines(): { state: 'off' | 'loading' | 'none' | 'ok'; prev?: string; cur?: string; next?: string } {
    const s = this.current;
    if (!this.settings.karaoke || !s) return { state: 'off' };
    const l = this.lyrics;
    if (!l || l.itemId !== s.item.id || l.loading) return { state: 'loading' };
    if (!l.lines) return { state: 'none' };
    const i = lineAt(l.lines, this.elapsedSec() + LYRICS_LEAD_SEC);
    const text = (k: number) => (k >= 0 && k < l.lines!.length ? l.lines![k]!.text || '♪' : undefined);
    return { state: 'ok', prev: text(i - 1), cur: i < 0 ? '♪' : text(i), next: text(i + 1) };
  }

  private async advance(): Promise<void> {
    if (this.advancing || this.destroyed || this.game) return;
    this.advancing = true;
    try {
      this.stopTick();
      for (;;) {
        const pre = this.preloaded;
        this.preloaded = undefined;
        let item = this.queue.shift();
        if (!item && this.settings.radio !== 'off') {
          item = await this.radioNext();
        }
        if (!item) {
          pre?.handle.kill();
          this.current = undefined;
          showTrack(this.guildId, this.channelId, undefined);
          this.startIdleTimer();
          this.refreshPanel();
          this.scheduleSessionSave();
          return;
        }
        try {
          if (pre && pre.item === item) {
            this.play(pre);
          } else {
            pre?.handle.kill();
            const start = item.startAtSec ?? 0;
            delete item.startAtSec;
            this.play(await this.createSession(item, start, { fresh: start === 0 }));
          }
          return;
        } catch (e) {
          await this.say(`⚠️ Impossible de lire **${item.meta.title}** : ${(e as Error).message}`);
        }
      }
    } finally {
      this.advancing = false;
    }
  }

  private async onTrackEnd(): Promise<void> {
    const s = this.current;
    if (!s) return;
    if (s.clip) {
      s.handle.kill();
      if (this.current === s) this.current = undefined;
      return;
    }
    const played = s.handle.resource.playbackDuration / 1000;
    const exitCode = s.stopped || s.cut ? 0 : await waitExit(s.handle, 1500);
    const failed = !s.stopped && !s.cut && played < EARLY_FAILURE_SEC && exitCode !== 0;
    s.handle.kill();
    if (this.current !== s || this.destroyed) return;

    if (failed && !s.retried) {
      // URL expirée ou refusée : on redemande un flux frais une fois.
      console.warn(`[player ${this.guildId}] échec de lecture, nouvel essai : ${s.handle.stderr()}`);
      try {
        const retry = await this.createSession(s.item, s.startOffsetSec, { forceRefresh: true });
        retry.retried = true;
        retry.accent = s.accent;
        this.current = retry;
        this.player.play(retry.handle.resource);
        return;
      } catch (e) {
        await this.say(`⚠️ Lecture impossible de **${s.item.meta.title}** : ${(e as Error).message}`);
      }
    } else if (failed) {
      await this.say(`⚠️ Lecture interrompue de **${s.item.meta.title}** : ${s.handle.stderr() || 'flux vide'}`);
    }

    if (!failed && !s.back) {
      this.recordCurrent(s);
      if (this.settings.loop === 'track' && !s.stopped) {
        this.queue.unshift(s.item);
      } else {
        this.history.push(s.item);
        if (this.history.length > HISTORY_SIZE) this.history.shift();
        if (this.settings.loop === 'queue') this.queue.push(s.item);
      }
    }
    this.current = undefined;
    await this.advance();
  }

  /** Statistiques d'écoute (pour /bilan). */
  private recordCurrent(s: Session | undefined): void {
    if (!s || s.clip || s.back) return;
    const listened = Math.max(0, this.current === s ? this.elapsedSec() - s.startOffsetSec : s.handle.resource.playbackDuration / 1000);
    if (listened < 5) return;
    const dur = s.item.meta.durationSec;
    try {
      store.recordPlay({
        guildId: this.guildId,
        userId: s.item.requesterId,
        userName: s.item.requestedBy,
        track: store.toSaved(s.item),
        listenedSec: listened,
        skipped: Boolean(s.stopped) && (!dur || listened < dur - 15),
        listeners: this.activeListeners().map((m) => m.id),
        source: s.item.requesterId ? 'request' : 'radio',
        prevKey: this.history.length ? store.trackKey(this.history.at(-1)!) : undefined,
      });
    } catch (e) {
      console.warn(`[stats] ${(e as Error).message}`);
    }
  }

  // ------------------------------------------------------------------ radio

  private async radioNext(): Promise<QueueItem | undefined> {
    if (this.settings.radio === 'room') {
      const pick = await this.roomPick().catch((e: unknown) => {
        console.warn(`[radio] ${(e as Error).message}`);
        return undefined;
      });
      if (pick) return pick;
    }
    return this.similarNext();
  }

  private recentKeys(): Set<string> {
    return new Set([...this.history, ...this.queue, ...(this.current ? [this.current.item] : [])].map((it) => store.trackKey(it)));
  }

  /** Contexte de score : ce que le serveur a aimé, ce qui a bien suivi le morceau courant. */
  private scoreContext(cands: Candidate[]): ScoreContext {
    const last = this.current?.item ?? this.history.at(-1);
    return {
      tracks: store.trackTallies(this.guildId, cands.map((c) => c.key)),
      artists: store.artistTallies(this.guildId, cands.flatMap((c) => (c.artist ? [c.artist] : []))),
      followed: last ? store.followers(this.guildId, store.trackKey(last)) : new Map(),
      recent: this.recentKeys(),
    };
  }

  /**
   * Radio du salon : les favoris des personnes qui écoutent vraiment (casque ouvert), classés par ce que
   * le salon a aimé ; un nouvel arrivant reçoit vite un de ses favoris ; un morceau sur trois est une
   * découverte « dans l'esprit » d'un favori.
   */
  private async roomPick(): Promise<QueueItem | undefined> {
    const members = this.activeListeners();
    const names = new Map(this.listeners().map((m) => [m.id, m.displayName]));
    const present = new Set(names.keys());
    const recent = this.recentKeys();
    this.welcome = this.welcome.filter((w) => present.has(w.id) && w.picks < 3);

    // Morceau de référence et son voisinage (style) selon YouTube Music.
    const ref = this.current?.item ?? this.history.at(-1);
    const refId = videoIdFrom(ref?.pageUrl);
    const related = refId ? await this.relatedOf(refId) : [];
    const hood = neighborhood(ref?.meta.artist, related);

    // Favoris des personnes qui écoutent vraiment (et des nouveaux venus, même casque coupé).
    const favs = store.favoritesOf([...new Set([...members.map((m) => m.id), ...this.welcome.map((w) => w.id)])]);
    const byKey = new Map<string, { track: cache.SavedTrack; owners: string[] }>();
    for (const f of favs) {
      const k = store.trackKey(f.track);
      const e = byKey.get(k) ?? { track: f.track, owners: [] };
      e.owners.push(f.userId);
      byKey.set(k, e);
    }
    const favCands = [...byKey.entries()].map(([key, v]) => ({
      key,
      artist: v.track.meta.artist,
      pageUrl: v.track.pageUrl,
      owners: v.owners,
      fans: v.owners.length,
      sim: similarity({ videoId: videoIdFrom(v.track.pageUrl), artist: v.track.meta.artist }, hood),
      fav: v.track as cache.SavedTrack | undefined,
      rel: undefined as (typeof related)[number] | undefined,
    }));
    // Morceaux proches du courant (YouTube Music) : le pont quand aucun favori ne va avec.
    const relCands = related
      .filter((r) => !recent.has(musicUrl(r.videoId)) && !byKey.has(musicUrl(r.videoId)))
      .map((r) => ({
        key: musicUrl(r.videoId),
        artist: r.artists[0],
        pageUrl: musicUrl(r.videoId),
        owners: [] as string[],
        fans: 0,
        sim: similarity({ videoId: r.videoId, artist: r.artists.join(', ') }, hood),
        fav: undefined as cache.SavedTrack | undefined,
        rel: r as (typeof related)[number] | undefined,
      }));
    const all = [...favCands, ...relCands].filter((c) => !recent.has(c.key));
    if (!all.length) return undefined;

    // Équité : qui n'a rien entendu de ses favoris depuis 4 morceaux de radio passe un peu devant.
    const served = new Set(this.radioServed.slice(-4).flat());
    const room = {
      artists: new Set(favs.flatMap((f) => artistNames(f.track.meta.artist))),
      welcome: new Set(this.welcome.map((w) => w.id)),
      underserved: new Set(members.map((m) => m.id).filter((id) => !served.has(id) && favs.some((f) => f.userId === id))),
    };
    for (const c of all) Object.assign(c, { boost: roomBoost(c, room) });
    const { pool, jump } = closePool(all);
    const chosen = pickCandidate(pool, this.scoreContext(pool), Math.random, jump ? 0 : 0.15)?.candidate;
    if (!chosen) return undefined;

    for (const w of this.welcome) w.picks++;
    this.radioServed.push(chosen.owners);
    if (this.radioServed.length > 20) this.radioServed.shift();
    const welcomed = this.welcome.find((w) => chosen.owners.includes(w.id));
    if (welcomed) this.welcome = this.welcome.filter((w) => w !== welcomed);
    if (jump) console.log(`[radio ${this.guildId}] rien de proche de « ${ref?.meta.title ?? '?'} » : changement d'ambiance`);

    if (chosen.fav) {
      const who = welcomed ? `👋 bienvenue ${names.get(welcomed.id)}` : `❤️ ${chosen.owners.map((id) => names.get(id) ?? '?').join(', ')}`;
      return { id: randomUUID(), requestedBy: `📻 Radio du salon · ${who}`, meta: { ...chosen.fav.meta }, pageUrl: chosen.fav.pageUrl, spotify: chosen.fav.spotify };
    }
    const r = chosen.rel!;
    return {
      id: randomUUID(),
      requestedBy: `📻 Radio du salon · dans la lignée de « ${ref?.meta.title ?? '?'} »`,
      meta: { title: r.title, artist: r.artists.join(', '), durationSec: r.durationSec },
      pageUrl: musicUrl(r.videoId),
    };
  }

  /** Liste « à suivre » de YouTube Music, mise en cache (un appel par morceau). */
  private async relatedOf(videoId: string): Promise<Awaited<ReturnType<typeof related>>> {
    const hit = this.relatedCache.get(videoId);
    if (hit) return hit;
    const list = await related(videoId).catch((e: Error) => {
      console.warn(`[radio] morceaux proches indisponibles : ${e.message}`);
      return [];
    });
    if (list.length) this.relatedCache.set(videoId, list);
    if (this.relatedCache.size > 50) this.relatedCache.delete(this.relatedCache.keys().next().value!);
    return list;
  }

  /** Parmi les morceaux proches selon YouTube Music, celui que le salon a le plus de chances d'aimer (et qui va avec). */
  private async bestRelated(videoId: string, recent: Set<string>): Promise<QueueItem | undefined> {
    const rel = await this.relatedOf(videoId);
    const hood = neighborhood(undefined, rel);
    const cands = rel
      .filter((r) => !recent.has(musicUrl(r.videoId)))
      .map((r) => {
        const sim = similarity({ videoId: r.videoId }, hood);
        return { key: musicUrl(r.videoId), pageUrl: musicUrl(r.videoId), artist: r.artists[0], r, boost: 0.1 + 0.9 * sim };
      });
    const pick = pickCandidate(cands, this.scoreContext(cands))?.candidate.r;
    if (!pick) return undefined;
    return { id: randomUUID(), requestedBy: '📻 Radio', meta: { title: pick.title, artist: pick.artists.join(', '), durationSec: pick.durationSec }, pageUrl: musicUrl(pick.videoId) };
  }

  /** Radio YouTube Music à partir du dernier morceau joué (ou d'un classique du serveur). */
  private async similarNext(): Promise<QueueItem | undefined> {
    // Le morceau en cours : la radio choisit le suivant pendant qu'il joue.
    const seed = this.current?.item ?? this.history.at(-1) ?? store.guildTracks(this.guildId, 20).sort(() => Math.random() - 0.5)[0];
    if (!seed) return undefined;
    try {
      let id = videoIdFrom(seed.pageUrl);
      if (!id) {
        const q = `${seed.spotify?.artists[0] ?? seed.meta.artist ?? ''} ${seed.spotify?.title ?? seed.meta.title}`.trim();
        id = (await searchSongs(q, 1))[0]?.videoId;
      }
      if (!id) return undefined;
      return await this.bestRelated(id, this.recentKeys());
    } catch (e) {
      console.warn(`[radio] ${(e as Error).message}`);
      return undefined;
    }
  }

  // ------------------------------------------------------------------ préchargement

  private queueChanged(): void {
    if (this.preloaded && this.preloaded.item !== this.queue[0]) this.dropPreloaded();
    this.prefetchNext();
    this.refreshPanel();
    this.scheduleSessionSave();
  }

  /** Prépare le prochain morceau (association Spotify, URL, loudness, SponsorBlock) pendant la lecture. */
  private prefetchNext(): void {
    const next = this.queue[0];
    if (!next || this.game) return;
    void prepareItem(next)
      .then(async (stream): Promise<void> => {
        const vid = videoIdFrom(next.pageUrl);
        if (vid && store.guildSettings(this.guildId).sponsorblock) void offtopicSegments(vid);
        if (!next.pageUrl) return;
        // La mesure de loudness passe par le cache : un seul téléchargement sert la mesure et la lecture.
        if (this.settings.mode !== 'pure') await measureLoudness(next.pageUrl, stream);
        else await ensureCached(next.pageUrl, stream);
      })
      .catch((e: Error) => console.warn(`[player ${this.guildId}] préparation du morceau suivant impossible : ${e.message}`));
  }

  /** Démarre yt-dlp/ffmpeg pour le morceau suivant juste avant la fin : enchaînement sans blanc. */
  private async preloadNext(): Promise<void> {
    if (this.settings.loop === 'track' || this.game) return;
    const next = this.queue[0];
    if (!next || this.preloaded || this.preloading) return;
    this.preloading = true;
    try {
      const start = next.startAtSec ?? 0;
      const s = await this.createSession(next, start, { fresh: start === 0 });
      if (this.queue[0] === next && !this.destroyed) {
        delete next.startAtSec;
        this.preloaded = s;
      } else s.handle.kill();
    } catch {
      /* sera retenté normalement dans advance() */
    } finally {
      this.preloading = false;
    }
  }

  /** Abandonne le préchargement du morceau suivant. */
  private dropPreloaded(): void {
    this.preloaded?.handle.kill();
    this.preloaded = undefined;
  }

  private startTick(): void {
    this.stopTick();
    this.tick = setInterval(() => this.onTick(), 500);
  }

  private onTick(): void {
    const s = this.current;
    if (!s || s.clip || this.paused) return;
    const elapsed = this.elapsedSec();
    const dur = s.item.meta.durationSec;
    const end = s.skips?.endAt ?? dur;

    // SponsorBlock : outro parlée => fin du morceau ; passage au milieu => on saute.
    if (s.skips?.endAt && elapsed >= s.skips.endAt && !s.cut) {
      s.cut = true;
      this.note('✂️ Outro parlée du clip coupée');
      this.player.stop(true);
      return;
    }
    s.skips?.middle.forEach(([a, b], k) => {
      if (!this.seeking && !s.skipped?.has(k) && elapsed >= a && elapsed < b - 1) {
        s.skipped?.add(k);
        this.seeking = true;
        this.note(`✂️ Passage non musical sauté (${fmtTime(a)} → ${fmtTime(b)})`);
        void this.restartAt(b).finally(() => (this.seeking = false));
      }
    });

    if (end && end - elapsed <= PRELOAD_BEFORE_END_SEC) void this.preloadNext();

    // Karaoké : on rafraîchit le panneau à chaque changement de ligne.
    if (this.settings.karaoke && this.lyrics?.lines && this.lyrics.itemId === s.item.id) {
      const i = lineAt(this.lyrics.lines, elapsed + LYRICS_LEAD_SEC);
      if (i !== this.lyricIndex) {
        this.lyricIndex = i;
        this.refreshPanel();
      }
    }
  }

  private stopTick(): void {
    if (this.tick) clearInterval(this.tick);
    this.tick = undefined;
  }

  private startIdleTimer(): void {
    this.clearIdleTimer();
    this.idleTimer = setTimeout(() => {
      void this.say('👋 File vide depuis 3 minutes, je quitte le salon.');
      this.destroy('idle');
    }, LEAVE_WHEN_IDLE_MS);
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
  }

  // ------------------------------------------------------------------ session (reprise après redémarrage)

  private scheduleSessionSave(): void {
    if (this.sessionDebounce) return;
    this.sessionDebounce = setTimeout(() => {
      this.sessionDebounce = undefined;
      this.saveSessionNow();
    }, 3000);
  }

  private saveSessionNow(): void {
    if (this.destroyed || this.game) return;
    const voiceChannelId = this.channelId;
    const textChannelId = this.textChannelId;
    if (!voiceChannelId || !textChannelId) return;
    const cur = this.current && !this.current.clip ? this.current : undefined;
    const tracks = [
      ...(cur ? [{ ...cur.item, startAtSec: Math.max(0, this.elapsedSec() - 2) }] : []),
      ...this.queue,
    ].map((it) => ({ ...store.toSaved(it), requestedBy: it.requestedBy, requesterId: it.requesterId, startAtSec: it.startAtSec }));
    try {
      if (tracks.length) store.saveSession(this.guildId, { voiceChannelId, textChannelId, tracks: tracks.slice(0, 500) });
      else store.deleteSession(this.guildId);
    } catch (e) {
      console.warn(`[session] ${(e as Error).message}`);
    }
  }

  // ------------------------------------------------------------------ panneau

  /** Nouveau panneau en bas du salon (l'ancien est supprimé). */
  async postPanel(channel?: SendableChannels): Promise<void> {
    if (channel) this.textChannel = channel;
    if (!this.destroyed) this.events.emit('change');
    if (!this.textChannel || this.game || this.destroyed) return;
    const old = this.panel;
    this.panel = undefined;
    try {
      this.panel = await this.textChannel.send({ ...renderPanel(this), flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } });
      this.lastPanelEdit = Date.now();
    } catch (e) {
      console.warn(`[panneau] ${(e as Error).message}`);
    }
    await old?.delete().catch(() => {});
    if (!this.panelTimer) {
      this.panelTimer = setInterval(() => {
        if (this.current && !this.paused) this.refreshPanel();
      }, PANEL_REFRESH_MS);
    }
  }

  /** Prévient l'écran de l'Activity sans toucher au panneau (blind test). */
  changed(): void {
    if (!this.destroyed) this.events.emit('change');
  }

  /** Met à jour le panneau (regroupe les appels rapprochés). */
  refreshPanel(): void {
    if (!this.destroyed) this.events.emit('change');
    if (!this.panel || this.destroyed || this.panelDebounce || this.game) return;
    const wait = Math.max(0, 1000 - (Date.now() - this.lastPanelEdit));
    this.panelDebounce = setTimeout(() => {
      this.panelDebounce = undefined;
      this.lastPanelEdit = Date.now();
      void this.panel?.edit(renderPanel(this)).catch(() => {
        this.panel = undefined;
      });
    }, wait);
  }

  /** L'interaction a déjà mis le panneau à jour : on repousse le prochain rafraîchissement. */
  panelUpdatedByInteraction(messageId: string): void {
    if (this.panel?.id === messageId) this.lastPanelEdit = Date.now();
  }

  isPanel(messageId: string): boolean {
    return this.panel?.id === messageId;
  }

  private async closePanel(): Promise<void> {
    if (this.panelTimer) clearInterval(this.panelTimer);
    if (this.panelDebounce) clearTimeout(this.panelDebounce);
    this.panelTimer = undefined;
    this.panelDebounce = undefined;
    const p = this.panel;
    this.panel = undefined;
    await p?.edit(renderClosedPanel(this)).catch(() => {});
  }

  async say(content: string): Promise<void> {
    try {
      await this.textChannel?.send({ content, allowedMentions: { parse: [] } });
    } catch {
      /* salon texte inaccessible : pas grave */
    }
  }
}

function requesterKey(it: QueueItem): string {
  return it.requesterId ?? 'radio';
}

/** Pochette : celle des métadonnées, sinon la miniature YouTube. */
export function coverUrl(it: Pick<QueueItem, 'meta' | 'pageUrl'>): string | undefined {
  if (it.meta.thumbnail) return it.meta.thumbnail;
  const id = videoIdFrom(it.pageUrl);
  return id ? `https://i.ytimg.com/vi/${id}/hqdefault.jpg` : undefined;
}

/** Attend la fin de ffmpeg (le flux peut se terminer juste avant l'événement exit). */
function waitExit(h: PlayableHandle<unknown>, timeoutMs: number): Promise<number | null> {
  if (h.ffmpeg.exitCode !== null) return Promise.resolve(h.ffmpeg.exitCode);
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(h.ffmpeg.exitCode), timeoutMs);
    h.ffmpeg.once('exit', (code) => {
      clearTimeout(t);
      resolve(code);
    });
  });
}

const players = new Map<string, GuildPlayer>();

export function getPlayer(guildId: string): GuildPlayer | undefined {
  return players.get(guildId);
}

export function getOrCreatePlayer(guildId: string): GuildPlayer {
  let p = players.get(guildId);
  if (!p) {
    p = new GuildPlayer(guildId, (id) => players.delete(id));
    players.set(guildId, p);
  }
  return p;
}

export function destroyAll(): void {
  for (const p of [...players.values()]) p.destroy('shutdown');
}
