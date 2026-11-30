import { ContainerBuilder, MessageFlags, SlashCommandBuilder, TextDisplayBuilder } from 'discord.js';
import * as db from '../cache/db.js';
import { favorites, toggleFavorite, toSaved } from '../cache/store.js';
import { getOrCreatePlayer, getPlayer, type RadioMode } from '../player/GuildPlayer.js';
import { RADIO_TEXT } from '../player/panel.js';
import { recapFor, renderRecap } from '../stats/recap.js';
import { esc, fmtTime, truncate } from '../util/format.js';
import { ephemeral, enqueueSaved, joinProblem, savedToItems, sendable, shuffleInPlace, V2_EPHEMERAL, type Command } from './shared.js';

export const radio: Command = {
  data: new SlashCommandBuilder()
    .setName('radio')
    .setDescription('Quand la file est vide, la musique continue toute seule')
    .addStringOption((o) =>
      o
        .setName('mode')
        .setDescription('Comment choisir les morceaux')
        .setRequired(true)
        .addChoices(
          { name: 'salon : les favoris des personnes présentes', value: 'room' },
          { name: 'similaires : dans l’esprit du dernier morceau', value: 'similar' },
          { name: 'coupée', value: 'off' },
        ),
    ),
  async run(i) {
    const mode = i.options.getString('mode', true) as RadioMode;
    const existing = getPlayer(i.guildId);
    if (mode !== 'off' && !existing?.channelId) {
      // Démarrer la radio depuis rien : on rejoint le salon.
      const ch = sendable(i.channel);
      const problem = joinProblem(i.member, ch);
      if (problem) return i.reply(ephemeral(problem));
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      const p = getOrCreatePlayer(i.guildId);
      try {
        await p.join(i.member.voice.channel!, ch!);
      } catch (e) {
        return i.editReply(`⚠️ ${(e as Error).message}`);
      }
      p.setRadio(mode);
      return i.editReply(radioHint(mode));
    }
    const p = existing ?? getOrCreatePlayer(i.guildId);
    p.setRadio(mode);
    p.note(`📻 ${i.member.displayName} : ${RADIO_TEXT[mode].replace(/^📻 /, '')}`);
    return i.reply(ephemeral(radioHint(mode)));
  },
};

function radioHint(mode: RadioMode): string {
  if (mode === 'room') return '📻 **Radio du salon** : je pioche dans les ❤️ des personnes présentes (les morceaux aimés par plusieurs passent plus souvent), avec une découverte de temps en temps. Ajoute des favoris avec ❤️ sur le panneau !';
  if (mode === 'similar') return '📻 **Radio similaires** : quand la file est vide, j’enchaîne dans l’esprit du dernier morceau.';
  return '📻 Radio coupée.';
}

export const favoris: Command = {
  data: new SlashCommandBuilder()
    .setName('favoris')
    .setDescription('Morceaux aimés avec ❤️')
    .addSubcommand((s) =>
      s
        .setName('voir')
        .setDescription('Liste des favoris')
        .addUserOption((o) => o.setName('membre').setDescription('Les favoris de quelqu’un d’autre')),
    )
    .addSubcommand((s) =>
      s
        .setName('jouer')
        .setDescription('Ajoute des favoris à la file')
        .addUserOption((o) => o.setName('membre').setDescription('Les favoris de quelqu’un d’autre'))
        .addBooleanOption((o) => o.setName('melanger').setDescription('Mélanger (oui par défaut)')),
    )
    .addSubcommand((s) => s.setName('ajouter').setDescription('Ajoute le morceau en cours à tes favoris')),
  async run(i) {
    const sub = i.options.getSubcommand();
    const user = i.options.getUser('membre') ?? i.user;
    const mine = user.id === i.user.id;

    if (sub === 'ajouter') {
      const cur = getPlayer(i.guildId)?.current;
      if (!cur || cur.clip) return i.reply(ephemeral('Rien en cours.'));
      return i.reply(ephemeral(favoriteToggleText(i.user.id, cur.item)));
    }

    const favs = favorites(user.id);
    if (!favs.length) {
      return i.reply(ephemeral(mine ? 'Pas encore de favoris : clique ❤️ sur le panneau pendant un morceau que tu aimes.' : 'Cette personne n’a pas encore de favoris.'));
    }

    if (sub === 'voir') {
      const lines = favs.slice(0, 30).map((t, k) => `\`${String(k + 1).padStart(2)}\` ${esc(truncate(t.meta.title, 60))}${t.meta.artist ? ` — ${esc(truncate(t.meta.artist, 30))}` : ''} \`${fmtTime(t.meta.durationSec)}\``);
      const c = new ContainerBuilder()
        .setAccentColor(0xed4245)
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            [`### ❤️ Favoris de ${esc(mine ? i.member.displayName : user.displayName)} · ${favs.length}`, ...lines, favs.length > 30 ? `-# … et ${favs.length - 30} autres` : '', '-# `/favoris jouer` pour les écouter · `/radio salon` pour mixer ceux de tout le salon'].join('\n'),
          ),
        );
      return i.reply({ components: [c], flags: V2_EPHEMERAL, allowedMentions: { parse: [] } });
    }

    // jouer
    const ch = sendable(i.channel);
    const problem = joinProblem(i.member, ch);
    if (problem) return i.reply(ephemeral(problem));
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    const items = savedToItems(favs, i.member);
    if (i.options.getBoolean('melanger') ?? true) shuffleInPlace(items);
    try {
      const p = await enqueueSaved(i.member, ch!, items);
      p.note(`❤️ ${i.member.displayName} a ajouté ${items.length} favoris${mine ? '' : ` de ${user.displayName}`}`);
    } catch (e) {
      return i.editReply(`⚠️ ${(e as Error).message}`);
    }
    return i.editReply(`❤️ ${items.length} favori${items.length > 1 ? 's' : ''} ajouté${items.length > 1 ? 's' : ''} à la file.`);
  },
};

