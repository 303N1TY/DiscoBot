/** Commandes du mode DJ : /soiree (arc d'énergie) et /battle (duel de choix entre deux membres). */
import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import { analysisEnabled } from '../audio/analysis.js';
import { totals } from '../game/battle.js';
import { ARC_LABEL, parseDuration, type SoireeArc } from '../player/soiree.js';
import { resolveQuery } from '../sources/resolve.js';
import { fmtTime } from '../util/format.js';
import { play } from './music.js';
import { controllable, ephemeral, type Command } from './shared.js';

export const soiree: Command = {
  data: new SlashCommandBuilder()
    .setName('soiree')
    .setDescription('Réordonne la file comme un set : énergie qui monte, tempos proches, tonalités voisines')
    .addStringOption((o) =>
      o
        .setName('arc')
        .setDescription('Forme de la soirée')
        .addChoices(...(Object.keys(ARC_LABEL) as SoireeArc[]).map((k) => ({ name: ARC_LABEL[k], value: k }))),
    )
    .addStringOption((o) => o.setName('duree').setDescription('Durée visée : 3h, 1h30, 90min… (par défaut : celle de la file)')),
  async run(i) {
    const p = await controllable(i);
    if (!p) return;
    if (p.queue.length < 3) return i.reply(ephemeral('Il faut au moins 3 morceaux dans la file pour composer une soirée.'));
    const raw = i.options.getString('duree') ?? undefined;
    const total = parseDuration(raw);
    if (raw && !total) return i.reply(ephemeral('Durée illisible : essaie `3h`, `1h30` ou `90min`.'));
    const arc = (i.options.getString('arc') ?? 'montee') as SoireeArc;
    const r = p.soiree(arc, total);
    const lines = [
      `🎉 **Mode Soirée** · ${ARC_LABEL[arc]}${total ? ` sur ${fmtTime(total)}` : ''}`,
      `${r.total} morceaux réordonnés, dont ${r.analysed} analysés (tempo, tonalité, énergie).`,
    ];
    if (!analysisEnabled()) lines.push('-# ⚠️ Analyse audio non installée (`ANALYSIS_PYTHON`) : seule la file équitable est prise en compte.');
    else if (r.analysed < r.total) lines.push('-# Les autres sont en cours d’analyse : relance `/soiree` dans quelques minutes pour les placer au mieux.');
    p.refreshPanel();
    return i.reply(ephemeral(lines.join('\n')));
  },
};

export const battleCmd: Command = {
  data: new SlashCommandBuilder()
    .setName('battle')
    .setDescription('Duel de choix musicaux entre deux membres, noté par le salon')
    .addSubcommand((s) =>
      s
        .setName('debut')
        .setDescription('Lance une battle contre quelqu’un du salon')
        .addUserOption((o) => o.setName('adversaire').setDescription('Ton adversaire').setRequired(true))
        .addIntegerOption((o) => o.setName('manches').setDescription('Choix par personne (3 par défaut)').setMinValue(1).setMaxValue(10)),
    )
    .addSubcommand((s) =>
      s
        .setName('choisir')
        .setDescription('Choisis le prochain morceau (à ton tour)')
        .addStringOption((o) => o.setName('recherche').setDescription('Lien ou recherche').setRequired(true).setAutocomplete(true)),
    )
    .addSubcommand((s) => s.setName('score').setDescription('Score de la battle en cours'))
    .addSubcommand((s) => s.setName('fin').setDescription('Arrête la battle en cours')),
  autocomplete: (i) => play.autocomplete!(i),
  async run(i) {
    const p = await controllable(i);
    if (!p) return;
    const sub = i.options.getSubcommand();
    const me = { id: i.member.id, name: i.member.displayName };

    if (sub === 'debut') {
      if (p.battle) return i.reply(ephemeral('Une battle est déjà en cours (`/battle fin` pour l’arrêter).'));
      const opp = i.options.getMember('adversaire');
      if (!opp || opp.user.bot || opp.id === me.id) return i.reply(ephemeral('Choisis un adversaire humain, autre que toi.'));
      if (opp.voice.channelId !== p.channelId) return i.reply(ephemeral(`${opp.displayName} doit être dans le salon vocal.`));
      const st = p.startBattle(me, { id: opp.id, name: opp.displayName }, i.options.getInteger('manches') ?? 3);
      p.note(`⚔️ Battle : ${me.name} contre ${opp.displayName}`);
      return i.reply({
        content: `⚔️ **Battle !** ${me.name} contre <@${opp.id}> · ${st.rounds} choix chacun.\nÀ toi de commencer : \`/battle choisir\`. Le salon vote 🔥 / 💤 sur le panneau ; réactions et enchaînement (tempo, tonalité) comptent aussi.`,
        allowedMentions: { users: [opp.id] },
      });
    }

    const st = p.battle;
    if (!st) return i.reply(ephemeral('Aucune battle en cours : `/battle debut`.'));

    if (sub === 'score') {
      const t = totals(st);
      const done = st.picks.filter((x) => x.score !== undefined).length;
      return i.reply(ephemeral(`⚔️ ${st.a.name} **${t.a}** – **${t.b}** ${st.b.name} · ${done}/${2 * st.rounds} choix notés · au tour de ${st[st.turn].name}`));
    }
    if (sub === 'fin') {
      const t = totals(st);
      p.endBattle();
      return i.reply({ content: `⚔️ Battle arrêtée par ${me.name} · ${st.a.name} ${t.a} – ${t.b} ${st.b.name}`, allowedMentions: { parse: [] } });
    }

    // choisir
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      const res = await resolveQuery(i.options.getString('recherche', true), me.name);
      const item = res.items[0];
      if (!item) return i.editReply('Rien trouvé pour cette recherche.');
      item.requesterId = me.id;
      const no = p.battlePick(me.id, item);
      if (no) return i.editReply(`⚠️ ${no}`);
      p.note(`⚔️ ${me.name} a choisi « ${item.meta.title} »`);
      return i.editReply(`⚔️ Choix enregistré : **${item.meta.title}**. Il passe juste après le morceau en cours.`);
    } catch (e) {
      return i.editReply(`⚠️ ${(e as Error).message}`);
    }
  },
};
