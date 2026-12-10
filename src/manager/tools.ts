/** Détection et installation des outils externes (ffmpeg, yt-dlp, Deno) dans le dossier de l'application. */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { binName, findChecksum, TOOL_NAMES, type ToolId, toolDownload } from './platform.js';
import { extractZipEntry } from './zip.js';

const run = promisify(execFile);

export type ToolState = {
  id: ToolId;
  name: string;
  /** ok : utilisable · missing : à installer · installing : téléchargement en cours · error : échec. */
  status: 'ok' | 'missing' | 'installing' | 'error';
  /** Fourni par DiscoBot (dossier de l'application) ou déjà présent sur l'ordinateur. */
  source?: 'app' | 'system';
  path?: string;
  version?: string;
  progress?: number;
  error?: string;
};

export const TOOL_IDS: ToolId[] = ['ffmpeg', 'ytdlp', 'deno'];

/** Première ligne utile de « outil --version ». */
async function versionOf(tool: ToolId, path: string): Promise<string | undefined> {
  try {
    const args = tool === 'ffmpeg' ? ['-hide_banner', '-version'] : ['--version'];
    const { stdout } = await run(path, args, { timeout: 15_000, windowsHide: true });
    const first = stdout.split('\n')[0]?.trim() ?? '';
    if (tool === 'ffmpeg') return /ffmpeg version (\S+)/.exec(first)?.[1] ?? first;
    if (tool === 'deno') return /deno (\S+)/.exec(first)?.[1] ?? first;
    return first;
  } catch {
    return undefined;
  }
}

/** ffmpeg du système : seulement s'il sait encoder en Opus (libopus). */
async function systemFfmpegHasOpus(): Promise<boolean> {
  try {
    const { stdout } = await run('ffmpeg', ['-hide_banner', '-encoders'], { timeout: 15_000, windowsHide: true, maxBuffer: 4 << 20 });
    return /libopus/.test(stdout);
  } catch {
    return false;
  }
}

export class Tools {
  private states = new Map<ToolId, ToolState>();

  constructor(
    private readonly dir: string,
    private readonly onChange: () => void,
  ) {
    for (const id of TOOL_IDS) this.states.set(id, { id, name: TOOL_NAMES[id], status: 'missing' });
  }

  list(): ToolState[] {
    return TOOL_IDS.map((id) => this.states.get(id)!);
  }

  get ready(): boolean {
    return this.list().every((t) => t.status === 'ok');
  }

  path(id: ToolId): string | undefined {
    return this.states.get(id)?.path;
  }

  private set(id: ToolId, patch: Partial<ToolState>): void {
    this.states.set(id, { ...this.states.get(id)!, ...patch });
    this.onChange();
  }

  private appPath(id: ToolId): string {
    return join(this.dir, binName(id, process.platform));
  }

  /** Cherche chaque outil : d'abord celui de l'application, puis (ffmpeg, Deno) celui du système. yt-dlp est toujours le nôtre, pour rester à jour. */
  async detect(): Promise<void> {
    await Promise.all(
      TOOL_IDS.map(async (id) => {
        if (this.states.get(id)?.status === 'installing') return;
        const own = this.appPath(id);
        if (existsSync(own)) {
          const version = await versionOf(id, own);
          if (version) return this.set(id, { status: 'ok', source: 'app', path: own, version, error: undefined });
        }
        if (id !== 'ytdlp') {
          const usable = id === 'ffmpeg' ? await systemFfmpegHasOpus() : true;
          const version = usable ? await versionOf(id, id) : undefined;
          if (version) return this.set(id, { status: 'ok', source: 'system', path: id, version, error: undefined });
        }
        this.set(id, { status: 'missing', source: undefined, path: undefined, version: undefined });
      }),
    );
  }

  /** Installe tous les outils manquants (ou en erreur). */
  async installMissing(): Promise<void> {
    for (const t of this.list()) if (t.status === 'missing' || t.status === 'error') await this.install(t.id);
  }

  async install(id: ToolId): Promise<void> {
    const dl = toolDownload(id, process.platform, process.arch);
    if (!dl) return this.set(id, { status: 'error', error: `Pas de version de ${TOOL_NAMES[id]} pour ce système : installe-le toi-même.` });
    this.set(id, { status: 'installing', progress: 0, error: undefined });
    try {
      const raw = await download(dl.url, (p) => this.set(id, { progress: p }));
      if (dl.sumsUrl) {
        const sums = await (await fetch(dl.sumsUrl, { signal: AbortSignal.timeout(30_000) })).text();
        const expected = findChecksum(sums, dl.sumsName);
        const actual = createHash('sha256').update(raw).digest('hex');
        if (expected && expected !== actual) throw new Error('fichier téléchargé corrompu (somme de contrôle différente), réessaie');
      }
      const bin = dl.kind === 'gz' ? gunzipSync(raw) : dl.kind === 'zip' ? extractZipEntry(raw, dl.entry!) : raw;
      if (!bin) throw new Error('fichier introuvable dans l’archive');
      mkdirSync(this.dir, { recursive: true });
      const target = this.appPath(id);
      const tmp = `${target}.download`;
      writeFileSync(tmp, bin);
      if (process.platform !== 'win32') chmodSync(tmp, 0o755);
      renameSync(tmp, target);
      const version = await versionOf(id, target);
      if (!version) throw new Error('l’outil installé ne démarre pas');
      this.set(id, { status: 'ok', source: 'app', path: target, version, progress: undefined });
    } catch (e) {
      this.set(id, { status: 'error', progress: undefined, error: (e as Error).message });
    }
  }

  /** yt-dlp se met à jour lui-même (YouTube change souvent). Sans effet si ce n'est pas le nôtre. */
  async updateYtdlp(): Promise<string | undefined> {
    const t = this.states.get('ytdlp');
    if (t?.source !== 'app' || !t.path) return undefined;
    try {
      const { stdout } = await run(t.path, ['-U'], { timeout: 120_000, windowsHide: true });
      const version = await versionOf('ytdlp', t.path);
      this.set('ytdlp', { version });
      return stdout.trim().split('\n').at(-1);
    } catch (e) {
      return `mise à jour de yt-dlp impossible : ${(e as Error).message}`;
    }
  }
}

/** Télécharge en mémoire en signalant la progression (0 → 1). */
export async function download(url: string, onProgress: (p: number) => void): Promise<Buffer> {
  const res = await fetch(url, { signal: AbortSignal.timeout(15 * 60_000) });
  if (!res.ok || !res.body) throw new Error(`téléchargement impossible (HTTP ${res.status})`);
  const total = Number(res.headers.get('content-length')) || 0;
  const chunks: Buffer[] = [];
  let received = 0;
  let last = 0;
  for await (const chunk of res.body) {
    chunks.push(Buffer.from(chunk));
    received += chunk.length;
    if (total && received - last > total / 50) {
      last = received;
      onProgress(Math.min(0.99, received / total));
    }
  }
  return Buffer.concat(chunks);
}
