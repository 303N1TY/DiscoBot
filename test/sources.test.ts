import { describe, expect, it } from 'vitest';
import { embedTrackToSpotify, parseEmbedHtml, parseSpotifyUrl } from '../src/sources/spotify.js';
import { detectKind, isPlaylistUrl, urlExpiry } from '../src/sources/ytdlp.js';
import { takeLast } from '../src/sources/resolve.js';

describe('parseSpotifyUrl', () => {
  it('reconnaît les différents formats', () => {
    expect(parseSpotifyUrl('https://open.spotify.com/track/0DiWol3AO6WpXZgp0goxAV?si=abc')).toEqual({ type: 'track', id: '0DiWol3AO6WpXZgp0goxAV' });
    expect(parseSpotifyUrl('https://open.spotify.com/intl-fr/album/4m2880jivSbbyEGAKfITCa')).toEqual({ type: 'album', id: '4m2880jivSbbyEGAKfITCa' });
    expect(parseSpotifyUrl('spotify:playlist:37i9dQZF1DXcBWIGoYBM5M')).toEqual({ type: 'playlist', id: '37i9dQZF1DXcBWIGoYBM5M' });
    expect(parseSpotifyUrl('https://youtube.com/watch?v=x')).toBeUndefined();
  });
});

describe('embed Spotify', () => {
  it('extrait les morceaux du JSON embarqué', () => {
    const data = { props: { pageProps: { state: { data: { entity: { name: 'Mix', trackList: [{ uri: 'spotify:track:abc', title: 'T', subtitle: 'A, B', duration: 180500 }] } } } } } };
    const html = `<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(data)}</script></html>`;
    const e = parseEmbedHtml(html);
    expect(e.name).toBe('Mix');
    expect(embedTrackToSpotify(e.trackList![0]!)).toEqual({ id: 'abc', title: 'T', artists: ['A', 'B'], durationSec: 180.5 });
  });
});

describe('takeLast', () => {
  it('garde les N derniers, le plus récent en premier', () => {
    expect(takeLast([1, 2, 3, 4, 5], 3)).toEqual([5, 4, 3]);
    expect(takeLast([1, 2], 5)).toEqual([2, 1]);
  });
});

describe('ytdlp helpers', () => {
  it('détecte la plateforme', () => {
    expect(detectKind('https://music.youtube.com/watch?v=x')).toBe('youtube');
    expect(detectKind('https://youtu.be/x')).toBe('youtube');
    expect(detectKind('https://soundcloud.com/a/b')).toBe('soundcloud');
    expect(detectKind('https://example.com')).toBe('other');
  });
  it('distingue playlist et morceau', () => {
    expect(isPlaylistUrl('https://www.youtube.com/playlist?list=PL123')).toBe(true);
    expect(isPlaylistUrl('https://www.youtube.com/watch?v=abc&list=PL123')).toBe(false);
    expect(isPlaylistUrl('https://soundcloud.com/artist/sets/album')).toBe(true);
    expect(isPlaylistUrl('https://soundcloud.com/artist/track-name')).toBe(false);
    expect(isPlaylistUrl('https://soundcloud.com/artist')).toBe(true);
  });
  it('lit l’expiration YouTube', () => {
    expect(urlExpiry('https://rr1.googlevideo.com/videoplayback?expire=1800000000&x=1')).toBe(1_800_000_000_000);
    expect(urlExpiry('https://cdn.example.com/a.m3u8', 1000)).toBe(1000 + 15 * 60_000);
  });
});

describe('downloadArgs', () => {
  it('place les fragments dans le dossier temporaire et écrit sur stdout', async () => {
    const { tmpdir } = await import('node:os');
    const { downloadArgs } = await import('../src/sources/ytdlp.js');
    const args = downloadArgs({ infoPath: 'x.json', format: '251', kind: 'youtube' } as never);
    expect(args.join(' ')).toContain(`--paths temp:${tmpdir()}`);
    expect(args.slice(-2)).toEqual(['-o', '-']);
  });
});
