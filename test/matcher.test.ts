import { describe, expect, it } from 'vitest';
import { normalizeTitle, pickBest, queryCoverage, scoreCandidate, similarity, unwantedVariants, type Candidate } from '../src/sources/matcher.js';

const target = { title: 'One More Time', artists: ['Daft Punk'], durationSec: 320.4 };
const c = (p: Partial<Candidate>): Candidate => ({ url: 'u', title: 'One More Time', artists: ['Daft Punk'], durationSec: 320, source: 'ytmusic', ...p });

describe('normalizeTitle', () => {
  it('retire feat., remaster et mentions neutres', () => {
    expect(normalizeTitle('Get Lucky (feat. Pharrell Williams & Nile Rodgers)')).toBe('get lucky');
    expect(normalizeTitle('Bohemian Rhapsody - Remastered 2011')).toBe('bohemian rhapsody');
    expect(normalizeTitle('Daft Punk - One More Time (Official Video)')).toBe('daft punk one more time');
    expect(normalizeTitle('Déjà Vu')).toBe('deja vu');
  });
});

describe('similarity', () => {
  it('vaut 1 pour des titres identiques et 0 sans mot commun', () => {
    expect(similarity('a b c', 'a b c')).toBe(1);
    expect(similarity('a b', 'c d')).toBe(0);
  });
});

describe('unwantedVariants', () => {
  it('détecte une version live non demandée', () => {
    expect(unwantedVariants('One More Time', 'One More Time (Live 2007)')).toEqual(['live']);
  });
  it('ne pénalise pas une variante demandée', () => {
    expect(unwantedVariants('Levels - Skrillex Remix', 'Levels (Skrillex Remix)')).toEqual([]);
  });
});

describe('scoreCandidate / pickBest', () => {
  it('accepte la piste officielle', () => {
    expect(pickBest(target, [c({})])?.score).toBeGreaterThan(100);
  });
  it('rejette une durée trop différente (clip avec intro)', () => {
    expect(scoreCandidate(target, c({ durationSec: 345 })).score).toBe(-Infinity);
  });
  it('préfère l’original au live', () => {
    const best = pickBest(target, [c({ url: 'live', title: 'One More Time (Live)' }), c({ url: 'orig' })]);
    expect(best?.candidate.url).toBe('orig');
  });
  it('le bonus ISRC départage deux pistes proches', () => {
    const best = pickBest(target, [c({ url: 'a', durationSec: 321 }), c({ url: 'b', durationSec: 323, isrcHit: true })]);
    expect(best?.candidate.url).toBe('b');
  });
  it('accepte un titre YouTube « Artiste - Titre »', () => {
    const best = pickBest(target, [c({ title: 'Daft Punk - One More Time (Official Audio)', artists: ['Daft Punk'], source: 'youtube' })]);
    expect(best).toBeDefined();
  });
  it('rejette un autre morceau du même artiste', () => {
    expect(pickBest(target, [c({ title: 'Aerodynamic', durationSec: 321 })])).toBeUndefined();
  });
  it('rejette un homonyme d’un autre artiste', () => {
    expect(pickBest(target, [c({ artists: ['Britney Spears'], title: 'One More Time', source: 'youtube' })])).toBeUndefined();
  });
});

describe('queryCoverage', () => {
  it('retrouve tous les mots, accents et petite faute de frappe compris', () => {
    expect(queryCoverage('Adieu bientot Colombine', 'Adieu Bientôt', ['Columbine'])).toBe(1);
  });
  it('signale un résultat qui ne correspond qu’en partie', () => {
    expect(queryCoverage('Adieu bientôt Colombine', 'Borderline', ['Columbine'])).toBeCloseTo(1 / 3);
    expect(queryCoverage('Adieu bientôt Colombine', 'Adieu', ['Makko Makeba'])).toBeCloseTo(1 / 3);
  });
  it('ne tolère pas de faute sur les mots courts', () => {
    expect(queryCoverage('love', 'Live', [])).toBe(0);
  });
});
