import type { AutocompleteInteraction, RESTPostAPIApplicationCommandsJSONBody } from 'discord.js';
import { configCmd } from './config.js';
import { battleCmd, soiree } from './dj.js';
import { blindtest } from './game.js';
import { contextMenus } from './interactions.js';
import { audio, lecteur, paroles, play, reprendre, seek, skip, stop } from './music.js';
import { file } from './queue.js';
import type { Command } from './shared.js';
import { bilan, favoris, playlist, radio } from './social.js';

export { handleButton, handleContextMenu, handleModal, handleSelect } from './interactions.js';

export const commands: Command[] = [
  play, skip, stop, seek, lecteur, reprendre,
  file, radio, favoris, playlist, paroles, audio,
  blindtest, bilan, configCmd, soiree, battleCmd,
];
export const commandMap = new Map(commands.map((c) => [c.data.name, c]));

/** Tout ce qu'on enregistre auprès de Discord : commandes slash + clic droit. */
export const commandBody: RESTPostAPIApplicationCommandsJSONBody[] = [...commands.map((c) => c.data.toJSON()), ...contextMenus.map((c) => c.toJSON())];

export async function handleAutocomplete(i: AutocompleteInteraction<'cached'>): Promise<unknown> {
  return commandMap.get(i.commandName)?.autocomplete?.(i);
}
