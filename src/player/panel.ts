/**
 * Interface du lecteur en Components V2 : une carte (container) avec pochette, badge qualité,
 * karaoké, ligne d'activité, boutons et menu de la file. Ces messages n'ont ni `content` ni embed.
 */
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  SectionBuilder,
  SeparatorSpacingSize,
  StringSelectMenuBuilder,
  TextDisplayBuilder,
  ThumbnailBuilder,
  type MessageActionRowComponentBuilder,
} from 'discord.js';
import { camelot, type TrackAnalysis } from '../audio/analysis.js';
import type { MixPlan } from '../audio/transition.js';
import { totals as battleTotals } from '../game/battle.js';
import { getLoudness } from '../cache/db.js';
import { activityEnabled } from '../config.js';
import type { QueueItem } from '../types.js';
import { dim } from '../util/color.js';
import { esc, fmtTime, progressBar, truncate } from '../util/format.js';
import { coverUrl, type GuildPlayer, type LoopMode, type RadioMode } from './GuildPlayer.js';

export const QUEUE_PAGE_SIZE = 10;
const COLOR_DEFAULT = 0x1db954;
const COLOR_IDLE = 0x5865f2;
const COLOR_CLOSED = 0x4e5058;
/** Au-delà, la ligne d'activité disparaît. */
const ACTIVITY_TTL_MS = 10 * 60_000;

export const LOOP_TEXT: Record<LoopMode, string> = { off: 'Boucle désactivée', queue: '🔁 Boucle sur la file', track: '🔂 Boucle sur le morceau' };
const LOOP_EMOJI: Record<LoopMode, string> = { off: '🔁', queue: '🔁', track: '🔂' };
export const RADIO_TEXT: Record<RadioMode, string> = { off: 'Radio coupée', similar: '📻 Radio : morceaux similaires', room: '📻 Radio du salon (vos favoris)' };
const RADIO_LABEL: Record<RadioMode, string> = { off: 'Radio', similar: 'Similaires', room: 'Salon' };

type Row = ActionRowBuilder<MessageActionRowComponentBuilder>;

function btn(id: string, emoji: string, style = ButtonStyle.Secondary, opts: { disabled?: boolean; label?: string } = {}): ButtonBuilder {
  const b = new ButtonBuilder().setCustomId(id).setEmoji(emoji).setStyle(style).setDisabled(opts.disabled ?? false);
  if (opts.label) b.setLabel(opts.label);
  return b;
}

const text = (content: string) => new TextDisplayBuilder().setContent(content);

/** Section avec pochette si on en a une, simple texte sinon. */
function withCover(c: ContainerBuilder, content: string, cover?: string): void {
  if (cover) {
    c.addSectionComponents(new SectionBuilder().addTextDisplayComponents(text(content)).setThumbnailAccessory(new ThumbnailBuilder().setURL(cover)));
  } else c.addTextDisplayComponents(text(content));
}

export function trackTitle(it: QueueItem, max = 80): string {
  return `${esc(truncate(it.meta.title, max))}${it.meta.artist ? ` — ${esc(truncate(it.meta.artist, 40))}` : ''}`;
}

/** Badge qualité, la signature du bot. */
export function qualityBadge(p: GuildPlayer): string {
  const s = p.current;
  if (!s) return '';
  if (s.transitionUntil && p.elapsedSec() < s.transitionUntil) return '◇ **Transition** · raccord calé sur les temps, encodé une fois';
  if (s.instrumental) return `◇ **Karaoké sans la voix** · instrumental séparé, Opus ${s.bitrateKbps} kbps`;
  if (s.decision.mode === 'copy') {
    const abr = s.item.stream?.abrKbps;
    return `◆ **Bit-perfect** · Opus${abr ? ` ${abr} kbps` : ''} transmis tel quel`;
  }
  const why = s.decision.reason.replace(/^ré-encodage unique \((.*)\)$/, '$1');
  return `◇ **Encodé une fois** · Opus ${s.bitrateKbps} kbps · ${why}`;
}

/** État du DJ vu par le panneau et l'écran. */
export interface DjInfo {
  /** Analyse audio installée (tempo, tonalité, structure). */
  analysis: boolean;
  /** Enchaînements activés (et cache audio disponible). */
  transitions: boolean;
  cur?: TrackAnalysis;
  next?: TrackAnalysis;
  hasNext: boolean;
  /** L'analyse du morceau en cours a échoué. */
  failed?: boolean;
  /** Enchaînement prêt vers le morceau suivant. */
  plan?: MixPlan;
  /** Le raccord est en train de jouer. */
  mixing?: boolean;
}