export function favoriteToggleText(userId: string, item: Parameters<typeof toSaved>[0]): string {
  const on = toggleFavorite(userId, toSaved(item));
  const n = favorites(userId).length;
  return on
    ? `❤️ **${esc(item.meta.title)}** ajouté à tes favoris (${n}). Il passera dans la **radio du salon** quand tu es là.`
    : `💔 **${esc(item.meta.title)}** retiré de tes favoris.`;
}


export const playlist: Command = {
  data: new SlashCommandBuilder()
    .setName('playlist')
    .setDescription('Playlists sauvegardées du serveur')
    .addSubcommand((s) =>
      s
        .setName('save')
        .setDescription('Sauvegarde le morceau en cours + la file')
        .addStringOption((o) => o.setName('nom').setDescription('Nom').setRequired(true).setMaxLength(50)),
    )
    .addSubcommand((s) =>
      s
        .setName('load')
        .setDescription('Ajoute une playlist sauvegardée à la file')
        .addStringOption((o) => o.setName('nom').setDescription('Nom').setRequired(true).setAutocomplete(true))
        .addBooleanOption((o) => o.setName('melanger').setDescription('Mélanger')),
    )
    .addSubcommand((s) => s.setName('list').setDescription('Liste les playlists sauvegardées'))
    .addSubcommand((s) =>
      s
        .setName('delete')
        .setDescription('Supprime une playlist sauvegardée')
        .addStringOption((o) => o.setName('nom').setDescription('Nom').setRequired(true).setAutocomplete(true)),
    ),
  async run(i) {
    const sub = i.options.getSubcommand();
    const name = i.options.getString('nom')?.trim() ?? '';

    if (sub === 'list') {
      const all = db.listPlaylists(i.guildId);
      if (!all.length) return i.reply(ephemeral('Aucune playlist. Crée-en une avec `/playlist save`.'));
      const lines = all.map((pl) => `• **${esc(pl.name)}** — ${pl.count} morceau(x), par ${esc(pl.owner)} <t:${Math.floor(pl.updatedAt / 1000)}:R>`);
      return i.reply(ephemeral(lines.join('\n')));
    }

    if (sub === 'save') {
      const p = getPlayer(i.guildId);
      const items = [...(p?.current && !p.current.clip ? [p.current.item] : []), ...(p?.queue ?? [])];
      if (!items.length) return i.reply(ephemeral('Rien à sauvegarder : la file est vide.'));
      const tracks = items.slice(0, 500).map((it) => toSaved(it));
      const existed = Boolean(db.loadPlaylist(i.guildId, name));
      db.savePlaylist(i.guildId, name, i.member.displayName, tracks);
      return i.reply(`💾 Playlist **${esc(name)}** ${existed ? 'mise à jour' : 'créée'} : ${tracks.length} morceau(x).`);
    }

    if (sub === 'delete') {
      return i.reply(db.deletePlaylist(i.guildId, name) ? `🗑️ Playlist **${esc(name)}** supprimée.` : ephemeral('Playlist introuvable.'));
    }

    // load
    const saved = db.loadPlaylist(i.guildId, name);
    if (!saved) return i.reply(ephemeral('Playlist introuvable.'));
    const ch = sendable(i.channel);
    const problem = joinProblem(i.member, ch);
    if (problem) return i.reply(ephemeral(problem));
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    const items = savedToItems(saved, i.member);
    if (i.options.getBoolean('melanger')) shuffleInPlace(items);
    try {
      const p = await enqueueSaved(i.member, ch!, items);
      p.note(`📂 ${i.member.displayName} a chargé la playlist « ${name} » (${items.length} morceaux)`);
    } catch (e) {
      return i.editReply(`⚠️ ${(e as Error).message}`);
    }
    return i.editReply(`📂 Playlist **${esc(name)}** : ${items.length} morceau(x) ajouté(s).`);
  },
  async autocomplete(i) {
    const q = i.options.getFocused().toLowerCase();
    return i.respond(
      db
        .listPlaylists(i.guildId)
        .filter((pl) => pl.name.toLowerCase().includes(q))
        .slice(0, 25)
        .map((pl) => ({ name: truncate(`${pl.name} (${pl.count})`, 100), value: pl.name })),
    );
  },
};

const PERIODS: Record<string, { label: string; ms: number }> = {
  semaine: { label: 'des 7 derniers jours', ms: 7 * 24 * 3600_000 },
  mois: { label: 'des 30 derniers jours', ms: 30 * 24 * 3600_000 },
  annee: { label: 'de l’année écoulée', ms: 365 * 24 * 3600_000 },
  tout: { label: 'depuis toujours', ms: Number.POSITIVE_INFINITY },
};

export const bilan: Command = {
  data: new SlashCommandBuilder()
    .setName('bilan')
    .setDescription('Le bilan d’écoute du serveur : tops, DJ, découvertes…')
    .addStringOption((o) =>
      o
        .setName('periode')
        .setDescription('Période (semaine par défaut)')
        .addChoices({ name: 'semaine', value: 'semaine' }, { name: 'mois', value: 'mois' }, { name: 'année', value: 'annee' }, { name: 'depuis toujours', value: 'tout' }),
    ),
  async run(i) {
    const per = PERIODS[i.options.getString('periode') ?? 'semaine']!;
    const since = Number.isFinite(per.ms) ? Date.now() - per.ms : 0;
    const r = recapFor(i.guildId, since);
    return i.reply({ ...renderRecap(`📊 Le bilan ${per.label}`, r), flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } });
  },
};
