import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { appDataDir, autostartFile, binName, djInstallSteps, findChecksum, parseBotLine, toolDownload, uvDownload, venvPython } from '../src/manager/platform.js';
import { allowedHost } from '../src/manager/server.js';
import { extractZipEntry } from '../src/manager/zip.js';

/** Construit une archive zip minimale (entrées stockées ou compressées). */
function makeZip(entries: Array<{ name: string; data: Buffer; deflate?: boolean }>, comment = ''): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const body = e.deflate ? deflateRawSync(e.data) : e.data;
    const name = Buffer.from(e.name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(e.deflate ? 8 : 0, 8);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(e.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(e.deflate ? 8 : 0, 10);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(e.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, body);
    centrals.push(central, name);
    offset += 30 + name.length + body.length;
  }
  const dir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(comment.length, 20);
  return Buffer.concat([...locals, dir, end, Buffer.from(comment)]);
}

describe('zip', () => {
  const payload = Buffer.from('binaire de deno '.repeat(200));
  const zip = makeZip(
    [
      { name: 'LISEZMOI.txt', data: Buffer.from('bonjour') },
      { name: 'bin/deno.exe', data: payload, deflate: true },
    ],
    'commentaire',
  );

  it('extrait une entrée compressée par son nom de fichier ou son chemin', () => {
    expect(extractZipEntry(zip, 'deno.exe')).toEqual(payload);
    expect(extractZipEntry(zip, 'bin/deno.exe')).toEqual(payload);
  });

  it('extrait une entrée stockée sans compression', () => {
    expect(extractZipEntry(zip, 'LISEZMOI.txt')?.toString()).toBe('bonjour');
  });

  it('renvoie undefined pour une entrée absente et refuse un fichier qui n’est pas un zip', () => {
    expect(extractZipEntry(zip, 'ffmpeg')).toBeUndefined();
    expect(() => extractZipEntry(Buffer.alloc(100), 'x')).toThrow(/zip invalide/);
  });
});

describe('outils à télécharger', () => {
  it('choisit le bon binaire selon le système', () => {
    expect(toolDownload('ytdlp', 'win32', 'x64')?.url).toMatch(/\/yt-dlp\.exe$/);
    expect(toolDownload('ytdlp', 'linux', 'arm64')?.url).toMatch(/\/yt-dlp_linux_aarch64$/);
    expect(toolDownload('ytdlp', 'darwin', 'arm64')?.url).toMatch(/\/yt-dlp_macos$/);
    expect(toolDownload('ffmpeg', 'darwin', 'arm64')).toMatchObject({ kind: 'gz', url: expect.stringMatching(/ffmpeg-darwin-arm64\.gz$/) });
    expect(toolDownload('ffmpeg', 'win32', 'arm64')?.url).toMatch(/ffmpeg-win32-x64\.gz$/);
    expect(toolDownload('deno', 'linux', 'x64')).toMatchObject({ kind: 'zip', entry: 'deno', url: expect.stringMatching(/deno-x86_64-unknown-linux-gnu\.zip$/) });
    expect(toolDownload('deno', 'win32', 'x64')?.entry).toBe('deno.exe');
    expect(toolDownload('ffmpeg', 'aix', 'ppc64')).toBeUndefined();
  });

  it('vérifie yt-dlp et Deno par somme de contrôle', () => {
    expect(toolDownload('ytdlp', 'linux', 'x64')).toMatchObject({ sumsName: 'yt-dlp_linux', sumsUrl: expect.stringMatching(/SHA2-256SUMS$/) });
    expect(toolDownload('deno', 'darwin', 'x64')?.sumsUrl).toMatch(/\.zip\.sha256sum$/);
  });

  it('nomme les exécutables avec .exe sous Windows seulement', () => {
    expect(binName('ytdlp', 'win32')).toBe('yt-dlp.exe');
    expect(binName('ffmpeg', 'linux')).toBe('ffmpeg');
  });

  it('lit une somme SHA-256 dans les différents formats publiés', () => {
    const a = 'a'.repeat(64);
    const b = 'B'.repeat(64);
    expect(findChecksum(`${a}  yt-dlp\n${b}  yt-dlp.exe\n`, 'yt-dlp.exe')).toBe('b'.repeat(64));
    expect(findChecksum(`${a}  yt-dlp\n`, 'yt-dlp_macos')).toBeUndefined();
    expect(findChecksum(`Algorithm : SHA256\nHash      : ${b}\nPath      : C:\\deno.zip`)).toBe('b'.repeat(64));
    expect(findChecksum(`${a} *yt-dlp.exe`, 'yt-dlp.exe')).toBe(a);
  });
});