/** Ce que le DJ va faire, en mots. */
export function mixText(p: MixPlan): string {
  if (p.style === 'blend') return `mix calé sur ${p.bars} mesures, échange des basses`;
  if (p.style === 'echo') return 'sortie en écho, entrée sur le temps';
  return 'fondu enchaîné';
}

/** Ligne « mode DJ » du panneau : tempo/tonalité du morceau et l'enchaînement prévu. Vide si le DJ est inactif. */
export function djLine(info: DjInfo): string {
  if (!info.analysis && !info.transitions) return '';
  const tag = (a: TrackAnalysis) => {
    const k = a.key ? ` · ${camelot(a.key).num}${camelot(a.key).letter}` : '';
    return `${Math.round(a.bpm)} BPM${k}`;
  };
  const bits = ['🎧 DJ'];
  if (info.analysis) bits.push(info.cur ? tag(info.cur) : info.failed ? 'analyse impossible pour ce morceau' : 'analyse du morceau en cours…');
  if (info.mixing) return [...bits, '🎛️ enchaînement en cours'].join(' · ');
  if (!info.hasNext) return bits.join(' · ');
  const next = info.next ? `suivant ${tag(info.next)}` : 'suivant';
  if (!info.transitions) bits.push('transitions coupées');
  else if (info.plan) bits.push(`${next} : ${mixText(info.plan)} à ${fmtTime(info.plan.cutA)}`);
  else if (info.analysis && !info.next) bits.push('suivant : analyse en cours…');
  else bits.push(`${next} : enchaînement en préparation…`);
  return bits.join(' · ');
}

function statusLine(p: GuildPlayer): string {
  const bits: string[] = [];
  if (p.settings.loop !== 'off') bits.push(LOOP_TEXT[p.settings.loop]);
  if (p.settings.radio !== 'off') {
    bits.push(RADIO_TEXT[p.settings.radio]);
    const gauge = p.roomGauge();
    if (gauge) bits.push(gauge);
  }
  if (p.settings.fair) bits.push('⚖️ File équitable');
  if (p.battle) {
    const t = battleTotals(p.battle);
    bits.push(`⚔️ ${p.battle.a.name} ${t.a} – ${t.b} ${p.battle.b.name}`);
  }
  if (p.settings.volume !== 1) bits.push(`🔊 ${Math.round(p.settings.volume * 100)} %`);
  if (p.settings.mode !== 'auto') bits.push(`Mode ${p.settings.mode}`);
  return bits.join(' · ');
}

function karaokeBlock(p: GuildPlayer): string | undefined {
  const k = p.karaokeLines();
  switch (k.state) {
    case 'off':
      return undefined;
    case 'loading':
      return '-# 🎤 Recherche des paroles synchronisées…';
    case 'none':
      return '-# 🎤 Pas de paroles synchronisées pour ce morceau.';
    case 'ok':
      return [k.prev ? `-# ${esc(truncate(k.prev, 150))}` : '-# ​', `### 🎤 ${esc(truncate(k.cur ?? '♪', 150))}`, k.next ? `-# ${esc(truncate(k.next, 150))}` : '-# ​'].join('\n');
  }
}

