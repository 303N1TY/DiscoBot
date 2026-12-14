import { describe, expect, it } from 'vitest';
import { bestThumb, parseAlbumPage, parseArtistHits, parseArtistPage, relevantArtists } from '../src/sources/artist.js';

// Réponses réduites à ce que lisent les fonctions, d'après de vraies réponses de youtubei.js (Text → toString()).
const text = (s: string) => ({ toString: () => s });
const thumbs = (base: string) => [
  { url: `${base}=w120`, width: 120 },
  { url: `${base}=w544`, width: 544 },
];

describe('bestThumb', () => {
  it('prend la plus grande vignette, dans une liste ou un objet { contents }', () => {
    expect(bestThumb(thumbs('https://x/a'))).toBe('https://x/a=w544');
    expect(bestThumb({ contents: thumbs('https://x/b') })).toBe('https://x/b=w544');
    expect(bestThumb(undefined)).toBeUndefined();
  });
});

describe('parseArtistHits / relevantArtists', () => {
  const items = [
    { id: 'UCRr1xG_2WIDs18a6cIiCxeA', name: 'Daft Punk', subtitle: text('Artist • 71.8M monthly audience'), thumbnails: thumbs('https://lh3/dp') },
    { id: 'UClYV6hHlupm_S_ObS1W-DYw', name: 'The Weeknd', subtitle: text('Artist • 259M monthly audience') },
    { id: 'pas-un-canal', name: 'Ignoré' },
  ];

  it('garde les canaux valides et retire le préfixe « Artist • »', () => {
    const hits = parseArtistHits(items);
    expect(hits.map((h) => h.name)).toEqual(['Daft Punk', 'The Weeknd']);
    expect(hits[0]).toMatchObject({ subtitle: '71.8M monthly audience', thumb: 'https://lh3/dp=w544' });
  });

  it('n’affiche que les artistes dont le nom correspond à la saisie', () => {
    const hits = parseArtistHits(items);
    expect(relevantArtists('daft punk', hits).map((h) => h.name)).toEqual(['Daft Punk']);
    expect(relevantArtists('DAFT', hits).map((h) => h.name)).toEqual(['Daft Punk']);
    expect(relevantArtists('daft punk get lucky', hits).map((h) => h.name)).toEqual(['Daft Punk']);
    expect(relevantArtists('get lucky', hits)).toEqual([]);
  });

  it('ignore accents et ponctuation', () => {
    const hits = parseArtistHits([{ id: 'UCabcdefghijklmnop', name: 'Angèle' }]);
    expect(relevantArtists('angele', hits)).toHaveLength(1);
  });
});

describe('parseArtistPage', () => {
  const raw = {
    header: { title: text('Daft Punk'), description: text('Duo français.'), thumbnail: { contents: thumbs('https://lh3/banner') } },
    sections: [
      {
        type: 'MusicShelf',
        contents: [
          {
            item_type: 'song',
            id: 'khnokW3Mw24',
            title: 'Instant Crush',
            artists: [{ name: 'Daft Punk' }, { name: 'Julian Casablancas' }],
            flex_columns: [{ title: text('Instant Crush') }, { title: text('Daft Punk') }, { title: text('1.2B plays') }, { title: text('Random Access Memories') }],
            thumbnail: thumbs('https://yt3/ic'),
          },
          { item_type: 'video', id: 'x', title: 'Clip' },
        ],
      },
      { type: 'MusicCarouselShelf', header: { title: text('Albums') }, contents: [{ id: 'MPREb_K8qWMWVqXGi', title: 'Random Access Memories', year: '2013', subtitle: text('2013') }] },
      { type: 'MusicCarouselShelf', header: { title: text('Singles & EPs') }, contents: [{ id: 'MPREb_ACdoDdB5hLk', title: 'Veridis Quo', subtitle: text('Single • 2024') }] },
      { type: 'MusicCarouselShelf', header: { title: text('Videos') }, contents: [{ id: 'a5uQMwRMHcs', title: 'Instant Crush' }] },
      { type: 'MusicCarouselShelf', header: { title: text('Fans might also like') }, contents: [{ id: 'UCTeQHMg70EcOb26_h81iAgg', name: 'Bag Raiders' }] },
    ],
  };

  it('extrait titres populaires, albums, singles et artistes similaires', () => {
    const a = parseArtistPage('UCRr1xG_2WIDs18a6cIiCxeA', raw);
    expect(a).toMatchObject({ name: 'Daft Punk', description: 'Duo français.', banner: 'https://lh3/banner=w544' });
    expect(a.top).toEqual([
      { videoId: 'khnokW3Mw24', title: 'Instant Crush', artists: ['Daft Punk', 'Julian Casablancas'], album: 'Random Access Memories', durationSec: undefined, thumb: 'https://yt3/ic=w544' },
    ]);
    expect(a.albums).toEqual([{ id: 'MPREb_K8qWMWVqXGi', title: 'Random Access Memories', subtitle: '2013', year: '2013', cover: undefined }]);
    expect(a.singles.map((s) => s.title)).toEqual(['Veridis Quo']);
    expect(a.similar.map((s) => s.name)).toEqual(['Bag Raiders']);
  });

  it('reste utilisable sur une réponse vide', () => {
    expect(parseArtistPage('UCRr1xG_2WIDs18a6cIiCxeA', {})).toMatchObject({ name: 'Artiste', top: [], albums: [], singles: [], similar: [] });
  });
});

describe('parseAlbumPage', () => {
  it('donne les pistes, la pochette en repli et le lien de playlist', () => {
    const l = parseAlbumPage('MPREb_OgeEnoHTsCm', {
      url: 'https://music.youtube.com/playlist?list=OLAK5uy_k47',
      header: {
        title: text('Random Access Memories'),
        subtitle: text('Album • 2013'),
        second_subtitle: text('13 songs • 1 hour'),
        strapline_text_one: text('Daft Punk'),
        thumbnail: { contents: thumbs('https://yt3/ram') },
      },
      contents: [
        { id: 'v9j_blPbiUk', title: 'Give Life Back to Music', artists: [{ name: 'Daft Punk' }], duration: { seconds: 276 } },
        { title: 'sans identifiant' },
      ],
    });
    expect(l).toMatchObject({ title: 'Random Access Memories', artist: 'Daft Punk', subtitle: 'Album • 2013', info: '13 songs • 1 hour', url: 'https://music.youtube.com/playlist?list=OLAK5uy_k47' });
    expect(l.tracks).toEqual([
      { videoId: 'v9j_blPbiUk', title: 'Give Life Back to Music', artists: ['Daft Punk'], album: 'Random Access Memories', durationSec: 276, thumb: 'https://yt3/ram=w544' },
    ]);
  });
});
