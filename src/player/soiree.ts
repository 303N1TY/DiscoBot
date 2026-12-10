/**
 * Mode Soirée : réordonne la file selon un arc d'énergie (montée, plateau, descente, vagues),
 * en enchaînant des tempos proches et des tonalités voisines, sans faire passer deux fois de suite
 * la même personne quand on peut l'éviter (file équitable). Fonctions pures, testées.
 */
import { keyCompatibility, tempoGap, type MusicalKey } from '../audio/analysis.js';

export type SoireeArc = 'montee' | 'plateau' | 'descente' | 'vagues';

export const ARC_LABEL: Record<SoireeArc, string> = {
  montee: '📈 Montée (pic vers 70 %)',
  plateau: '➖ Plateau',
  descente: '📉 Descente',
  vagues: '🌊 Vagues',
};

/** Énergie visée (0..1) à la position x (0..1) de la soirée. */
export function arcTarget(arc: SoireeArc, x: number): number {
  const t = Math.max(0, Math.min(1, x));
  switch (arc) {
    case 'montee':
      // Monte jusqu'au pic à 70 %, puis redescend un peu pour finir.
      return t <= 0.7 ? 0.25 + 0.75 * (t / 0.7) : 1 - 0.3 * ((t - 0.7) / 0.3);
    case 'plateau':
      return 0.7;
    case 'descente':
      return 1 - 0.75 * t;
    case 'vagues':
      return 0.55 + 0.4 * Math.sin(2 * Math.PI * 2 * t - Math.PI / 2);
  }
}

export interface SoireeTrack {
  id: string;
  durationSec?: number;
  bpm?: number;
  /** Énergie typique (dB) issue de l'analyse. */
  energy?: number;
  key?: Pick<MusicalKey, 'tonic' | 'mode'>;
  requesterId?: string;
}

/** Durée « 3h », « 90min », « 1h30 », « 45 » (minutes) en secondes ; undefined si illisible. */
export function parseDuration(s: string | undefined): number | undefined {
  if (!s) return undefined;
  const m = s.trim().toLowerCase().replace(/\s+/g, '').match(/^(?:(\d+(?:[.,]\d+)?)h)?(?:(\d+)(?:min|mn|m)?)?$/);
  if (!m || (!m[1] && !m[2])) return undefined;
  const h = m[1] ? Number(m[1].replace(',', '.')) : 0;
  const min = m[2] ? Number(m[2]) : 0;
  const sec = Math.round(h * 3600 + min * 60);
  return sec > 0 ? sec : undefined;
}

/** Ordre de passage pour la soirée. Les morceaux sans analyse restent jouables, avec une énergie neutre. */
export function planSoiree(tracks: SoireeTrack[], arc: SoireeArc, totalSec?: number): string[] {
  const known = tracks.map((t) => t.energy).filter((e): e is number => e !== undefined);
  const lo = Math.min(...known);
  const hi = Math.max(...known);
  const norm = (e: number | undefined) => (e === undefined ? undefined : hi > lo ? (e - lo) / (hi - lo) : 0.5);
  const total = totalSec ?? (tracks.reduce((a, t) => a + (t.durationSec ?? 210), 0) || 1);

  const left = [...tracks];
  const out: SoireeTrack[] = [];
  const perPerson = new Map<string, number>();
  let elapsed = 0;
  while (left.length) {
    const target = arcTarget(arc, elapsed / total);
    const prev = out.at(-1);
    const minCount = Math.min(...[...new Set(left.map((t) => t.requesterId ?? ''))].map((r) => perPerson.get(r) ?? 0));
    let best = 0;
    let bestCost = Number.POSITIVE_INFINITY;
    left.forEach((t, i) => {
      const e = norm(t.energy);
      let cost = e === undefined ? 0.35 : 2 * Math.abs(e - target);
      if (prev?.bpm && t.bpm) cost += Math.min(tempoGap(prev.bpm, t.bpm), 0.2) * 5;
      if (prev?.key && t.key) cost += (1 - keyCompatibility(prev.key, t.key)) * 0.3;
      const r = t.requesterId ?? '';
      if (prev && r && r === prev.requesterId) cost += 0.5;
      cost += 0.3 * ((perPerson.get(r) ?? 0) - minCount);
      // Égalité : on garde l'ordre d'arrivée.
      if (cost < bestCost - 1e-9) {
        bestCost = cost;
        best = i;
      }
    });
    const t = left.splice(best, 1)[0]!;
    out.push(t);
    perPerson.set(t.requesterId ?? '', (perPerson.get(t.requesterId ?? '') ?? 0) + 1);
    elapsed += t.durationSec ?? 210;
  }
  return out.map((t) => t.id);
}
