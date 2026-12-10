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
import { analysisEnabled, analysisEvents, analysisFailed, analysisPending, getAnalysis, keyCompatibility, tempoGap } from '../audio/analysis.js';
import { cacheEnabled, cachedFile, ensureCached, startAnalysis } from '../audio/filecache.js';
import { cachedStems, separate, stemsEnabled } from '../audio/stems.js';
import * as battle from '../game/battle.js';
import { createSplicedPlayable, renderTransition } from '../audio/splice.js';
import { mixDuration, packetsToSkip, planMix, type MixPlan } from '../audio/transition.js';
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
import { artistNames, closePool, neighborhood, type Profile, roomBoost, similarity } from './continuity.js';
import { heatGauge, pickCandidate, roomHeat, type Candidate, type ScoreContext } from './radioscore.js';
import { ARC_LABEL, planSoiree, type SoireeArc } from './soiree.js';
import { renderClosedPanel, renderPanel, type DjInfo } from './panel.js';
import { showTrack, setVoiceStatus } from './presence.js';

/** Secondes avant la fin du morceau où l'on démarre déjà ffmpeg pour le suivant. */
const PRELOAD_BEFORE_END_SEC = 8;
/** Délai avant de retenter le choix d'avance de la radio quand il n'a rien donné. */
const RADIO_RETRY_SEC = 15;
/** Un morceau qui s'arrête avant ce délai est considéré comme un échec de lecture. */
const EARLY_FAILURE_SEC = 3;
const LEAVE_WHEN_IDLE_MS = 3 * 60_000;
const LEAVE_WHEN_ALONE_MS = 2 * 60_000;
const PANEL_REFRESH_MS = 15_000;
const SESSION_SAVE_MS = 30_000;
const HISTORY_SIZE = 50;
/** Avance des paroles : l'édition du message prend quelques centaines de ms. */
const LYRICS_LEAD_SEC = 0.4;
/** Temps laissé au rendu du raccord entre la décision et le point de coupe (s). */
const MIX_PREP_SEC = 8;
/** Séparation de la voix de A (≈ 10 s de calcul) seulement si le point de coupe est assez loin (s). */
const MIX_STEMS_MIN_SEC = 30;
/** B est lancé (ffmpeg, mis en tampon) peu avant le point de coupe (s). */
const MIX_ARM_SEC = 6;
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
  /** Position de B (s) jusqu'à laquelle le raccord encodé est joué, après une transition de DJ. */
  transitionUntil?: number;
  /** Lecture de l'instrumental (karaoké sans la voix). */
  instrumental?: boolean;
}

/**
 * Enchaînement de DJ du morceau courant vers le suivant. Étapes : plan (dès que les deux fichiers et analyses
 * sont là), rendu du raccord, lancement de B peu avant la coupe, bascule au temps près.
 */
interface DjTransition {
  from: Session;
  item: QueueItem;
  plan?: MixPlan;
  /** Raccord rendu, avec ce qu'il faut pour relire B ensuite. */
  mix?: { packets: Buffer[]; fileB: string; decision: Decision; bitrateKbps: number; skipsB?: SkipPlan };
  /** B lancé, prêt à prendre le relais. */
  ready?: { start: ReturnType<typeof createSplicedPlayable<QueueItem>>['start']; kill: () => void };
  busy?: boolean;
  /** Pas de nouvel essai de préparation avant (ms). */
  retryAt: number;
  timer?: NodeJS.Timeout;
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
  private dj?: DjTransition;
  /** Radio : morceau suivant choisi dès le début du morceau courant, pour qu'il soit téléchargé, analysé et mixé. */
  private radioAhead?: QueueItem;
  /** Choix d'avance en cours (advance() l'attend plutôt que d'en relancer un). */
  private radioPick?: Promise<QueueItem | undefined>;
  /** Choix d'avance raté (rien trouvé, YouTube Music indisponible) : nouvel essai à partir de cet instant. */
  private radioRetryAt = 0;
  /** Battle en cours entre deux membres. */
  battle?: battle.BattleState;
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
  /** Analyse terminée pour le morceau en cours ou le suivant : ligne DJ à jour sans attendre. */
  private readonly onAnalysis = (pageUrl: string) => {
    if (pageUrl !== this.current?.item.pageUrl && pageUrl !== this.upNext()?.pageUrl) return;
    // Le DJ attendait peut-être cette analyse : il peut préparer l'enchaînement tout de suite.
    if (this.dj && !this.dj.plan) this.dj.retryAt = 0;
    this.refreshPanel();
  };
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
    analysisEvents.on('done', this.onAnalysis);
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