/** Panneau « en cours de lecture ». */
export function renderPanel(p: GuildPlayer) {
  const s = p.current;
  const c = new ContainerBuilder();

  if (!s) {
    c.setAccentColor(COLOR_IDLE);
    c.addTextDisplayComponents(
      text(
        [
          '### ⏹️ File terminée',
          'Ajoute un morceau avec **➕** ou `/play`, ou laisse tourner la radio :',
          '-# **Similaires** enchaîne dans l’esprit du dernier morceau · **Salon** pioche dans les ❤️ des personnes présentes.',
        ].join('\n'),
      ),
    );
    const act = activityLine(p);
    if (act) c.addTextDisplayComponents(text(act));
    c.addActionRowComponents(
      new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
        btn('player:add', '➕', ButtonStyle.Primary, { label: 'Ajouter' }),
        btn('player:radio:similar', '📻', ButtonStyle.Secondary, { label: 'Similaires' }),
        btn('player:radio:room', '📻', ButtonStyle.Secondary, { label: 'Radio du salon' }),
        btn('player:prev', '⏮️', ButtonStyle.Secondary, { disabled: p.history.length === 0 }),
        btn('player:stop', '⏹️', ButtonStyle.Danger),
      ),
    );
    return { components: [c] };
  }

  const m = s.item.meta;
  const elapsed = p.elapsedSec();
  const accent = s.accent ?? COLOR_DEFAULT;
  c.setAccentColor(p.paused ? dim(accent) : accent);

  const title = s.item.pageUrl ? `[${esc(truncate(m.title, 150))}](${s.item.pageUrl})` : esc(truncate(m.title, 150));
  withCover(
    c,
    [
      `-# ${p.paused ? '⏸️ EN PAUSE' : '▶️ EN COURS'} · ${esc(truncate(s.item.requestedBy, 80))}`,
      `## ${title}`,
      m.artist ? esc(truncate(m.artist, 100)) : undefined,
      '',
      `\`${fmtTime(elapsed)}\` ${progressBar(elapsed, m.durationSec)} \`${fmtTime(m.durationSec)}\``,
    ]
      .filter((l) => l !== undefined)
      .join('\n'),
    coverUrl(s.item),
  );

  const k = karaokeBlock(p);
  if (k) {
    c.addSeparatorComponents((sep) => sep.setDivider(false).setSpacing(SeparatorSpacingSize.Small));
    c.addTextDisplayComponents(text(k));
  }

  c.addSeparatorComponents((sep) => sep.setSpacing(SeparatorSpacingSize.Small));

  c.addSectionComponents(
    new SectionBuilder().addTextDisplayComponents(text(`-# ${[qualityBadge(p), djLine(p.djInfo())].filter(Boolean).join('\n-# ')}`)).setButtonAccessory(btn('player:info', 'ℹ️', ButtonStyle.Secondary, { label: 'Audio' })),
  );

  const next = p.upNext();
  const upNext = next
    ? `**Ensuite** · ${trackTitle(next, 70)}${p.nextIsRadio ? ' · 📻' : ''}`
    : p.settings.radio !== 'off'
      ? `**Ensuite** · ${RADIO_TEXT[p.settings.radio]}`
      : '**Ensuite** · _rien pour l’instant_';
  const queueInfo = p.queue.length ? `${p.queue.length} morceau${p.queue.length > 1 ? 'x' : ''} · ${fmtTime(p.totalQueueSec())}` : 'File vide';
  const status = statusLine(p);
  c.addSectionComponents(
    new SectionBuilder()
      .addTextDisplayComponents(text(`${upNext}\n-# ${queueInfo}${status ? ` · ${status}` : ''}`))
      .setButtonAccessory(btn('player:queue', '📜', ButtonStyle.Secondary, { label: 'File', disabled: p.queue.length === 0 })),
  );

  const votes = p.skipVotes.size;
  const extra = [
    votes ? `🗳️ **Vote pour passer** : ${votes}/${Math.ceil(p.listeners().length / 2)} — clique ⏭️ pour voter` : undefined,
    activityLine(p),
  ].filter(Boolean);
  if (extra.length) c.addTextDisplayComponents(text(extra.join('\n')));

  const row1: Row = new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
    btn('player:prev', '⏮️'),
    btn('player:toggle', p.paused ? '▶️' : '⏸️', ButtonStyle.Primary),
    btn('player:skip', '⏭️', ButtonStyle.Secondary, votes ? { label: `${votes}/${Math.ceil(p.listeners().length / 2)}` } : {}),
    btn('player:stop', '⏹️', ButtonStyle.Danger),
    btn('player:fav', '❤️'),
  );
  const row2: Row = new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
    btn('player:shuffle', '🔀', ButtonStyle.Secondary, { disabled: p.queue.length < 2 }),
    btn('player:loop', LOOP_EMOJI[p.settings.loop], p.settings.loop === 'off' ? ButtonStyle.Secondary : ButtonStyle.Success),
    btn('player:radio', '📻', p.settings.radio === 'off' ? ButtonStyle.Secondary : ButtonStyle.Success, { label: RADIO_LABEL[p.settings.radio] }),
    btn('player:karaoke', '🎤', p.settings.karaoke ? ButtonStyle.Success : ButtonStyle.Secondary),
    btn('player:add', '➕', ButtonStyle.Primary),
  );
  c.addActionRowComponents(row1, row2);
  const row3: Row = new ActionRowBuilder<MessageActionRowComponentBuilder>();
  // Battle : vote du salon sur le choix en cours.
  const bp = p.battlePickNow();
  if (bp && bp.score === undefined) {
    let up = 0;
    let down = 0;
    for (const v of bp.votes.values()) v > 0 ? up++ : down++;
    row3.addComponents(
      btn('battle:up', '🔥', ButtonStyle.Success, { label: `Validé ${up}` }),
      btn('battle:down', '💤', ButtonStyle.Secondary, { label: `Bof ${down}` }),
    );
  }
  if (activityEnabled()) row3.addComponents(btn('player:screen', '🖥️', ButtonStyle.Primary, { label: 'Ouvrir l’écran' }));
  if (row3.components.length) c.addActionRowComponents(row3);
  if (p.queue.length) c.addActionRowComponents(queueSelect(p, 0, 'player:pick'));

  return { components: [c] };
}

