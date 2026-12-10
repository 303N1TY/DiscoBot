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
  // Activities activées : Discord crée une commande « Entry Point » (type 4) qu'un remplacement
  // global doit conserver, sinon il refuse la requête.
  const existing = (await rest.get(Routes.applicationCommands(appId))) as Array<{ type: number }>;
  const entry = existing.filter((c) => c.type === 4);
  await rest.put(Routes.applicationCommands(appId), { body: [...body, ...entry] });
  console.log(`${body.length} commandes enregistrées globalement (visibles d'ici ~1 h)`);
}
