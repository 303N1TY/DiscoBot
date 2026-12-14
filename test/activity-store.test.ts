import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

/** Base SQLite réelle, dans un dossier temporaire jetable. */
const dir = mkdtempSync(join(tmpdir(), 'discobot-activity-'));
let store: typeof import('../src/cache/store.js');

beforeAll(async () => {
  vi.stubEnv('DATA_DIR', dir);
  vi.resetModules();
  store = await import('../src/cache/store.js');
});

afterAll(() => {
  vi.unstubAllEnvs();
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // Windows peut garder le fichier WAL ouvert : sans gravité pour un dossier temporaire.
  }
});

describe('réactions horodatées', () => {
  it('sont rendues dans l’ordre du morceau, par serveur et par morceau', () => {
    store.addReaction('g1', 'k1', { userId: 'u1', userName: 'Léa', emoji: '🔥', atSec: 90 });
    store.addReaction('g1', 'k1', { userId: 'u2', userName: 'Jo', emoji: '😍', atSec: 12.5 });
    store.addReaction('g1', 'k2', { userId: 'u1', userName: 'Léa', emoji: '👏', atSec: 5 });
    store.addReaction('g2', 'k1', { userId: 'u3', userName: 'Max', emoji: '🤯', atSec: 30 });
    const list = store.reactionsFor('g1', 'k1');
    expect(list.map((r) => [r.emoji, r.atSec, r.userName])).toEqual([
      ['😍', 12.5, 'Jo'],
      ['🔥', 90, 'Léa'],
    ]);
  });
  it('limite aux plus récentes', () => {
    for (let k = 0; k < 5; k++) store.addReaction('g3', 'k', { userId: 'u', userName: 'U', emoji: '🔥', atSec: k });
    expect(store.reactionsFor('g3', 'k', 3)).toHaveLength(3);
  });
});

describe('forme d’onde', () => {
  it('se relit à l’identique', () => {
    expect(store.getWaveform('https://youtu.be/x')).toBeUndefined();
    store.putWaveform('https://youtu.be/x', 20, new Uint8Array([0, 128, 255]));
    const w = store.getWaveform('https://youtu.be/x')!;
    expect(w.rate).toBe(20);
    expect([...w.data]).toEqual([0, 128, 255]);
  });
});

describe('artistes par personne', () => {
  it('compte les écoutes d’au moins 30 s, sans tenir compte de la casse', () => {
    const play = (userId: string, artist: string, listenedSec = 200) =>
      store.recordPlay({ guildId: 'g', userId, userName: userId, track: { meta: { title: 't', artist }, pageUrl: `p-${artist}` }, listenedSec, skipped: false });
    play('u1', 'Daft Punk');
    play('u1', 'daft punk');
    play('u1', 'Justice', 10);
    play('u2', 'Justice');
    const c = store.artistCounts('g', ['u1', 'u2']);
    expect([...c.get('u1')!.values()]).toEqual([2]);
    expect(c.get('u2')!.get('Justice')).toBe(1);
    expect(store.artistCounts('g', []).size).toBe(0);
  });
});

describe('profil du salon', () => {
  it('résume la soirée et rapproche les goûts', async () => {
    const { roomProfile } = await import('../src/stats/room.js');
    const play = (userId: string, title: string, artist: string, skipped = false) =>
      store.recordPlay({ guildId: 'salon', userId, userName: userId === 'a' ? 'Léa' : 'Jo', track: { meta: { title, artist }, pageUrl: `p-${title}` }, listenedSec: 180, skipped });
    const start = Date.now() - 1000;
    play('a', 'Get Lucky', 'Daft Punk');
    play('a', 'Genesis', 'Justice');
    play('b', 'One More Time', 'Daft Punk');
    play('b', 'Hello', 'Adele', true);
    store.toggleFavorite('b', { meta: { title: 'D.A.N.C.E.', artist: 'Justice' }, pageUrl: 'p-dance' });

    const people = [
      { id: 'a', name: 'Léa', avatar: '' },
      { id: 'b', name: 'Jo', avatar: '' },
      { id: 'c', name: 'Nouveau', avatar: '' },
    ];
    const r = roomProfile('salon', people, start);
    expect(r.tonight).toMatchObject({ tracks: 4, minutes: 12, skipped: 1 });
    expect(r.tonight.requesters).toEqual([
      { name: 'Léa', n: 2 },
      { name: 'Jo', n: 2 },
    ]);
    expect(r.tonight.timeline[0]!.title).toBe('Hello');
    expect(r.people.find((p) => p.id === 'b')!.topArtists[0]).toBe('Justice');
    expect(r.people.find((p) => p.id === 'c')!.topArtists).toEqual([]);
    // Seules les personnes avec un historique sont comparées.
    expect(r.pairs).toHaveLength(1);
    expect(r.pairs[0]).toMatchObject({ a: 'Léa', b: 'Jo' });
    expect(r.pairs[0]!.shared.sort()).toEqual(['Daft Punk', 'Justice']);
    expect(r.cohesion).toBe(r.pairs[0]!.score);
  });
});

describe('favoris depuis l’écran', () => {
  it('isFavorite suit les ajouts et retraits', () => {
    const t = { meta: { title: 'Midnight Drive', artist: 'Neon Coast' }, pageUrl: 'https://youtu.be/fav1' };
    expect(store.isFavorite('u9', t)).toBe(false);
    store.toggleFavorite('u9', t);
    expect(store.isFavorite('u9', t)).toBe(true);
    expect(store.isFavorite('u8', t)).toBe(false);
    store.toggleFavorite('u9', t);
    expect(store.isFavorite('u9', t)).toBe(false);
  });

  it('savedQuery rejoue la page, sinon Spotify, sinon titre + artiste', async () => {
    const { savedQuery, favoriteView } = await import('../src/activity/state.js');
    expect(savedQuery({ meta: { title: 'x' }, pageUrl: 'https://youtu.be/a', spotify: { id: 's1' } as never })).toBe('https://youtu.be/a');
    expect(savedQuery({ meta: { title: 'x' }, spotify: { id: 's1' } as never })).toBe('https://open.spotify.com/track/s1');
    expect(savedQuery({ meta: { title: 'Gold Hour', artist: 'Sunset Arcade' } })).toBe('Gold Hour Sunset Arcade');
    expect(savedQuery({ meta: { title: 'Seul' } })).toBe('Seul');
    const v = favoriteView({ meta: { title: 'T', durationSec: 200 }, pageUrl: 'https://www.youtube.com/watch?v=abcdefghijk' });
    expect(v).toMatchObject({ url: 'https://www.youtube.com/watch?v=abcdefghijk', title: 'T', artist: '', durationSec: 200 });
    expect(v.cover).toContain('/.proxy/img?u=');
  }, 30_000); // premier import de state.ts : il charge tout le lecteur, lent quand les tests tournent en parallèle
});
