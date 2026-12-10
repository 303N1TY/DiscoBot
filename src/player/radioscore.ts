/**
 * Radio qui apprend du salon, sans infrastructure : score des candidats à partir des écoutes passées
 * (taux d'acceptation bayésien par morceau et par artiste, enchaînements réussis), de la compatibilité
 * musicale (tempo, tonalité) et d'une part d'exploration. Jauge d'ambiance du salon.
 * Fonctions pures, testées (`test/radioscore.test.ts`).
 */

export interface Tally {
  /** Écoutes. */
  n: number;
  /** Dont passées (skip) avant la fin. */
  skips: number;
}

/** A priori : un morceau proposé est plutôt accepté (≈ 70 %), avec la force de 3 écoutes. */
const PRIOR_MEAN = 0.7;
const PRIOR_WEIGHT = 3;

/** Taux d'acceptation lissé : sans données, on retombe sur l'a priori. */
export function acceptance(t: Tally | undefined): number {
  const n = t?.n ?? 0;
  const ok = n - (t?.skips ?? 0);
  return (ok + PRIOR_MEAN * PRIOR_WEIGHT) / (n + PRIOR_WEIGHT);
}

export interface Candidate {
  key: string;
  artist?: string;
  /** Favori d'une ou plusieurs personnes qui écoutent vraiment. */
  fans?: number;
  /** Multiplicateur externe (continuité avec le morceau courant, voir `continuity.ts`). */
  boost?: number;
}

export interface ScoreContext {
  tracks: Map<string, Tally>;
  artists: Map<string, Tally>;
  /** Nombre de fois où ce morceau a suivi le morceau courant sans être passé. */
  followed: Map<string, number>;
  /** Clés jouées récemment (pénalité de répétition). */
  recent: Set<string>;
  /** Écart de tempo relatif avec le morceau courant, s'il est connu (0 = identique). */
  tempoGap?: (key: string) => number | undefined;
  /** Compatibilité harmonique 0..1, si elle est connue. */
  keyMatch?: (key: string) => number | undefined;
}

export interface Scored<C extends Candidate = Candidate> {
  candidate: C;
  score: number;
}

/** Score d'un candidat, autour de 1 (plus haut = meilleur). */
export function scoreCandidate(c: Candidate, ctx: ScoreContext): number {
  let s = acceptance(ctx.tracks.get(c.key)) * (c.artist ? 0.5 + acceptance(ctx.artists.get(c.artist.toLowerCase())) * 0.5 / PRIOR_MEAN : 1);
  s *= 1 + Math.min(ctx.followed.get(c.key) ?? 0, 3) * 0.15;
  s *= 1 + Math.min(c.fans ?? 0, 3) * 0.2;
  const gap = ctx.tempoGap?.(c.key);
  if (gap !== undefined) s *= gap <= 0.06 ? 1.15 : gap <= 0.12 ? 1 : 0.9;
  const km = ctx.keyMatch?.(c.key);
  if (km !== undefined) s *= 1 + km * 0.1;
  if (ctx.recent.has(c.key)) s *= 0.1;
  return s * (c.boost ?? 1);
}

/**
 * Choix final : la plupart du temps un tirage pondéré (score³, qui favorise nettement les meilleurs),
 * et avec la probabilité `explore` un candidat au hasard, pour continuer d'apprendre.
 */
export function pickCandidate<C extends Candidate>(candidates: C[], ctx: ScoreContext, rng: () => number = Math.random, explore = 0.15): Scored<C> | undefined {
  if (!candidates.length) return undefined;
  const scored = candidates.map((candidate) => ({ candidate, score: scoreCandidate(candidate, ctx) }));
  const fresh = scored.filter((s) => !ctx.recent.has(s.candidate.key));
  const pool = fresh.length ? fresh : scored;
  if (rng() < explore) return pool[Math.floor(rng() * pool.length)] ?? pool[0];
  const w = pool.map((s) => s.score ** 3);
  let r = rng() * w.reduce((a, b) => a + b, 0);
  for (let i = 0; i < pool.length; i++) {
    r -= w[i]!;
    if (r < 0) return pool[i];
  }
  return pool.at(-1);
}

// ---------------------------------------------------------------- jauge du salon

export interface RoomSignals {
  /** Personnes présentes (hors bots). */
  present: number;
  /** Dont casque coupé (sourdine de sortie). */
  deafened: number;
  /** Écoutes récentes (≈ 30 min) : terminées vs passées. */
  recentFull: number;
  recentSkips: number;
  /** Réactions emoji récentes. */
  reactions: number;
}

export type RoomHeat = 'chaud' | 'tiède' | 'ça décroche';

/** Ambiance du salon, de 0 (personne n'écoute) à 1 (tout le monde est dedans). */
export function roomHeat(s: RoomSignals): { score: number; label: RoomHeat } {
  if (s.present <= 0) return { score: 0, label: 'ça décroche' };
  const listening = (s.present - s.deafened) / s.present;
  const plays = s.recentFull + s.recentSkips;
  const kept = plays ? s.recentFull / plays : 0.7;
  const buzz = Math.min(s.reactions / Math.max(s.present, 1), 2) / 2;
  const score = Math.round((0.45 * listening + 0.4 * kept + 0.15 * buzz) * 100) / 100;
  return { score, label: score >= 0.7 ? 'chaud' : score >= 0.45 ? 'tiède' : 'ça décroche' };
}

const HEAT_ICON: Record<RoomHeat, string> = { chaud: '🔥', tiède: '🌤️', 'ça décroche': '🥶' };

/** Jauge texte pour le panneau : « 🔥 ▰▰▰▰▱ chaud ». */
export function heatGauge(h: { score: number; label: RoomHeat }): string {
  const filled = Math.round(h.score * 5);
  return `${HEAT_ICON[h.label]} ${'▰'.repeat(filled)}${'▱'.repeat(5 - filled)} ${h.label}`;
}
