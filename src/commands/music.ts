import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import { MAX_BITRATE_KBPS } from '../audio/pipeline.js';
import { favorites, recentByUser } from '../cache/store.js';
import { getOrCreatePlayer, getPlayer, type GuildPlayer } from '../player/GuildPlayer.js';
import { card } from '../player/panel.js';
import { findLyrics, lyricsQuery } from '../sources/lyrics.js';
import { musicUrl, searchSongs } from '../sources/ytmusic.js';
import { esc, fmtTime, parseTime, truncate } from '../util/format.js';
import { controllable, ephemeral, isPrivileged, playQuery, resumeSession, sendable, type Command } from './shared.js';

/** URL rejouable d'un morceau sauvegardé (autocomplétion). */
function replayUrl(t: { pageUrl?: string; spotify?: { id: string } }): string | undefined {
  return t.pageUrl ?? (t.spotify ? `https://open.spotify.com/track/${t.spotify.id}` : undefined);
}

export const play: Command = {
  data: new SlashCommandBuilder()
    .setName('play')
    .setDescription('Joue un lien (YouTube, SoundCloud, Spotify) ou une recherche')
    .addStringOption((o) =>
      o.setName('recherche').setDescription('Lien ou texte à chercher (laisse vide pour tes récents et favoris)').setRequired(true).setAutocomplete(true),
    )
    .addBooleanOption((o) => o.setName('ensuite').setDescription('Placer en tête de file'))
    .addBooleanOption((o) => o.setName('melanger').setDescription('Mélanger la playlist ajoutée'))
    .addIntegerOption((o) =>
      o.setName('derniers').setDescription('Playlist : seulement les N derniers ajouts, du plus récent au plus ancien').setMinValue(1).setMaxValue(100),
    ),
  async run(i) {
    const channel = sendable(i.channel);
    if (!i.member.voice.channel) return i.reply(ephemeral('Rejoins d’abord un salon vocal.'));
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      const msg = await playQuery(i.member, channel!, i.options.getString('recherche', true), {
        next: i.options.getBoolean('ensuite') ?? false,
        shuffle: i.options.getBoolean('melanger') ?? false,
        last: i.options.getInteger('derniers') ?? undefined,
      });
      return i.editReply(msg);
    } catch (e) {
      return i.editReply(`⚠️ ${(e as Error).message}`);
    }
  },
  async autocomplete(i) {
    const q = i.options.getFocused().trim();
    if (/^https?:\/\/|^spotify:/i.test(q)) return i.respond([]);
    if (q.length < 2) {
      // Champ vide : tes derniers morceaux et tes favoris.
      const seen = new Set<string>();
      const out: Array<{ name: string; value: string }> = [];
      const add = (prefix: string, t: { meta: { title: string; artist?: string }; pageUrl?: string; spotify?: { id: string } }) => {
        const url = replayUrl(t);
        if (!url || seen.has(url) || url.length > 100 || out.length >= 25) return;
        seen.add(url);
        out.push({ name: truncate(`${prefix} ${t.meta.title}${t.meta.artist ? ` — ${t.meta.artist}` : ''}`, 100), value: url });
      };
      for (const t of recentByUser(i.user.id, 10)) add('🕘', t);
      for (const t of favorites(i.user.id)) add('❤️', t);
      return i.respond(out);
    }
    const results = await Promise.race([searchSongs(q, 8).catch(() => []), new Promise<[]>((r) => setTimeout(() => r([]), 2500))]);
    return i.respond(
      results.map((s) => ({
        name: truncate(`${s.title} — ${s.artists.join(', ')} (${fmtTime(s.durationSec)})`, 100),
        value: musicUrl(s.videoId),
      })),
    );
  },
};

export const skip: Command = {
  data: new SlashCommandBuilder().setName('skip').setDescription('Passe au morceau suivant (vote à partir de 3 personnes)'),
  async run(i) {
    const p = await controllable(i);
    if (!p) return;
    return i.reply(ephemeral(skipFor(p, i.member.id, i.member.displayName, isPrivileged(i.member))));
  },
};

/** Logique commune à /skip et au bouton ⏭️. */
export function skipFor(p: GuildPlayer, userId: string, name: string, privileged: boolean): string {
  const cur = p.current;
  if (!cur) return 'Rien à passer.';
  const r = p.requestSkip(userId, privileged);
  if (r.skipped) {
    p.note(`⏭️ ${name} a passé « ${cur.item.meta.title} »`);
    return '⏭️ Suivant.';
  }
  return `🗳️ Vote enregistré : ${r.votes}/${r.needed}. Il faut l’accord de la moitié du salon (ou de la personne qui a demandé le morceau).`;
}

export const stop: Command = {
  data: new SlashCommandBuilder().setName('stop').setDescription('Arrête, vide la file et quitte le salon'),
  async run(i) {
    const p = await controllable(i);
    if (!p) return;
    p.destroy('user');
    return i.reply(ephemeral('⏹️ Arrêté.'));
  },
};

export const seek: Command = {
  data: new SlashCommandBuilder()
    .setName('seek')
    .setDescription('Va à un moment du morceau')
    .addStringOption((o) => o.setName('position').setDescription('ex. 1:30, 90, 2m10, +30, -15').setRequired(true)),
  async run(i) {
    const p = await controllable(i);
    if (!p) return;
    if (!p.current) return i.reply(ephemeral('Rien en cours.'));
    const raw = i.options.getString('position', true).trim();
    const rel = raw.match(/^([+-])\s*(.+)$/);
    const parsed = parseTime(rel ? rel[2]! : raw);
    if (parsed === undefined) return i.reply(ephemeral('Format non reconnu. Exemples : `1:30`, `90`, `2m10`, `+30`, `-15`.'));
    let target = rel ? p.elapsedSec() + (rel[1] === '+' ? parsed : -parsed) : parsed;
    const dur = p.current.item.meta.durationSec;
    if (dur && target >= dur - 1) return i.reply(ephemeral(`Le morceau dure ${fmtTime(dur)}.`));
    target = Math.max(0, target);
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    await p.seek(target);
    p.note(`⏩ ${i.member.displayName} est allé à ${fmtTime(target)}`);
    return i.editReply(`⏩ ${fmtTime(target)}`);
  },
};

