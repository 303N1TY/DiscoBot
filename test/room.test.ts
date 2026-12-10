import { describe, expect, it } from 'vitest';
import { artistKey, compatibility, cosine } from '../src/stats/room.js';

const m = (o: Record<string, number>) => new Map(Object.entries(o));

describe('profil du salon', () => {
  it('compare les goûts', () => {
    expect(cosine(m({ a: 1 }), m({ a: 3 }))).toBeCloseTo(1);
    expect(cosine(m({ a: 1 }), m({ b: 1 }))).toBe(0);
    expect(cosine(m({}), m({ b: 1 }))).toBe(0);
    expect(compatibility(m({ a: 1, b: 1 }), m({ a: 1, c: 1 }))).toBe(71);
  });
  it('regroupe les graphies d’un même artiste', () => {
    expect(artistKey('Daft Punk feat. Pharrell Williams')).toBe('daft punk');
    expect(artistKey('Beyoncé')).toBe('beyonce');
    expect(artistKey('Disclosure, Sam Smith')).toBe('disclosure');
  });
});
