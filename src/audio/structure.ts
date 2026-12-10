/**
 * Structure d'un morceau à partir de l'énergie de chaque mesure (`bar_energy` du worker, en dB) :
 * drops / refrains, fin de l'intro, début de l'outro, énergie globale. Fonctions pures, testées.
 */

function mean(xs: number[]): number {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : Number.NEGATIVE_INFINITY;
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/** Montée minimale (dB) entre 4 mesures et les 4 suivantes pour parler de drop. */
const DROP_RISE_DB = 3;
/** Une mesure est « pleine » si son énergie est à moins de 3 dB de la médiane du morceau. */
const FULL_BELOW_MEDIAN_DB = 3;

/** Énergie typique du morceau (dB), pour le mode Soirée. */
export function trackEnergy(barEnergy: number[]): number | undefined {
  return barEnergy.length >= 8 ? Math.round(median(barEnergy) * 10) / 10 : undefined;
}

/**
 * Drops et entrées de refrain : mesures où l'énergie des 4 suivantes dépasse nettement celle des
 * 4 précédentes, au niveau du gros du morceau. Une seule par fenêtre de 8 mesures (la plus forte).
 * Retourne les instants (s) des temps forts concernés, dans l'ordre.
 */
export function findDrops(downbeats: number[], barEnergy: number[]): number[] {
  const E = barEnergy;
  if (E.length < 12) return [];
  const med = median(E);
  const cands: Array<{ i: number; rise: number }> = [];
  for (let i = 4; i + 4 <= E.length; i++) {
    const after = mean(E.slice(i, i + 4));
    const rise = after - mean(E.slice(i - 4, i));
    if (rise >= DROP_RISE_DB && after >= med - FULL_BELOW_MEDIAN_DB / 2) cands.push({ i, rise });
  }
  const kept: Array<{ i: number; rise: number }> = [];
  for (const c of [...cands].sort((a, b) => b.rise - a.rise)) {
    if (kept.every((k) => Math.abs(k.i - c.i) >= 8)) kept.push(c);
  }
  return kept
    .map((k) => downbeats[k.i])
    .filter((t): t is number => t !== undefined)
    .sort((a, b) => a - b);
}

/** Phrases de 4 mesures « pleines » (énergie proche de la médiane). */
function fullPhrases(E: number[]): number[] {
  const med = median(E);
  const out: number[] = [];
  for (let i = 0; i + 4 <= E.length; i += 4) if (mean(E.slice(i, i + 4)) >= med - FULL_BELOW_MEDIAN_DB) out.push(i);
  return out;
}

/** Fin d'une intro trop longue (≥ 8 mesures calmes) : instant du premier temps fort « plein », sinon undefined. */
export function introEnd(downbeats: number[], barEnergy: number[], minBars = 8): number | undefined {
  if (barEnergy.length < 16) return undefined;
  const first = fullPhrases(barEnergy)[0];
  return first !== undefined && first >= minBars ? downbeats[first] : undefined;
}

/** Début d'une outro trop longue (≥ 8 mesures calmes après la dernière phrase pleine), sinon undefined. */
export function outroStart(downbeats: number[], barEnergy: number[], minBars = 8): number | undefined {
  if (barEnergy.length < 16) return undefined;
  const last = fullPhrases(barEnergy).at(-1);
  if (last === undefined) return undefined;
  const end = last + 4;
  return barEnergy.length - end >= minBars ? downbeats[end] : undefined;
}

/** Prochain drop après `t` (avec une petite marge), pour le bouton 🔥. */
export function nextDrop(drops: number[], t: number): number | undefined {
  return drops.find((d) => d > t + 1);
}

/** Dernier drop déjà passé (au moins 2 s avant `t`), pour ⏪ Rewind. */
export function lastDrop(drops: number[], t: number): number | undefined {
  return [...drops].reverse().find((d) => d <= t - 2);
}
