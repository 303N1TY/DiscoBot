/**
 * Association d'un morceau Spotify à une source lisible. Fonctions pures, testées.
 *
 * Score (ordre de grandeur) :
 *   ISRC trouvé par la recherche  +40
 *   durée ≤ 2 s / ≤ 5 s / ≤ 7 s   +30 / +15 / +5   (> 7 s : rejet)
 *   titre (similarité 0..1)       ×40
 *   artiste (similarité 0..1)     ×30
 *   piste officielle YT Music     +10
 *   variante non demandée         −50 chacune (live, remix, cover...)
 *   artiste absent (sans ISRC)    −40
 *   titre différent (sans ISRC)   −60
 */

export interface MatchTarget {
  title: string;
  artists: string[];
  durationSec?: number;
}

export interface Candidate {
  url: string;
  title: string;
  artists: string[];
  durationSec?: number;
  source: 'ytmusic' | 'soundcloud' | 'youtube';
  /** Trouvé en cherchant l'ISRC (1er résultat). */
  isrcHit?: boolean;
}

export const ACCEPT_THRESHOLD = 60;
const MAX_DURATION_DIFF = 7;

const VARIANTS = [
  'live',
  'remix',
  'karaoke',
  'cover',
  'instrumental',
  'acoustic',
  'sped up',
  'slowed',
  'nightcore',
  '8d',
  'reverb',
  'mashup',
  'extended',
  'bass boosted',
  'a cappella',
  'acapella',
];

function stripAccents(s: string): string {
  return s.normalize('NFKD').replace(/[̀-ͯ]/g, '');
}

/** Bruit fréquent dans les titres, qui ne change pas l'enregistrement. */
const NOISE =
  /\b(official\s+(music\s+)?(video|audio|lyric\s+video|visualizer)|lyric(s)?\s+video|lyrics?|audio|video\s+clip|clip\s+officiel|visuali[sz]er|hd|hq|4k|remaster(ed)?(\s+\d{4})?|\d{4}\s+remaster(ed)?|explicit|clean|radio\s+edit|single\s+version|album\s+version|original\s+mix|mono|stereo)\b/g;

/** Normalise un titre : minuscules, sans accents, sans « feat. », sans mentions de version neutres. */
export function normalizeTitle(raw: string): string {
  let s = stripAccents(raw.toLowerCase());
  // (feat. X), [ft. X], - feat. X ...
  s = s.replace(/[([]\s*(feat|ft|featuring|with|avec)\.?\s[^)\]]*[)\]]/g, ' ');
  s = s.replace(/\s(feat|ft|featuring)\.?\s.*$/g, ' ');
  s = s.replace(NOISE, ' ');
  s = s.replace(/&/g, ' and ');
  s = s.replace(/[^a-z0-9\s]/g, ' ');
  return s.replace(/\s+/g, ' ').trim();
}

