import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { allowedImage, frontBuild, staticPath, stripProxy } from '../src/activity/http.js';

describe('écran : préfixe /.proxy', () => {
  it('le retire, garde la requête', () => {
    expect(stripProxy('/.proxy/api/token').pathname).toBe('/api/token');
    expect(stripProxy('/.proxy').pathname).toBe('/');
    expect(stripProxy('/.proxy/img?u=x').searchParams.get('u')).toBe('x');
    expect(stripProxy('/healthz').pathname).toBe('/healthz');
    expect(stripProxy('/.proxyfoo').pathname).toBe('/.proxyfoo');
  });
});

describe('écran : relais d’images', () => {
  it('accepte les pochettes et avatars connus en HTTPS', () => {
    expect(allowedImage('https://i.ytimg.com/vi/x/mqdefault.jpg')).toBeDefined();
    expect(allowedImage('https://i.scdn.co/image/abc')).toBeDefined();
    expect(allowedImage('https://cdn.discordapp.com/avatars/1/a.webp')).toBeDefined();
  });
  it('refuse le reste', () => {
    expect(allowedImage('http://i.ytimg.com/a.jpg')).toBeUndefined();
    expect(allowedImage('https://example.com/a.png')).toBeUndefined();
    expect(allowedImage('https://ytimg.com.evil.net/a.png')).toBeUndefined();
    expect(allowedImage('https://user:pw@i.ytimg.com/a.jpg')).toBeUndefined();
    expect(allowedImage('pas une url')).toBeUndefined();
    expect(allowedImage(null)).toBeUndefined();
  });
});

describe('écran : fichiers statiques', () => {
  const root = join('/srv', 'dist');
  it('reste sous la racine', () => {
    expect(staticPath(root, '/assets/index.js')).toBe(join(root, 'assets', 'index.js'));
    expect(staticPath(root, '/')).toBe(join(root, '/'));
  });
  it('refuse de remonter ou un encodage invalide', () => {
    expect(staticPath(root, '/..%2f..%2fetc/passwd')).toBeUndefined();
    expect(staticPath(root, '/%2e%2e/secret')).toBeUndefined();
    expect(staticPath(root, '/%E0%A4%A')).toBeUndefined();
    expect(staticPath(root, '/a%00.js')).toBeUndefined();
  });
});

describe('version du front', () => {
  it('lit le nom du script compilé dans index.html', () => {
    expect(frontBuild('<script type="module" crossorigin src="/assets/index-BoqMH1TE.js"></script>')).toBe('index-BoqMH1TE.js');
    expect(frontBuild('<html></html>')).toBeUndefined();
  });
});
