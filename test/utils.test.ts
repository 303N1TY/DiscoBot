import { describe, expect, it } from 'vitest';
import { proxied } from '../src/activity/state.js';
import { isOpus, volumeToDb } from '../src/audio/pipeline.js';
import { shuffleInPlace } from '../src/commands/shared.js';
import { musicUrl, videoIdFrom } from '../src/sources/ytmusic.js';

describe('utilitaires', () => {
  it('shuffleInPlace garde les mêmes éléments', () => {
    const a = Array.from({ length: 50 }, (_, i) => i);
    const out = shuffleInPlace([...a]);
    expect(out).toHaveLength(50);
    expect([...out].sort((x, y) => x - y)).toEqual(a);
  });

  it('proxied fait passer les images par le serveur de l’Activity', () => {
    expect(proxied(undefined)).toBeUndefined();
    expect(proxied('https://i.ytimg.com/a b.jpg')).toBe('/.proxy/img?u=https%3A%2F%2Fi.ytimg.com%2Fa%20b.jpg');
  });

  it('isOpus et volumeToDb', () => {
    expect(isOpus('OPUS')).toBe(true);
    expect(isOpus('mp4a.40.2')).toBe(false);
    expect(volumeToDb(1)).toBe(0);
    expect(volumeToDb(0)).toBe(-100);
    expect(volumeToDb(0.5)).toBeCloseTo(-6.02, 2);
  });

  it('musicUrl et videoIdFrom sont réciproques', () => {
    expect(videoIdFrom(musicUrl('dQw4w9WgXcQ'))).toBe('dQw4w9WgXcQ');
  });
});
