/**
 * Actions sur le lecteur, partagées par les boutons du panneau et l'écran de l'Activity :
 * mêmes règles (vote pour passer, notes d'activité) quel que soit l'endroit du clic.
 */
import { skipFor } from '../commands/music.js';
import type { GuildPlayer, RadioMode } from './GuildPlayer.js';
import { guildSettings, updateGuildSettings } from '../cache/store.js';
import { fmtTime } from '../util/format.js';
import { LOOP_TEXT, RADIO_TEXT } from './panel.js';

export interface Actor {
  id: string;
  name: string;
  privileged: boolean;
}

export type PlayerAction =
  | { type: 'toggle' }
  | { type: 'skip' }
  | { type: 'prev' }
  | { type: 'stop' }
  | { type: 'shuffle' }
  | { type: 'loop' }
  | { type: 'radio'; mode?: RadioMode }
  | { type: 'karaoke' }
  | { type: 'drop' }
  | { type: 'rewind' }
  | { type: 'dj'; setting: DjSetting }
  | { type: 'fair' }
  | { type: 'seek'; sec: number }
  | { type: 'move'; id: string; to: number }
  | { type: 'remove'; id: string }
  | { type: 'playNow'; id: string };

/** Réglages du mode DJ modifiables depuis l'écran (mêmes que `/config`). */
export type DjSetting = 'transitions' | 'edit' | 'karaokeNoVocals';
const DJ_TEXT: Record<DjSetting, string> = { transitions: 'les transitions DJ', edit: 'le mode Edit', karaokeNoVocals: 'le karaoké sans la voix' };

export interface ActionResult {
  /** Message à montrer à la seule personne qui a agi (vote enregistré, refus...). */
  reply?: string;
}

const RADIO_MODES: RadioMode[] = ['off', 'similar', 'room'];

export async function runAction(p: GuildPlayer, who: Actor, a: PlayerAction): Promise<ActionResult> {
  const n = who.name;
  switch (a.type) {
    case 'toggle': {
      const wasPaused = p.paused;
      p.togglePause();
      p.note(wasPaused ? `▶️ ${n} a relancé la lecture` : `⏸️ ${n} a mis en pause`);
      return {};
    }
    case 'skip': {
      const msg = skipFor(p, who.id, n, who.privileged);
      return msg.startsWith('🗳️') || msg === 'Rien à passer.' ? { reply: msg } : {};
    }
    case 'prev': {
      const r = await p.previous();
      if (r === 'previous') p.note(`⏮️ ${n} est revenu au morceau précédent`);
      else if (r === 'restart') p.note(`⏮️ ${n} a relancé le morceau du début`);
      else return { reply: 'Pas de morceau précédent.' };
      return {};
    }
    case 'stop':
      p.destroy('user');
      return {};
    case 'shuffle':
      p.shuffle();
      p.note(`🔀 ${n} a mélangé la file`);
      return {};
    case 'loop': {
      const m = p.cycleLoop();
      p.note(`${m === 'off' ? '➡️' : m === 'track' ? '🔂' : '🔁'} ${n} : ${LOOP_TEXT[m].replace(/^\S+ /, '').toLowerCase()}`);
      return {};
    }
    case 'radio': {
      const m = a.mode && RADIO_MODES.includes(a.mode) ? a.mode : undefined;
      if (m) p.setRadio(m);
      const mode = m ?? p.cycleRadio();
      p.note(`📻 ${n} : ${RADIO_TEXT[mode].replace(/^📻 /, '')}`);
      return {};
    }
    case 'karaoke': {
      const on = !p.settings.karaoke;
      p.setKaraoke(on);
      p.note(`🎤 ${n} a ${on ? 'lancé' : 'coupé'} le karaoké`);
      return {};
    }
    case 'drop': {
      const t = await p.jumpToDrop();
      if (t === undefined) return { reply: 'Pas de drop repéré plus loin dans ce morceau.' };
      p.note(`🔥 ${n} a sauté au drop (${fmtTime(t)})`);
      return {};
    }
    case 'rewind': {
      const r = await p.voteRewind(who.id);
      if (r.at === undefined) return { reply: 'Pas encore de drop à relancer dans ce morceau.' };
      if (r.done) p.note(`⏪ Rewind ! Le salon relance le drop (${fmtTime(r.at)})`);
      else return { reply: `⏪ Vote enregistré : ${r.votes}/${r.needed} pour relancer le drop.` };
      return {};
    }
    case 'dj': {
      if (!(a.setting in DJ_TEXT)) return { reply: 'Réglage inconnu.' };
      if (!who.privileged) return { reply: 'Réservé aux personnes qui gèrent les salons (comme `/config`).' };
      const on = !guildSettings(p.guildId)[a.setting];
      updateGuildSettings(p.guildId, { [a.setting]: on });
      // Karaoké en cours : bascule tout de suite entre original et instrumental.
      if (a.setting === 'karaokeNoVocals' && p.settings.karaoke) p.setKaraoke(true);
      p.note(`🎧 ${n} a ${on ? 'activé' : 'coupé'} ${DJ_TEXT[a.setting]}`);
      p.refreshPanel();
      return {};
    }
    case 'fair':
      p.setFair(!p.settings.fair);
      p.note(`⚖️ ${n} a ${p.settings.fair ? 'activé' : 'désactivé'} la file équitable`);
      return {};
    case 'seek': {
      const dur = p.current?.item.meta.durationSec;
      if (!p.current || !Number.isFinite(a.sec)) return { reply: 'Rien en cours.' };
      const sec = Math.max(0, dur ? Math.min(a.sec, dur - 1) : a.sec);
      await p.seek(sec);
      return {};
    }
    case 'move': {
      const idx = p.indexOf(a.id);
      if (idx < 0) return { reply: 'Ce morceau n’est plus dans la file.' };
      const to = Math.max(1, Math.min(p.queue.length, Math.floor(a.to)));
      if (to === idx + 1) return {};
      const it = p.move(idx + 1, to);
      if (it) p.note(`↕️ ${n} a déplacé « ${it.meta.title} » en position ${to}`);
      return {};
    }
    case 'remove': {
      const idx = p.indexOf(a.id);
      if (idx < 0) return { reply: 'Ce morceau n’est plus dans la file.' };
      const it = p.remove(idx + 1);
      if (it) p.note(`🗑️ ${n} a retiré « ${it.meta.title} »`);
      return {};
    }
    case 'playNow': {
      const idx = p.indexOf(a.id);
      if (idx < 0) return { reply: 'Ce morceau n’est plus dans la file.' };
      const it = p.playNow(idx + 1);
      if (it) p.note(`▶️ ${n} a lancé « ${it.meta.title} »`);
      return {};
    }
  }
}
