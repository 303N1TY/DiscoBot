/** Règles HTTP de l'écran (Activity), en fonctions pures testables. */
import { join, normalize, sep } from 'node:path';

/** Domaines d'images que le serveur accepte de relayer (pochettes, avatars). */
const IMAGE_HOSTS = [/(^|\.)ytimg\.com$/, /(^|\.)ggpht\.com$/, /(^|\.)googleusercontent\.com$/, /(^|\.)scdn\.co$/, /(^|\.)sndcdn\.com$/, /^cdn\.discordapp\.com$/, /^media\.discordapp\.net$/];

/** Discord préfixe les requêtes de l'Activity par /.proxy : on le retire (en dev comme en prod). */
export function stripProxy(url: string): URL {
  const u = new URL(url, 'http://local');
  if (u.pathname === '/.proxy' || u.pathname.startsWith('/.proxy/')) u.pathname = u.pathname.slice('/.proxy'.length) || '/';
  return u;
}

/** URL d'image relayable : HTTPS et domaine connu. Undefined sinon. */
export function allowedImage(raw: string | null): URL | undefined {
  let u: URL;
  try {
    u = new URL(raw ?? '');
  } catch {
    return undefined;
  }
  return u.protocol === 'https:' && !u.username && !u.password && IMAGE_HOSTS.some((h) => h.test(u.hostname)) ? u : undefined;
}

/** Fichier à servir sous `root` pour ce chemin d'URL, ou undefined s'il en sortirait (ou s'il est mal encodé). */
/** Version du front : nom du script compilé dans index.html (`/assets/index-<hash>.js`), undefined si introuvable. */
export function frontBuild(indexHtml: string): string | undefined {
  return /\/assets\/(index-[\w-]+\.js)/.exec(indexHtml)?.[1];
}

export function staticPath(root: string, pathname: string): string | undefined {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return undefined;
  }
  if (decoded.includes('\0')) return undefined;
  const path = normalize(join(root, decoded));
  return path === root || path.startsWith(root + sep) ? path : undefined;
}
