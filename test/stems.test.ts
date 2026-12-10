import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { stemsDir } from '../src/audio/stems.js';

describe('séparation de pistes', () => {
  it('range chaque tranche par morceau puis par début-durée', () => {
    const d = stemsDir('/data', 'https://youtu.be/x', 215.3, 17.56);
    expect(d.startsWith(join('/data', 'stems'))).toBe(true);
    expect(d.endsWith('215.30-17.56')).toBe(true);
    expect(stemsDir('/data', 'https://youtu.be/x', 0, 0)).toMatch(/0\.00-0\.00$/);
    expect(stemsDir('/data', 'https://youtu.be/y', 0, 0)).not.toBe(stemsDir('/data', 'https://youtu.be/x', 0, 0));
  });
});
