import { describe, expect, it } from 'vitest';
import { cleanForLyrics, lyricsQuery } from '../src/sources/lyrics.js';
import { videoIdFrom } from '../src/sources/ytmusic.js';
import { esc, fmtTime, parseTime, progressBar, truncate } from '../src/util/format.js';

describe('parseTime', () => {
  it.each([
    ['90', 90],
    ['1:30', 90],
    ['1:02:03', 3723],
    ['2m10', 130],
    ['2m', 120],
    ['45s', 45],
    ['1h2m3s', 3723],
  ])('%s → %d s', (input, expected) => expect(parseTime(input)).toBe(expected));
  it('refuse le texte libre', () => {
    expect(parseTime('bientôt')).toBeUndefined();
    expect(parseTime('')).toBeUndefined();
  });
});

describe('affichage', () => {
  it('fmtTime', () => {
    expect(fmtTime(65)).toBe('1:05');
    expect(fmtTime(3723)).toBe('1:02:03');
    expect(fmtTime(undefined)).toBe('?:??');
  });
  it('progressBar place le curseur', () => {
    expect(progressBar(0, 100, 10)).toBe('●─────────');
    expect(progressBar(100, 100, 10)).toBe('━━━━━━━━━●');
    expect(progressBar(10, undefined)).toContain('inconnue');
  });
  it('truncate et esc', () => {
    expect(truncate('abcdef', 4)).toBe('abc…');
    expect(esc('a*b_c')).toBe('a\\*b\\_c');
  });
});

describe('videoIdFrom', () => {
  it('lit les différents formats', () => {
    expect(videoIdFrom('https://music.youtube.com/watch?v=abc123')).toBe('abc123');
    expect(videoIdFrom('https://youtu.be/xyz')).toBe('xyz');
    expect(videoIdFrom('https://soundcloud.com/a/b')).toBeUndefined();
  });
});

describe('paroles', () => {
  it('nettoie le titre', () => {
    expect(cleanForLyrics('Get Lucky (feat. Pharrell Williams) [Official Video]')).toBe('Get Lucky');
    expect(cleanForLyrics('Bohemian Rhapsody - Remastered 2011')).toBe('Bohemian Rhapsody');
  });
  it('déduit artiste et titre d’un titre YouTube', () => {
    const q = lyricsQuery({ id: '1', requestedBy: 'x', meta: { title: 'Daft Punk - One More Time (Official Video)', artist: 'Daft Punk', durationSec: 320 } });
    expect(q).toEqual({ artist: 'Daft Punk', title: 'One More Time', duration: 320 });
  });
  it('utilise les métadonnées Spotify si présentes', () => {
    const q = lyricsQuery({
      id: '1',
      requestedBy: 'x',
      meta: { title: 'ignored' },
      spotify: { id: 's', title: 'Instant Crush (feat. Julian Casablancas)', artists: ['Daft Punk'], durationSec: 337 },
    });
    expect(q).toEqual({ artist: 'Daft Punk', title: 'Instant Crush', duration: 337 });
  });
});
