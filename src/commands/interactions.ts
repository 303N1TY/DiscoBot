import {
  ApplicationCommandType,
  CheckboxBuilder,
  ContextMenuCommandBuilder,
  LabelBuilder,
  MessageFlags,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ButtonInteraction,
  type Message,
  type MessageContextMenuCommandInteraction,
  type ModalSubmitInteraction,
  type StringSelectMenuInteraction,
} from 'discord.js';
import { deleteSession } from '../cache/store.js';
import { getGame } from '../game/blindtest.js';
import { getPlayer, type GuildPlayer } from '../player/GuildPlayer.js';
import { card, renderAudioInfo, renderItem, renderQueue } from '../player/panel.js';
import { activityEnabled } from '../config.js';
import { runAction, type PlayerAction } from '../player/actions.js';
import { controllable, ephemeral, isPrivileged, playQuery, resumeSession, sendable, V2_EPHEMERAL } from './shared.js';
import { favoriteToggleText } from './social.js';

type Btn = ButtonInteraction<'cached'>;

// ------------------------------------------------------------------ clic droit sur un message

export const contextMenus = [
  new ContextMenuCommandBuilder().setName('Jouer avec DiscoBot').setType(ApplicationCommandType.Message),
  new ContextMenuCommandBuilder().setName('Jouer ensuite').setType(ApplicationCommandType.Message),
];

/** Lien (ou à défaut le texte) d'un message : contenu, puis embeds. */
export function queryFromMessage(m: Pick<Message, 'content' | 'embeds'>): string | undefined {
  const url = m.content.match(/https?:\/\/[^\s<>]+/)?.[0] ?? m.embeds.find((e) => e.url)?.url ?? undefined;
  if (url) return url;
  const t = m.content.replace(/<[^>]+>/g, '').trim();
  return t ? t.slice(0, 200) : undefined;
}

export async function handleContextMenu(i: MessageContextMenuCommandInteraction<'cached'>): Promise<unknown> {
  const q = queryFromMessage(i.targetMessage);
  if (!q) return i.reply(ephemeral('Pas de lien ni de texte à jouer dans ce message.'));
  if (!i.member.voice.channel) return i.reply(ephemeral('Rejoins d’abord un salon vocal.'));
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    return i.editReply(await playQuery(i.member, sendable(i.channel)!, q, { next: i.commandName === 'Jouer ensuite' }));
  } catch (e) {
    return i.editReply(`⚠️ ${(e as Error).message}`);
  }
}

// ------------------------------------------------------------------ fenêtre ➕

function addModal(): ModalBuilder {
  return new ModalBuilder()
    .setCustomId('add')
    .setTitle('Ajouter à la file')
    .addLabelComponents(
      new LabelBuilder()
        .setLabel('Lien ou recherche')
        .setDescription('YouTube, SoundCloud, Spotify (morceau, album, playlist) ou « artiste titre »')
        .setTextInputComponent(new TextInputBuilder().setCustomId('q').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(400).setPlaceholder('daft punk get lucky')),
      new LabelBuilder().setLabel('Jouer juste après le morceau en cours').setCheckboxComponent(new CheckboxBuilder().setCustomId('next')),
    );
}

export async function handleModal(i: ModalSubmitInteraction<'cached'>): Promise<unknown> {
  if (i.customId !== 'add') return;
  const q = i.fields.getTextInputValue('q').trim();
  let next = false;
  try {
    next = i.fields.getCheckbox('next');
  } catch {
    /* case absente */
  }
  if (!i.member.voice.channel) return i.reply(ephemeral('Rejoins d’abord un salon vocal.'));
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    return i.editReply(await playQuery(i.member, sendable(i.channel)!, q, { next }));
  } catch (e) {
    return i.editReply(`⚠️ ${(e as Error).message}`);
  }
}

// ------------------------------------------------------------------ menus déroulants

export async function handleSelect(i: StringSelectMenuInteraction<'cached'>): Promise<unknown> {
  const p = getPlayer(i.guildId);
  if (!p) return i.reply(ephemeral('Lecteur inactif.'));
  const id = i.values[0]!;
  if (i.customId === 'player:pick') {
    // Depuis le panneau public : la fiche s'ouvre en privé.
    return i.reply({ ...renderItem(p, id), flags: V2_EPHEMERAL });
  }
  if (i.customId.startsWith('queue:pick:')) {
    return i.update(renderItem(p, id, Number(i.customId.split(':')[2]) || 1));
  }
}

// ------------------------------------------------------------------ boutons

export async function handleButton(i: Btn): Promise<unknown> {
  const [scope, a, b, c] = i.customId.split(':');
  switch (scope) {
    case 'player':
      return playerButton(i, a!, b);
    case 'queue':
      return queueButton(i, a!, b);
    case 'qi':
      return itemButton(i, a!, b!);
    case 'bt':
      return blindtestButton(i, a!, b!, c);
    case 'session':
      return sessionButton(i, a!);
    case 'battle': {
      const p = await controllable(i);
      if (!p) return;
      return i.reply(ephemeral(p.battleVote(i.user.id, a === 'up' ? 1 : -1)));
    }
  }
}

