/**
 * Construit chaque carte Components V2 avec un faux lecteur : les builders de discord.js
 * valident les contraintes de l'API (longueurs, nombre d'options, accessoires obligatoires).
 */
import { describe, expect, it } from 'vitest';
import type { TrackAnalysis } from '../src/audio/analysis.js';
import type { MixPlan } from '../src/audio/transition.js';
import { djLine, mixText, renderAudioInfo, renderClosedPanel, renderItem, renderPanel, renderQueue } from '../src/player/panel.js';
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

function fakePlayer(opts: { playing: boolean; queue: number; karaoke?: 'ok' | 'none' | 'off'; paused?: boolean; radioNext?: QueueItem }) {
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
    djInfo: () => ({ analysis: true, transitions: true, hasNext: Boolean(queue.length || opts.radioNext) }),
    upNext: () => queue[0] ?? opts.radioNext,
    nextIsRadio: !queue.length && Boolean(opts.radioNext),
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
    // Radio : le morceau suivant est déjà choisi (et préparé par le DJ) avant la fin du morceau en cours.
    const radio = json(renderPanel(fakePlayer({ playing: true, queue: 0, radioNext: item(7) })));
    expect(radio).toContain('**Ensuite** · ');
    expect(radio).toContain('Morceau 7');
    expect(radio).not.toContain('player:drop');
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
    ({ version: 4, bpm, beatJitterMs: 9, beats: [], downbeats: [], key: { tonic, mode, confidence: 0.2 }, durationSec: 200 }) as TrackAnalysis;
  const blend: MixPlan = { style: 'blend', cutA: 192, lenA: 15, tempoA: 1.02, entryB: 8, preB: 0, lenB: 15, resumeB: 23, bars: 8, swapAt: 7.5 };
  it('ne montre rien sans analyse ni transitions', () => {
    expect(djLine({ analysis: false, transitions: false, hasNext: true })).toBe('');
  });
  it('signale une analyse en cours', () => {
    expect(djLine({ analysis: true, transitions: true, hasNext: true })).toContain('analyse du morceau en cours');
  });
  it('dit quand l’analyse a échoué au lieu d’attendre indéfiniment', () => {
    expect(djLine({ analysis: true, transitions: true, hasNext: true, failed: true })).toContain('analyse impossible');
  });
  it('annonce l’enchaînement prévu et son moment', () => {
    const l = djLine({ analysis: true, transitions: true, cur: a(124), next: a(126, 4), hasNext: true, plan: blend });
    expect(l).toContain('124 BPM · 8A');
    expect(l).toContain('suivant 126 BPM · 9A : mix calé sur 8 mesures, échange des basses à 3:12');
  });
  it('nomme l’écho et le fondu', () => {
    expect(mixText({ ...blend, style: 'echo' })).toContain('écho');
    expect(mixText({ ...blend, style: 'fade' })).toBe('fondu enchaîné');
  });
  it('fonctionne sans analyse installée (fondus seulement)', () => {
    const l = djLine({ analysis: false, transitions: true, hasNext: true, plan: { ...blend, style: 'fade' } });
    expect(l).toBe('🎧 DJ · suivant : fondu enchaîné à 3:12');
  });
  it('montre l’enchaînement en cours, puis l’attente du suivant', () => {
    expect(djLine({ analysis: true, transitions: true, cur: a(120), hasNext: true, mixing: true })).toContain('enchaînement en cours');
    expect(djLine({ analysis: true, transitions: true, cur: a(120), next: a(121), hasNext: true })).toContain('enchaînement en préparation');
  });
  it('indique les transitions coupées', () => {
    expect(djLine({ analysis: true, transitions: false, cur: a(120), next: a(121), hasNext: true })).toContain('transitions coupées');
  });
});