function activityLine(p: GuildPlayer): string | undefined {
  const a = p.activity;
  if (!a || Date.now() - a.at > ACTIVITY_TTL_MS) return undefined;
  return `-# ${esc(a.text)} · <t:${Math.floor(a.at / 1000)}:R>`;
}

/** Menu déroulant des morceaux de la file à partir de `start` (25 au plus). */
function queueSelect(p: GuildPlayer, start: number, customId: string, count = 25): Row {
  const slice = p.queue.slice(start, start + count);
  const menu = new StringSelectMenuBuilder()
    .setCustomId(customId)
    .setPlaceholder(start === 0 ? `📜 File d’attente (${p.queue.length}) — choisir un morceau…` : 'Choisir un morceau de cette page…')
    .addOptions(
      slice.map((it, k) => ({
        label: truncate(`${start + k + 1}. ${it.meta.title}`, 100),
        description: truncate([it.meta.artist, fmtTime(it.meta.durationSec), it.requestedBy].filter(Boolean).join(' · '), 100),
        value: it.id,
      })),
    );
  return new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(menu);
}

/** Panneau figé une fois la lecture terminée. */
export function renderClosedPanel(p: GuildPlayer) {
  const c = new ContainerBuilder().setAccentColor(COLOR_CLOSED);
  const played = p.history.length;
  c.addTextDisplayComponents(text(`-# ⏹️ Lecture terminée${played ? ` · ${played} morceau${played > 1 ? 'x' : ''} écouté${played > 1 ? 's' : ''}` : ''} · \`/play\` pour relancer`));
  return { components: [c] };
}

/** File d'attente paginée, avec menu pour agir sur un morceau. */
export function renderQueue(p: GuildPlayer, page: number) {
  const pages = Math.max(1, Math.ceil(p.queue.length / QUEUE_PAGE_SIZE));
  const current = Math.min(Math.max(1, page), pages);
  const start = (current - 1) * QUEUE_PAGE_SIZE;
  const lines = p.queue
    .slice(start, start + QUEUE_PAGE_SIZE)
    .map((it, k) => `\`${String(start + k + 1).padStart(2)}\` ${trackTitle(it, 55)} \`${fmtTime(it.meta.durationSec)}\`\n-# ​    ${esc(truncate(it.requestedBy, 60))}`);

  const s = p.current;
  const c = new ContainerBuilder().setAccentColor(s?.accent ?? COLOR_IDLE);
  c.addTextDisplayComponents(
    text(
      [
        `### 📜 File d’attente`,
        `-# ${p.queue.length} morceau${p.queue.length > 1 ? 'x' : ''} · ${fmtTime(p.totalQueueSec())}${p.settings.fair ? ' · ⚖️ équitable' : ''}`,
        s ? `**En cours** · ${trackTitle(s.item, 60)} \`${fmtTime(p.elapsedSec())}/${fmtTime(s.item.meta.durationSec)}\`` : '**Rien en cours**',
      ].join('\n'),
    ),
  );
  c.addSeparatorComponents((sep) => sep.setSpacing(SeparatorSpacingSize.Small));
  c.addTextDisplayComponents(text(lines.length ? lines.join('\n') : '_File vide._'));
  if (lines.length) c.addActionRowComponents(queueSelect(p, start, `queue:pick:${current}`, QUEUE_PAGE_SIZE));
  c.addActionRowComponents(
    new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
      btn(`queue:page:${current - 1}`, '◀️', ButtonStyle.Secondary, { disabled: current <= 1 }),
      new ButtonBuilder().setCustomId(`queue:page:${current}:r`).setLabel(`${current} / ${pages}`).setEmoji('🔄').setStyle(ButtonStyle.Secondary),
      btn(`queue:page:${current + 1}`, '▶️', ButtonStyle.Secondary, { disabled: current >= pages }),
      btn('queue:shuffle', '🔀', ButtonStyle.Secondary, { disabled: p.queue.length < 2 }),
      btn('queue:fair', '⚖️', p.settings.fair ? ButtonStyle.Success : ButtonStyle.Secondary, { label: 'Équitable' }),
    ),
  );
  return { components: [c] };
}