async function playerButton(i: Btn, action: string, arg?: string): Promise<unknown> {
  const who = i.member.displayName;

  // Actions sans contrôle du salon vocal.
  if (action === 'add') return i.showModal(addModal());
  if (action === 'info') {
    const p = getPlayer(i.guildId);
    if (!p) return i.reply(ephemeral('Lecteur inactif.'));
    return i.reply({ ...renderAudioInfo(p), flags: V2_EPHEMERAL });
  }
  if (action === 'queue') {
    const p = getPlayer(i.guildId);
    if (!p) return i.reply(ephemeral('Lecteur inactif.'));
    return i.reply({ ...renderQueue(p, 1), flags: V2_EPHEMERAL });
  }
  if (action === 'fav') {
    const cur = getPlayer(i.guildId)?.current;
    if (!cur || cur.clip) return i.reply(ephemeral('Rien en cours.'));
    return i.reply(ephemeral(favoriteToggleText(i.user.id, cur.item)));
  }

  if (action === 'screen') return openScreen(i);

  const p = await controllable(i);
  if (!p) return;
  const a = buttonAction(action, arg);
  if (!a) return;
  // Les actions longues (retour en arrière, arrêt) : on accuse réception tout de suite.
  if (a.type === 'prev' || a.type === 'stop') await i.deferUpdate();
  const r = await runAction(p, { id: i.user.id, name: who, privileged: isPrivileged(i.member) }, a);
  if (r.reply && a.type !== 'prev') return i.reply(ephemeral(r.reply));
  if (a.type !== 'stop') p.refreshPanel();
  if (!i.replied && !i.deferred) await i.deferUpdate();
}

function buttonAction(action: string, arg?: string): PlayerAction | undefined {
  switch (action) {
    case 'toggle':
    case 'skip':
    case 'prev':
    case 'stop':
    case 'shuffle':
    case 'loop':
    case 'karaoke':
    case 'drop':
    case 'rewind':
      return { type: action };
    case 'radio':
      return { type: 'radio', mode: arg === 'similar' || arg === 'room' ? arg : undefined };
  }
}

/** Ouvre l'écran du lecteur (Activity) dans le salon. */
async function openScreen(i: Btn): Promise<unknown> {
  if (!activityEnabled()) {
    return i.reply(ephemeral('L’écran n’est pas activé sur ce bot (voir « Activity » dans le README).'));
  }
  try {
    return await i.launchActivity();
  } catch (e) {
    // Cas typique : Activities non activées dans le portail Discord (l'app n'a pas le drapeau EMBEDDED).
    console.warn(`[écran] lancement refusé : ${(e as Error).message}`);
    return i
      .reply(ephemeral(`Impossible d’ouvrir l’écran : ${(e as Error).message}\nVérifie que les Activities sont activées dans le portail Discord.`))
      .catch(() => undefined);
  }
}

async function queueButton(i: Btn, action: string, arg?: string): Promise<unknown> {
  const p = getPlayer(i.guildId);
  if (!p) return i.update(card('Lecteur inactif.'));
  if (action === 'page') return i.update(renderQueue(p, Number(arg) || 1));
  const ok = await controllable(i);
  if (!ok) return;
  if (action === 'shuffle') {
    p.shuffle();
    p.note(`🔀 ${i.member.displayName} a mélangé la file`);
  } else if (action === 'fair') {
    p.setFair(!p.settings.fair);
    p.note(`⚖️ ${i.member.displayName} a ${p.settings.fair ? 'activé' : 'désactivé'} la file équitable`);
  }
  return i.update(renderQueue(p, 1));
}

async function itemButton(i: Btn, action: string, itemId: string): Promise<unknown> {
  const p: GuildPlayer | undefined = await controllable(i);
  if (!p) return;
  const idx = p.indexOf(itemId);
  if (idx < 0) return i.update(renderItem(p, itemId));
  const it = p.queue[idx]!;
  const who = i.member.displayName;
  switch (action) {
    case 'now':
      p.playNow(idx + 1);
      p.note(`▶️ ${who} a lancé « ${it.meta.title} »`);
      return i.update(card(`▶️ C’est parti pour **${it.meta.title}**.`));
    case 'next':
      p.move(idx + 1, 1);
      p.note(`⤴️ ${who} a mis « ${it.meta.title} » juste après`);
      return i.update(renderItem(p, itemId));
    case 'del':
      p.remove(idx + 1);
      p.note(`🗑️ ${who} a retiré « ${it.meta.title} »`);
      return i.update(renderQueue(p, Math.floor(idx / 10) + 1));
  }
}

async function blindtestButton(i: Btn, gameId: string, round: string, choice?: string): Promise<unknown> {
  const g = getGame(i.guildId);
  if (!g || g.id !== gameId) return i.reply(ephemeral('Cette partie est terminée.'));
  if (round === 'stop') {
    if (g.hostId !== i.user.id && !isPrivileged(i.member)) return i.reply(ephemeral('Seule la personne qui a lancé la partie (ou un modérateur) peut l’arrêter.'));
    g.stop();
    return i.reply(ephemeral('⏹️ Partie arrêtée.'));
  }
  return g.answer(i, Number(round), Number(choice));
}

async function sessionButton(i: Btn, action: string): Promise<unknown> {
  if (action === 'dismiss') {
    deleteSession(i.guildId);
    return i.update(card('-# 💾 Session oubliée.'));
  }
  if (!i.member.voice.channel) return i.reply(ephemeral('Rejoins d’abord un salon vocal, puis clique à nouveau.'));
  await i.deferUpdate();
  try {
    const msg = await resumeSession(i.member, sendable(i.channel)!);
    return i.editReply(card(msg));
  } catch (e) {
    return i.followUp(ephemeral(`⚠️ ${(e as Error).message}`));
  }
}