describe('dossiers et lancement automatique', () => {
  it('range les données au bon endroit selon le système', () => {
    expect(appDataDir('win32', { APPDATA: 'C:\\Users\\a\\AppData\\Roaming' }, 'C:\\Users\\a')).toBe('C:\\Users\\a\\AppData\\Roaming\\DiscoBot');
    expect(appDataDir('darwin', {}, '/Users/a')).toBe('/Users/a/Library/Application Support/DiscoBot');
    expect(appDataDir('linux', {}, '/home/a')).toBe('/home/a/.local/share/discobot');
    expect(appDataDir('linux', { XDG_DATA_HOME: '/data' }, '/home/a')).toBe('/data/discobot');
  });

  const argv = ['C:\\Mon dossier\\node.exe', '--import', 'file:///C:/x/tsx.mjs', 'C:\\Mon dossier\\main.ts', '--background'];

  it('Windows : script VBS dans le dossier Démarrage, sans fenêtre', () => {
    const f = autostartFile('win32', { APPDATA: 'C:\\R' }, 'C:\\U', argv, 'C:\\Mon dossier')!;
    expect(f.path).toBe('C:\\R\\Microsoft\\Windows\\Start Menu\\Programs\\Startup\\DiscoBot.vbs');
    expect(f.content).toContain('sh.Run """C:\\Mon dossier\\node.exe"" ""--import""');
    expect(f.content).toContain(', 0, False');
  });

  it('macOS : LaunchAgent lancé à l’ouverture de session', () => {
    const f = autostartFile('darwin', {}, '/Users/a', ['/a & b/node', 'main.ts'], '/a & b')!;
    expect(f.path).toBe('/Users/a/Library/LaunchAgents/app.discobot.manager.plist');
    expect(f.content).toContain('<string>/a &amp; b/node</string>');
    expect(f.content).toContain('<key>RunAtLoad</key><true/>');
  });

  it('Linux : fichier .desktop d’autostart avec arguments échappés', () => {
    const f = autostartFile('linux', {}, '/home/a', ['/opt/disco bot/node', 'main.ts'], '/opt/disco bot')!;
    expect(f.path).toBe('/home/a/.config/autostart/discobot.desktop');
    expect(f.content).toContain('Exec="/opt/disco bot/node" main.ts');
  });
});

describe('journal du bot', () => {
  it('repère la connexion et les erreurs bloquantes', () => {
    expect(parseBotLine('Connecté en tant que DiscoBot#1234 sur 3 serveur(s)')).toEqual({ online: { tag: 'DiscoBot#1234', guilds: 3 } });
    expect(parseBotLine("DiscordjsError [TokenInvalid]: An invalid token was provided.").fatal).toMatch(/token/);
    expect(parseBotLine('Error: Used disallowed intents').fatal).toMatch(/intent/i);
    expect(parseBotLine('Commandes à jour sur « Amis »')).toEqual({});
  });
});

describe('serveur local', () => {
  it('n’accepte que son propre hôte (protection contre le DNS rebinding)', () => {
    expect(allowedHost('127.0.0.1:47380', 47380)).toBe(true);
    expect(allowedHost('localhost:47380', 47380)).toBe(true);
    expect(allowedHost('127.0.0.1:80', 47380)).toBe(false);
    expect(allowedHost('evil.example:47380', 47380)).toBe(false);
    expect(allowedHost(undefined, 47380)).toBe(false);
  });
});

describe('mode DJ de l’application', () => {
  it('télécharge uv au bon format, avec sa somme de contrôle', () => {
    const win = uvDownload('win32', 'x64')!;
    expect(win).toMatchObject({ kind: 'zip', entry: 'uv.exe', sumsName: 'uv-x86_64-pc-windows-msvc.zip' });
    expect(win.sumsUrl).toBe(`${win.url}.sha256`);
    expect(uvDownload('darwin', 'arm64')?.url).toMatch(/uv-aarch64-apple-darwin\.tar\.gz$/);
    expect(uvDownload('linux', 'x64')?.kind).toBe('raw');
    expect(uvDownload('aix', 'x64')).toBeUndefined();
  });

  it('trouve le Python de l’environnement selon le système', () => {
    expect(venvPython('C:\\d\\venv', 'win32')).toBe('C:\\d\\venv\\Scripts\\python.exe');
    expect(venvPython('/d/venv', 'linux')).toBe('/d/venv/bin/python');
  });

  it('installe torch en version CPU avant les bibliothèques d’analyse', () => {
    const steps = djInstallSteps('/v', '/v/bin/python', '/app/analysis/requirements.txt');
    expect(steps.map((s) => s.args[0])).toEqual(['venv', 'pip', 'pip']);
    expect(steps[1]!.args).toContain('https://download.pytorch.org/whl/cpu');
    expect(steps[2]!.args.at(-1)).toBe('/app/analysis/requirements.txt');
  });
});
