import { describe, expect, it } from 'vitest';
import { cacheFileName, containerExt, planEviction } from '../src/audio/filecache.js';

describe('cache de fichiers audio', () => {
  it('garde le conteneur source selon le codec', () => {
    expect(containerExt('opus')).toBe('webm');
    expect(containerExt('mp4a.40.2')).toBe('m4a');
    expect(containerExt('mp3')).toBe('mp3');
    expect(containerExt('vorbis')).toBe('audio');
  });

  it('donne un nom stable par page', () => {
    const a = cacheFileName('https://www.youtube.com/watch?v=abc', 'opus');
    expect(a).toMatch(/^[0-9a-f]{40}\.webm$/);
    expect(cacheFileName('https://www.youtube.com/watch?v=abc', 'opus')).toBe(a);
    expect(cacheFileName('https://www.youtube.com/watch?v=abd', 'opus')).not.toBe(a);
  });

  it('évince les moins récemment utilisés jusqu’à passer sous la limite', () => {
    const entries = [
      { name: 'recent', size: 4, mtimeMs: 300 },
      { name: 'ancien', size: 4, mtimeMs: 100 },
      { name: 'moyen', size: 4, mtimeMs: 200 },
    ];
    expect(planEviction(entries, 12)).toEqual([]);
    expect(planEviction(entries, 8)).toEqual(['ancien']);
    expect(planEviction(entries, 5)).toEqual(['ancien', 'moyen']);
    expect(planEviction(entries, 0)).toEqual(['ancien', 'moyen', 'recent']);
  });
});
