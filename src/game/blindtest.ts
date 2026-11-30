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
import type { SavedTrack } from '../cache/db.js';
import { addBlindtestResult, trackKey } from '../cache/store.js';
import { coverUrl, type GuildPlayer } from '../player/GuildPlayer.js';
import { prepareItem } from '../sources/resolve.js';
import type { QueueItem } from '../types.js';
import { esc, truncate } from '../util/format.js';

const COLOR = 0xeb459e;
const REVEAL_MS = 6000;
const NUMBERS = ['1️⃣', '2️⃣', '3️⃣', '4️⃣'];
export const MIN_POOL = 4;

interface Answer {
  choice: number;
  name: string;
  /** ms depuis le début de l'extrait. */
  after: number;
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
}

interface Score {
  name: string;
  points: number;
  found: number;
}

const games = new Map<string, BlindTest>();

export function getGame(guildId: string): BlindTest | undefined {
  return games.get(guildId);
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

  constructor(
    readonly guildId: string,
    private readonly player: GuildPlayer,
    private readonly channel: SendableChannels,
    private readonly pool: SavedTrack[],
    readonly rounds: number,
    private readonly clipSec: number,
    readonly hostId: string,
  ) {
    this.order = shuffled(pool).slice(0, rounds);
  }

  static start(opts: ConstructorParameters<typeof BlindTest>): BlindTest {
    const g = new BlindTest(...opts);
    games.set(g.guildId, g);
    void g.run();
    return g;
  }

  private item(t: SavedTrack): QueueItem {
    return { id: randomUUID(), requestedBy: '🎯 Blind test', meta: { ...t.meta }, pageUrl: t.pageUrl, spotify: t.spotify };
  }

  /** Prépare (association Spotify, extraction) le morceau d'une manche à l'avance. */
  private prepare(i: number, it: QueueItem): Promise<unknown> {
    let p = this.prepared.get(i);
    if (!p) {
      p = prepareItem(it).catch((e: unknown) => e);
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
                  '',
                  '⏳ Première manche dans quelques secondes…',
                ].join('\n'),
              ),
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
    const round: Round = { index: i, track: it, choices, correct: choices.indexOf(t), startedAt: 0, answers: new Map(), done: false };
    this.round = round;

    // Extrait pris entre 25 % et 45 % du morceau (le refrain est souvent là), sans dépasser 75 s.
    const dur = it.meta.durationSec ?? 180;
    const start = Math.max(0, Math.min(75, dur * (0.25 + Math.random() * 0.2), dur - this.clipSec - 3));
    await this.player.playClip(it, start);
    if (this.stopped) return;
    round.startedAt = Date.now();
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
    right.forEach(([uid, a], k) => {
      const pts = pointsFor(a.after, clipMs) + (k === 0 ? 100 : 0);
      const s = this.scores.get(uid) ?? { name: a.name, points: 0, found: 0 };
      s.points += pts;
      s.found += 1;
      this.scores.set(uid, s);
      lines.push(`${k === 0 ? '⚡' : '✅'} **${esc(a.name)}** +${pts} \`${(a.after / 1000).toFixed(1)} s\``);
    });
    for (const [uid, a] of r.answers) {
      if (!this.scores.has(uid)) this.scores.set(uid, { name: a.name, points: 0, found: 0 });
    }
    const wrong = r.answers.size - right.length;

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
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.endRoundEarly?.();
  }

  /** Clic sur une proposition. */
  async answer(i: ButtonInteraction<'cached'>, roundIndex: number, choice: number): Promise<unknown> {
    const r = this.round;
    if (!r || r.index !== roundIndex || r.done) return i.reply({ content: 'Cette manche est terminée.', flags: MessageFlags.Ephemeral });
    if (!this.player.listeners().some((m) => m.id === i.user.id)) {
      return i.reply({ content: `Rejoins le salon vocal pour jouer.`, flags: MessageFlags.Ephemeral });
    }
    if (r.answers.has(i.user.id)) return i.reply({ content: '🔒 Tu as déjà répondu pour cette manche.', flags: MessageFlags.Ephemeral });
    r.answers.set(i.user.id, { choice, name: i.member.displayName, after: Date.now() - r.startedAt });
    await i.reply({ content: `🔒 Réponse enregistrée : ${NUMBERS[choice]} **${esc(r.choices[choice]!.meta.title)}**. Verdict à la fin de la manche !`, flags: MessageFlags.Ephemeral });

    // Tout le monde a répondu : inutile d'attendre.
    const listeners = this.player.listeners();
    if (listeners.length && listeners.every((m) => r.answers.has(m.id))) {
      if (this.timer) clearTimeout(this.timer);
      this.endRoundEarly?.();
      return;
    }
    // Compteur de réponses (édition groupée).
    if (!this.editTimer) {
      this.editTimer = setTimeout(() => {
        this.editTimer = undefined;
        if (!r.done) void r.message?.edit(this.renderRound(r)).catch(() => {});
      }, 1200);
    }
  }
}