  /** Prochain morceau : tête de file, sinon celui que la radio a déjà choisi. */
  upNext(): QueueItem | undefined {
    return this.queue[0] ?? this.radioAhead;
  }

  /** Le prochain morceau vient de la radio (pas encore dans la file). */
  get nextIsRadio(): boolean {
    return !this.queue.length && Boolean(this.radioAhead);
  }

  /** État du mode DJ pour le panneau : analyses du morceau courant et du suivant, enchaînement prévu. */
  djInfo(): DjInfo {
    const s = this.current;
    const cur = s?.item.pageUrl ? getAnalysis(s.item.pageUrl) : undefined;
    const nextItem = this.upNext();
    const next = nextItem?.pageUrl ? getAnalysis(nextItem.pageUrl) : undefined;
    const failed = Boolean(s?.item.pageUrl && analysisFailed(s.item.pageUrl));
    const plan = this.dj && this.dj.from === s && this.dj.item === nextItem && this.dj.mix ? this.dj.plan : undefined;
    return {
      analysis: analysisEnabled(),
      transitions: store.guildSettings(this.guildId).transitions && cacheEnabled(),
      cur,
      next,
      hasNext: Boolean(nextItem),
      failed,
      plan,
      mixing: Boolean(s?.transitionUntil),
    };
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

  // ------------------------------------------------------------------ mode Soirée

  /**
   * Réordonne la file selon l'arc choisi. Les morceaux pas encore analysés sont mis en cache et
   * analysés en arrière-plan (une nouvelle commande les placera mieux) ; ils restent jouables.
   */
  soiree(arc: SoireeArc, totalSec?: number): { analysed: number; total: number } {
    const tracks = this.queue.map((it) => {
      const an = it.pageUrl ? getAnalysis(it.pageUrl) : undefined;
      return { id: it.id, durationSec: it.meta.durationSec, bpm: an?.bpm, energy: an?.energy, key: an?.key, requesterId: it.requesterId };
    });
    const order = planSoiree(tracks, arc, totalSec);
    const byId = new Map(this.queue.map((it) => [it.id, it]));
    this.queue.splice(0, this.queue.length, ...order.map((id) => byId.get(id)!));
    this.queueChanged();
    const missing = this.queue.filter((it) => !(it.pageUrl && getAnalysis(it.pageUrl))).slice(0, 15);
    void (async () => {
      for (const it of missing) {
        try {
          const stream = await prepareItem(it);
          if (it.pageUrl) await ensureCached(it.pageUrl, stream);
        } catch {
          /* morceau introuvable : il sera signalé à la lecture */
        }
      }
    })();
    this.note(`🎉 Mode Soirée · ${ARC_LABEL[arc]} · ${tracks.length - missing.length}/${tracks.length} morceaux analysés`);
    return { analysed: tracks.filter((t) => t.energy !== undefined).length, total: tracks.length };
  }

  // ------------------------------------------------------------------ battle

  startBattle(a: battle.Fighter, b: battle.Fighter, rounds: number): battle.BattleState {
    this.battle = battle.newBattle(a, b, rounds);
    this.refreshPanel();
    return this.battle;
  }

  endBattle(): void {
    this.battle = undefined;
    this.refreshPanel();
  }

  /** Le morceau choisi passe en tête de file. Retourne le motif d'un refus. */
  battlePick(userId: string, item: QueueItem): string | undefined {
    const st = this.battle;
    if (!st) return 'Aucune battle en cours.';
    const no = battle.pickRefusal(st, userId);
    if (no) return no;
    const side = st.turn;
    const round = st.picks.filter((p) => p.side === side).length + 1;
    item.requestedBy = `⚔️ Battle · manche ${round}/${st.rounds} · ${st[side].name}`;
    battle.recordPick(st, item.id, item.meta.title);
    // Après les choix de battle déjà en attente, devant le reste de la file.
    const pending = this.queue.findIndex((it) => !battle.findPick(st, it.id));
    if (pending < 0) this.enqueue([item], { keepOrder: true });
    else {
      this.queue.splice(pending, 0, item);
      this.enqueue([], { keepOrder: true });
    }
    return undefined;
  }

  battleVote(userId: string, v: 1 | -1): string {
    const st = this.battle;
    const it = this.current?.item;
    if (!st || !it) return 'Aucune battle en cours.';
    switch (battle.castVote(st, it.id, userId, v)) {
      case 'self':
        return 'Pas de vote pour ton propre choix 😉';
      case 'unknown':
        return 'Ce morceau ne fait pas partie de la battle.';
      case 'closed':
        return 'Ce choix est déjà noté.';
      default:
        this.refreshPanel();
        return v > 0 ? '🔥 Vote enregistré : validé !' : '💤 Vote enregistré : bof.';
    }
  }

  /** Choix de battle en cours de lecture (pour le panneau). */
  battlePickNow(): battle.BattlePick | undefined {
    const it = this.current?.item;
    return this.battle && it ? battle.findPick(this.battle, it.id) : undefined;
  }

  /** Fin d'un morceau : note le choix de battle correspondant et annonce le résultat. */
  private closeBattlePick(item: QueueItem, prev: QueueItem | undefined, startedAt: number): void {
    const st = this.battle;
    if (!st || !battle.findPick(st, item.id)) return;
    const key = store.trackKey(item);
    const reactions = store.reactionsFor(this.guildId, key).filter((r) => r.createdAt >= startedAt).length;
    const anA = prev?.pageUrl ? getAnalysis(prev.pageUrl) : undefined;
    const anB = item.pageUrl ? getAnalysis(item.pageUrl) : undefined;
    const pick = battle.closePick(st, item.id, {
      reactions,
      tempoGap: anA && anB ? tempoGap(anA.bpm, anB.bpm) : undefined,
      keyMatch: anA?.key && anB?.key ? keyCompatibility(anA.key, anB.key) : undefined,
    });
    if (!pick) return;
    const t = battle.totals(st);
    void this.say(`⚔️ **${st[pick.side].name}** marque **${pick.score}** pts avec « ${pick.title} » · ${st.a.name} ${t.a} – ${t.b} ${st.b.name}`);
    if (battle.battleOver(st)) {
      const w = battle.winner(st);
      void this.say(w ? `🏆 **${w.name}** remporte la battle (${t.a} – ${t.b}) !` : `🤝 Égalité parfaite (${t.a} – ${t.b}) !`);
      this.battle = undefined;
    } else if (!battle.pickRefusal(st, st[st.turn].id)) {
      void this.say(`⚔️ À **${st[st.turn].name}** de choisir : \`/battle choisir\``);
    }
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
    const changed = mode !== this.settings.radio;
    this.settings.radio = mode;
    store.updateGuildSettings(this.guildId, { radio: mode });
    // Le choix d'avance dépend du mode : on le refait (ou on l'oublie si la radio s'arrête).
    if (changed && this.radioAhead) {
      this.radioAhead = undefined;
      this.queueChanged();
    }
    if (mode !== 'off' && !this.current && !this.advancing && !this.game) void this.advance();
    else {
      this.pickRadioAhead();
      this.refreshPanel();
    }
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
    // Karaoké sans la voix : on passe de la version originale à l'instrumental (et inversement).
    const s = this.current;
    if (s && !s.clip && store.guildSettings(this.guildId).karaokeNoVocals && stemsEnabled() && on !== Boolean(s.instrumental)) {
      void this.restartAt(this.elapsedSec());
    }
    this.refreshPanel();
  }

  elapsedSec(): number {
    const s = this.current;
    return s ? Math.max(0, s.startOffsetSec + s.handle.resource.playbackDuration / 1000) : 0;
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
    analysisEvents.off('done', this.onAnalysis);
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
    this.radioAhead = undefined;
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
  async playClip(item: QueueItem, startSec: number, opts: { inputFile?: string } = {}): Promise<void> {
    const s = await this.createSession(item, startSec, { clip: true, inputFile: opts.inputFile });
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

  private async createSession(
    item: QueueItem,
    seekSec: number,
    opts: { forceRefresh?: boolean; clip?: boolean; fresh?: boolean; inputFile?: string } = {},
  ): Promise<Session> {
    const stream = await prepareItem(item, { forceRefresh: opts.forceRefresh });
    let skips: SkipPlan | undefined;
    const vid = videoIdFrom(item.pageUrl);
    if (!opts.clip && vid && store.guildSettings(this.guildId).sponsorblock) {
      skips = planSkips(await offtopicSegments(vid), item.meta.durationSec);
      // Intro parlée du clip : on démarre directement après (seulement en début de morceau).
      if (opts.fresh && seekSec < skips.startAt) seekSec = skips.startAt;
    }
    // Karaoké sans la voix : instrumental complet s'il est prêt, sinon on le prépare pour la suite.
    let inputFile = opts.inputFile;
    let instrumental = false;
    if (!inputFile && !opts.clip && this.settings.karaoke && item.pageUrl && stemsEnabled() && store.guildSettings(this.guildId).karaokeNoVocals) {
      const st = cachedStems(item.pageUrl, 0, 0);
      if (st) {
        inputFile = st.noVocals;
        instrumental = true;
      } else void this.prepareInstrumental(item, stream);
    }
    const decision = decide({
      // Un fichier imposé (stems FLAC) est toujours encodé une fois.
      acodec: inputFile ? 'flac' : stream.acodec,
      volume: this.settings.volume,
      qualityMode: this.settings.mode,
      loudness: cache.getLoudness(item.pageUrl!),
      targetLufs: config.audio.targetLufs,
    });
    const bitrateKbps = pickBitrateKbps({ guildKbps: this.settings.bitrateKbps, channelBitrate: this.voice?.bitrate });
    const handle = createPlayable({ stream, seekSec: opts.inputFile ? 0 : seekSec, decision, bitrateKbps, pageUrl: item.pageUrl, inputFile }, item);
    return { item, handle, decision, bitrateKbps, startOffsetSec: seekSec, retried: false, clip: opts.clip, skips, skipped: new Set(), instrumental };
  }

  /** Sépare tout le morceau en arrière-plan, puis bascule sur l'instrumental s'il joue toujours. */
  private async prepareInstrumental(item: QueueItem, stream: Awaited<ReturnType<typeof prepareItem>>): Promise<void> {
    const file = await ensureCached(item.pageUrl!, stream);
    if (!file) return;
    if (this.current?.item === item) this.note('🎤 Préparation de l’instrumental (environ 1 min)…');
    const st = await separate(item.pageUrl!, file, 0, 0);
    const s = this.current;
    if (st && s?.item === item && !s.instrumental && this.settings.karaoke) {
      this.note('🎤 Karaoké sans la voix');
      await this.restartAt(this.elapsedSec());
    }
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
    // Mesure de loudness du morceau courant pour les prochaines écoutes (cache), puis analyse en priorité :
    // c'est elle qui donne au DJ son point de sortie.
    const { pageUrl, stream } = s.item;
    if (pageUrl && stream && !s.clip) {
      const cached = this.settings.mode !== 'pure' && !cache.getLoudness(pageUrl) ? measureLoudness(pageUrl, stream).then(() => undefined) : ensureCached(pageUrl, stream);
      void cached
        .then(() => {
          const file = cachedFile(pageUrl, stream.acodec);
          if (file && !getAnalysis(pageUrl)) startAnalysis(pageUrl, file, true);
        })
        .catch(() => {});
    }
    this.pickRadioAhead();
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
        // Choix d'avance de la radio presque prêt (morceau passé tôt) : on l'attend, il est déjà lancé.
        if (!this.queue.length && !this.radioAhead && this.radioPick) await this.radioPick;
        const pre = this.preloaded;
        this.preloaded = undefined;
        let item = this.queue.shift();
        if (!item && this.radioAhead) {
          item = this.radioAhead;
          this.radioAhead = undefined;
        }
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
      this.closeBattlePick(s.item, this.history.at(-1), Date.now() - played * 1000);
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

  /**
   * Radio : choisit le morceau suivant dès maintenant (et non à la fin du morceau courant), pour que le
   * DJ ait le temps de le télécharger, de l'analyser et de préparer l'enchaînement.
   */
  private pickRadioAhead(): void {
    const s = this.current;
    if (!s || s.clip || this.game || this.destroyed || this.settings.radio === 'off' || this.queue.length || this.radioAhead || this.radioPick) return;
    if (Date.now() < this.radioRetryAt) return;
    const mode = this.settings.radio;
    const pick = this.radioNext().catch((e: Error) => {
      console.warn(`[radio] ${e.message}`);
      return undefined;
    });
    this.radioPick = pick;
    void pick.then((item) => {
      this.radioPick = undefined;
      if (this.destroyed || this.game) return;
      // Rien trouvé : onTick retentera un peu plus tard, avant la fin du morceau.
      if (!item) return void (this.radioRetryAt = Date.now() + RADIO_RETRY_SEC * 1000);
      this.radioRetryAt = 0;
      // Mode changé entre-temps : ce choix ne correspond plus, on en refait un. File remplie : il ne sert plus.
      if (this.settings.radio !== mode) return this.pickRadioAhead();
      if (this.queue.length || this.radioAhead) return;
      // Un morceau passé entre-temps ne rend pas le choix caduc : il reste le suivant de la radio.
      this.radioAhead = item;
      if (this.current) this.queueChanged();
    });
  }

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

  /** Contexte de score : ce que le serveur a aimé, ce qui a bien suivi le morceau courant, tempo et tonalité. */
  private scoreContext(cands: Array<Candidate & { pageUrl?: string }>): ScoreContext {
    const last = this.current?.item ?? this.history.at(-1);
    const urls = new Map(cands.map((c) => [c.key, c.pageUrl]));
    const ref = last?.pageUrl ? getAnalysis(last.pageUrl) : undefined;
    const other = (k: string) => {
      const u = urls.get(k);
      return u ? getAnalysis(u) : undefined;
    };
    return {
      tracks: store.trackTallies(this.guildId, cands.map((c) => c.key)),
      artists: store.artistTallies(this.guildId, cands.flatMap((c) => (c.artist ? [c.artist] : []))),
      followed: last ? store.followers(this.guildId, store.trackKey(last)) : new Map(),
      recent: this.recentKeys(),
      tempoGap: ref ? (k) => { const a = other(k); return a ? tempoGap(ref.bpm, a.bpm) : undefined; } : undefined,
      keyMatch: ref?.key ? (k) => { const a = other(k); return a?.key ? keyCompatibility(ref.key!, a.key) : undefined; } : undefined,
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
    const refProfile = this.profileOf(ref?.pageUrl);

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
      sim: similarity({ videoId: videoIdFrom(v.track.pageUrl), artist: v.track.meta.artist, profile: this.profileOf(v.track.pageUrl) }, hood, refProfile),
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
        sim: similarity({ videoId: r.videoId, artist: r.artists.join(', '), profile: this.profileOf(musicUrl(r.videoId)) }, hood, refProfile),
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

  /** Tempo et énergie d'un morceau déjà analysé. */
  private profileOf(pageUrl: string | undefined): Profile | undefined {
    const a = pageUrl ? getAnalysis(pageUrl) : undefined;
    return a ? { bpm: a.bpm, energy: a.energy } : undefined;
  }

  /** Parmi les morceaux proches selon YouTube Music, celui que le salon a le plus de chances d'aimer (et qui va avec). */
  private async bestRelated(videoId: string, recent: Set<string>): Promise<QueueItem | undefined> {
    const rel = await this.relatedOf(videoId);
    const hood = neighborhood(undefined, rel);
    const refProfile = this.profileOf(musicUrl(videoId)) ?? this.profileOf(this.current?.item.pageUrl);
    const cands = rel
      .filter((r) => !recent.has(musicUrl(r.videoId)))
      .map((r) => {
        const sim = similarity({ videoId: r.videoId, profile: this.profileOf(musicUrl(r.videoId)) }, hood, refProfile);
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

  // ------------------------------------------------------------------ transitions de DJ

  private cancelTransition(): void {
    if (!this.dj) return;
    clearTimeout(this.dj.timer);
    this.dj.ready?.kill();
    this.dj = undefined;
  }

  /**
   * À chaque tick : prépare l'enchaînement dès que possible (le point de sortie peut être bien avant la fin,
   * au début de l'outro), lance B peu avant la coupe, puis programme la bascule au temps près.
   */
  private djTick(s: Session, elapsed: number, end: number): void {
    const next = this.upNext();
    const on = Boolean(next) && this.settings.loop !== 'track' && !this.game && cacheEnabled() && store.guildSettings(this.guildId).transitions;
    if (this.dj && (!on || this.dj.from !== s || this.dj.item !== next)) this.cancelTransition();
    if (!on || !next) return;
    this.dj ??= { from: s, item: next, retryAt: 0 };
    const dj = this.dj;
    if (!dj.plan || !dj.mix) {
      if (!dj.busy && Date.now() >= dj.retryAt) void this.prepareTransition(dj, elapsed, end);
      return;
    }
    const wait = dj.plan.cutA - elapsed;
    // Coupe ratée (pause, machine à la peine) : on refait un plan plus loin dans le morceau.
    if (wait < -0.5) {
      console.warn(`[dj ${this.guildId}] point de coupe manqué (${wait.toFixed(1)} s), nouveau plan`);
      return this.cancelTransition();
    }
    if (!dj.ready && wait <= MIX_ARM_SEC) {
      const m = dj.mix;
      dj.ready = createSplicedPlayable({ transition: m.packets, fileB: m.fileB, resumeSec: dj.plan.resumeB, decision: m.decision, bitrateKbps: m.bitrateKbps }, dj.item);
    }
    if (dj.ready && !dj.timer && wait <= 1) dj.timer = setTimeout(() => this.spliceNow(dj), Math.max(0, wait * 1000));
  }

  /** Choisit l'enchaînement (technique, points de sortie et d'entrée) et rend le raccord. */
  private async prepareTransition(dj: DjTransition, elapsed: number, end: number): Promise<void> {
    dj.busy = true;
    const later = (sec: number) => (dj.retryAt = Date.now() + sec * 1000);
    try {
      const a = dj.from.item;
      const b = dj.item;
      // B pas encore résolu ou téléchargé (prefetchNext s'en charge) : on repassera.
      const fileA = a.pageUrl && a.stream ? cachedFile(a.pageUrl, a.stream.acodec) : undefined;
      const fileB = b.pageUrl && b.stream ? cachedFile(b.pageUrl, b.stream.acodec) : undefined;
      if (!fileA || !fileB || !b.stream) return void later(2);

      // Analyses : on les attend tant qu'il reste de la marge, sinon on enchaîne sans (fondu).
      const anA = getAnalysis(a.pageUrl!);
      const anB = getAnalysis(b.pageUrl!);
      if (analysisEnabled()) {
        for (const [an, url, file] of [[anA, a.pageUrl!, fileA], [anB, b.pageUrl!, fileB]] as const) {
          if (!an && !analysisFailed(url) && !analysisPending(url)) startAnalysis(url, file, true);
        }
        const waiting = (!anA && !analysisFailed(a.pageUrl!)) || (!anB && !analysisFailed(b.pageUrl!));
        if (waiting && end - elapsed > 30) return void later(5);
      }

      const sponsor = store.guildSettings(this.guildId).sponsorblock;
      const vidB = videoIdFrom(b.pageUrl);
      const skipsB = sponsor && vidB ? planSkips(await offtopicSegments(vidB).catch(() => []), b.meta.durationSec) : undefined;
      const plan = planMix({ a: anA, b: anB, aEndSec: end, aNowSec: elapsed + MIX_PREP_SEC, bStartSec: skipsB?.startAt, bDurationSec: b.meta.durationSec });
      if (!plan) return void later(5);

      const decision = decide({
        acodec: b.stream.acodec,
        volume: this.settings.volume,
        qualityMode: this.settings.mode,
        loudness: cache.getLoudness(b.pageUrl!),
        targetLufs: config.audio.targetLufs,
      });
      const bitrateKbps = pickBitrateKbps({ guildKbps: this.settings.bitrateKbps, channelBitrate: this.voice?.bitrate });
      // Mix calé : voix de A retirée pendant l'entrée de B, si la séparation est disponible et qu'on a le temps.
      const stemsA =
        plan.style === 'blend' && stemsEnabled() && plan.cutA - elapsed > MIX_STEMS_MIN_SEC ? await separate(a.pageUrl!, fileA, plan.cutA, plan.lenA + 1) : undefined;
      if (this.dj !== dj) return;
      const packets = await renderTransition(plan, fileA, fileB, { gainA: dj.from.decision.gainDb, gainB: decision.gainDb, bitrateKbps, stemsA });
      if (this.dj !== dj) return;
      dj.plan = plan;
      dj.mix = { packets, fileB, decision, bitrateKbps, skipsB };
      console.log(`[dj ${this.guildId}] ${plan.style}${plan.bars ? ` ${plan.bars} mesures` : ''} : A ${fmtTime(plan.cutA)} → B ${fmtTime(plan.entryB)} (« ${b.meta.title} »)`);
      this.refreshPanel();
    } catch (e) {
      console.warn(`[dj ${this.guildId}] raccord impossible : ${(e as Error).message}`);
      later(15);
    } finally {
      dj.busy = false;
    }
  }

  /** Bascule au point de coupe : A (copié) laisse place au raccord puis à B (copié), sans passer par Idle. */
  private spliceNow(dj: DjTransition): void {
    const s = this.current;
    if (this.dj !== dj || s !== dj.from || this.upNext() !== dj.item || this.paused || !dj.ready || !dj.plan || !dj.mix) return this.cancelTransition();
    this.dj = undefined;
    const skip = packetsToSkip(this.elapsedSec() - dj.plan.cutA);
    const handle = dj.ready.start(skip);
    const next: Session = {
      item: dj.item,
      handle,
      decision: dj.mix.decision,
      bitrateKbps: dj.mix.bitrateKbps,
      // Position de B au début du raccord (négative pendant la mesure d'écho de A, avant l'entrée de B).
      startOffsetSec: dj.plan.resumeB - mixDuration(dj.plan) + skip * 0.02,
      retried: false,
      skips: dj.mix.skipsB,
      skipped: new Set(),
      transitionUntil: dj.plan.resumeB,
    };
    // Même suite qu'une fin de morceau normale (statistiques, historique, boucle de file).
    s.cut = true;
    this.recordCurrent(s);
    this.closeBattlePick(s.item, this.history.at(-1), Date.now() - s.handle.resource.playbackDuration);
    this.history.push(s.item);
    if (this.history.length > HISTORY_SIZE) this.history.shift();
    if (this.settings.loop === 'queue') this.queue.push(s.item);
    if (this.queue[0] === dj.item) this.queue.shift();
    else this.radioAhead = undefined;
    this.dropPreloaded();
    this.play(next);
    s.handle.kill();
  }

  // ------------------------------------------------------------------ préchargement

  private queueChanged(): void {
    // Des morceaux attendent dans la file : le choix d'avance de la radio passe après eux, il sera refait.
    if (this.queue.length && this.radioAhead) this.radioAhead = undefined;
    if (this.preloaded && this.preloaded.item !== this.upNext()) this.dropPreloaded();
    if (this.dj && this.dj.item !== this.upNext()) this.cancelTransition();
    this.prefetchNext();
    this.refreshPanel();
    this.scheduleSessionSave();
  }

  /** Prépare le prochain morceau (association Spotify, URL, loudness, SponsorBlock) pendant la lecture. */
  private prefetchNext(): void {
    const next = this.upNext();
    if (!next || this.game) return;
    void prepareItem(next)
      .then(async (stream): Promise<void> => {
        const vid = videoIdFrom(next.pageUrl);
        if (vid && store.guildSettings(this.guildId).sponsorblock) void offtopicSegments(vid);
        if (!next.pageUrl) return;
        // La mesure de loudness passe par le cache : un seul téléchargement sert la mesure et la lecture.
        if (this.settings.mode !== 'pure') await measureLoudness(next.pageUrl, stream);
        else await ensureCached(next.pageUrl, stream);
        // Analyse du suivant en priorité (déjà faite ou en cours : rien n'est relancé).
        const file = cachedFile(next.pageUrl, stream.acodec);
        if (file && !getAnalysis(next.pageUrl)) startAnalysis(next.pageUrl, file, true);
      })
      .catch((e: Error) => console.warn(`[dj] préparation du morceau suivant impossible : ${e.message}`));
  }

  /** Démarre yt-dlp/ffmpeg pour le morceau suivant juste avant la fin : enchaînement sans blanc. */
  private async preloadNext(): Promise<void> {
    if (this.settings.loop === 'track' || this.game) return;
    const next = this.upNext();
    if (!next || this.preloaded || this.preloading) return;
    this.preloading = true;
    try {
      const start = next.startAtSec ?? 0;
      const s = await this.createSession(next, start, { fresh: start === 0 });
      if (this.upNext() === next && !this.destroyed) {
        delete next.startAtSec;
        this.preloaded = s;
      } else s.handle.kill();
    } catch {
      /* sera retenté normalement dans advance() */
    } finally {
      this.preloading = false;
    }
  }

  /** Abandonne ce qui était préparé pour le morceau suivant (préchargement, transition de DJ). */
  private dropPreloaded(): void {
    this.cancelTransition();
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
    const end = s.skips?.endAt ?? dur ?? (s.item.pageUrl ? getAnalysis(s.item.pageUrl)?.durationSec : undefined);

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

    // Radio : le choix d'avance a pu échouer ou être annulé (changement de mode) ; on le refait tant qu'il manque.
    this.pickRadioAhead();
    if (end && end - elapsed <= PRELOAD_BEFORE_END_SEC) void this.preloadNext();
    if (end) this.djTick(s, elapsed, end);
    if (s.transitionUntil && elapsed >= s.transitionUntil) {
      s.transitionUntil = undefined;
      this.refreshPanel();
    }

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
export function coverUrl(it: QueueItem): string | undefined {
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
