import { describe, expect, it, vi } from 'vitest';
import type { SavedTrack } from '../src/cache/db.js';
import { BlindTest } from '../src/game/blindtest.js';
import type { GuildPlayer } from '../src/player/GuildPlayer.js';

const track = (title: string): SavedTrack => ({ meta: { title, artist: 'Artiste' }, pageUrl: `https://youtu.be/${title}` });
const pool = ['Get Lucky', 'One More Time', 'Around the World', 'Digital Love'].map(track);

/** Partie arrêtée sur une manche en cours, sans Discord ni audio. */
function game(listeners = ['u1', 'u2']) {
  const changed = vi.fn();
  const player = { listeners: () => listeners.map((id) => ({ id })), changed, isDestroyed: false } as unknown as GuildPlayer;
  const g = new BlindTest('g', player, {} as never, pool, 4, 20, 'u1');
  const end = vi.fn();
  const internal = g as unknown as Record<string, unknown>;
  internal.round = {
    index: 0,
    track: { id: 'i', requestedBy: 'x', meta: pool[0]!.meta },
    choices: pool,
    correct: 0,
    startedAt: Date.now() - 2000,
    answers: new Map(),
    done: false,
    peeked: new Set<string>(),
  };
  internal.phase = 'playing';
  internal.endRoundEarly = end;
  return { g, changed, end };
}

describe('blind test sur l’écran', () => {
  it('saisie libre juste sans regarder : bonus réservé', () => {
    const { g, changed } = game();
    g.submit('u1', 'Léa', { guess: 'get lucky' });
    const me = g.view('u1', () => undefined).me;
    expect(me).toMatchObject({ answered: true, typed: 'get lucky', peeked: false });
    expect(changed).toHaveBeenCalled();
  });

  it('plus de bonus après avoir affiché les propositions', () => {
    const { g } = game();
    g.peek('u1');
    g.submit('u1', 'Léa', { guess: 'Get Lucky' });
    expect(g.view('u1', () => undefined).me).toMatchObject({ answered: true, typed: undefined, peeked: true });
  });

  it('une réponse fausse ne révèle aucune proposition', () => {
    const { g } = game();
    g.submit('u1', 'Léa', { guess: 'Harder Better' });
    expect(g.view('u1', () => undefined).me).toMatchObject({ answered: true, choice: undefined, typed: undefined });
  });

  it('une seule réponse par manche, et seulement depuis le salon vocal', () => {
    const { g } = game();
    g.submit('u1', 'Léa', { choice: 2 });
    expect(() => g.submit('u1', 'Léa', { choice: 0 })).toThrow(/déjà répondu/);
    expect(() => g.submit('u9', 'Intrus', { choice: 0 })).toThrow(/salon vocal/);
    expect(() => g.submit('u2', 'Jo', { choice: 7 })).toThrow(/inconnue/);
    expect(() => g.submit('u2', 'Jo', { guess: '   ' })).toThrow(/vide/);
    expect(g.view('u1', () => undefined)).toMatchObject({ answers: 1, me: { choice: 2 }, phase: 'playing', round: 1, total: 4 });
  });

  it('termine la manche quand tout le salon a répondu', () => {
    const { g, end } = game(['u1', 'u2']);
    g.submit('u1', 'Léa', { choice: 0 });
    expect(end).not.toHaveBeenCalled();
    g.submit('u2', 'Jo', { guess: 'one more time' });
    expect(end).toHaveBeenCalledOnce();
  });

  it('montre la fin de manche à l’écran', () => {
    const { g } = game();
    const v = g.view('u1', () => undefined);
    expect(v.endsAt).toBeGreaterThan(Date.now());
    expect(v.choices).toHaveLength(4);
  });
});