export const lecteur: Command = {
  data: new SlashCommandBuilder().setName('lecteur').setDescription('Ramène le panneau de lecture en bas de ce salon'),
  async run(i) {
    const p = getPlayer(i.guildId);
    if (!p) return i.reply(ephemeral('Je ne joue rien en ce moment. Lance quelque chose avec `/play`.'));
    const ch = sendable(i.channel);
    if (!ch) return i.reply(ephemeral('Je ne peux pas écrire dans ce salon.'));
    await i.reply(ephemeral('⤵️ Panneau ramené ici.'));
    return p.postPanel(ch);
  },
};

export const reprendre: Command = {
  data: new SlashCommandBuilder().setName('reprendre').setDescription('Reprend la session interrompue par un redémarrage du bot'),
  async run(i) {
    const ch = sendable(i.channel);
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      return i.editReply(await resumeSession(i.member, ch!));
    } catch (e) {
      return i.editReply(`⚠️ ${(e as Error).message}`);
    }
  },
};

export const paroles: Command = {
  data: new SlashCommandBuilder()
    .setName('paroles')
    .setDescription('Paroles du morceau en cours (ou d’une recherche). Astuce : 🎤 sur le panneau pour le karaoké')
    .addStringOption((o) => o.setName('recherche').setDescription('« Artiste - Titre » (sinon le morceau en cours)')),
  async run(i) {
    const raw = i.options.getString('recherche');
    let q: { title: string; artist: string; duration?: number };
    if (raw) {
      const [a, ...t] = raw.split(/\s+[-–—]\s+/);
      q = t.length ? { artist: a!, title: t.join(' - ') } : { artist: '', title: raw };
    } else {
      const cur = getPlayer(i.guildId)?.current;
      if (!cur || cur.clip) return i.reply(ephemeral('Rien en cours : précise `recherche: Artiste - Titre`.'));
      q = lyricsQuery(cur.item);
    }
    await i.deferReply();
    const l = await findLyrics(q).catch(() => undefined);
    if (!l) return i.editReply(`Pas de paroles trouvées pour **${esc(q.artist ? `${q.artist} – ${q.title}` : q.title)}**.`);
    const body = l.instrumental && !l.text ? '_Instrumental_' : esc(l.text);
    return i.editReply({
      ...card(truncate(`### 📝 ${esc(l.artist)} — ${esc(l.title)}\n${body}\n\n-# Paroles : lrclib.net${l.synced ? ' · version synchronisée dispo : 🎤 sur le panneau' : ''}`, 3900)),
      flags: MessageFlags.IsComponentsV2,
    });
  },
};

export const audio: Command = {
  data: new SlashCommandBuilder()
    .setName('audio')
    .setDescription('Réglages audio')
    .addSubcommand((s) =>
      s
        .setName('volume')
        .setDescription('Volume (100 % = transmission directe possible)')
        .addIntegerOption((o) => o.setName('pourcent').setDescription('0 à 200').setMinValue(0).setMaxValue(200).setRequired(true)),
    )
    .addSubcommand((s) =>
      s
        .setName('qualite')
        .setDescription('Mode de correction de volume et débit')
        .addStringOption((o) =>
          o
            .setName('mode')
            .setDescription('auto : direct sauf gros écart de volume · pure : jamais de correction · normalized : volume homogène')
            .addChoices({ name: 'auto', value: 'auto' }, { name: 'pure', value: 'pure' }, { name: 'normalized', value: 'normalized' }),
        )
        .addIntegerOption((o) =>
          o.setName('debit').setDescription(`Débit Opus en kbps quand on ré-encode (0 = auto, max ${MAX_BITRATE_KBPS})`).setMinValue(0).setMaxValue(MAX_BITRATE_KBPS),
        ),
    ),
  async run(i) {
    if (i.options.getSubcommand() === 'volume') {
      const p = await controllable(i);
      if (!p) return;
      const v = i.options.getInteger('pourcent', true);
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      await p.applySettings({ volume: v / 100 });
      p.note(`🔊 ${i.member.displayName} a réglé le volume à ${v} %`);
      return i.editReply(
        `🔊 Volume ${v} %${v !== 100 ? '. Ça oblige à ré-encoder : pour régler seulement ton volume, sans perte, fais clic droit sur le bot → volume utilisateur.' : '.'}`,
      );
    }
    const p = getOrCreatePlayer(i.guildId);
    const mode = i.options.getString('mode') as GuildPlayer['settings']['mode'] | null;
    const debit = i.options.getInteger('debit');
    const summary = () => `⚙️ Mode **${p.settings.mode}**, débit **${p.settings.bitrateKbps ? `${p.settings.bitrateKbps} kbps` : 'auto'}**.`;
    if (mode === null && debit === null) return i.reply(ephemeral(summary()));
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    await p.applySettings({ ...(mode ? { mode } : {}), ...(debit !== null ? { bitrateKbps: debit } : {}) });
    p.note(`⚙️ ${i.member.displayName} a changé la qualité`);
    return i.editReply(summary());
  },
};
