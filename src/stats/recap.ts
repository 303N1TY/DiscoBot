/** Bilan d'écoute d'un serveur (/bilan et résumé automatique du lundi). */
import { ContainerBuilder, MessageFlags, SeparatorSpacingSize, TextDisplayBuilder, type Client } from 'discord.js';
import { allGuildSettings, knownBefore, playsSince, updateGuildSettings, type PlayRow } from '../cache/store.js';
import { esc, truncate } from '../util/format.js';

const DAYS = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];
const COLOR = 0xfee75c;

export interface Recap {
  plays: number;
  listenedSec: number;
  distinctTracks: number;
  topTracks: Array<{ title: string; artist: string | null; n: number }>;
  topArtists: Array<{ artist: string; n: number }>;
  topPeople: Array<{ name: string; n: number; sec: number }>;
  peakHour?: number;
  peakDay?: number;
  discoveries: number;
  /** Personne qui a fait découvrir le plus de morceaux au serveur. */
  explorer?: { name: string; n: number };
  /** Morceau le plus souvent passé avant la fin. */
  mostSkipped?: { title: string; n: number };
}

function top<K>(m: Map<K, number>, n: number): Array<[K, number]> {
  return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n);
}

function inc<K>(m: Map<K, number>, k: K, by = 1): void {
  m.set(k, (m.get(k) ?? 0) + by);
}

/** Calcul pur à partir des écoutes de la période et des morceaux déjà connus avant. */
export function computeRecap(rows: PlayRow[], known: Set<string>): Recap {
  const listened = rows.filter((r) => r.listenedSec >= 30);
  const tracks = new Map<string, number>();
  const titles = new Map<string, { title: string; artist: string | null }>();
  const artists = new Map<string, number>();
  const people = new Map<string, number>();
  const peopleSec = new Map<string, number>();
  const hours = new Map<number, number>();
  const days = new Map<number, number>();
  const skipped = new Map<string, number>();
  const firstSeen = new Map<string, PlayRow>();

  for (const r of rows) {
    if (r.skipped) inc(skipped, r.trackKey);
    titles.set(r.trackKey, { title: r.title, artist: r.artist });
  }
  for (const r of listened) {
    inc(tracks, r.trackKey);
    const a = r.artist?.split(',')[0]?.trim();
    if (a) inc(artists, a);
    const human = r.userId !== null;
    if (human) {
      inc(people, r.userName);
      inc(peopleSec, r.userName, r.listenedSec);
    }
    const d = new Date(r.playedAt);
    inc(hours, d.getHours());
    inc(days, d.getDay());
    if (!known.has(r.trackKey) && !firstSeen.has(r.trackKey)) firstSeen.set(r.trackKey, r);
  }
  const explorers = new Map<string, number>();
  for (const r of firstSeen.values()) if (r.userId !== null) inc(explorers, r.userName);
  const [explorer] = top(explorers, 1);
  const [skip] = top(skipped, 1);

  return {
    plays: listened.length,
    listenedSec: rows.reduce((a, r) => a + r.listenedSec, 0),
    distinctTracks: tracks.size,
    topTracks: top(tracks, 5).map(([k, n]) => ({ ...titles.get(k)!, n })),
    topArtists: top(artists, 5).map(([artist, n]) => ({ artist, n })),
    topPeople: top(people, 5).map(([name, n]) => ({ name, n, sec: peopleSec.get(name) ?? 0 })),
    peakHour: top(hours, 1)[0]?.[0],
    peakDay: top(days, 1)[0]?.[0],
    discoveries: firstSeen.size,
    explorer: explorer && { name: explorer[0], n: explorer[1] },
    mostSkipped: skip && skip[1] >= 2 ? { title: titles.get(skip[0])!.title, n: skip[1] } : undefined,
  };
}

function hoursText(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.round((sec % 3600) / 60);
  return h ? `${h} h ${String(m).padStart(2, '0')}` : `${m} min`;
}

