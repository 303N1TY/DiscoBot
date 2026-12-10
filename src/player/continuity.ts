/**
 * Continuité de la radio, comme un DJ : le morceau suivant doit aller avec celui qui joue (même univers,
 * tempo et énergie voisins). On ne saute pas du pop-punk au rap français parce que les deux sont des favoris.
 *
 * Signal de style : la liste « à suivre » de YouTube Music pour le morceau courant (morceaux et artistes proches),
 * plus l'artiste lui-même. Signal audio : tempo (demi/double compris) et énergie, quand les analyses sont connues.
 * Fonctions pures, testées (`test/continuity.test.ts`).
 */
import { tempoGap } from '../audio/analysis.js';

/** Voisinage du morceau courant : morceaux proches (rang dans la liste « à suivre ») et artistes proches. */
export interface Neighborhood {
  ids: Map<string, number>;
  artists: Set<string>;
}

/** Ce que l'analyse dit du son d'un morceau. */
export interface Profile {
  bpm?: number;
  /** Énergie typique (dB). */
  energy?: number;
}

/** Noms d'artistes normalisés : « Ben PLG, Gazo feat. X » → ['ben plg', 'gazo', 'x']. */
export function artistNames(s: string | undefined): string[] {
  if (!s) return [];
  return s
    .toLowerCase()
    .split(/\s*(?:,|&|\/|;|\bfeat\.?|\bft\.?|\bfeaturing\b|\bx\b|\bet\b)\s*/)
    .map((a) => a.replace(/\s*-\s*topic$/, '').trim())
    .filter((a) => a.length > 0);
}

export function neighborhood(refArtist: string | undefined, related: Array<{ videoId: string; artists: string[] }>): Neighborhood {
  const ids = new Map<string, number>();
  related.forEach((r, i) => {
    if (!ids.has(r.videoId)) ids.set(r.videoId, i);
  });
  const artists = new Set([...artistNames(refArtist), ...related.flatMap((r) => r.artists.flatMap(artistNames))]);
  return { ids, artists };
}

/**
 * Proximité 0..1 entre un candidat et le morceau courant. Le style décide (sans indice de style, au plus 0,15),
 * l'audio affine : tempo voisin = bonus, tempo et énergie éloignés = malus.
 */
export function similarity(c: { videoId?: string; artist?: string; profile?: Profile }, hood: Neighborhood, ref?: Profile): number {
  let s = 0;
  const rank = c.videoId ? hood.ids.get(c.videoId) : undefined;
  if (rank !== undefined) s = 0.6 + 0.4 * (1 - rank / Math.max(hood.ids.size, 1));
  else if (artistNames(c.artist).some((a) => hood.artists.has(a))) s = 0.6;

  const p = c.profile;
  if (p?.bpm && ref?.bpm) {
    const gap = tempoGap(ref.bpm, p.bpm);
    s += gap <= 0.06 ? 0.15 : gap <= 0.12 ? 0.05 : gap > 0.2 ? -0.2 : 0;
  }
  if (p?.energy !== undefined && ref?.energy !== undefined && Math.abs(p.energy - ref.energy) > 6) s -= 0.1;
  return Math.max(0, Math.min(1, s));
}

/** À partir de là, un candidat « va avec » le morceau courant. */
export const CLOSE = 0.5;

export interface RoomCandidate {
  key: string;
  artist?: string;
  /** Favori de ces personnes (vide pour un morceau proche venu de YouTube Music). */
  owners: string[];
  sim: number;
}

/**
 * Poids de continuité et de goût du salon pour la radio du salon. Retourne le multiplicateur à appliquer au score
 * d'acceptation (`radioscore`). Un candidat sans rapport avec le morceau courant est divisé par 10.
 */
export function roomBoost(
  c: RoomCandidate,
  room: { artists: Set<string>; welcome: Set<string>; underserved: Set<string> },
): number {
  let b = 0.1 + 0.9 * c.sim;
  if (c.owners.length) b *= 1.3;
  else b *= artistNames(c.artist).some((a) => room.artists.has(a)) ? 1.2 : 0.8;
  if (c.owners.some((o) => room.welcome.has(o))) b *= 3;
  else if (c.owners.some((o) => room.underserved.has(o))) b *= 1.5;
  return b;
}

/**
 * Candidats retenus : ceux qui vont avec le morceau courant s'il y en a au moins deux (on reste dans l'ambiance),
 * sinon tous (un changement d'ambiance assumé, le moins brutal gagne grâce au poids de continuité).
 */
export function closePool<C extends { sim: number }>(cands: C[]): { pool: C[]; jump: boolean } {
  const close = cands.filter((c) => c.sim >= CLOSE);
  return close.length >= 2 ? { pool: close, jump: false } : { pool: cands, jump: true };
}
