import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { SavedTrack } from '../src/cache/db.js';

/** Base SQLite réelle, dans un dossier temporaire jetable. */
const dir = mkdtempSync(join(tmpdir(), 'discobot-test-'));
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

const yt = (title: string): SavedTrack => ({ meta: { title }, pageUrl: `https://youtu.be/${title}` });

describe('trackKey', () => {
  it('préfère Spotify, puis la page, puis titre + artiste', async () => {
    const { trackKey } = await import('../src/cache/store.js');
    expect(trackKey({ meta: { title: 'x' }, pageUrl: 'p', spotify: { id: 'abc' } as SavedTrack['spotify'] })).toBe('spotify:abc');
    expect(trackKey({ meta: { title: 'x' }, pageUrl: 'p' })).toBe('p');
    expect(trackKey({ meta: { title: 'x', artist: 'y' } })).toBe('title:x|y');
  });
});

describe('favoris', () => {
  it('toggleFavorite ajoute puis retire', () => {
    expect(store.toggleFavorite('u1', yt('a'))).toBe(true);
    expect(store.favorites('u1').map((t) => t.meta.title)).toEqual(['a']);
    expect(store.toggleFavorite('u1', yt('a'))).toBe(false);
    expect(store.favorites('u1')).toEqual([]);
  });

  it('compte et liste les favoris de plusieurs personnes', () => {
    store.toggleFavorite('u2', yt('b'));
    store.toggleFavorite('u3', yt('b'));
    expect(store.favoriteCount(yt('b'), ['u2', 'u3', 'u4'])).toBe(2);
    expect(store.favoriteCount(yt('b'), [])).toBe(0);
    expect(store.favoritesOf(['u2', 'u3']).map((f) => f.userId).sort()).toEqual(['u2', 'u3']);
    expect(store.favoritesOf([])).toEqual([]);
  });
});

describe('écoutes', () => {
  it('recentByUser dédoublonne et guildTracks ignore les écoutes < 30 s', () => {
    const base = { guildId: 'g1', userId: 'u1', userName: 'Ana', skipped: false };
    store.recordPlay({ ...base, track: yt('court'), listenedSec: 5 });
    store.recordPlay({ ...base, track: yt('long'), listenedSec: 200 });
    store.recordPlay({ ...base, track: yt('long'), listenedSec: 200 });
    expect(store.recentByUser('u1', 10)).toHaveLength(2);
    expect(store.guildTracks('g1', 10).map((t) => t.meta.title)).toEqual(['long']);
    expect(store.knownBefore('g1', Date.now() + 1).has('https://youtu.be/long')).toBe(true);
    expect(store.playsSince('g1', 0)).toHaveLength(3);
  });
});

describe('sessions', () => {
  it('sauvegarde, relit et supprime', () => {
    const s = { voiceChannelId: 'v', textChannelId: 't', tracks: [{ ...yt('a'), requestedBy: 'Ana', startAtSec: 42 }] };
    store.saveSession('g1', s);
    expect(store.loadSession('g1')).toMatchObject(s);
    expect(store.listSessions().map((x) => x.guildId)).toContain('g1');
    store.deleteSession('g1');
    expect(store.loadSession('g1')).toBeUndefined();
  });
});

describe('réglages du serveur', () => {
  it('fusionne avec les valeurs par défaut', () => {
    expect(store.guildSettings('g9')).toEqual(store.DEFAULT_GUILD_SETTINGS);
    const next = store.updateGuildSettings('g9', { fairQueue: true, radio: 'room' });
    expect(next).toMatchObject({ fairQueue: true, radio: 'room', voteSkip: true });
    expect(store.guildSettings('g9')).toEqual(next);
    expect(store.allGuildSettings().find((g) => g.guildId === 'g9')?.settings).toEqual(next);
  });
});

describe('blind test', () => {
  it('cumule les scores et trie le classement', () => {
    store.addBlindtestResult('g1', { userId: 'a', userName: 'Ana', points: 10, found: 2, won: true });
    store.addBlindtestResult('g1', { userId: 'a', userName: 'Ana B.', points: 5, found: 1, won: false });
    store.addBlindtestResult('g1', { userId: 'b', userName: 'Bob', points: 20, found: 4, won: true });
    expect(store.blindtestLeaderboard('g1')).toEqual([
      { userId: 'b', userName: 'Bob', points: 20, found: 4, games: 1, wins: 1 },
      { userId: 'a', userName: 'Ana B.', points: 15, found: 3, games: 2, wins: 1 },
    ]);
  });
});

describe('SponsorBlock', () => {
  it('met les segments en cache et respecte leur âge maximal', () => {
    store.putSegments('vid', [[0, 12]]);
    expect(store.getSegments('vid', 60_000)).toEqual([[0, 12]]);
    expect(store.getSegments('vid', -1)).toBeUndefined();
    expect(store.getSegments('inconnu', 60_000)).toBeUndefined();
  });
});

describe('radio qui apprend', () => {
  it('compte écoutes, skips et enchaînements réussis', () => {
    const base = { guildId: 'gR', userName: 'Alice', listenedSec: 200 };
    store.recordPlay({ ...base, track: { ...yt('x'), meta: { title: 'x', artist: 'Daft Punk' } }, skipped: false, listeners: ['u1'], source: 'request' });
    store.recordPlay({ ...base, track: { ...yt('y'), meta: { title: 'y', artist: 'daft punk' } }, skipped: false, source: 'radio', prevKey: 'https://youtu.be/x' });
    store.recordPlay({ ...base, track: yt('y'), skipped: true, prevKey: 'https://youtu.be/x' });
    store.recordPlay({ ...base, track: yt('z'), skipped: false, prevKey: 'https://youtu.be/x' });

    expect(store.trackTallies('gR', ['https://youtu.be/y', 'https://youtu.be/w']).get('https://youtu.be/y')).toEqual({ n: 2, skips: 1 });
    expect(store.trackTallies('gR', [])).toEqual(new Map());
    expect(store.artistTallies('gR', ['DAFT PUNK']).get('daft punk')).toEqual({ n: 2, skips: 0 });
    expect(store.followers('gR', 'https://youtu.be/x')).toEqual(new Map([['https://youtu.be/y', 1], ['https://youtu.be/z', 1]]));
    expect(store.recentMood('gR', 0)).toEqual({ full: 3, skips: 1, reactions: 0 });
  });
});