export function renderRecap(title: string, r: Recap) {
  const c = new ContainerBuilder().setAccentColor(COLOR);
  const t = (s: string) => new TextDisplayBuilder().setContent(s);
  if (!r.plays) {
    c.addTextDisplayComponents(t(`## ${title}\nAucune écoute sur cette période. Un petit \`/play\` ?`));
    return { components: [c] };
  }
  const medals = ['🥇', '🥈', '🥉', '`4.`', '`5.`'];
  c.addTextDisplayComponents(
    t(
      [
        `## ${title}`,
        `**${hoursText(r.listenedSec)}** de musique · **${r.plays}** écoutes · **${r.distinctTracks}** morceaux différents · **${r.discoveries}** découvertes`,
      ].join('\n'),
    ),
  );
  c.addSeparatorComponents((s) => s.setSpacing(SeparatorSpacingSize.Small));
  c.addTextDisplayComponents(
    t(
      [
        '**🔥 Les plus écoutés**',
        ...r.topTracks.map((x, k) => `${medals[k]} ${esc(truncate(x.title, 70))}${x.artist ? ` — ${esc(truncate(x.artist, 40))}` : ''} · ×${x.n}`),
      ].join('\n'),
    ),
  );
  if (r.topArtists.length) {
    c.addTextDisplayComponents(t(`**🎤 Artistes** · ${r.topArtists.map((a) => `${esc(a.artist)} (${a.n})`).join(' · ')}`));
  }
  if (r.topPeople.length) {
    c.addTextDisplayComponents(
      t(['**🎧 DJ du serveur**', ...r.topPeople.map((p, k) => `${medals[k]} **${esc(p.name)}** · ${p.n} morceaux lancés · ${hoursText(p.sec)}`)].join('\n')),
    );
  }
  const fun = [
    r.explorer ? `🧭 **Défricheur** · ${esc(r.explorer.name)}, ${r.explorer.n} morceau${r.explorer.n > 1 ? 'x' : ''} jamais entendu${r.explorer.n > 1 ? 's' : ''} ici` : undefined,
    r.peakDay !== undefined && r.peakHour !== undefined ? `🕘 **Heure de pointe** · le ${DAYS[r.peakDay]}, vers ${r.peakHour} h` : undefined,
    r.mostSkipped ? `⏭️ **Le mal-aimé** · ${esc(truncate(r.mostSkipped.title, 60))}, passé ${r.mostSkipped.n} fois` : undefined,
  ].filter(Boolean);
  if (fun.length) {
    c.addSeparatorComponents((s) => s.setSpacing(SeparatorSpacingSize.Small));
    c.addTextDisplayComponents(t(fun.join('\n')));
  }
  return { components: [c] };
}

export function recapFor(guildId: string, sinceMs: number) {
  return computeRecap(playsSince(guildId, sinceMs), knownBefore(guildId, sinceMs));
}

/** Résumé de la semaine, le lundi à partir de 10 h, dans le salon choisi par `/config recap`. */
export function startWeeklyRecap(client: Client<true>): void {
  const check = async () => {
    const now = new Date();
    if (now.getDay() !== 1 || now.getHours() < 10) return;
    for (const { guildId, settings } of allGuildSettings()) {
      if (!settings.recapChannelId) continue;
      if (settings.lastRecapAt && Date.now() - settings.lastRecapAt < 6 * 24 * 3600_000) continue;
      updateGuildSettings(guildId, { lastRecapAt: Date.now() });
      const r = recapFor(guildId, Date.now() - 7 * 24 * 3600_000);
      if (!r.plays) continue;
      const ch = await client.channels.fetch(settings.recapChannelId).catch(() => null);
      if (!ch?.isSendable()) continue;
      await ch.send({ ...renderRecap('📊 Le bilan de la semaine', r), flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } }).catch(() => {});
    }
  };
  void check();
  setInterval(() => void check(), 30 * 60_000).unref();
}
