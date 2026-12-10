/**
 * Structure d'un morceau à partir de l'énergie de chaque mesure (`bar_energy` du worker, en dB) :
 * grille des phrases, début et fin de la musique, fin de l'intro, début de l'outro. Fonctions pures, testées.
 *
 * C'est ce qui permet au DJ de choisir ses points d'entrée et de sortie comme une personne le ferait :
 * on sort de A sur son outro (ou à la fin de sa dernière phrase pleine), on fait entrer B sur son intro
 * de façon que sa première phrase pleine tombe pile quand A s'en va.
 */

function mean(xs: number[]): number {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : Number.NEGATIVE_INFINITY;
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/** Une mesure est « pleine » si l'énergie de ses 4 mesures est à moins de 3 dB de la médiane du morceau. */
const FULL_BELOW_MEDIAN_DB = 3;
/** En dessous (médiane − 15 dB) : silence, souffle ou parlé avant la musique. */
const SILENCE_BELOW_MEDIAN_DB = 15;
/** En dessous (médiane − 14 dB) : fondu de fin déjà trop bas pour porter un mix (une outro calme reste au-dessus). */
const FADED_BELOW_MEDIAN_DB = 14;
/**
 * Une vraie intro (instrumentale, ambiance) est nettement plus basse que le corps du morceau. Sur un master
 * actuel, un couplet ou une montée reste à 4-6 dB du refrain : ce n'est pas une intro qu'on peut écourter.
 */
const QUIET_INTRO_BELOW_MEDIAN_DB = 7;

export interface TrackStructure {
  /** Phrases de 8 mesures : elles commencent aux mesures d'indice ≡ phase (mod 8). */
  phase: number;
  /** Première mesure où la musique est vraiment là (après silence ou parlé). */
  musicStartBar: number;
  /** Mesure qui suit la dernière mesure audible (avant le fondu ou le silence de fin). */
  musicEndBar: number;
  /** Première mesure de la première phrase pleine : fin de l'intro (= musicStartBar s'il n'y en a pas). */
  introEndBar: number;
  /** Mesure qui suit la dernière phrase pleine : début de l'outro (= musicEndBar s'il n'y en a pas). */
  outroStartBar: number;
  /** L'intro est une vraie intro calme (≥ 4 mesures, ≥ 7 dB sous le corps) : on peut la superposer ou l'écourter. */
  introQuiet: boolean;
}

/** Énergie typique du morceau (dB), pour le mode Soirée. */
export function trackEnergy(barEnergy: number[]): number | undefined {
  return barEnergy.length >= 8 ? Math.round(median(barEnergy) * 10) / 10 : undefined;
}

/**
 * Grille des phrases : décalage (0 à 7 mesures) où les changements d'énergie se concentrent.
 * Compter les phrases depuis le premier temps fort est fragile (levée, mesure d'intro en trop) ;
 * les entrées de couplet, refrain ou break, elles, tombent sur la grille.
 */
export function phrasePhase(barEnergy: number[]): number {
  const E = barEnergy;
  let best = 0;
  let bestScore = Number.NEGATIVE_INFINITY;
  for (let o = 0; o < 8; o++) {
    let score = 0;
    for (let i = o; i < E.length; i += 8) {
      if (i < 2 || i + 2 > E.length) continue;
      score += Math.abs(mean(E.slice(i, i + 2)) - mean(E.slice(i - 2, i)));
    }
    if (score > bestScore + 1e-9) {
      bestScore = score;
      best = o;
    }
  }
  return best;
}

/** Ramène une mesure sur la grille de 4 mesures (vers le bas). */
export function snapBar(bar: number, phase: number, step = 4): number {
  return bar - ((((bar - phase) % step) + step) % step);
}

/** Structure complète, ou undefined si le morceau est trop court pour en dire quelque chose. */
export function analyzeStructure(barEnergy: number[]): TrackStructure | undefined {
  const E = barEnergy;
  if (E.length < 16) return undefined;
  const med = median(E);
  const phase = phrasePhase(E);

  let musicStartBar = E.findIndex((e) => e >= med - SILENCE_BELOW_MEDIAN_DB);
  if (musicStartBar < 0) musicStartBar = 0;
  let musicEndBar = E.length;
  while (musicEndBar > musicStartBar + 1 && E[musicEndBar - 1]! < med - FADED_BELOW_MEDIAN_DB) musicEndBar--;

  const full = (i: number) => mean(E.slice(i, i + 4)) >= med - FULL_BELOW_MEDIAN_DB;
  // Sections cherchées sur la grille de 4 mesures : une fenêtre à cheval sur deux sections n'est pas une phrase.
  let introEndBar = musicStartBar;
  for (let i = snapBar(musicStartBar + 3, phase); i + 4 <= musicEndBar; i += 4) {
    if (full(i)) {
      introEndBar = i - 4 < musicStartBar ? musicStartBar : i;
      break;
    }
  }
  let outroStartBar = musicEndBar;
  for (let j = snapBar(musicEndBar, phase); j - 4 >= introEndBar; j -= 4) {
    if (full(j - 4)) {
      outroStartBar = j;
      break;
    }
  }
  const introQuiet = introEndBar - musicStartBar >= 4 && mean(E.slice(musicStartBar, introEndBar)) <= med - QUIET_INTRO_BELOW_MEDIAN_DB;
  return { phase, musicStartBar, musicEndBar, introEndBar, outroStartBar, introQuiet };
}