export function normalizeArtist(raw: string): string {
  return stripAccents(raw.toLowerCase())
    .replace(/\s+-\s+topic$/, '')
    .replace(/\bvevo$/, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokens(s: string): string[] {
  return s.split(' ').filter(Boolean);
}

/** Coefficient de Dice sur les mots (0..1). */
export function similarity(a: string, b: string): number {
  const ta = tokens(a);
  const tb = tokens(b);
  if (!ta.length || !tb.length) return 0;
  const counts = new Map<string, number>();
  for (const t of tb) counts.set(t, (counts.get(t) ?? 0) + 1);
  let common = 0;
  for (const t of ta) {
    const c = counts.get(t) ?? 0;
    if (c > 0) {
      common++;
      counts.set(t, c - 1);
    }
  }
  return (2 * common) / (ta.length + tb.length);
}

/** Variantes présentes dans le candidat mais pas dans la cible. */
export function unwantedVariants(targetTitle: string, candidateTitle: string): string[] {
  const t = ` ${stripAccents(targetTitle.toLowerCase()).replace(/[^a-z0-9]+/g, ' ')} `;
  const c = ` ${stripAccents(candidateTitle.toLowerCase()).replace(/[^a-z0-9]+/g, ' ')} `;
  return VARIANTS.filter((v) => c.includes(` ${v} `) && !t.includes(` ${v} `));
}

export interface Scored {
  candidate: Candidate;
  score: number;
  reasons: string[];
}

export function scoreCandidate(target: MatchTarget, c: Candidate): Scored {
  const reasons: string[] = [];
  let score = 0;

  if (target.durationSec !== undefined && c.durationSec !== undefined) {
    const diff = Math.abs(target.durationSec - c.durationSec);
    if (diff > MAX_DURATION_DIFF) return { candidate: c, score: -Infinity, reasons: [`durée ±${diff.toFixed(0)}s`] };
    const d = diff <= 2 ? 30 : diff <= 5 ? 15 : 5;
    score += d;
    reasons.push(`durée ±${diff.toFixed(1)}s`);
  }

  const targetTitle = normalizeTitle(target.title);
  const candTitle = normalizeTitle(c.title);
  const targetArtists = target.artists.map(normalizeArtist).filter(Boolean);
  const candArtists = c.artists.map(normalizeArtist).filter(Boolean);

  // Titres YouTube/SoundCloud du type « Artiste - Titre » : on retire l'artiste du titre.
  let candTitleNoArtist = candTitle;
  for (const a of targetArtists) {
    if (a && candTitleNoArtist.startsWith(`${a} `)) candTitleNoArtist = candTitleNoArtist.slice(a.length).trim();
  }
  const titleSim = Math.max(similarity(targetTitle, candTitle), similarity(targetTitle, candTitleNoArtist));
  score += titleSim * 40;
  reasons.push(`titre ${(titleSim * 100).toFixed(0)}%`);
  // Autre morceau (souvent du même artiste, durée proche). Un titre traduit reste accepté via l'ISRC.
  if (titleSim < 0.4 && !c.isrcHit) {
    score -= 60;
    reasons.push('titre différent');
  }

  let artistSim = 0;
  for (const ta of targetArtists) {
    for (const ca of candArtists) artistSim = Math.max(artistSim, similarity(ta, ca));
    if (artistSim < 0.8 && ta && ` ${candTitle} `.includes(` ${ta} `)) artistSim = Math.max(artistSim, 0.8);
  }
  score += artistSim * 30;
  reasons.push(`artiste ${(artistSim * 100).toFixed(0)}%`);
  // Même titre et même durée mais autre artiste : homonyme probable (sauf preuve ISRC).
  if (artistSim < 0.5 && !c.isrcHit && targetArtists.length) {
    score -= 40;
    reasons.push('artiste différent');
  }

  if (c.isrcHit) {
    score += 40;
    reasons.push('ISRC');
  }
  if (c.source === 'ytmusic') score += 10;

  const variants = unwantedVariants(target.title, c.title);
  if (variants.length) {
    score -= 50 * variants.length;
    reasons.push(`variante: ${variants.join(', ')}`);
  }

  return { candidate: c, score, reasons };
}

/** Retourne le meilleur candidat au-dessus du seuil, ou undefined. */
export function pickBest(target: MatchTarget, candidates: Candidate[]): Scored | undefined {
  const scored = candidates.map((c) => scoreCandidate(target, c)).sort((a, b) => b.score - a.score);
  const best = scored[0];
  return best && best.score >= ACCEPT_THRESHOLD ? best : undefined;
}

/** Distance d'édition (Levenshtein), bornée à `max + 1` pour rester rapide. */
function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length]!;
}

/**
 * Part (0..1) des mots d'une recherche texte retrouvés dans le titre ou les artistes d'un résultat.
 * Tolère une faute de frappe sur les mots de 5 lettres ou plus (« colombine » → « columbine »).
 */
export function queryCoverage(query: string, title: string, artists: string[]): number {
  const q = tokens(normalizeTitle(query));
  if (!q.length) return 0;
  const words = tokens(`${normalizeTitle(title)} ${artists.map(normalizeArtist).join(' ')}`);
  const hit = (w: string) => words.some((c) => c === w || (w.length >= 5 && editDistance(w, c, 1) <= 1));
  return q.filter(hit).length / q.length;
}
