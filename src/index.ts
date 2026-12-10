import { generateDependencyReport } from '@discordjs/voice';
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  Client,
  ContainerBuilder,
  Events,
  GatewayIntentBits,
  MessageFlags,
  TextDisplayBuilder,
  type Guild,
  type Message,
  type MessageActionRowComponentBuilder,
} from 'discord.js';
import { startActivityServer } from './activity/server.js';
import { allGuildSettings, guildSettings, listSessions } from './cache/store.js';
import {
  commandBody,
  commandMap,
  handleAutocomplete,
  handleButton,
  handleContextMenu,
  handleModal,
  handleSelect,
} from './commands/index.js';
import { playQuery, sendable } from './commands/shared.js';
import { requireDiscord } from './config.js';
import { setMessageContentEnabled } from './intents.js';
import { destroyAll, getPlayer } from './player/GuildPlayer.js';
import { setClient } from './player/presence.js';
import { inviteUrl } from './setup.js';
import { pruneInfoCache } from './sources/ytdlp.js';
import { pruneAudioCache } from './audio/filecache.js';
import { startWeeklyRecap } from './stats/recap.js';
import { esc, truncate } from './util/format.js';

const { token, appId } = requireDiscord();
pruneInfoCache();
pruneAudioCache({ orphans: true });

/** Sessions plus anciennes : on ne propose plus de les reprendre. */
const SESSION_MAX_AGE_MS = 12 * 3600_000;

/** Commandes enregistrées par serveur : disponibles immédiatement (les globales mettent ~1 h). */
async function registerCommands(client: Client, guild: Guild): Promise<void> {
  try {
    await client.rest.put(`/applications/${appId}/guilds/${guild.id}/commands`, { body: commandBody });
    console.log(`Commandes à jour sur « ${guild.name} »`);
  } catch (e) {
    console.error(`[commandes] échec sur « ${guild.name} » : ${(e as Error).message}`);
  }
}

/** Après un redémarrage : propose de reprendre là où on en était. */
async function offerSessions(client: Client<true>): Promise<void> {
  for (const { guildId, session } of listSessions()) {
    if (Date.now() - session.updatedAt > SESSION_MAX_AGE_MS || !session.tracks.length) continue;
    const ch = sendable(await client.channels.fetch(session.textChannelId).catch(() => null));
    if (!ch || getPlayer(guildId)) continue;
    const first = session.tracks[0]!;
    const c = new ContainerBuilder()
      .setAccentColor(0x5865f2)
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          [
            '### 💾 Session interrompue',
            `J’ai redémarré pendant la lecture. **${session.tracks.length}** morceau${session.tracks.length > 1 ? 'x' : ''} en attente, à commencer par **${esc(truncate(first.meta.title, 80))}**${first.startAtSec ? ` (reprise à ${Math.floor(first.startAtSec / 60)}:${String(Math.floor(first.startAtSec % 60)).padStart(2, '0')})` : ''}.`,
            `-# Rejoins <#${session.voiceChannelId}> (ou un autre salon vocal) puis clique sur Reprendre.`,
          ].join('\n'),
        ),
      )
      .addActionRowComponents(
        new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
          new ButtonBuilder().setCustomId('session:resume').setEmoji('▶️').setLabel('Reprendre').setStyle(ButtonStyle.Success),
          new ButtonBuilder().setCustomId('session:dismiss').setEmoji('✖️').setLabel('Oublier').setStyle(ButtonStyle.Secondary),
        ),
      );
    await ch.send({ components: [c], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } }).catch(() => {});
  }
}

/** Salon de requêtes : chaque message (lien ou recherche) est ajouté à la file. */
async function onRequestMessage(m: Message): Promise<void> {
  if (m.author.bot || !m.inGuild() || !m.member) return;
  if (guildSettings(m.guildId).requestChannelId !== m.channelId) return;
  const q = m.content.trim();
  if (!q || q.startsWith('/')) return;
  const ch = sendable(m.channel);
  if (!ch) return;
  if (!m.member.voice.channel) {
    const r = await m.reply({ content: 'Rejoins un salon vocal, puis renvoie ta demande.', allowedMentions: { repliedUser: false } }).catch(() => undefined);
    setTimeout(() => void r?.delete().catch(() => {}), 8000);
    return;
  }
  await m.react('⏳').catch(() => {});
  try {
    await playQuery(m.member, ch, q);
    await m.react('✅').catch(() => {});
  } catch (e) {
    await m.react('❌').catch(() => {});
    const r = await m.reply({ content: `⚠️ ${(e as Error).message}`, allowedMentions: { repliedUser: false } }).catch(() => undefined);
    setTimeout(() => void r?.delete().catch(() => {}), 15000);
  } finally {
    await m.reactions.cache.get('⏳')?.users.remove(m.client.user.id).catch(() => {});
  }
}

