import { ContainerBuilder, MessageFlags, SlashCommandBuilder, TextDisplayBuilder } from 'discord.js';
import { stemsEnabled } from '../audio/stems.js';
import * as db from '../cache/db.js';
import { blindtestLeaderboard, favoritesOf, guildTracks, toSaved } from '../cache/store.js';
import { BlindTest, cleanPool, getGame, MIN_POOL } from '../game/blindtest.js';
import { getOrCreatePlayer } from '../player/GuildPlayer.js';
import { resolveQuery } from '../sources/resolve.js';
import { esc, truncate } from '../util/format.js';
import { ephemeral, isPrivileged, joinProblem, sendable, type Command } from './shared.js';

export const blindtest: Command = {
  data: new SlashCommandBuilder()
    .setName('blindtest')
    .setDescription('Blind test musical dans le salon vocal')
    .addSubcommand((s) =>
      s
        .setName('lancer')
        .setDescription('Lance une partie')
        .addStringOption((o) =>
          o.setName('source').setDescription('Favoris du salon, classiques du serveur, une playlist sauvegardée ou un lien de playlist').setRequired(true).setAutocomplete(true),
        )
        .addIntegerOption((o) => o.setName('manches').setDescription('Nombre de manches (10 par défaut)').setMinValue(3).setMaxValue(30))
        .addIntegerOption((o) => o.setName('duree').setDescription('Durée d’un extrait en secondes (20 par défaut)').setMinValue(8).setMaxValue(40))
        .addBooleanOption((o) => o.setName('acapella').setDescription('Manches a cappella : seulement la voix (séparation de pistes)')),
    )
    .addSubcommand((s) => s.setName('stop').setDescription('Arrête la partie en cours'))
    .addSubcommand((s) => s.setName('classement').setDescription('Classement de tous les temps du serveur')),
  async run(i) {
    const sub = i.options.getSubcommand();

    if (sub === 'classement') {
      const rows = blindtestLeaderboard(i.guildId, 10);
      const medals = ['🥇', '🥈', '🥉'];
      const lines = rows.map(
        (r, k) => `${medals[k] ?? `\`${k + 1}.\``} **${esc(r.userName)}** · ${r.points} pts · ${r.found} trouvés · ${r.wins} victoire${r.wins > 1 ? 's' : ''} en ${r.games} partie${r.games > 1 ? 's' : ''}`,
      );
      const c = new ContainerBuilder()
        .setAccentColor(0xeb459e)
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(['## 🏆 Blind test · classement', lines.length ? lines.join('\n') : '_Aucune partie jouée. `/blindtest lancer` !_'].join('\n')));
      return i.reply({ components: [c], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } });
    }

    if (sub === 'stop') {
      const g = getGame(i.guildId);
      if (!g) return i.reply(ephemeral('Aucune partie en cours.'));
      if (g.hostId !== i.user.id && !isPrivileged(i.member)) return i.reply(ephemeral('Seule la personne qui a lancé la partie (ou un modérateur) peut l’arrêter.'));
      g.stop();
      return i.reply(ephemeral('⏹️ Partie arrêtée.'));
    }

    // lancer
    if (getGame(i.guildId)) return i.reply(ephemeral('Une partie est déjà en cours.'));
    const ch = sendable(i.channel);
    const problem = joinProblem(i.member, ch);
    if (problem) return i.reply(ephemeral(problem));
    await i.deferReply();

    const source = i.options.getString('source', true).trim();
    let pool: db.SavedTrack[];
    let label: string;
    try {
      if (source === 'fav') {
        const ids = [...i.member.voice.channel!.members.filter((m) => !m.user.bot).keys()];
        pool = favoritesOf(ids).map((f) => f.track);
        label = 'les favoris du salon';
      } else if (source === 'hist') {
        pool = guildTracks(i.guildId, 400);
        label = 'les classiques du serveur';
      } else if (source.startsWith('pl:')) {
        pool = db.loadPlaylist(i.guildId, source.slice(3)) ?? [];
        label = `la playlist « ${source.slice(3)} »`;
      } else if (/^https?:\/\//i.test(source)) {
        const res = await resolveQuery(source, i.member.displayName);
        pool = res.items.map((it) => toSaved(it));
        label = res.collection ?? 'ce lien';
      } else {
        const named = db.loadPlaylist(i.guildId, source);
        pool = named ?? [];
        label = `la playlist « ${source} »`;
      }
    } catch (e) {
      return i.editReply(`⚠️ ${(e as Error).message}`);
    }
    pool = cleanPool(pool);
    if (pool.length < MIN_POOL) {
      return i.editReply(`⚠️ Il faut au moins ${MIN_POOL} morceaux différents dans ${esc(label)} (trouvés : ${pool.length}).`);
    }

    const player = getOrCreatePlayer(i.guildId);
    try {
      await player.join(i.member.voice.channel!, ch!);
    } catch (e) {
      return i.editReply(`⚠️ ${(e as Error).message}`);
    }
    const rounds = Math.min(i.options.getInteger('manches') ?? 10, pool.length);
    const clip = i.options.getInteger('duree') ?? 20;
    const acapella = (i.options.getBoolean('acapella') ?? false) && stemsEnabled();
    BlindTest.start([i.guildId, player, ch!, pool, rounds, clip, i.user.id, acapella]);
    return i.editReply(
      `🎯 **${esc(i.member.displayName)}** lance un blind test${acapella ? ' **a cappella** 🎙️' : ''} sur ${esc(label)} : ${rounds} manches de ${clip} s. Tout le monde dans <#${player.channelId}> peut jouer !`,
    );
  },
  async autocomplete(i) {
    const q = i.options.getFocused().toLowerCase();
    const opts = [
      { name: '❤️ Les favoris des personnes du salon', value: 'fav' },
      { name: '🕘 Les classiques du serveur (historique d’écoute)', value: 'hist' },
      ...db.listPlaylists(i.guildId).map((pl) => ({ name: truncate(`📂 Playlist « ${pl.name} » (${pl.count})`, 100), value: truncate(`pl:${pl.name}`, 100) })),
    ];
    if (/^https?:\/\//.test(q)) return i.respond([{ name: truncate(`🔗 ${q}`, 100), value: truncate(i.options.getFocused(), 100) }]);
    return i.respond(opts.filter((o) => o.name.toLowerCase().includes(q)).slice(0, 25));
  },
};
