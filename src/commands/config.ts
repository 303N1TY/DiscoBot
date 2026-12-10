import { ChannelType, ContainerBuilder, PermissionFlagsBits, SlashCommandBuilder, TextDisplayBuilder } from 'discord.js';
import { guildSettings, updateGuildSettings, type GuildSettings } from '../cache/store.js';
import { analysisEnabled } from '../audio/analysis.js';
import { stemsEnabled } from '../audio/stems.js';
import { messageContentEnabled } from '../intents.js';
import { RADIO_TEXT } from '../player/panel.js';
import { V2_EPHEMERAL, type Command } from './shared.js';

const onOff = (b: boolean) => (b ? '✅ activé' : '❌ désactivé');

function summary(s: GuildSettings): string {
  return [
    '### ⚙️ Réglages du serveur',
    `**Salon de requêtes** · ${s.requestChannelId ? `<#${s.requestChannelId}>${messageContentEnabled() ? '' : ' ⚠️ intent *Message Content* à activer'}` : 'aucun'}`,
    `**Bilan hebdo** · ${s.recapChannelId ? `<#${s.recapChannelId}>, le lundi à 10 h` : 'désactivé'}`,
    `**Vote pour passer** · ${onOff(s.voteSkip)} (à partir de 3 personnes)`,
    `**SponsorBlock** · ${onOff(s.sponsorblock)} (coupe les intros/outros parlées des clips)`,
    `**File équitable** · ${onOff(s.fairQueue)}`,
    `**Karaoké** · ${onOff(s.karaoke)}`,
    `**Radio** · ${RADIO_TEXT[s.radio]}`,
    `**Karaoké sans la voix** · ${onOff(s.karaokeNoVocals)}${stemsEnabled() ? '' : ' · ⚠️ séparation de pistes non installée'}`,
    `**Mode Edit** · ${onOff(s.edit)} (intros et outros trop longues raccourcies)`,
    `**Transitions DJ** · ${onOff(s.transitions)}${analysisEnabled() ? ' (calées sur les temps quand les tempos s’accordent)' : ' · ⚠️ analyse audio non installée (`ANALYSIS_PYTHON`)'}`,
  ].join('\n');
}

export const configCmd: Command = {
  data: new SlashCommandBuilder()
    .setName('config')
    .setDescription('Réglages du bot sur ce serveur')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((s) => s.setName('voir').setDescription('Affiche les réglages'))
    .addSubcommand((s) =>
      s
        .setName('salon-requetes')
        .setDescription('Salon où chaque message (lien ou recherche) est ajouté à la file')
        .addChannelOption((o) => o.setName('salon').setDescription('Laisser vide pour désactiver').addChannelTypes(ChannelType.GuildText)),
    )
    .addSubcommand((s) =>
      s
        .setName('bilan-hebdo')
        .setDescription('Salon où poster le bilan de la semaine, chaque lundi')
        .addChannelOption((o) => o.setName('salon').setDescription('Laisser vide pour désactiver').addChannelTypes(ChannelType.GuildText)),
    )
    .addSubcommand((s) =>
      s
        .setName('vote-skip')
        .setDescription('Passer un morceau demande un vote à partir de 3 personnes')
        .addBooleanOption((o) => o.setName('actif').setDescription('Activer ou non').setRequired(true)),
    )
    .addSubcommand((s) =>
      s
        .setName('sponsorblock')
        .setDescription('Couper les passages non musicaux des clips YouTube')
        .addBooleanOption((o) => o.setName('actif').setDescription('Activer ou non').setRequired(true)),
    )
    .addSubcommand((s) =>
      s
        .setName('transitions')
        .setDescription('Enchaîner les morceaux comme un DJ (calés sur les temps, échange des basses)')
        .addBooleanOption((o) => o.setName('actif').setDescription('Activer ou non').setRequired(true)),
    )
    .addSubcommand((s) =>
      s
        .setName('edit')
        .setDescription('Raccourcir les intros et outros trop longues (morceaux analysés)')
        .addBooleanOption((o) => o.setName('actif').setDescription('Activer ou non').setRequired(true)),
    )
    .addSubcommand((s) =>
      s
        .setName('karaoke-sans-voix')
        .setDescription('En karaoké, jouer l’instrumental (voix retirée par séparation de pistes)')
        .addBooleanOption((o) => o.setName('actif').setDescription('Activer ou non').setRequired(true)),
    ),
  async run(i) {
    const sub = i.options.getSubcommand();
    let s = guildSettings(i.guildId);
    let extra = '';
    switch (sub) {
      case 'salon-requetes': {
        const ch = i.options.getChannel('salon');
        s = updateGuildSettings(i.guildId, { requestChannelId: ch?.id });
        if (ch && !messageContentEnabled()) {
          extra =
            '\n\n⚠️ Pour lire les messages, active **Message Content Intent** sur https://discord.com/developers/applications → ton app → *Bot*, puis redémarre le bot (`npm run up`).';
        }
        break;
      }
      case 'bilan-hebdo':
        s = updateGuildSettings(i.guildId, { recapChannelId: i.options.getChannel('salon')?.id });
        break;
      case 'vote-skip':
        s = updateGuildSettings(i.guildId, { voteSkip: i.options.getBoolean('actif', true) });
        break;
      case 'sponsorblock':
        s = updateGuildSettings(i.guildId, { sponsorblock: i.options.getBoolean('actif', true) });
        break;
      case 'karaoke-sans-voix':
        s = updateGuildSettings(i.guildId, { karaokeNoVocals: i.options.getBoolean('actif', true) });
        break;
      case 'edit':
        s = updateGuildSettings(i.guildId, { edit: i.options.getBoolean('actif', true) });
        break;
      case 'transitions':
        s = updateGuildSettings(i.guildId, { transitions: i.options.getBoolean('actif', true) });
        break;
    }
    const c = new ContainerBuilder().setAccentColor(0x5865f2).addTextDisplayComponents(new TextDisplayBuilder().setContent(summary(s) + extra));
    return i.reply({ components: [c], flags: V2_EPHEMERAL, allowedMentions: { parse: [] } });
  },
};