let activityServerStarted = false;

function wire(client: Client, withContent: boolean): void {
  client.once(Events.ClientReady, async (c) => {
    console.log(`Connecté en tant que ${c.user.tag} sur ${c.guilds.cache.size} serveur(s)${withContent ? ' · salon de requêtes actif' : ''}`);
    if (c.guilds.cache.size === 0) {
      console.log(`Invite-moi : ${inviteUrl(appId)}`);
    }
    setClient(c);
    if (!activityServerStarted) {
      activityServerStarted = true;
      startActivityServer(c);
    }
    for (const g of c.guilds.cache.values()) await registerCommands(c, g);
    if (process.env.DEBUG_VOICE) console.log(generateDependencyReport());
    await offerSessions(c);
    startWeeklyRecap(c);
  });

  client.on(Events.GuildCreate, (g) => {
    console.log(`Ajouté au serveur « ${g.name} »`);
    void registerCommands(client, g);
  });

  client.on(Events.InteractionCreate, async (interaction) => {
    if (!interaction.inCachedGuild()) return;
    try {
      if (interaction.isAutocomplete()) return void (await handleAutocomplete(interaction));
      if (interaction.isButton()) return void (await handleButton(interaction));
      if (interaction.isStringSelectMenu()) return void (await handleSelect(interaction));
      if (interaction.isModalSubmit()) return void (await handleModal(interaction));
      if (interaction.isMessageContextMenuCommand()) return void (await handleContextMenu(interaction));
      if (!interaction.isChatInputCommand()) return;
      await commandMap.get(interaction.commandName)?.run(interaction);
    } catch (e) {
      const name = interaction.isChatInputCommand() || interaction.isAutocomplete() ? `/${interaction.commandName}` : 'interaction';
      console.error(`[${name}]`, e);
      if (!interaction.isRepliable()) return;
      const content = `⚠️ ${(e as Error).message}`;
      if (interaction.deferred || interaction.replied) await interaction.followUp({ content, flags: MessageFlags.Ephemeral }).catch(() => {});
      else await interaction.reply({ content, flags: MessageFlags.Ephemeral }).catch(() => {});
    }
  });

  if (withContent) client.on(Events.MessageCreate, (m) => void onRequestMessage(m));

  // Pause quand le bot se retrouve seul, reprise quand quelqu'un revient.
  client.on(Events.VoiceStateUpdate, (oldState, newState) => {
    const guild = newState.guild;
    const p = getPlayer(guild.id);
    const channelId = p?.channelId;
    if (!p || !channelId) return;
    if (oldState.channelId !== channelId && newState.channelId !== channelId) return;
    const channel = guild.channels.cache.get(channelId);
    if (!channel?.isVoiceBased()) return;
    const humans = channel.members.filter((m) => !m.user.bot).size;
    p.setAlone(humans === 0);
    if (newState.channelId === channelId && oldState.channelId !== channelId && newState.member && !newState.member.user.bot) p.memberJoined(newState.member.id);
  });
}

async function connect(withContent: boolean): Promise<Client> {
  const intents = [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates];
  if (withContent) intents.push(GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent);
  const client = new Client({ intents });
  wire(client, withContent);
  try {
    await client.login(token);
  } catch (e) {
    await client.destroy().catch(() => {});
    throw e;
  }
  setMessageContentEnabled(withContent);
  return client;
}

// L'intent « Message Content » (privilégié) n'est demandé que si un salon de requêtes est configuré.
const wantsContent = allGuildSettings().some((g) => g.settings.requestChannelId);
let client: Client;
try {
  client = await connect(wantsContent);
} catch (e) {
  if (!wantsContent || !/intent/i.test((e as Error).message)) throw e;
  console.warn(
    '⚠️ Salon de requêtes configuré, mais « Message Content Intent » n’est pas activé sur le portail développeur Discord : je démarre sans.',
  );
  client = await connect(false);
}

function shutdown() {
  destroyAll();
  void client.destroy().finally(() => process.exit(0));
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
// Lancé par l'application DiscoBot (src/manager) : arrêt propre demandé par message, Windows n'ayant pas de SIGTERM.
process.on('message', (m) => m === 'shutdown' && shutdown());
// Si l'application se ferme brutalement, le canal se coupe : on s'arrête aussi (sinon deux bots au relancement).
process.on('disconnect', shutdown);
process.on('unhandledRejection', (e) => console.error('[unhandledRejection]', e));
