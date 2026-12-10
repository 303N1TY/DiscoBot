/**
 * Blind test : extraits de quelques secondes, 4 propositions en boutons, points selon la vitesse.
 * Pas besoin de lire les messages (aucun intent privilégié) : tout passe par les boutons.
 * La musique en cours est mise de côté pendant la partie et reprend à la fin.
 */
import { randomUUID } from 'node:crypto';
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MessageFlags,
  SectionBuilder,
  SeparatorSpacingSize,
  TextDisplayBuilder,
  ThumbnailBuilder,
  type ButtonInteraction,
  type Message,
  type MessageActionRowComponentBuilder,
  type SendableChannels,
} from 'discord.js';
import { ensureCached } from '../audio/filecache.js';
import { separate, stemsEnabled } from '../audio/stems.js';
import type { SavedTrack } from '../cache/db.js';
import { addBlindtestResult, trackKey } from '../cache/store.js';
import { activityEnabled } from '../config.js';
import { coverUrl, type GuildPlayer } from '../player/GuildPlayer.js';
import { prepareItem } from '../sources/resolve.js';
import type { QueueItem } from '../types.js';
import { esc, truncate } from '../util/format.js';

const COLOR = 0xeb459e;
const REVEAL_MS = 6000;
const NUMBERS = ['1️⃣', '2️⃣', '3️⃣', '4️⃣'];
export const MIN_POOL = 4;

interface Answer {
  /** Proposition choisie (-1 : réponse tapée et fausse). */
  choice: number;
  name: string;
  /** ms depuis le début de l'extrait. */
  after: number;
  /** Réponse tapée sur l'écran sans avoir affiché les propositions (bonus). */
  typed?: string;
}

interface Round {
  index: number;
  track: QueueItem;
  choices: SavedTrack[];
  correct: number;
  startedAt: number;
  answers: Map<string, Answer>;
  message?: Message;
  done: boolean;
  /** Personnes qui ont affiché les propositions sur l'écran (plus de bonus « saisie libre »). */
  peeked: Set<string>;
  results?: RoundResult[];
}

interface RoundResult {
  userId: string;
  name: string;
  points: number;
  after: number;
  typed: boolean;
  first: boolean;
}

export type GamePhase = 'intro' | 'loading' | 'playing' | 'reveal' | 'end';

/** Ce que voit une personne sur l'écran de l'Activity. */
export interface GameView {
  id: string;
  hostId: string;
  round: number;
  total: number;
  clipSec: number;
  phase: GamePhase;
  /** Heure serveur (ms) de fin de la manche en cours. */
  endsAt?: number;
  choices?: { title: string; artist?: string }[];
  answers: number;
  me: { choice?: number; typed?: string; peeked: boolean; answered: boolean; result?: { correct: boolean; points: number } };
  reveal?: { correct: number; title: string; artist?: string; cover?: string; results: Omit<RoundResult, 'userId'>[]; wrong: number };
  board: { id: string; name: string; points: number; found: number }[];
  stopped: boolean;
}

/** Bonus d'une bonne réponse tapée sans regarder les propositions. */
export const TYPED_BONUS = 300;

interface Score {
  name: string;
  points: number;
  found: number;
}

const games = new Map<string, BlindTest>();
/** Parties tout juste terminées (podium sur l'écran). */
const finished = new Map<string, BlindTest>();

export function getGame(guildId: string): BlindTest | undefined {
  return games.get(guildId);
}

/** Partie en cours, ou terminée depuis moins d'une minute (pour l'écran). */
export function getScreenGame(guildId: string): BlindTest | undefined {
  return games.get(guildId) ?? finished.get(guildId);
}

