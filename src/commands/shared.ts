import { randomUUID } from 'node:crypto';
import {
  MessageFlags,
  PermissionFlagsBits,
  type AutocompleteInteraction,
  type ChatInputCommandInteraction,
  type GuildMember,
  type RESTPostAPIApplicationCommandsJSONBody,
  type SendableChannels,
} from 'discord.js';
import type { SavedTrack } from '../cache/db.js';
import { deleteSession, loadSession } from '../cache/store.js';
import { getOrCreatePlayer, getPlayer, type GuildPlayer } from '../player/GuildPlayer.js';
import { card, trackTitle } from '../player/panel.js';
import { resolveQuery } from '../sources/resolve.js';
import type { QueueItem } from '../types.js';
import { esc } from '../util/format.js';

export type Cmd = ChatInputCommandInteraction<'cached'>;

export interface Command {
  data: { toJSON(): RESTPostAPIApplicationCommandsJSONBody; name: string };
  run: (i: Cmd) => Promise<unknown>;
  autocomplete?: (i: AutocompleteInteraction<'cached'>) => Promise<unknown>;
}

export const ephemeral = (content: string) => ({ content, flags: MessageFlags.Ephemeral as const, allowedMentions: { parse: [] } });
/** Réponse éphémère en carte (Components V2). */
export const ephemeralCard = (content: string, color?: number) => ({
  ...card(content, color),
  flags: (MessageFlags.Ephemeral | MessageFlags.IsComponentsV2) as number,
  allowedMentions: { parse: [] },
});
export const V2_EPHEMERAL = (MessageFlags.Ephemeral | MessageFlags.IsComponentsV2) as number;

type Repliable = { reply: (o: ReturnType<typeof ephemeral>) => Promise<unknown>; guildId: string; member: GuildMember };

/** Modérateur : passe outre le vote pour passer un morceau. */
export function isPrivileged(m: GuildMember): boolean {
  return m.permissions.has(PermissionFlagsBits.ManageChannels) || m.permissions.has(PermissionFlagsBits.MoveMembers);
}

/** Lecteur actif + l'utilisateur est dans le même salon vocal. Répond lui-même en cas de refus. */
export async function controllable(i: Repliable): Promise<GuildPlayer | undefined> {
  const p = getPlayer(i.guildId);
  if (!p) {
    await i.reply(ephemeral('Je ne joue rien en ce moment. Lance quelque chose avec `/play`.'));
    return undefined;
  }
  if (p.game) {
    await i.reply(ephemeral('🎯 Un blind test est en cours : la musique reprendra à la fin.'));
    return undefined;
  }
  if (p.channelId && i.member.voice.channelId !== p.channelId) {
    await i.reply(ephemeral(`Rejoins <#${p.channelId}> pour piloter la musique.`));
    return undefined;
  }
  return p;
}

export function readOnly(i: Repliable): GuildPlayer | undefined {
  const p = getPlayer(i.guildId);
  if (!p) void i.reply(ephemeral('Je ne joue rien en ce moment.'));
  return p;
}

export function shuffleInPlace<T>(a: T[]): T[] {
  for (let k = a.length - 1; k > 0; k--) {
    const j = Math.floor(Math.random() * (k + 1));
    [a[k], a[j]] = [a[j]!, a[k]!];
  }
  return a;
}

/** Pourquoi on ne peut pas rejoindre (undefined si tout va bien). */
export function joinProblem(member: GuildMember, channel: SendableChannels | null): string | undefined {
  const voice = member.voice.channel;
  if (!voice) return 'Rejoins d’abord un salon vocal.';
  const existing = getPlayer(member.guild.id);
  if (existing?.channelId && existing.channelId !== voice.id) return `Je suis déjà dans <#${existing.channelId}>.`;
  if (!channel) return 'Je ne peux pas écrire dans ce salon.';
  return undefined;
}

export interface PlayOptions {
  next?: boolean;
  shuffle?: boolean;
  last?: number;
}

/** Cœur de /play, de la fenêtre ➕, du clic droit et du salon de requêtes. Renvoie le résumé à afficher. */
export async function playQuery(member: GuildMember, channel: SendableChannels, query: string, opts: PlayOptions = {}): Promise<string> {
  const problem = joinProblem(member, channel);
  if (problem) throw new Error(problem);
  const player = getOrCreatePlayer(member.guild.id);
  const [res] = await Promise.all([resolveQuery(query, member.displayName, { last: opts.last }), player.join(member.voice.channel!, channel)]);
  if (!res.items.length) throw new Error('Rien à jouer dans ce lien.');
  for (const it of res.items) it.requesterId = member.id;
  if (opts.shuffle) shuffleInPlace(res.items);
  const wasPlaying = Boolean(player.current);
  player.enqueue(res.items, { next: opts.next });
  const first = res.items[0]!;
  const pos = player.indexOf(first.id) + 1;
  let head: string;
  if (res.collection) {
    head = `📃 **${esc(res.collection)}** : ${res.items.length} morceau${res.items.length > 1 ? 'x' : ''} ajouté${res.items.length > 1 ? 's' : ''}`;
    player.note(`📃 ${member.displayName} a ajouté ${res.items.length} morceaux (${res.collection})`);
  } else if (wasPlaying) {
    head = `➕ En file (#${pos}) : ${trackTitle(first)}`;
    player.note(`➕ ${member.displayName} a ajouté « ${first.meta.title} »${opts.next ? ' juste après' : ''}`);
  } else {
    head = `▶️ Lancement : ${trackTitle(first)}`;
  }
  return res.note ? `${head}\n-# ${res.note}` : head;
}

export function savedToItems(tracks: Array<SavedTrack & { requestedBy?: string; requesterId?: string; startAtSec?: number }>, member: GuildMember): QueueItem[] {
  return tracks.map((t) => ({
    id: randomUUID(),
    requestedBy: t.requestedBy ?? member.displayName,
    requesterId: t.requesterId ?? member.id,
    meta: { ...t.meta },
    pageUrl: t.pageUrl,
    spotify: t.spotify,
    startAtSec: t.startAtSec,
  }));
}

/** Ajoute des morceaux sauvegardés (playlist, favoris, session) et rejoint le salon. */
export async function enqueueSaved(member: GuildMember, channel: SendableChannels, items: QueueItem[], opts: { next?: boolean; keepOrder?: boolean } = {}): Promise<GuildPlayer> {
  const problem = joinProblem(member, channel);
  if (problem) throw new Error(problem);
  const player = getOrCreatePlayer(member.guild.id);
  await player.join(member.voice.channel!, channel);
  player.enqueue(items, opts);
  return player;
}

/** Reprend la session interrompue (redémarrage, mise à jour du bot). */
export async function resumeSession(member: GuildMember, channel: SendableChannels): Promise<string> {
  const s = loadSession(member.guild.id);
  if (!s?.tracks.length) throw new Error('Aucune session à reprendre.');
  if (getPlayer(member.guild.id)?.current) throw new Error('La musique tourne déjà : utilise `/play` pour ajouter des morceaux.');
  const items = savedToItems(s.tracks, member);
  deleteSession(member.guild.id);
  const p = await enqueueSaved(member, channel, items, { keepOrder: true });
  p.note(`💾 ${member.displayName} a repris la session (${items.length} morceaux)`);
  return `💾 Session reprise : ${items.length} morceau${items.length > 1 ? 'x' : ''}, à partir de ${trackTitle(items[0]!)}.`;
}

export function sendable(c: unknown): SendableChannels | null {
  const ch = c as { isSendable?: () => boolean } | null;
  return ch?.isSendable?.() ? (c as SendableChannels) : null;
}
