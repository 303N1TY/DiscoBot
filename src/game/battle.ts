/**
 * Battle entre deux membres : chacun à son tour choisit le morceau suivant ; chaque choix est noté
 * sur le vote du salon, ses réactions et la qualité de l'enchaînement (tempo, tonalité).
 * État et règles purs, testés (`test/battle.test.ts`) ; GuildPlayer et les commandes gèrent Discord.
 */

export type Side = 'a' | 'b';

export interface Fighter {
  id: string;
  name: string;
}

export interface BattlePick {
  side: Side;
  itemId: string;
  title: string;
  /** Votes du salon : +1 validé, −1 bof (une voix par personne, modifiable). */
  votes: Map<string, 1 | -1>;
  score?: number;
}

export interface BattleState {
  a: Fighter;
  b: Fighter;
  /** Nombre de choix par personne. */
  rounds: number;
  turn: Side;
  picks: BattlePick[];
}

export function newBattle(a: Fighter, b: Fighter, rounds: number): BattleState {
  return { a, b, rounds: Math.max(1, Math.min(10, Math.round(rounds))), turn: 'a', picks: [] };
}

export function sideOf(st: BattleState, userId: string): Side | undefined {
  return st.a.id === userId ? 'a' : st.b.id === userId ? 'b' : undefined;
}

const picksOf = (st: BattleState, side: Side) => st.picks.filter((p) => p.side === side).length;

/** Peut-on choisir maintenant ? Retourne le motif du refus, sinon undefined. */
export function pickRefusal(st: BattleState, userId: string): string | undefined {
  const side = sideOf(st, userId);
  if (!side) return 'Tu ne participes pas à cette battle.';
  if (side !== st.turn) return `C’est au tour de ${st[st.turn].name}.`;
  if (picksOf(st, side) >= st.rounds) return 'Tu as déjà joué tous tes choix.';
  // Un seul choix d'avance : on attend que le précédent soit passé.
  if (st.picks.some((p) => p.score === undefined && p.side === side)) return 'Ton morceau précédent n’est pas encore passé.';
  return undefined;
}

export function recordPick(st: BattleState, itemId: string, title: string): BattlePick {
  const pick: BattlePick = { side: st.turn, itemId, title, votes: new Map() };
  st.picks.push(pick);
  st.turn = st.turn === 'a' ? 'b' : 'a';
  return pick;
}

export function findPick(st: BattleState, itemId: string): BattlePick | undefined {
  return st.picks.find((p) => p.itemId === itemId);
}

/** Vote du salon ; on ne vote pas pour soi. */
export function castVote(st: BattleState, itemId: string, userId: string, v: 1 | -1): 'ok' | 'self' | 'closed' | 'unknown' {
  const p = findPick(st, itemId);
  if (!p) return 'unknown';
  if (p.score !== undefined) return 'closed';
  if (st[p.side].id === userId) return 'self';
  p.votes.set(userId, v);
  return 'ok';
}

export interface PickSignals {
  /** Réactions emoji pendant le morceau. */
  reactions: number;
  /** Écart de tempo avec le morceau précédent (0..), si connu. */
  tempoGap?: number;
  /** Compatibilité de tonalité avec le précédent (0..1), si connue. */
  keyMatch?: number;
}

/** Note d'un choix : 2 points par vote net, ½ par réaction (5 max), jusqu'à 2 pour l'enchaînement. */
export function pickScore(votes: Iterable<1 | -1>, s: PickSignals): number {
  let net = 0;
  for (const v of votes) net += v;
  let flow = 0;
  if (s.tempoGap !== undefined) flow += s.tempoGap <= 0.06 ? 1 : s.tempoGap <= 0.12 ? 0.5 : 0;
  if (s.keyMatch !== undefined) flow += s.keyMatch;
  return Math.round((2 * net + 0.5 * Math.min(s.reactions, 10) + flow) * 10) / 10;
}

export function closePick(st: BattleState, itemId: string, s: PickSignals): BattlePick | undefined {
  const p = findPick(st, itemId);
  if (!p || p.score !== undefined) return undefined;
  p.score = pickScore(p.votes.values(), s);
  return p;
}

export function totals(st: BattleState): Record<Side, number> {
  const t = { a: 0, b: 0 };
  for (const p of st.picks) t[p.side] += p.score ?? 0;
  return { a: Math.round(t.a * 10) / 10, b: Math.round(t.b * 10) / 10 };
}

/** Tous les choix ont été joués et notés. */
export function battleOver(st: BattleState): boolean {
  return st.picks.length >= 2 * st.rounds && st.picks.every((p) => p.score !== undefined);
}

export function winner(st: BattleState): Fighter | undefined {
  const t = totals(st);
  return t.a === t.b ? undefined : t.a > t.b ? st.a : st.b;
}
