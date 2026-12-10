/**
 * Construit chaque carte Components V2 avec un faux lecteur : les builders de discord.js
 * valident les contraintes de l'API (longueurs, nombre d'options, accessoires obligatoires).
 */
import { describe, expect, it } from 'vitest';
import type { TrackAnalysis } from '../src/audio/analysis.js';
import { djLine, renderAudioInfo, renderClosedPanel, renderItem, renderPanel, renderQueue } from '../src/player/panel.js';
import { renderRecap } from '../src/stats/recap.js';
import type { QueueItem } from '../src/types.js';

const long = 'Un titre extrêmement long '.repeat(12);
const item = (n: number, extra: Partial<QueueItem> = {}): QueueItem => ({
  id: `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`,
  requestedBy: n % 2 ? 'Léa' : '📻 Radio du salon · ❤️ Max, Léa',
  requesterId: n % 2 ? 'u1' : undefined,
  meta: { title: n === 3 ? long : `Morceau ${n} *spécial* _md_`, artist: 'Artiste', durationSec: 200 + n },
  pageUrl: `https://music.youtube.com/watch?v=vid${n}`,
  ...extra,
});

function fakePlayer(opts: { playing: boolean; queue: number; karaoke?: 'ok' | 'none' | 'off'; paused?: boolean }) {
  const queue = Array.from({ length: opts.queue }, (_, k) => item(k + 1));
  const cur = item(0, { stream: { kind: 'youtube', infoPath: '', format: '', acodec: 'opus', abrKbps: 137, expiresAt: 0 }, matchInfo: 'ISRC exact, score 0.98' });
  return {
    current: opts.playing
      ? {
          item: cur,
          decision: { mode: 'copy', reason: 'Opus natif' },
          bitrateKbps: 0,
          accent: 0xff3366,
          skips: { startAt: 12, endAt: 190, middle: [[80, 95]] },
        }
      : undefined,
    paused: opts.paused ?? false,
    queue,
    history: [item(99)],
    settings: { volume: 1, mode: 'auto', bitrateKbps: 0, loop: 'queue', radio: 'room', karaoke: opts.karaoke !== 'off', fair: true },
    activity: { text: '⏭️ Léa a passé « X »', at: Date.now() },
    skipVotes: new Set(['u2']),
    listeners: () => [{ id: 'u1' }, { id: 'u2' }, { id: 'u3' }],
    roomGauge: () => '🔥 ▰▰▰▰▱ chaud',
    drops: () => [30, 62],
    djInfo: () => ({ enabled: false, transitions: true, hasNext: false }),
    battlePickNow: () => undefined,
    karaokeLines: () =>
      opts.karaoke === 'ok' ? { state: 'ok', prev: 'ligne d’avant', cur: 'ligne *chantée*', next: undefined } : { state: opts.karaoke ?? 'off' },
    elapsedSec: () => 42,
    totalQueueSec: () => queue.reduce((a, q) => a + (q.meta.durationSec ?? 0), 0),
    indexOf: (id: string) => queue.findIndex((q) => q.id === id),
  } as never;
}

const json = (r: { components: Array<{ toJSON(): unknown }> }) => JSON.stringify(r.components.map((c) => c.toJSON()));

describe('cartes Components V2', () => {
  it('panneau en lecture, avec karaoké, votes et file de 40 morceaux', () => {
    const out = json(renderPanel(fakePlayer({ playing: true, queue: 40, karaoke: 'ok' })));
    expect(out).toContain('Bit-perfect');
    expect(out).toContain('ligne \\\\*chantée\\\\*');
    expect(out).toContain('player:pick');
  });
  it('panneau en pause, file vide, sans karaoké', () => {
    expect(json(renderPanel(fakePlayer({ playing: true, queue: 0, paused: true })))).not.toContain('player:pick');
  });
  it('panneau à l’arrêt et panneau fermé', () => {
    expect(json(renderPanel(fakePlayer({ playing: false, queue: 0 })))).toContain('player:radio:room');
    json(renderClosedPanel(fakePlayer({ playing: false, queue: 0 })));
  });
  it('file paginée, fiche de morceau, infos audio', () => {
    const p = fakePlayer({ playing: true, queue: 23 });
    expect(json(renderQueue(p, 3))).toContain('queue:pick:3');
    expect(json(renderItem(p, item(3).id))).toContain('qi:now:');
    expect(json(renderItem(p, 'disparu'))).toContain('plus dans la file');
    expect(json(renderAudioInfo(p))).toContain('SponsorBlock');
  });
  it('bilan vide et rempli', () => {
    json(renderRecap('Bilan', { plays: 0, listenedSec: 0, distinctTracks: 0, topTracks: [], topArtists: [], topPeople: [], discoveries: 0 }));
    json(
      renderRecap('Bilan', {
        plays: 3,
        listenedSec: 4000,
        distinctTracks: 2,
        topTracks: [{ title: long, artist: null, n: 2 }],
        topArtists: [{ artist: 'A', n: 2 }],
        topPeople: [{ name: 'Léa', n: 2, sec: 400 }],
        peakHour: 21,
        peakDay: 5,
        discoveries: 1,
        explorer: { name: 'Max', n: 1 },
        mostSkipped: { title: 'Nul', n: 3 },
      }),
    );
  });
});

describe('djLine', () => {
  const a = (bpm: number, tonic = 9, mode: 'major' | 'minor' = 'minor') =>
    ({ version: 2, bpm, beatJitterMs: 9, beats: [], downbeats: [], key: { tonic, mode, confidence: 0.2 }, durationSec: 200 }) as TrackAnalysis;
  it('ne montre rien sans analyse installée', () => {
    expect(djLine({ enabled: false, transitions: true, hasNext: true })).toBe('');
  });
  it('signale une analyse en cours', () => {
    expect(djLine({ enabled: true, transitions: true, hasNext: true })).toContain('analyse du morceau en cours');
  });
  it('dit quand l’analyse a échoué au lieu d’attendre indéfiniment', () => {
    expect(djLine({ enabled: true, transitions: true, hasNext: true, failed: true })).toContain('analyse impossible');
  });
  it('annonce une transition quand les tempos s’accordent', () => {
    const l = djLine({ enabled: true, transitions: true, cur: a(116), next: a(122), hasNext: true });
    expect(l).toContain('116 BPM');
    expect(l).toContain('transition calée prévue');
  });
  it('prévient quand les tempos sont trop éloignés', () => {
    expect(djLine({ enabled: true, transitions: true, cur: a(90), next: a(128), hasNext: true })).toContain('enchaînement classique');
  });
  it('indique les transitions coupées', () => {
    expect(djLine({ enabled: true, transitions: false, cur: a(120), next: a(121), hasNext: true })).toContain('transitions coupées');
  });
});
