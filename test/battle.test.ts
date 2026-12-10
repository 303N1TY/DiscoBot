import { describe, expect, it } from 'vitest';
import { battleOver, castVote, closePick, newBattle, pickRefusal, pickScore, recordPick, totals, winner } from '../src/game/battle.js';

const A = { id: 'A', name: 'Alice' };
const B = { id: 'B', name: 'Bob' };

describe('battle', () => {
  it('fait jouer chacun à son tour, un choix d’avance au plus', () => {
    const st = newBattle(A, B, 2);
    expect(pickRefusal(st, 'Z')).toMatch(/ne participes pas/);
    expect(pickRefusal(st, 'B')).toMatch(/tour de Alice/);
    expect(pickRefusal(st, 'A')).toBeUndefined();
    recordPick(st, 'i1', 'Get Lucky');
    expect(pickRefusal(st, 'A')).toMatch(/tour de Bob/);
    recordPick(st, 'i2', 'One More Time');
    expect(pickRefusal(st, 'A')).toMatch(/pas encore passé/);
    closePick(st, 'i1', { reactions: 0 });
    expect(pickRefusal(st, 'A')).toBeUndefined();
  });

  it('compte les votes du salon, pas le sien', () => {
    const st = newBattle(A, B, 1);
    recordPick(st, 'i1', 'x');
    expect(castVote(st, 'i1', 'A', 1)).toBe('self');
    expect(castVote(st, 'i1', 'C', 1)).toBe('ok');
    expect(castVote(st, 'i1', 'C', -1)).toBe('ok'); // change d'avis
    expect(castVote(st, 'i1', 'D', 1)).toBe('ok');
    expect(castVote(st, 'nope', 'D', 1)).toBe('unknown');
    expect(closePick(st, 'i1', { reactions: 0 })?.score).toBe(0);
    expect(castVote(st, 'i1', 'E', 1)).toBe('closed');
  });

  it('note votes, réactions et enchaînement', () => {
    expect(pickScore([1, 1, -1], { reactions: 4 })).toBe(4);
    expect(pickScore([], { reactions: 50 })).toBe(5);
    expect(pickScore([], { reactions: 0, tempoGap: 0.03, keyMatch: 1 })).toBe(2);
    expect(pickScore([], { reactions: 0, tempoGap: 0.2, keyMatch: 0 })).toBe(0);
  });

  it('désigne le vainqueur une fois tous les choix notés', () => {
    const st = newBattle(A, B, 1);
    recordPick(st, 'i1', 'x');
    recordPick(st, 'i2', 'y');
    castVote(st, 'i2', 'C', 1);
    closePick(st, 'i1', { reactions: 0 });
    expect(battleOver(st)).toBe(false);
    closePick(st, 'i2', { reactions: 0 });
    expect(battleOver(st)).toBe(true);
    expect(totals(st)).toEqual({ a: 0, b: 2 });
    expect(winner(st)).toBe(B);
  });
});
