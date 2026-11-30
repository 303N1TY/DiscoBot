import { SlashCommandBuilder } from 'discord.js';
import type { LoopMode } from '../player/GuildPlayer.js';
import { LOOP_TEXT, renderQueue, trackTitle } from '../player/panel.js';
import { controllable, ephemeral, readOnly, V2_EPHEMERAL, type Command } from './shared.js';

export const file: Command = {
  data: new SlashCommandBuilder()
    .setName('file')
    .setDescription('File d’attente (tout se fait aussi depuis le panneau)')
    .addSubcommand((s) =>
      s
        .setName('voir')
        .setDescription('Affiche la file, avec un menu pour agir sur chaque morceau')
        .addIntegerOption((o) => o.setName('page').setDescription('Page').setMinValue(1)),
    )
    .addSubcommand((s) =>
      s
        .setName('retirer')
        .setDescription('Retire un morceau')
        .addIntegerOption((o) => o.setName('position').setDescription('Position dans la file').setMinValue(1).setRequired(true)),
    )
    .addSubcommand((s) =>
      s
        .setName('deplacer')
        .setDescription('Déplace un morceau')
        .addIntegerOption((o) => o.setName('de').setDescription('Position actuelle').setMinValue(1).setRequired(true))
        .addIntegerOption((o) => o.setName('vers').setDescription('Nouvelle position (1 = prochain)').setMinValue(1).setRequired(true)),
    )
    .addSubcommand((s) =>
      s
        .setName('aller')
        .setDescription('Saute directement à un morceau (ceux d’avant sont retirés)')
        .addIntegerOption((o) => o.setName('position').setDescription('Position dans la file').setMinValue(1).setRequired(true)),
    )
    .addSubcommand((s) => s.setName('vider').setDescription('Vide la file (le morceau en cours continue)'))
    .addSubcommand((s) => s.setName('melanger').setDescription('Mélange la file'))
    .addSubcommand((s) =>
      s
        .setName('boucle')
        .setDescription('Répétition')
        .addStringOption((o) =>
          o
            .setName('mode')
            .setDescription('Que répéter')
            .setRequired(true)
            .addChoices({ name: 'rien', value: 'off' }, { name: 'le morceau', value: 'track' }, { name: 'la file', value: 'queue' }),
        ),
    )
    .addSubcommand((s) =>
      s
        .setName('equitable')
        .setDescription('Alterne les demandes entre les personnes (A, B, C, A, B…)')
        .addBooleanOption((o) => o.setName('actif').setDescription('Activer ou non').setRequired(true)),
    ),
  async run(i) {
    const sub = i.options.getSubcommand();
    const who = i.member.displayName;

    if (sub === 'voir') {
      const p = readOnly(i);
      if (!p) return;
      return i.reply({ ...renderQueue(p, i.options.getInteger('page') ?? 1), flags: V2_EPHEMERAL });
    }

    const p = await controllable(i);
    if (!p) return;
    switch (sub) {
      case 'retirer': {
        const it = p.remove(i.options.getInteger('position', true));
        if (!it) return i.reply(ephemeral('Position invalide.'));
        p.note(`🗑️ ${who} a retiré « ${it.meta.title} »`);
        return i.reply(ephemeral(`🗑️ Retiré : ${trackTitle(it)}`));
      }
      case 'deplacer': {
        const to = i.options.getInteger('vers', true);
        const it = p.move(i.options.getInteger('de', true), to);
        if (!it) return i.reply(ephemeral('Position invalide.'));
        p.note(`↕️ ${who} a déplacé « ${it.meta.title} » en position ${Math.min(to, p.queue.length)}`);
        return i.reply(ephemeral(`↕️ ${trackTitle(it)} → position ${Math.min(to, p.queue.length)}`));
      }
      case 'aller': {
        const it = p.skipTo(i.options.getInteger('position', true));
        if (!it) return i.reply(ephemeral('Position invalide.'));
        p.note(`⏭️ ${who} a sauté jusqu’à « ${it.meta.title} »`);
        return i.reply(ephemeral(`⏭️ Direction : ${trackTitle(it)}`));
      }
      case 'vider': {
        const n = p.clear();
        p.note(`🧹 ${who} a vidé la file (${n} morceaux)`);
        return i.reply(ephemeral(`🧹 ${n} morceau(x) retiré(s).`));
      }
      case 'melanger': {
        const n = p.shuffle();
        p.note(`🔀 ${who} a mélangé la file`);
        return i.reply(ephemeral(`🔀 ${n} morceau(x) mélangé(s).`));
      }
      case 'boucle': {
        const mode = i.options.getString('mode', true) as LoopMode;
        p.setLoop(mode);
        p.note(`${mode === 'off' ? '➡️' : '🔁'} ${who} : ${LOOP_TEXT[mode].replace(/^\S+ /, '').toLowerCase()}`);
        return i.reply(ephemeral(LOOP_TEXT[mode]));
      }
      case 'equitable': {
        const on = i.options.getBoolean('actif', true);
        p.setFair(on);
        p.note(`⚖️ ${who} a ${on ? 'activé' : 'désactivé'} la file équitable`);
        return i.reply(ephemeral(on ? '⚖️ File équitable : les demandes alternent entre les personnes.' : '⚖️ File équitable désactivée.'));
      }
    }
  },
};
