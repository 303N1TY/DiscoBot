/**
 * Profil du salon pour l'écran de l'Activity : la soirée en cours, les goûts de chacun
 * et la compatibilité musicale entre les personnes présentes.
 */
import { artistCounts, favoritesOf, playsSince } from '../cache/store.js';

export interface RoomProfile {
  tonight: {
    since: number;
    tracks: number;
    minutes: number;
    skipped: number;
    requesters: { name: string; n: number }[];
    timeline: { title: string; artist?: string; by: string; at: number; skipped: boolean }[];
  };
  people: { id: string; name: string; avatar: string; topArtists: string[]; plays: number }[];
  pairs: { a: string; b: string; score: number; shared: string[] }[];
  /** Moyenne des compatibilités (0-100), undefined à moins de deux personnes connues. */
  cohesion?: number;
}

/** Clé d'artiste : casse, accents et « feat. » ignorés. */
export function artistKey(a: string): string {
  return a
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .split(/,|&| feat\.? | ft\.? | x /)[0]!
    .trim();
}

/** Similarité cosinus de deux profils d'artistes (0-1). */
export function cosine(a: Map<string, number>, b: Map<string, number>): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (const [k, v] of a) {
    na += v * v;
    const w = b.get(k);
    if (w) dot += v * w;
  }
  for (const v of b.values()) nb += v * v;
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

/**
 * Compatibilité affichée (0-100). Le cosinus brut est sévère sur des goûts éclectiques :
 * une racine carrée le rend plus lisible (0,25 => 50 %).
 */
export function compatibility(a: Map<string, number>, b: Map<string, number>): number {
  return Math.round(Math.sqrt(cosine(a, b)) * 100);
}

function normalized(m: Map<string, number> | undefined): Map<string, number> {
  const out = new Map<string, number>();
  for (const [k, v] of m ?? []) {
    const key = artistKey(k);
    if (key) out.set(key, (out.get(key) ?? 0) + v);
  }
  return out;
}

export function roomProfile(guildId: string, people: { id: string; name: string; avatar: string }[], sessionStart: number): RoomProfile {
  // Soirée : depuis le début de la session du lecteur, au plus 12 h.
  const since = Math.max(sessionStart, Date.now() - 12 * 3600_000);
  const plays = playsSince(guildId, since);
  const byReq = new Map<string, number>();
  for (const p of plays) if (p.userId) byReq.set(p.userName, (byReq.get(p.userName) ?? 0) + 1);

  const ids = people.map((p) => p.id);
  const counts = artistCounts(guildId, ids);
  // Un favori pèse comme deux écoutes.
  for (const f of favoritesOf(ids)) {
    const a = f.track.meta.artist;
    if (!a) continue;
    const m = counts.get(f.userId) ?? new Map<string, number>();
    m.set(a, (m.get(a) ?? 0) + 2);
    counts.set(f.userId, m);
  }
  const profiles = new Map(ids.map((id) => [id, normalized(counts.get(id))]));
  // Nom d'affichage d'un artiste : la graphie la plus fréquente.
  const display = new Map<string, string>();
  for (const m of counts.values()) for (const a of m.keys()) if (!display.has(artistKey(a))) display.set(artistKey(a), a);

  const known = people.filter((p) => (profiles.get(p.id)?.size ?? 0) > 0);
  const pairs: RoomProfile['pairs'] = [];
  for (let i = 0; i < known.length; i++) {
    for (let j = i + 1; j < known.length; j++) {
      const a = profiles.get(known[i]!.id)!;
      const b = profiles.get(known[j]!.id)!;
      const shared = [...a.keys()]
        .filter((k) => b.has(k))
        .sort((x, y) => a.get(y)! * b.get(y)! - a.get(x)! * b.get(x)!)
        .slice(0, 3)
        .map((k) => display.get(k) ?? k);
      pairs.push({ a: known[i]!.name, b: known[j]!.name, score: compatibility(a, b), shared });
    }
  }
  pairs.sort((x, y) => y.score - x.score);

  return {
    tonight: {
      since,
      tracks: plays.length,
      minutes: Math.round(plays.reduce((acc, p) => acc + p.listenedSec, 0) / 60),
      skipped: plays.filter((p) => p.skipped).length,
      requesters: [...byReq.entries()].sort((a, b) => b[1] - a[1]).map(([name, n]) => ({ name, n })),
      timeline: plays.slice(-40).reverse().map((p) => ({ title: p.title, artist: p.artist ?? undefined, by: p.userName, at: p.playedAt, skipped: p.skipped })),
    },
    people: people.map((p) => {
      const m = profiles.get(p.id)!;
      const top = [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k]) => display.get(k) ?? k);
      return { ...p, topArtists: top, plays: [...(counts.get(p.id)?.values() ?? [])].reduce((a, v) => a + v, 0) };
    }),
    pairs: pairs.slice(0, 6),
    cohesion: pairs.length ? Math.round(pairs.reduce((a, p) => a + p.score, 0) / pairs.length) : undefined,
  };
}
