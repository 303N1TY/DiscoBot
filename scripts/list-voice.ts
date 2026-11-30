/** Liste les salons vocaux du serveur DEV_GUILD_ID et qui est dedans. */
import { ChannelType, Client, GatewayIntentBits } from 'discord.js';
import { config, requireDiscord } from '../src/config.js';

const { token } = requireDiscord();
const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates] });
await client.login(token);
await new Promise((r) => client.once('clientReady', r));
const guild = await client.guilds.fetch(config.devGuildId!);
const channels = await guild.channels.fetch();
for (const c of channels.values()) {
  if (!c || (c.type !== ChannelType.GuildVoice && c.type !== ChannelType.GuildStageVoice)) continue;
  const who = c.members.filter((m) => !m.user.bot).size;
  console.log(`${c.id}\t${c.name}\tdébit ${c.bitrate / 1000} kbps\t${who} personne(s)`);
}
await client.destroy();
