/** Diagnostic : le token est-il valide, sur quels serveurs est le bot, DEV_GUILD_ID est-il bon ? */
import { REST, Routes } from 'discord.js';
import { config, requireDiscord } from '../src/config.js';

const { token, appId } = requireDiscord();
const rest = new REST().setToken(token);

const me = (await rest.get(Routes.user('@me'))) as { id: string; username: string };
console.log(`Bot : ${me.username} (id ${me.id})`);
console.log(`DISCORD_APP_ID ${me.id === appId ? 'correspond' : `NE correspond PAS (le token appartient à l'application ${me.id})`}`);

const guilds = (await rest.get(Routes.userGuilds())) as Array<{ id: string; name: string }>;
console.log(`Serveurs où le bot est présent : ${guilds.length}`);
for (const g of guilds) console.log(`  - ${g.name} (${g.id})${g.id === config.devGuildId ? '  ← DEV_GUILD_ID' : ''}`);
if (config.devGuildId && !guilds.some((g) => g.id === config.devGuildId)) {
  console.log('⚠️ Le bot n’est PAS sur le serveur DEV_GUILD_ID : il faut l’inviter.');
  console.log(
    `Lien d'invitation : https://discord.com/oauth2/authorize?client_id=${me.id}&scope=bot%20applications.commands&permissions=3148800&guild_id=${config.devGuildId}`,
  );
}
