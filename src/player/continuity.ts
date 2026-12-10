/**
 * Continuité de la radio : le morceau suivant doit aller avec celui qui joue (même univers).
 * On ne saute pas du pop-punk au rap français parce que les deux sont des favoris.
 *
 * Signal de style : la liste « à suivre » de YouTube Music pour le morceau courant (morceaux et artistes proches),
 * plus l'artiste lui-même. Fonctions pures, testées (`test/continuity.test.ts`).
 */

/** Voisinage du morceau courant : morceaux proches (rang dans la liste « à suivre ») et artistes proches. */
export interface Neighborhood {
  ids: Map<string, number>;
  artists: Set<string>;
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
 * Proximité 0..1 entre un candidat et le morceau courant : 1 en tête de la liste « à suivre », 0,6 en bas
 * de liste ou pour un autre titre d'un artiste du voisinage, 0 sinon.
 */
export function similarity(c: { videoId?: string; artist?: string }, hood: Neighborhood): number {
  const rank = c.videoId ? hood.ids.get(c.videoId) : undefined;
  if (rank !== undefined) return 0.6 + 0.4 * (1 - rank / Math.max(hood.ids.size, 1));
  return artistNames(c.artist).some((a) => hood.artists.has(a)) ? 0.6 : 0;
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
