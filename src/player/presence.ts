/**
 * Ce qui passe, visible sans ouvrir le salon texte :
 * - statut du salon vocal (sous son nom dans la liste des salons) ;
 * - activité du bot (« Écoute … »), commune à tous les serveurs : la dernière mise à jour l'emporte.
 */
import { ActivityType, type Client } from 'discord.js';
import { truncate } from '../util/format.js';

let client: Client<true> | undefined;
const nowPlaying = new Map<string, string>();
/** Dernier statut envoyé par salon, pour éviter les appels inutiles. */
const lastStatus = new Map<string, string>();
/** Salons où le bot n'a pas la permission : on n'insiste pas. */
const forbidden = new Set<string>();

export function setClient(c: Client<true>): void {
  client = c;
  refreshActivity();
}

function refreshActivity(): void {
  const latest = [...nowPlaying.values()].at(-1);
  client?.user.setActivity(latest ? { type: ActivityType.Listening, name: truncate(latest, 120) } : { type: ActivityType.Custom, name: 'custom', state: '🎧 /play pour lancer la musique' });
}

export async function setVoiceStatus(channelId: string | undefined, status: string): Promise<void> {
  if (!client || !channelId || forbidden.has(channelId) || lastStatus.get(channelId) === status) return;
  lastStatus.set(channelId, status);
  try {
    await client.rest.put(`/channels/${channelId}/voice-status`, { body: { status: truncate(status, 500) } });
  } catch (e) {
    const code = (e as { status?: number }).status;
    if (code === 403) forbidden.add(channelId);
    else console.warn(`[statut vocal] ${(e as Error).message}`);
  }
}

/** Morceau en cours d'un serveur (undefined = plus rien). */
export function showTrack(guildId: string, channelId: string | undefined, text: string | undefined): void {
  nowPlaying.delete(guildId);
  if (text) nowPlaying.set(guildId, text);
  refreshActivity();
  void setVoiceStatus(channelId, text ? `🎶 ${text}` : '');
}