/** Titre « normalisé » : deux versions du même morceau ne doivent pas être proposées ensemble. */
export function normTitle(t: SavedTrack): string {
  return t.meta.title
    .toLowerCase()
    .replace(/\s*[([][^)\]]*[)\]]/g, '')
    .replace(/\s+-\s+.*$/, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function simplify(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .replace(/\s*[([][^)\]]*[)\]]/g, '')
    .replace(/\s+-\s+.*$/, '')
    .replace(/\b(feat|ft)\b.*$/, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/^(the|le|la|les|l|el|los|las|die|der|das) /, '')
    .trim();
}

function levenshtein(a: string, b: string): number {
  const prev = Array.from({ length: b.length + 1 }, (_, k) => k);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0]!;
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j]!;
      prev[j] = Math.min(prev[j]! + 1, prev[j - 1]! + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length]!;
}

/** Réponse tapée : tolère accents, casse, article, « (Remastered) » et une faute de frappe toutes les 6 lettres. */
export function matchGuess(guess: string, title: string): boolean {
  const g = simplify(guess);
  const t = simplify(title);
  if (!g || !t) return false;
  if (g === t) return true;
  if (g.replace(/ /g, '') === t.replace(/ /g, '')) return true;
  const dist = levenshtein(g, t);
  return t.length >= 6 && dist <= Math.floor(t.length / 6);
}

/** Morceaux utilisables : distincts, avec une source, des titres différents. */
export function cleanPool(tracks: SavedTrack[]): SavedTrack[] {
  const seenKey = new Set<string>();
  const seenTitle = new Set<string>();
  const out: SavedTrack[] = [];
  for (const t of tracks) {
    const k = trackKey(t);
    const n = normTitle(t);
    if (!n || seenKey.has(k) || seenTitle.has(n) || (!t.pageUrl && !t.spotify)) continue;
    seenKey.add(k);
    seenTitle.add(n);
    out.push(t);
  }
  return out;
}

function shuffled<T>(a: T[]): T[] {
  const b = [...a];
  for (let k = b.length - 1; k > 0; k--) {
    const j = Math.floor(Math.random() * (k + 1));
    [b[k], b[j]] = [b[j]!, b[k]!];
  }
  return b;
}

/** Points : 500 pour une bonne réponse + jusqu'à 500 selon la rapidité. */
export function pointsFor(afterMs: number, clipMs: number): number {
  const speed = Math.max(0, 1 - afterMs / clipMs);
  return 500 + Math.round(500 * speed);
}

const text = (s: string) => new TextDisplayBuilder().setContent(s);

export class BlindTest {
  readonly id = randomUUID().slice(0, 8);
  private readonly scores = new Map<string, Score>();
  private readonly order: SavedTrack[];
  private round?: Round;
  private stopped = false;
  private timer?: NodeJS.Timeout;
  private editTimer?: NodeJS.Timeout;
  private readonly prepared = new Map<number, Promise<unknown>>();
  /** Début de l'extrait et voix séparée, préparés à l'avance pour les manches a cappella. */
  private readonly starts = new Map<number, number>();
  private readonly vocals = new Map<number, string>();
  private phase: GamePhase = 'intro';

  constructor(
    readonly guildId: string,
    private readonly player: GuildPlayer,
    private readonly channel: SendableChannels,
    private readonly pool: SavedTrack[],
    readonly rounds: number,
    private readonly clipSec: number,
    readonly hostId: string,
    /** Manches a cappella : on n'entend que la voix (séparation de pistes). */
    readonly acapella = false,
  ) {
    this.order = shuffled(pool).slice(0, rounds);
  }

  static start(opts: ConstructorParameters<typeof BlindTest>): BlindTest {
    const g = new BlindTest(...opts);
    finished.delete(g.guildId);
    games.set(g.guildId, g);
    void g.run();
    return g;
  }

  /** Extrait pris entre 25 % et 45 % du morceau (le refrain est souvent là), sans dépasser 75 s. */
  private clipStart(it: QueueItem): number {
    const dur = it.meta.durationSec ?? 180;
    return Math.max(0, Math.min(75, dur * (0.25 + Math.random() * 0.2), dur - this.clipSec - 3));
  }