/** Fiche d'un morceau de la file, avec les actions possibles. */
export function renderItem(p: GuildPlayer, itemId: string, page = 1) {
  const idx = p.indexOf(itemId);
  const c = new ContainerBuilder().setAccentColor(COLOR_IDLE);
  if (idx < 0) {
    c.addTextDisplayComponents(text('Ce morceau n’est plus dans la file.'));
    c.addActionRowComponents(new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(btn(`queue:page:${page}`, '📜', ButtonStyle.Secondary, { label: 'Voir la file' })));
    return { components: [c] };
  }
  const it = p.queue[idx]!;
  withCover(
    c,
    [
      `-# #${idx + 1} dans la file${idx === 0 ? ' · c’est le prochain' : ` · dans ~${fmtTime(p.queue.slice(0, idx).reduce((a, q) => a + (q.meta.durationSec ?? 0), 0) + Math.max(0, (p.current?.item.meta.durationSec ?? 0) - p.elapsedSec()))}`}`,
      `### ${it.pageUrl ? `[${esc(truncate(it.meta.title, 150))}](${it.pageUrl})` : esc(truncate(it.meta.title, 150))}`,
      it.meta.artist ? esc(truncate(it.meta.artist, 100)) : undefined,
      `-# ${fmtTime(it.meta.durationSec)} · ${esc(truncate(it.requestedBy, 80))}`,
    ]
      .filter((l) => l !== undefined)
      .join('\n'),
    coverUrl(it),
  );
  c.addActionRowComponents(
    new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
      btn(`qi:now:${it.id}`, '▶️', ButtonStyle.Primary, { label: 'Jouer maintenant' }),
      btn(`qi:next:${it.id}`, '⤴️', ButtonStyle.Secondary, { label: 'Mettre ensuite', disabled: idx === 0 }),
      btn(`qi:del:${it.id}`, '🗑️', ButtonStyle.Danger, { label: 'Retirer' }),
      btn(`queue:page:${Math.floor(idx / QUEUE_PAGE_SIZE) + 1}`, '📜', ButtonStyle.Secondary, { label: 'File' }),
    ),
  );
  return { components: [c] };
}

/** Détail technique de la chaîne audio (bouton ℹ️). */
export function renderAudioInfo(p: GuildPlayer) {
  const s = p.current;
  const c = new ContainerBuilder().setAccentColor(s?.accent ?? COLOR_IDLE);
  if (!s) {
    c.addTextDisplayComponents(text('Rien en cours.'));
    return { components: [c] };
  }
  const st = s.item.stream;
  const loud = s.item.pageUrl ? getLoudness(s.item.pageUrl) : undefined;
  const lines = [
    '### ℹ️ Chaîne audio',
    qualityBadge(p),
    '',
    `**Source** · ${st ? `${st.kind}, codec \`${st.acodec}\`${st.abrKbps ? `, ${st.abrKbps} kbps` : ''}` : 'inconnue'}`,
    `**Traitement** · ${s.decision.mode === 'copy' ? 'aucun : les paquets Opus de la source sont transmis tels quels' : `${s.decision.reason}, Opus ${s.bitrateKbps} kbps`}`,
    `**Volume du morceau** · ${loud ? `${loud.integrated.toFixed(1)} LUFS, pic ${loud.truePeak.toFixed(1)} dBTP` : 'pas encore mesuré'}`,
    `**Réglages** · mode \`${p.settings.mode}\` · volume ${Math.round(p.settings.volume * 100)} % · débit ${p.settings.bitrateKbps ? `${p.settings.bitrateKbps} kbps` : 'auto'}`,
    s.item.matchInfo ? `**Spotify → source** · ${esc(s.item.matchInfo)}` : undefined,
    s.skips && (s.skips.startAt || s.skips.endAt || s.skips.middle.length)
      ? `**SponsorBlock** · ${[s.skips.startAt ? `intro jusqu’à ${fmtTime(s.skips.startAt)}` : '', s.skips.middle.length ? `${s.skips.middle.length} passage(s) au milieu` : '', s.skips.endAt ? `outro dès ${fmtTime(s.skips.endAt)}` : ''].filter(Boolean).join(', ')}`
      : undefined,
    '',
    '-# Astuce : clic droit sur le bot → volume utilisateur. Il règle ton volume sans ré-encoder.',
  ].filter((l) => l !== undefined);
  c.addTextDisplayComponents(text(lines.join('\n')));
  return { components: [c] };
}

/** Petit message dans une carte (réponses éphémères homogènes avec le panneau). */
export function card(content: string, color = COLOR_IDLE) {
  return { components: [new ContainerBuilder().setAccentColor(color).addTextDisplayComponents(text(content))] };
}
