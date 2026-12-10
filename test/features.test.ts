import { describe, expect, it } from 'vitest';
import { cleanPool, matchGuess, normTitle, pointsFor } from '../src/game/blindtest.js';
import { fairInsert } from '../src/player/fair.js';
import { lineAt, parseLrc } from '../src/sources/lyrics.js';
import { planSkips } from '../src/sources/sponsorblock.js';
import { computeRecap } from '../src/stats/recap.js';
import { pickAccent } from '../src/util/color.js';
import { queryFromMessage } from '../src/commands/interactions.js';
import type { PlayRow } from '../src/cache/store.js';

describe('file équitable', () => {
  const key = (s: string) => s[0]!;
  it('alterne les personnes sans toucher à l’ordre existant', () => {
    const q = ['A1', 'A2', 'A3'];
    fairInsert(q, ['B1', 'B2'], key);
    expect(q).toEqual(['A1', 'B1', 'A2', 'B2', 'A3']);
    fairInsert(q, ['C1'], key);
    expect(q).toEqual(['A1', 'B1', 'C1', 'A2', 'B2', 'A3']);
  });
  it('compte le morceau en cours comme le tour de son demandeur', () => {
    const q: string[] = [];
    fairInsert(q, ['A1'], key, 'A');
    fairInsert(q, ['B1'], key, 'A');
    expect(q).toEqual(['B1', 'A1']);
  });
  it('une grosse playlist d’une seule personne reste groupée à la fin', () => {
    const q = ['A1', 'B1'];
    fairInsert(q, ['C1', 'C2', 'C3'], key);
    expect(q).toEqual(['A1', 'B1', 'C1', 'C2', 'C3']);
  });
});

describe('paroles synchronisées', () => {
  const lrc = '[00:01.00] Un\n[00:03.50]Deux\n[00:03.50][00:10.00] Refrain\n[01:02.25] Fin\nsans horodatage';
  const lines = parseLrc(lrc);
  it('lit le format LRC, y compris plusieurs horodatages par ligne', () => {
    expect(lines.map((l) => l.t)).toEqual([1, 3.5, 3.5, 10, 62.25]);
    expect(lines[4]!.text).toBe('Fin');
  });
  it('trouve la ligne en cours', () => {
    expect(lineAt(lines, 0.5)).toBe(-1);
    expect(lineAt(lines, 1)).toBe(0);
    expect(lines[lineAt(lines, 11)]!.text).toBe('Refrain');
    expect(lineAt(lines, 999)).toBe(4);
  });
});

describe('SponsorBlock', () => {
  it('répartit intro, milieu et outro', () => {
    expect(planSkips([[0, 12], [80, 95], [200, 215]], 216)).toEqual({ startAt: 12, endAt: 200, middle: [[80, 95]] });
    expect(planSkips([], 200)).toEqual({ startAt: 0, middle: [] });
  });
});

describe('couleur de pochette', () => {
  it('prend la teinte dominante et ignore les images grises', () => {
    const px = (r: number, g: number, b: number, n: number) => Array.from({ length: n }, () => [r, g, b]).flat();
    const red = pickAccent(new Uint8Array([...px(220, 30, 40, 400), ...px(20, 20, 20, 176)]));
    expect(red).toBeDefined();
    expect((red! >> 16) & 255).toBeGreaterThan(150);
    expect(pickAccent(new Uint8Array(px(128, 128, 128, 576)))).toBeUndefined();
  });
});

describe('blind test', () => {
  const t = (title: string, pageUrl = `https://youtu.be/${title}`) => ({ meta: { title }, pageUrl });
  it('écarte doublons et versions du même titre', () => {
    const pool = cleanPool([t('Get Lucky'), t('Get Lucky (Radio Edit)', 'x'), t('One More Time'), t('One More Time')]);
    expect(pool.map((p) => p.meta.title)).toEqual(['Get Lucky', 'One More Time']);
    expect(normTitle(t('Around the World - Remastered'))).toBe('around the world');
  });
  it('donne plus de points aux plus rapides', () => {
    expect(pointsFor(0, 20000)).toBe(1000);
    expect(pointsFor(10000, 20000)).toBe(750);
    expect(pointsFor(30000, 20000)).toBe(500);
  });
  it('accepte les réponses tapées approximatives, pas les autres', () => {
    expect(matchGuess('get lucky', 'Get Lucky (feat. Pharrell Williams) - Radio Edit')).toBe(true);
    expect(matchGuess('la vie en rose', 'La Vie En Rose')).toBe(true);
    expect(matchGuess('vie en rose', 'La Vie En Rose')).toBe(true);
    expect(matchGuess('Alors on danse', 'Alors On Danse - Radio Edit')).toBe(true);
    expect(matchGuess('bohemian rapsody', 'Bohemian Rhapsody')).toBe(true);
    expect(matchGuess('Tour de france', 'Tour de France')).toBe(true);
    expect(matchGuess('éléphant', 'Elephant')).toBe(true);
    expect(matchGuess('one', 'One More Time')).toBe(false);
    expect(matchGuess('get', 'Get Lucky')).toBe(false);
    expect(matchGuess('hello', 'Hallo')).toBe(false);
    expect(matchGuess('', 'Hello')).toBe(false);
  });
});

describe('bilan', () => {
  const at = (d: string) => new Date(d).getTime();
  const row = (p: Partial<PlayRow>): PlayRow => ({
    userId: 'u1',
    userName: 'Léa',
    trackKey: 'k1',
    title: 'Titre 1',
    artist: 'Artiste A',
    listenedSec: 200,
    skipped: false,
    playedAt: at('2026-11-23T21:10:00'),
    ...p,
  });
  it('calcule tops, DJ, découvertes et morceau mal-aimé', () => {
    const r = computeRecap(
      [
        row({}),
        row({ trackKey: 'k1' }),
        row({ userId: 'u2', userName: 'Max', trackKey: 'k2', title: 'Titre 2', artist: 'Artiste B, feat. C' }),
        row({ userId: null, userName: '📻 Radio', trackKey: 'k3', title: 'Titre 3' }),
        row({ trackKey: 'k4', title: 'Nul', listenedSec: 10, skipped: true }),
        row({ trackKey: 'k4', title: 'Nul', listenedSec: 8, skipped: true }),
      ],
      new Set(['k1']),
    );
    expect(r.plays).toBe(4);
    expect(r.topTracks[0]).toMatchObject({ title: 'Titre 1', n: 2 });
    expect(r.topPeople[0]).toMatchObject({ name: 'Léa', n: 2 });
    expect(r.topArtists.map((a) => a.artist)).toContain('Artiste B');
    expect(r.discoveries).toBe(2); // k2 et k3 (k4 n'a pas été vraiment écouté)
    expect(r.explorer).toEqual({ name: 'Max', n: 1 });
    expect(r.mostSkipped).toEqual({ title: 'Nul', n: 2 });
    expect(r.peakHour).toBe(21);
  });
});

describe('clic droit sur un message', () => {
  it('prend le premier lien, sinon le texte', () => {
    expect(queryFromMessage({ content: 'écoute ça https://youtu.be/abc !', embeds: [] } as never)).toBe('https://youtu.be/abc');
    expect(queryFromMessage({ content: 'daft punk <@123> get lucky', embeds: [] } as never)).toBe('daft punk  get lucky');
    expect(queryFromMessage({ content: '', embeds: [] } as never)).toBeUndefined();
  });
});
