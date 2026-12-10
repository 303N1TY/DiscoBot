/**
 * Ce qui dépend du système, en fonctions pures : dossier de données, outils à télécharger,
 * fichier de lancement au démarrage de l'ordinateur.
 */
import { posix, win32 } from 'node:path';

export type ToolId = 'ffmpeg' | 'ytdlp' | 'deno';

export type ToolDownload = {
  url: string;
  /** raw : binaire direct · gz : binaire compressé gzip · zip : archive contenant `entry`. */
  kind: 'raw' | 'gz' | 'zip';
  entry?: string;
  /** Fichier de sommes SHA-256 publié à côté (format libre : on y cherche le nom puis 64 caractères hexadécimaux). */
  sumsUrl?: string;
  sumsName?: string;
};

export const TOOL_NAMES: Record<ToolId, string> = { ffmpeg: 'ffmpeg', ytdlp: 'yt-dlp', deno: 'Deno' };

/** ffmpeg statique (libopus inclus) : version figée, mêmes binaires que le paquet npm ffmpeg-static. */
const FFMPEG_TAG = 'b6.1.1';

const GH = 'https://github.com';

export function binName(tool: ToolId, platform: NodeJS.Platform): string {
  const base = tool === 'ytdlp' ? 'yt-dlp' : tool;
  return platform === 'win32' ? `${base}.exe` : base;
}

/** Où télécharger chaque outil pour ce système ; undefined si non pris en charge. */
export function toolDownload(tool: ToolId, platform: NodeJS.Platform, arch: string): ToolDownload | undefined {
  const arm = arch === 'arm64';
  if (tool === 'ffmpeg') {
    const key =
      platform === 'win32' ? 'win32-x64' : platform === 'darwin' ? `darwin-${arm ? 'arm64' : 'x64'}` : platform === 'linux' ? `linux-${arm ? 'arm64' : 'x64'}` : undefined;
    return key ? { url: `${GH}/eugeneware/ffmpeg-static/releases/download/${FFMPEG_TAG}/ffmpeg-${key}.gz`, kind: 'gz' } : undefined;
  }
  if (tool === 'ytdlp') {
    const asset =
      platform === 'win32' ? (arm ? 'yt-dlp_arm64.exe' : 'yt-dlp.exe') : platform === 'darwin' ? 'yt-dlp_macos' : platform === 'linux' ? (arm ? 'yt-dlp_linux_aarch64' : 'yt-dlp_linux') : undefined;
    if (!asset) return undefined;
    const base = `${GH}/yt-dlp/yt-dlp/releases/latest/download`;
    return { url: `${base}/${asset}`, kind: 'raw', sumsUrl: `${base}/SHA2-256SUMS`, sumsName: asset };
  }
  const triple =
    platform === 'win32'
      ? `${arm ? 'aarch64' : 'x86_64'}-pc-windows-msvc`
      : platform === 'darwin'
        ? `${arm ? 'aarch64' : 'x86_64'}-apple-darwin`
        : platform === 'linux'
          ? `${arm ? 'aarch64' : 'x86_64'}-unknown-linux-gnu`
          : undefined;
  if (!triple) return undefined;
  const url = `${GH}/denoland/deno/releases/latest/download/deno-${triple}.zip`;
  return { url, kind: 'zip', entry: binName('deno', platform), sumsUrl: `${url}.sha256sum` };
}

/** Trouve la somme SHA-256 d'un fichier dans un fichier de sommes (une ligne par fichier, ou une seule somme). */
export function findChecksum(sums: string, name?: string): string | undefined {
  const lines = sums.split(/\r?\n/);
  const line = name ? lines.find((l) => l.trim().split(/\s+/).at(-1)?.replace(/^\*/, '') === name) : sums;
  return line ? /\b[a-f0-9]{64}\b/i.exec(line)?.[0]?.toLowerCase() : undefined;
}

/** Dossier des données de l'application (configuration, outils, base, journaux), propre à chaque personne. */
export function appDataDir(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, home: string): string {
  if (platform === 'win32') return win32.join(env.APPDATA || win32.join(home, 'AppData', 'Roaming'), 'DiscoBot');
  if (platform === 'darwin') return posix.join(home, 'Library', 'Application Support', 'DiscoBot');
  return posix.join(env.XDG_DATA_HOME || posix.join(home, '.local', 'share'), 'discobot');
}

export type Autostart = { path: string; content: string };

