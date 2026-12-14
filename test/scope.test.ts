import { describe, expect, it } from 'vitest';
import { SCOPE_MAX_WINDOW, scopeSlice, toInt8Stereo } from '../src/audio/scope.js';

describe('signal stéréo de l’oscilloscope', () => {
  it('normalise le pic du morceau à ±127 en gardant les voies entrelacées', () => {
    expect([...toInt8Stereo(Int16Array.from([1000, -2000, 500, 0]))]).toEqual([64, -127, 32, 0]);
  });
  it('ignore un échantillon orphelin', () => {
    expect(toInt8Stereo(new Int16Array(5)).length).toBe(4);
  });
  it('découpe une fenêtre alignée sur les trames', () => {
    const s = { rate: 10, data: Int8Array.from({ length: 200 }, (_, k) => k % 100) }; // 10 s
    const w = scopeSlice(s, 1.25, 0.5);
    expect(w.from).toBe(1.2);
    expect([...w.data]).toEqual([24, 25, 26, 27, 28, 29, 30, 31, 32, 33]);
  });
  it('borne la fenêtre au morceau et à la durée maximale', () => {
    const s = { rate: 10, data: new Int8Array(2 * 10 * 60) };
    expect(scopeSlice(s, -3, 100).data.length).toBe(2 * 10 * SCOPE_MAX_WINDOW);
    expect(scopeSlice(s, 59.5, 4).data.length).toBe(10);
    expect(scopeSlice(s, 999, 4).data.length).toBe(0);
  });
});
