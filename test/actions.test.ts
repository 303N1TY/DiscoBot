import { describe, expect, it } from 'vitest';
import { snapshot } from '../src/activity/state.js';
import { runAction } from '../src/player/actions.js';
import type { GuildPlayer } from '../src/player/GuildPlayer.js';
import type { QueueItem } from '../src/types.js';

const item = (id: string, extra: Partial<QueueItem> = {}): QueueItem => ({ id, requestedBy: 'Léa', requesterId: 'u1', meta: { title: `Titre ${id}`, durationSec: 200 }, ...extra });

/** Lecteur factice : la file et les réglages, sans audio ni Discord. */
function fakePlayer() {
  const notes: string[] = [];
  const seeks: number[] = [];
  const queue = [item('a'), item('b'), item('c')];
  const p = {
    queue,
    history: [] as QueueItem[],
    notes,
    seeks,
    paused: false,
    skipVotes: new Set<string>(),
    settings: { loop: 'off', radio: 'off', karaoke: false, fair: false, volume: 1, mode: 'auto', bitrateKbps: 0 },
    current: { item: item('now', { pageUrl: 'https://youtu.be/xyz' }), decision: { mode: 'copy' }, bitrateKbps: 160, clip: false },
    channelId: 'v1',
    game: undefined,
    note: (t: string) => notes.push(t),
    indexOf: (id: string) => queue.findIndex((q) => q.id === id),
    move(from: number, to: number) {
      const [it] = queue.splice(from - 1, 1);
      queue.splice(to - 1, 0, it!);
      return it;
    },
    remove: (pos: number) => queue.splice(pos - 1, 1)[0],
    playNow(pos: number) {
      return this.move(pos, 1);
    },
    seek: async (s: number) => void seeks.push(s),
    togglePause() {
      this.paused = !this.paused;
    },
    cycleLoop() {
      this.settings.loop = 'queue';
      return 'queue';
    },
    setFair(on: boolean) {
      this.settings.fair = on;
    },
    elapsedSec: () => 42,
    listeners: () => [],
    djInfo: () => ({ analysis: false, transitions: false, hasNext: true }),
    activity: undefined,
    lyrics: undefined,
  };
  return p as typeof p & GuildPlayer;
}

const who = { id: 'u1', name: 'Léa', privileged: false };

describe('actions partagées (panneau et écran)', () => {
  it('déplace dans les bornes de la file et le note', async () => {
    const p = fakePlayer();
    await runAction(p, who, { type: 'move', id: 'a', to: 99 });
    expect(p.queue.map((q) => q.id)).toEqual(['b', 'c', 'a']);
    expect(p.notes.at(-1)).toMatch(/Léa a déplacé « Titre a » en position 3/);
    await runAction(p, who, { type: 'move', id: 'a', to: 0 });
    expect(p.queue.map((q) => q.id)).toEqual(['a', 'b', 'c']);
  });

  it('ignore un déplacement sur place', async () => {
    const p = fakePlayer();
    await runAction(p, who, { type: 'move', id: 'b', to: 2 });
    expect(p.notes).toEqual([]);
  });

  it('répond quand le morceau a déjà quitté la file', async () => {
    const p = fakePlayer();
    for (const type of ['move', 'remove', 'playNow'] as const) {
      const r = await runAction(p, who, type === 'move' ? { type, id: 'zz', to: 1 } : { type, id: 'zz' });
      expect(r.reply).toMatch(/plus dans la file/);
    }
  });

  it('retire et lance un morceau précis', async () => {
    const p = fakePlayer();
    await runAction(p, who, { type: 'remove', id: 'b' });
    await runAction(p, who, { type: 'playNow', id: 'c' });
    expect(p.queue.map((q) => q.id)).toEqual(['c', 'a']);
    expect(p.notes).toEqual(['🗑️ Léa a retiré « Titre b »', '▶️ Léa a lancé « Titre c »']);
  });

  it('borne le seek à la durée du morceau', async () => {
    const p = fakePlayer();
    await runAction(p, who, { type: 'seek', sec: 10_000 });
    await runAction(p, who, { type: 'seek', sec: -5 });
    expect(p.seeks).toEqual([199, 0]);
    expect((await runAction(p, who, { type: 'seek', sec: Number.NaN })).reply).toBeDefined();
  });

  it('bascule pause, boucle et file équitable avec une note', async () => {
    const p = fakePlayer();
    await runAction(p, who, { type: 'toggle' });
    await runAction(p, who, { type: 'loop' });
    await runAction(p, who, { type: 'fair' });
    expect(p.paused).toBe(true);
    expect(p.settings.fair).toBe(true);
    expect(p.notes).toHaveLength(3);
  });

  it('réserve les réglages du DJ aux personnes qui gèrent les salons', async () => {
    const p = fakePlayer();
    const r = await runAction(p, who, { type: 'dj', setting: 'transitions' });
    expect(r.reply).toMatch(/Réservé/);
    expect(p.notes).toEqual([]);
  });

  it('refuse un réglage DJ inconnu', async () => {
    const r = await runAction(fakePlayer(), { ...who, privileged: true }, { type: 'dj', setting: 'volume' as never });
    expect(r.reply).toMatch(/inconnu/);
  });
});

describe('instantané de l’écran', () => {
  it('décrit le morceau, la file et relaie les pochettes', () => {
    const v = snapshot(fakePlayer());
    expect(v.current).toMatchObject({ id: 'now', positionSec: 42, bitPerfect: true, skipNeeded: 0 });
    expect(v.current?.cover).toMatch(/^\/\.proxy\/img\?u=https%3A%2F%2Fi\.ytimg\.com/);
    expect(v.queue.map((q) => q.id)).toEqual(['a', 'b', 'c']);
    expect(v.settings).toEqual({ loop: 'off', radio: 'off', karaoke: false, fair: false });
    expect(v.dj).toBeUndefined();
  });
  it('cache un extrait de blind test', () => {
    const p = fakePlayer();
    p.current!.clip = true;
    expect(snapshot(p).current).toBeUndefined();
  });
});