  private item(t: SavedTrack): QueueItem {
    return { id: randomUUID(), requestedBy: '🎯 Blind test', meta: { ...t.meta }, pageUrl: t.pageUrl, spotify: t.spotify };
  }

  /** Prépare (association Spotify, extraction) le morceau d'une manche à l'avance. */
  private prepare(i: number, it: QueueItem): Promise<unknown> {
    let p = this.prepared.get(i);
    if (!p) {
      p = prepareItem(it)
        .then(async (stream) => {
          if (!this.acapella || !stemsEnabled() || !it.pageUrl) return stream;
          const start = this.clipStart(it);
          this.starts.set(i, start);
          const file = await ensureCached(it.pageUrl, stream);
          const st = file ? await separate(it.pageUrl, file, start, this.clipSec + 1) : undefined;
          if (st) this.vocals.set(i, st.vocals);
          return stream;
        })
        .catch((e: unknown) => e);
      this.prepared.set(i, p);
    }
    return p;
  }

  private async run(): Promise<void> {
    this.player.beginGame('Blind test en cours');
    await this.channel
      .send({
        components: [
          new ContainerBuilder()
            .setAccentColor(COLOR)
            .addTextDisplayComponents(
              text(
                [
                  '## 🎯 Blind test',
                  `**${this.order.length} manches** · extraits de ${this.clipSec} s · 4 propositions`,
                  '-# Une seule réponse par manche. Bonne réponse : 500 pts + jusqu’à 500 pts selon ta rapidité. Il faut être dans le salon vocal.',
                  activityEnabled() ? `-# 🖥️ Sur l’écran : tape le titre sans regarder les propositions pour +${TYPED_BONUS} pts.` : undefined,
                  '',
                  '⏳ Première manche dans quelques secondes…',
                ]
                  .filter((l) => l !== undefined)
                  .join('\n'),
              ),
            )
            .addActionRowComponents(
              ...(activityEnabled()
                ? [
                    new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
                      new ButtonBuilder().setCustomId('player:screen').setEmoji('🖥️').setLabel('Jouer sur l’écran').setStyle(ButtonStyle.Primary),
                    ),
                  ]
                : []),
            ),
        ],
        flags: MessageFlags.IsComponentsV2,
        allowedMentions: { parse: [] },
      })
      .catch(() => {});

