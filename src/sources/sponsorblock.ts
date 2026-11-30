/**
 * SponsorBlock (https://sponsor.ajay.app) : passages non musicaux des clips YouTube
 * (intro parlée, sketch, outro), catégorie « music_offtopic ». Gratuit, sans clé.
 */
import { getSegments, putSegments, type Segment } from '../cache/store.js';

const API = 'https://sponsor.ajay.app/api/skipSegments';
const CACHE_MS = 7 * 24 * 3600_000;
/** Un passage plus court ne vaut pas une coupure (un seek peut créer un petit blanc). */
const MIN_SEGMENT_SEC = 3;

export async function offtopicSegments(videoId: string, timeoutMs = 2000): Promise<Segment[]> {
  const cached = getSegments(videoId, CACHE_MS);
  if (cached) return cached;
  const url = `${API}?${new URLSearchParams({ videoID: videoId, categories: JSON.stringify(['music_offtopic']) })}`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (res.status === 404) {
      putSegments(videoId, []);
      return [];
    }
    if (!res.ok) return [];
    const data = (await res.json()) as Array<{ segment: [number, number]; actionType?: string }>;
    const segs = data
      .filter((d) => (d.actionType ?? 'skip') === 'skip' && d.segment[1] - d.segment[0] >= MIN_SEGMENT_SEC)
      .map((d) => d.segment)
      .sort((a, b) => a[0] - b[0]);
    putSegments(videoId, segs);
    return segs;
  } catch {
    return [];
  }
}

export interface SkipPlan {
  /** Position de départ (fin de l'intro coupée), 0 sinon. */
  startAt: number;
  /** Fin utile du morceau (début de l'outro coupée), si elle existe. */
  endAt?: number;
  /** Passages au milieu du morceau, à sauter pendant la lecture. */
  middle: Segment[];
}

/** Répartit les passages en intro / milieu / outro. */
export function planSkips(segments: Segment[], durationSec?: number): SkipPlan {
  const plan: SkipPlan = { startAt: 0, middle: [] };
  for (const [s, e] of segments) {
    if (s <= 1.5) plan.startAt = Math.max(plan.startAt, e);
    else if (durationSec && e >= durationSec - 1.5) plan.endAt = Math.min(plan.endAt ?? Infinity, s);
    else plan.middle.push([s, e]);
  }
  return plan;
}
