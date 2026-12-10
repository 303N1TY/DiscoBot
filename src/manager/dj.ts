/**
 * Mode DJ de l'application : installe (sur demande) un Python privé avec beat_this, librosa et demucs,
 * dans le dossier de données. Rien n'est installé sur le système : supprimer le dossier suffit à tout retirer.
 */
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { djInstallSteps, findChecksum, uvDownload, venvPython } from './platform.js';
import { download } from './tools.js';
import { extractZipEntry } from './zip.js';

const run = promisify(execFile);

export type DjState = {
  /** off : pas installé · installing : en cours · ok : prêt · error : échec (on peut réessayer). */
  status: 'off' | 'installing' | 'ok' | 'error';
  /** Étape en cours (« PyTorch (CPU) »…) et numéro sur le total. */
  step?: string;
  stepIndex?: number;
  stepCount?: number;
  /** Dernière ligne utile de l'installeur, pour montrer que ça avance. */
  detail?: string;
  error?: string;
};

export class DjMode {
  state: DjState = { status: 'off' };

  constructor(
    /** Dossier du mode DJ dans les données de l'application. */
    private readonly dir: string,
    /** Fichier requirements.txt du programme (analysis/). */
    private readonly requirements: string,
    private readonly onChange: () => void,
  ) {}

  private get venv(): string {
    return join(this.dir, 'venv');
  }

  private get uv(): string {
    return join(this.dir, process.platform === 'win32' ? 'uv.exe' : 'uv');
  }

  /** Python à donner au bot (ANALYSIS_PYTHON) si le mode DJ est prêt. */
  get python(): string | undefined {
    return this.state.status === 'ok' ? venvPython(this.venv, process.platform) : undefined;
  }

  /** Dossier des modèles téléchargés au premier usage (beat_this, htdemucs). */
  get modelsDir(): string {
    return join(this.dir, 'models');
  }

  private set(patch: Partial<DjState>): void {
    this.state = { ...this.state, ...patch };
    this.onChange();
  }

  /** Prêt si le Python de l'environnement sait importer les trois bibliothèques. */
  async detect(): Promise<void> {
    if (this.state.status === 'installing') return;
    this.set((await this.usable()) ? { status: 'ok', error: undefined } : { status: 'off' });
  }

  private async usable(): Promise<boolean> {
    const py = venvPython(this.venv, process.platform);
    if (!existsSync(py)) return false;
    try {
      await run(py, ['-c', 'import beat_this, librosa, demucs'], { timeout: 120_000, windowsHide: true });
      return true;
    } catch {
      return false;
    }
  }

  async install(): Promise<void> {
    if (this.state.status === 'installing') return;
    const steps = djInstallSteps(this.venv, venvPython(this.venv, process.platform), this.requirements);
    const total = steps.length + 1;
    this.set({ status: 'installing', error: undefined, step: 'Installateur (uv)', stepIndex: 1, stepCount: total, detail: undefined });
    try {
      mkdirSync(this.dir, { recursive: true });
      await this.fetchUv((p) => this.set({ detail: `${Math.round(p * 100)} %` }));
      for (const [i, s] of steps.entries()) {
        this.set({ step: s.label, stepIndex: i + 2, detail: undefined });
        await this.uvRun(s.args);
      }
      this.set({ step: 'Vérification', detail: undefined });
      if (!(await this.usable())) throw new Error('les bibliothèques installées ne se chargent pas');
      rmSync(join(this.dir, 'cache'), { recursive: true, force: true });
      this.set({ status: 'ok', step: undefined, detail: undefined });
    } catch (e) {
      this.set({ status: 'error', error: (e as Error).message, step: undefined, detail: undefined });
    }
  }

  /** Retire tout (environnement, modèles, uv). */
  async remove(): Promise<void> {
    if (this.state.status === 'installing') return;
    rmSync(this.dir, { recursive: true, force: true });
    this.set({ status: 'off', error: undefined });
  }

  private async fetchUv(onProgress: (p: number) => void): Promise<void> {
    if (existsSync(this.uv)) return;
    const dl = uvDownload(process.platform, process.arch);
    if (!dl) throw new Error('mode DJ non disponible pour ce système');
    const raw = await download(dl.url, onProgress);
    if (dl.sumsUrl) {
      const sums = await (await fetch(dl.sumsUrl, { signal: AbortSignal.timeout(30_000) })).text();
      const expected = findChecksum(sums, dl.sumsName);
      if (expected && expected !== createHash('sha256').update(raw).digest('hex')) throw new Error('fichier téléchargé corrompu, réessaie');
    }
    if (dl.kind === 'zip') {
      const bin = extractZipEntry(raw, dl.entry!);
      if (!bin) throw new Error('uv introuvable dans l’archive');
      writeFileSync(`${this.uv}.download`, bin);
      renameSync(`${this.uv}.download`, this.uv);
      return;
    }
    // tar.gz (macOS, Linux) : un dossier uv-<triple>/ contenant uv et uvx.
    const archive = join(this.dir, 'uv.tar.gz');
    writeFileSync(archive, raw);
    await run('tar', ['-xzf', archive, '-C', this.dir, '--strip-components=1'], { timeout: 60_000 });
    rmSync(archive, { force: true });
    chmodSync(this.uv, 0o755);
  }

  /** Lance uv ; ses messages de progression (stderr) alimentent `detail`. */
  private uvRun(args: string[]): Promise<void> {
    return new Promise((resolve, reject) => {
      const child = spawn(this.uv, args, {
        windowsHide: true,
        env: {
          ...process.env,
          // Tout reste dans le dossier du mode DJ : Python géré, cache des paquets.
          UV_PYTHON_INSTALL_DIR: join(this.dir, 'python'),
          UV_CACHE_DIR: join(this.dir, 'cache'),
          UV_NO_PROGRESS: '1',
          // Python privé, téléchargé par uv : ne dépend pas d'un Python installé (ou désinstallé plus tard) sur l'ordinateur.
          UV_PYTHON_PREFERENCE: 'only-managed',
          // Copie (pas de liens vers le cache) : le cache est supprimé après l'installation.
          UV_LINK_MODE: 'copy',
        },
      });
      let tail = '';
      const onData = (d: Buffer) => {
        tail = (tail + d.toString('utf8')).slice(-4000);
        const last = tail.trim().split(/\r?\n/).at(-1)?.trim();
        if (last) this.set({ detail: last.slice(0, 160) });
      };
      child.stdout.on('data', onData);
      child.stderr.on('data', onData);
      const timer = setTimeout(() => child.kill(), 60 * 60_000);
      child.on('error', (e) => {
        clearTimeout(timer);
        reject(e);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (code === 0) return resolve();
        reject(new Error(tail.trim().split(/\r?\n/).filter(Boolean).slice(-2).join(' · ') || `uv a échoué (code ${code})`));
      });
    });
  }
}