/** Fichier qui relance DiscoBot (en arrière-plan) à l'ouverture de session. */
export function autostartFile(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, home: string, argv: string[], cwd: string): Autostart | undefined {
  if (platform === 'win32') {
    const startup = win32.join(env.APPDATA || win32.join(home, 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
    // VBScript : lance sans fenêtre. Les guillemets sont doublés dans une chaîne VBScript.
    const cmd = argv.map((a) => `""${a}""`).join(' ');
    const content = [
      "' DiscoBot : lancement à l'ouverture de session (créé par l'application, supprimable sans risque)",
      'Set sh = CreateObject("WScript.Shell")',
      `sh.CurrentDirectory = "${cwd}"`,
      `sh.Run "${cmd}", 0, False`,
      '',
    ].join('\r\n');
    return { path: win32.join(startup, 'DiscoBot.vbs'), content };
  }
  if (platform === 'darwin') {
    const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const content = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
      '<plist version="1.0">',
      '<dict>',
      '  <key>Label</key><string>app.discobot.manager</string>',
      '  <key>ProgramArguments</key>',
      '  <array>',
      ...argv.map((a) => `    <string>${xml(a)}</string>`),
      '  </array>',
      `  <key>WorkingDirectory</key><string>${xml(cwd)}</string>`,
      '  <key>RunAtLoad</key><true/>',
      '</dict>',
      '</plist>',
      '',
    ].join('\n');
    return { path: posix.join(home, 'Library', 'LaunchAgents', 'app.discobot.manager.plist'), content };
  }
  if (platform === 'linux') {
    const quote = (a: string) => (/[\s"\\$`]/.test(a) ? `"${a.replace(/(["\\$`])/g, '\\$1')}"` : a);
    const content = [
      '[Desktop Entry]',
      'Type=Application',
      'Name=DiscoBot',
      'Comment=Bot musical Discord',
      `Path=${cwd}`,
      `Exec=${argv.map(quote).join(' ')}`,
      'X-GNOME-Autostart-enabled=true',
      'NoDisplay=true',
      '',
    ].join('\n');
    return { path: posix.join(env.XDG_CONFIG_HOME || posix.join(home, '.config'), 'autostart', 'discobot.desktop'), content };
  }
  return undefined;
}

/** Statut lu dans le journal du bot. */
export function parseBotLine(line: string): { online?: { tag: string; guilds: number }; fatal?: string } {
  const m = /Connecté en tant que (.+?) sur (\d+) serveur/.exec(line);
  if (m) return { online: { tag: m[1]!, guilds: Number(m[2]) } };
  if (/TokenInvalid|An invalid token was provided/i.test(line)) return { fatal: 'Discord refuse le token : refais « Reset Token » sur la page Bot du portail et enregistre le nouveau.' };
  if (/Used disallowed intents/i.test(line)) return { fatal: 'Discord refuse un intent : active « Message Content Intent » sur la page Bot du portail, ou retire le salon de requêtes.' };
  return {};
}

/** Chemins candidats du client Tailscale (pour publier l'écran du salon). */
export function tailscaleCandidates(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string[] {
  if (platform === 'win32') return [win32.join(env.ProgramFiles || 'C:\\Program Files', 'Tailscale', 'tailscale.exe'), 'tailscale'];
  if (platform === 'darwin') return ['/Applications/Tailscale.app/Contents/MacOS/Tailscale', '/usr/local/bin/tailscale', '/opt/homebrew/bin/tailscale', 'tailscale'];
  return ['tailscale'];
}

// ---------------------------------------------------------------- mode DJ (Python d'analyse)

/** uv (Astral) : un seul binaire qui installe Python et les bibliothèques du mode DJ, sans rien toucher au système. */
export function uvDownload(platform: NodeJS.Platform, arch: string): ToolDownload | undefined {
  const arm = arch === 'arm64';
  const triple =
    platform === 'win32'
      ? `${arm ? 'aarch64' : 'x86_64'}-pc-windows-msvc`
      : platform === 'darwin'
        ? `${arm ? 'aarch64' : 'x86_64'}-apple-darwin`
        : platform === 'linux'
          ? `${arm ? 'aarch64' : 'x86_64'}-unknown-linux-gnu`
          : undefined;
  if (!triple) return undefined;
  const asset = `uv-${triple}.${platform === 'win32' ? 'zip' : 'tar.gz'}`;
  const url = `${GH}/astral-sh/uv/releases/latest/download/${asset}`;
  // L'archive Unix (tar.gz) est extraite par `tar`, présent sur macOS et Linux.
  return { url, kind: platform === 'win32' ? 'zip' : 'raw', entry: platform === 'win32' ? 'uv.exe' : undefined, sumsUrl: `${url}.sha256`, sumsName: asset };
}

/** Python de l'environnement du mode DJ. */
export function venvPython(venv: string, platform: NodeJS.Platform): string {
  return platform === 'win32' ? win32.join(venv, 'Scripts', 'python.exe') : posix.join(venv, 'bin', 'python');
}

/** Commandes uv qui préparent l'environnement : Python, torch (CPU seulement, bien plus léger), puis les bibliothèques d'analyse. */
export function djInstallSteps(venv: string, python: string, requirements: string): { label: string; args: string[] }[] {
  return [
    { label: 'Python', args: ['venv', '--python', '3.12', '--seed', venv] },
    {
      label: 'PyTorch (CPU)',
      args: ['pip', 'install', '--python', python, 'torch', 'torchaudio', '--index-url', 'https://download.pytorch.org/whl/cpu', '--extra-index-url', 'https://pypi.org/simple'],
    },
    { label: 'Analyse et séparation des voix', args: ['pip', 'install', '--python', python, '-r', requirements] },
  ];
}
