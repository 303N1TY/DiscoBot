/** Lance le bot dans un processus à part, suit son état dans son journal et le relance s'il plante. */
import { type ChildProcess, spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseBotLine } from './platform.js';

export type BotStatus = 'stopped' | 'starting' | 'online' | 'stopping' | 'error';

export type BotState = {
  status: BotStatus;
  since: number;
  tag?: string;
  guilds?: number;
  /** Explication lisible du dernier échec. */
  error?: string;
};

export type LogLine = { t: number; text: string; err?: boolean };

const MAX_LINES = 500;
const MAX_LOG_BYTES = 5 << 20;
/** Relances automatiques après un plantage : au-delà, on s'arrête et on affiche l'erreur. */
const RESTART_DELAYS_MS = [3_000, 10_000, 30_000];

export type LaunchSpec = { command: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv };

export class BotProcess {
  state: BotState = { status: 'stopped', since: Date.now() };
  readonly lines: LogLine[] = [];
  private child?: ChildProcess;
  private crashes = 0;
  private restartTimer?: NodeJS.Timeout;
  private wanted = false;

  constructor(
    private readonly logFile: string,
    private readonly onState: (s: BotState) => void,
    private readonly onLine: (l: LogLine) => void,
  ) {}

  private setState(patch: Partial<BotState>): void {
    this.state = { ...this.state, ...patch };
    this.onState(this.state);
  }

  private log(text: string, err = false): void {
    const line = { t: Date.now(), text, err };
    this.lines.push(line);
    if (this.lines.length > MAX_LINES) this.lines.splice(0, this.lines.length - MAX_LINES);
    this.onLine(line);
    try {
      mkdirSync(dirname(this.logFile), { recursive: true });
      if (existsSync(this.logFile) && statSync(this.logFile).size > MAX_LOG_BYTES) renameSync(this.logFile, `${this.logFile}.1`);
      appendFileSync(this.logFile, `${new Date(line.t).toISOString()} ${err ? '! ' : ''}${text}\n`);
    } catch {
      // Journal sur disque facultatif.
    }
    const parsed = parseBotLine(text);
    if (parsed.online) {
      this.crashes = 0;
      this.setState({ status: 'online', since: Date.now(), tag: parsed.online.tag, guilds: parsed.online.guilds, error: undefined });
    }
    if (parsed.fatal) {
      this.wanted = false;
      this.setState({ error: parsed.fatal });
    }
  }

  /** Message de l'application elle-même dans le journal. */
  note(text: string): void {
    this.log(`[DiscoBot] ${text}`);
  }

  get running(): boolean {
    return Boolean(this.child);
  }

  start(spec: LaunchSpec): void {
    clearTimeout(this.restartTimer);
    this.wanted = true;
    if (this.child) return;
    this.setState({ status: 'starting', since: Date.now(), error: undefined });
    const child = spawn(spec.command, spec.args, { cwd: spec.cwd, env: spec.env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true });
    this.child = child;
    const pipe = (stream: NodeJS.ReadableStream | null, err: boolean) => {
      let buf = '';
      stream?.setEncoding('utf8');
      stream?.on('data', (d: string) => {
        buf += d;
        const parts = buf.split(/\r?\n/);
        buf = parts.pop() ?? '';
        for (const p of parts) if (p.trim()) this.log(p, err);
      });
    };
    pipe(child.stdout, false);
    pipe(child.stderr, true);
    child.on('error', (e) => this.log(`Impossible de lancer le bot : ${e.message}`, true));
    child.on('exit', (code, signal) => {
      this.child = undefined;
      if (!this.wanted) {
        this.setState({ status: this.state.error ? 'error' : 'stopped', since: Date.now(), tag: undefined, guilds: undefined });
        return;
      }
      this.log(`Le bot s’est arrêté (code ${code ?? signal}).`, true);
      const delay = RESTART_DELAYS_MS[this.crashes++];
      if (delay === undefined) {
        this.wanted = false;
        this.setState({ status: 'error', since: Date.now(), error: this.state.error ?? 'Le bot plante au démarrage : regarde le journal ci-dessous.' });
        return;
      }
      this.setState({ status: 'starting', since: Date.now() });
      this.note(`Nouvel essai dans ${delay / 1000} s.`);
      this.restartTimer = setTimeout(() => this.start(spec), delay);
    });
  }

  /** Arrêt propre (le bot sauvegarde sa session), forcé au bout de 8 s. */
  stop(): Promise<void> {
    clearTimeout(this.restartTimer);
    this.wanted = false;
    this.crashes = 0;
    const child = this.child;
    if (!child) {
      this.setState({ status: 'stopped', since: Date.now(), error: undefined });
      return Promise.resolve();
    }
    this.setState({ status: 'stopping', since: Date.now() });
    return new Promise((resolve) => {
      const force = setTimeout(() => child.kill('SIGKILL'), 8_000);
      child.once('exit', () => {
        clearTimeout(force);
        resolve();
      });
      if (child.connected) child.send('shutdown');
      else child.kill();
    });
  }
}
