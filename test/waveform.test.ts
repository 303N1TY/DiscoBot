import { describe, expect, it } from 'vitest';
import { envelope } from '../src/audio/waveform.js';

describe('forme d’onde', () => {
  it('normalise le passage le plus fort à 255', () => {
    const s = new Int16Array(400);
    for (let k = 0; k < 100; k++) s[k] = k % 2 ? 1000 : -1000; // fort
    for (let k = 100; k < 200; k++) s[k] = k % 2 ? 500 : -500; // moitié
    // silence ensuite
    expect([...envelope(s, 100)]).toEqual([255, 128, 0, 0]);
  });
  it('ignore la tranche incomplète', () => {
    expect(envelope(new Int16Array(150), 100).length).toBe(1);
  });
});