    const items = this.order.map((t) => this.item(t));
    for (let i = 0; i < items.length && !this.stopped; i++) {
      if (this.player.isDestroyed) break;
      const it = items[i]!;
      this.phase = 'loading';
      this.changed();
      const ready = await this.prepare(i, it);
      if (items[i + 1]) void this.prepare(i + 1, items[i + 1]!);
      if (ready instanceof Error) {
        await this.channel.send({ content: `-# ⏭️ Manche passée : **${esc(it.meta.title)}** est introuvable.`, allowedMentions: { parse: [] } }).catch(() => {});
        continue;
      }
      try {
        await this.playRound(i, it);
      } catch (e) {
        console.warn(`[blindtest] ${(e as Error).message}`);
        await this.channel.send({ content: `-# ⚠️ Manche ${i + 1} annulée : ${(e as Error).message}`, allowedMentions: { parse: [] } }).catch(() => {});
      }
    }
    await this.finish();
  }

  private async playRound(i: number, it: QueueItem): Promise<void> {
    const t = this.order[i]!;
    const decoys = shuffled(this.pool.filter((p) => normTitle(p) !== normTitle(t))).slice(0, 3);
    const choices = shuffled([t, ...decoys]);
    const round: Round = { index: i, track: it, choices, correct: choices.indexOf(t), startedAt: 0, answers: new Map(), done: false, peeked: new Set() };
    this.round = round;

    const start = this.starts.get(i) ?? this.clipStart(it);
    // A cappella : la voix seule si la séparation a abouti, sinon l'extrait normal.
    await this.player.playClip(it, start, { inputFile: this.vocals.get(i) });
    if (this.stopped) return;
    round.startedAt = Date.now();
    this.phase = 'playing';
    this.changed();
    round.message = await this.channel.send({ ...this.renderRound(round), flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } });

    await new Promise<void>((resolve) => {
      this.timer = setTimeout(resolve, this.clipSec * 1000);
      this.endRoundEarly = resolve;
    });
    this.endRoundEarly = undefined;
    await this.reveal(round);
    if (!this.stopped) await new Promise((r) => setTimeout(r, REVEAL_MS));
  }

  private endRoundEarly?: () => void;

  private renderRound(r: Round) {
    const end = Math.floor((r.startedAt + this.clipSec * 1000) / 1000);
    const c = new ContainerBuilder().setAccentColor(COLOR);
    c.addTextDisplayComponents(
      text(
        [
          `-# 🎯 BLIND TEST · MANCHE ${r.index + 1}/${this.order.length}`,
          '## Quel est ce morceau ?',
          `⏳ Fin <t:${end}:R> · ${r.answers.size} réponse${r.answers.size > 1 ? 's' : ''}`,
        ].join('\n'),
      ),
    );
    for (const [k, ch] of r.choices.entries()) {
      c.addActionRowComponents(
        new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId(`bt:${this.id}:${r.index}:${k}`)
            .setEmoji(NUMBERS[k]!)
            .setLabel(truncate(`${ch.meta.title}${ch.meta.artist ? ` — ${ch.meta.artist}` : ''}`, 80))
            .setStyle(ButtonStyle.Secondary),
        ),
      );
    }
    c.addActionRowComponents(
      new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
        new ButtonBuilder().setCustomId(`bt:${this.id}:stop`).setEmoji('⏹️').setLabel('Arrêter la partie').setStyle(ButtonStyle.Danger),
      ),
    );
    return { components: [c] };
  }

  private async reveal(r: Round): Promise<void> {
    r.done = true;
    const clipMs = this.clipSec * 1000;
    const right = [...r.answers.entries()].filter(([, a]) => a.choice === r.correct).sort((a, b) => a[1].after - b[1].after);
    const lines: string[] = [];
    r.results = [];
    right.forEach(([uid, a], k) => {
      const typed = Boolean(a.typed);
      const pts = pointsFor(a.after, clipMs) + (k === 0 ? 100 : 0) + (typed ? TYPED_BONUS : 0);
      r.results!.push({ userId: uid, name: a.name, points: pts, after: a.after, typed, first: k === 0 });
      const s = this.scores.get(uid) ?? { name: a.name, points: 0, found: 0 };
      s.points += pts;
      s.found += 1;
      this.scores.set(uid, s);
      lines.push(`${k === 0 ? '⚡' : '✅'} **${esc(a.name)}** +${pts} \`${(a.after / 1000).toFixed(1)} s\`${typed ? ' ⌨️' : ''}`);
    });
    for (const [uid, a] of r.answers) {
      if (!this.scores.has(uid)) this.scores.set(uid, { name: a.name, points: 0, found: 0 });
    }
    const wrong = r.answers.size - right.length;
    this.phase = 'reveal';
    this.changed();

    const t = r.choices[r.correct]!;
    const c = new ContainerBuilder().setAccentColor(COLOR);
    const body = [
      `-# 🎯 BLIND TEST · MANCHE ${r.index + 1}/${this.order.length}`,
      `## ${NUMBERS[r.correct]} ${esc(truncate(t.meta.title, 120))}`,
      t.meta.artist ? esc(truncate(t.meta.artist, 100)) : undefined,
      '',
      lines.length ? lines.join('\n') : '_Personne n’a trouvé…_',
      wrong ? `-# ❌ ${wrong} mauvaise${wrong > 1 ? 's' : ''} réponse${wrong > 1 ? 's' : ''}` : undefined,
    ]
      .filter((l) => l !== undefined)
      .join('\n');
    const cover = coverUrl(r.track);
    if (cover) c.addSectionComponents(new SectionBuilder().addTextDisplayComponents(text(body)).setThumbnailAccessory(new ThumbnailBuilder().setURL(cover)));
    else c.addTextDisplayComponents(text(body));
    const board = this.leaderboard(5);
    if (board) {
      c.addSeparatorComponents((s) => s.setSpacing(SeparatorSpacingSize.Small));
      c.addTextDisplayComponents(text(`**Classement**\n${board}`));
    }
    if (this.editTimer) clearTimeout(this.editTimer);
    this.editTimer = undefined;
    await r.message?.edit({ components: [c] }).catch(() => {});
  }

  private leaderboard(n: number): string {
    const medals = ['🥇', '🥈', '🥉'];
    return [...this.scores.values()]
      .sort((a, b) => b.points - a.points)
      .slice(0, n)
      .map((s, k) => `${medals[k] ?? `\`${k + 1}.\``} **${esc(s.name)}** · ${s.points} pts · ${s.found} trouvé${s.found > 1 ? 's' : ''}`)
      .join('\n');
  }

  private async finish(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    games.delete(this.guildId);
    this.phase = 'end';
    // L'écran garde le podium affiché une minute après la partie.
    finished.set(this.guildId, this);
    setTimeout(() => {
      if (finished.get(this.guildId) === this) finished.delete(this.guildId);
      this.changed();
    }, 60_000).unref();
    const ranking = [...this.scores.entries()].sort((a, b) => b[1].points - a[1].points);
    ranking.forEach(([uid, s], k) => {
      try {
        addBlindtestResult(this.guildId, { userId: uid, userName: s.name, points: s.points, found: s.found, won: k === 0 && s.points > 0 });
      } catch (e) {
        console.warn(`[blindtest] ${(e as Error).message}`);
      }
    });
    const winner = ranking[0];
    const c = new ContainerBuilder().setAccentColor(COLOR);
    c.addTextDisplayComponents(
      text(
        [
          `## 🏁 Fin du blind test${this.stopped ? ' (arrêté)' : ''}`,
          winner && winner[1].points > 0 ? `🏆 Victoire de **${esc(winner[1].name)}** avec **${winner[1].points} pts** !` : 'Personne n’a marqué de points.',
          '',
          this.leaderboard(10) || '_Aucun participant._',
          '',
          '-# `/blindtest classement` pour le classement de tous les temps. La musique reprend là où elle s’était arrêtée.',
        ].join('\n'),
      ),
    );
    await this.channel.send({ components: [c], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } }).catch(() => {});
    if (!this.player.isDestroyed) this.player.endGame();
    this.changed();
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.endRoundEarly?.();
  }

  /** Prévient l'écran de l'Activity. */
  private changed(): void {
    if (!this.player.isDestroyed) this.player.changed();
  }

  /**
   * Enregistre une réponse (bouton Discord, buzzer ou saisie libre sur l'écran).
   * Renvoie le message à montrer à la personne, ou lève une erreur si la réponse est refusée.
   */
  submit(userId: string, name: string, a: { choice: number } | { guess: string }): string {
    const r = this.round;
    if (!r || r.done || this.phase !== 'playing') throw new Error('Cette manche est terminée.');
    if (!this.player.listeners().some((m) => m.id === userId)) throw new Error('Rejoins le salon vocal pour jouer.');
    if (r.answers.has(userId)) throw new Error('🔒 Tu as déjà répondu pour cette manche.');
    const after = Date.now() - r.startedAt;
    let msg: string;
    if ('guess' in a) {
      const guess = a.guess.trim().slice(0, 120);
      if (!guess) throw new Error('Réponse vide.');
      const correct = r.choices[r.correct]!;
      const ok = matchGuess(guess, correct.meta.title);
      const bonus = !r.peeked.has(userId);
      r.answers.set(userId, { choice: ok ? r.correct : -1, name, after, typed: ok && bonus ? guess : undefined });
      msg = `🔒 « ${guess} » enregistré. Verdict à la fin de la manche !`;
    } else {
      if (!Number.isInteger(a.choice) || a.choice < 0 || a.choice >= r.choices.length) throw new Error('Proposition inconnue.');
      r.answers.set(userId, { choice: a.choice, name, after });
      msg = `🔒 Réponse enregistrée : ${NUMBERS[a.choice]} **${esc(r.choices[a.choice]!.meta.title)}**. Verdict à la fin de la manche !`;
    }
    this.changed();

    // Tout le monde a répondu : inutile d'attendre.
    const listeners = this.player.listeners();
    if (listeners.length && listeners.every((m) => r.answers.has(m.id))) {
      if (this.timer) clearTimeout(this.timer);
      this.endRoundEarly?.();
      return msg;
    }
    // Compteur de réponses (édition groupée).
    if (!this.editTimer) {
      this.editTimer = setTimeout(() => {
        this.editTimer = undefined;
        if (!r.done) void r.message?.edit(this.renderRound(r)).catch(() => {});
      }, 1200);
    }
    return msg;
  }

  /** L'écran affiche les propositions : la saisie libre ne rapporte plus de bonus. */
  peek(userId: string): void {
    const r = this.round;
    if (r && !r.done && !r.peeked.has(userId)) {
      r.peeked.add(userId);
      this.changed();
    }
  }

  /** Clic sur une proposition (bouton Discord). */
  async answer(i: ButtonInteraction<'cached'>, roundIndex: number, choice: number): Promise<unknown> {
    if (this.round?.index !== roundIndex) return i.reply({ content: 'Cette manche est terminée.', flags: MessageFlags.Ephemeral });
    try {
      // Bouton Discord : les propositions sont sous les yeux, pas de bonus de saisie.
      this.peek(i.user.id);
      return await i.reply({ content: this.submit(i.user.id, i.member.displayName, { choice }), flags: MessageFlags.Ephemeral });
    } catch (e) {
      return i.reply({ content: (e as Error).message, flags: MessageFlags.Ephemeral });
    }
  }

  get isStopped(): boolean {
    return this.stopped;
  }

  view(userId: string, cover: (it: QueueItem) => string | undefined): GameView {
    const r = this.round;
    const mine = r?.answers.get(userId);
    const playing = this.phase === 'playing' && r && !r.done;
    const reveal = r?.done && r.results ? r : undefined;
    const correct = reveal?.choices[reveal.correct];
    return {
      id: this.id,
      hostId: this.hostId,
      round: r ? r.index + 1 : 0,
      total: this.order.length,
      clipSec: this.clipSec,
      phase: this.phase,
      endsAt: playing ? r.startedAt + this.clipSec * 1000 : undefined,
      choices: r && (this.phase === 'playing' || this.phase === 'reveal') ? r.choices.map((c) => ({ title: c.meta.title, artist: c.meta.artist })) : undefined,
      answers: r?.answers.size ?? 0,
      me: {
        choice: mine && mine.choice >= 0 && !mine.typed ? mine.choice : undefined,
        typed: mine?.typed,
        peeked: Boolean(r?.peeked.has(userId)),
        answered: Boolean(mine),
        result: reveal && mine ? { correct: mine.choice === reveal.correct, points: reveal.results!.find((x) => x.userId === userId)?.points ?? 0 } : undefined,
      },
      reveal:
        reveal && correct
          ? {
              correct: reveal.correct,
              title: correct.meta.title,
              artist: correct.meta.artist,
              cover: cover(reveal.track),
              results: reveal.results!.map(({ userId: _u, ...x }) => x),
              wrong: reveal.answers.size - reveal.results!.length,
            }
          : undefined,
      board: [...this.scores.entries()]
        .sort((a, b) => b[1].points - a[1].points)
        .slice(0, 10)
        .map(([id, sc]) => ({ id, name: sc.name, points: sc.points, found: sc.found })),
      stopped: this.stopped,
    };
  }
}
