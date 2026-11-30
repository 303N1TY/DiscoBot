/**
 * Étape 0 : test DAVE + transmission directe.
 *   npm run smoke -- <id_du_salon_vocal> [lien]
 * Rejoint le salon, joue 30 s (Opus transmis tel quel si la source le permet) et affiche
 * les transitions d'état et les messages DAVE. Échec si boucle de reconnexion.
 */
import {
  AudioPlayerStatus,
  createAudioPlayer,
  entersState,
  joinVoiceChannel,
  VoiceConnectionStatus,
} from '@discordjs/voice';
import { Client, GatewayIntentBits } from 'discord.js';
import { decide } from '../src/audio/pipeline.js';
import { createPlayable } from '../src/audio/stream.js';
import { requireDiscord } from '../src/config.js';
import { probe } from '../src/sources/ytdlp.js';

const [channelId, url = 'https://music.youtube.com/watch?v=fa5IWHDbftI'] = process.argv.slice(2);
if (!channelId) {
  console.error('Usage : npm run smoke -- <id_du_salon_vocal> [lien]');
  process.exit(1);
}

const { token } = requireDiscord();
const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates] });
await client.login(token);
await new Promise((r) => client.once('clientReady', r));

const channel = await client.channels.fetch(channelId);
if (!channel?.isVoiceBased()) throw new Error('Ce n’est pas un salon vocal');

const conn = joinVoiceChannel({
  channelId: channel.id,
  guildId: channel.guild.id,
  adapterCreator: channel.guild.voiceAdapterCreator,
  selfDeaf: true,
  debug: true,
});
let transitions = 0;
conn.on('stateChange', (o, n) => {
  transitions++;
  console.log(`[voice] ${o.status} -> ${n.status}`);
});
conn.on('debug', (m) => {
  if (/dave|e2ee|mls|epoch|transition/i.test(m)) console.log(`[dave] ${m}`);
});
conn.on('error', (e) => console.error('[voice error]', e));

await entersState(conn, VoiceConnectionStatus.Ready, 20_000);
console.log('✅ Connecté au vocal. DAVE :', conn.state.status === VoiceConnectionStatus.Ready ? 'session prête' : '?');

const p = await probe(url);
const decision = decide({ acodec: p.stream.acodec, volume: 1, qualityMode: 'pure', targetLufs: -14 });
console.log(`Source ${p.stream.acodec} ${p.stream.abrKbps ?? '?'} kbps → ${decision.reason}`);
const handle = createPlayable({ stream: p.stream, decision, bitrateKbps: 128 }, null);

const player = createAudioPlayer();
player.on('stateChange', (o, n) => console.log(`[player] ${o.status} -> ${n.status}`));
player.on('error', (e) => console.error('[player error]', e.message));
conn.subscribe(player);
player.play(handle.resource);
await entersState(player, AudioPlayerStatus.Playing, 15_000);
console.log('🎵 Lecture en cours (30 s)… écoute dans le salon.');

await new Promise((r) => setTimeout(r, 30_000));
const ok = conn.state.status === VoiceConnectionStatus.Ready && transitions < 10;
console.log(ok ? '✅ Test réussi : connexion stable.' : `❌ Connexion instable (${transitions} transitions, état ${conn.state.status}).`);
if (handle.stderr()) console.log('ffmpeg :', handle.stderr());
handle.kill();
conn.destroy();
await client.destroy();
process.exit(ok ? 0 : 1);
