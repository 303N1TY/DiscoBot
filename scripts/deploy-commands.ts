/** Enregistre les commandes slash : sur DEV_GUILD_ID (instantané) ou globalement (~1 h). */
import { REST, Routes } from 'discord.js';
import { commandBody as body } from '../src/commands/index.js';
import { config, requireDiscord } from '../src/config.js';

const { token, appId } = requireDiscord();
const rest = new REST().setToken(token);

if (config.devGuildId) {
  await rest.put(Routes.applicationGuildCommands(appId, config.devGuildId), { body });
  console.log(`${body.length} commandes enregistrées sur le serveur ${config.devGuildId}`);
} else {
  await rest.put(Routes.applicationCommands(appId), { body });
  console.log(`${body.length} commandes enregistrées globalement (visibles d'ici ~1 h)`);
}
