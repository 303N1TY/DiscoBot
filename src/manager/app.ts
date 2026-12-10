/**
 * Cœur de l'application DiscoBot : configuration (`config.env`), outils, processus du bot,
 * lancement au démarrage, publication de l'écran du salon. Le serveur HTTP (server.ts) n'en est que l'interface.
 */
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { cleanInput, inviteUrl, looksLikeBotToken, parseEnv, renderEnv } from '../setup.js';
import { BotProcess, type BotState } from './bot.js';
import { type BotInfo, checkBotToken, checkDiscordClientSecret, checkSpotify, type GuildInfo, listBotGuilds } from './checks.js';
import { autostartFile, tailscaleCandidates } from './platform.js';
import { DjMode, type DjState } from './dj.js';
import { Tools, type ToolState } from './tools.js';

const run = promisify(execFile);

/** yt-dlp est mis à jour au lancement du bot s'il ne l'a pas été depuis ce délai. */
const YTDLP_UPDATE_EVERY_MS = 12 * 3600_000;

type Settings = {
  termsAcceptedAt?: string;
  setupDone?: boolean;
  /** Démarrer le bot dès que l'application s'ouvre. */
  runBotOnLaunch: boolean;
  ytdlpCheckedAt?: number;
  bot?: BotInfo;
  activityHost?: string;
};

export type AppState = {
  version: string;
  platform: NodeJS.Platform;
  dataDir: string;
  termsAccepted: boolean;
  setupDone: boolean;
  tools: ToolState[];
  toolsReady: boolean;
  dj: DjState;
  bot?: BotInfo & { inviteUrl: string };
  guilds?: GuildInfo[];
  spotify: boolean;
  activity: { enabled: boolean; host?: string; tailscale?: boolean };
  process: BotState;
  autostart: boolean;
  runBotOnLaunch: boolean;
};

export type Result = { ok: true } | { ok: false; message: string };
const failure = (message: string): Result => ({ ok: false, message });

export class App {
  readonly tools: Tools;
  readonly dj: DjMode;
  readonly bot: BotProcess;
  private env: Record<string, string>;
  private settings: Settings;
  private guilds?: GuildInfo[];
  private tailscalePath?: string | null;
  private listeners = new Set<(event: string, data: unknown) => void>();
  private emitTimer?: NodeJS.Timeout;

  constructor(
    /** Dossier du programme (src/, node_modules/, activity/dist). */
    readonly appRoot: string,
    /** Dossier des données de la personne (configuration, outils, base, journaux). */
    readonly dataDir: string,
    /** Commande qui relance l'application (lancement au démarrage). */
    private readonly selfCommand: string[],
    private readonly version: string,
  ) {
    mkdirSync(dataDir, { recursive: true });
    this.env = existsSync(this.envPath) ? parseEnv(readFileSync(this.envPath, 'utf8')) : {};
    this.settings = { runBotOnLaunch: true, ...this.readSettings() };
    this.tools = new Tools(join(dataDir, 'tools'), () => this.changed());
    this.dj = new DjMode(join(dataDir, 'dj'), join(appRoot, 'analysis', 'requirements.txt'), () => this.changed());
    this.bot = new BotProcess(
      join(dataDir, 'logs', 'discobot.log'),
      () => this.changed(),
      (line) => this.emit('log', line),
    );
  }

  private get envPath(): string {
    return join(this.dataDir, 'config.env');
  }

  private get settingsPath(): string {
    return join(this.dataDir, 'app.json');
  }

  private readSettings(): Partial<Settings> {
    try {
      return JSON.parse(readFileSync(this.settingsPath, 'utf8')) as Partial<Settings>;
    } catch {
      return {};
    }
  }

  private saveSettings(patch: Partial<Settings>): void {
    this.settings = { ...this.settings, ...patch };
    writeFileSync(this.settingsPath, `${JSON.stringify(this.settings, null, 2)}\n`);
    this.changed();
  }

  private saveEnv(patch: Record<string, string>): void {
    this.env = { ...this.env, ...patch };
    const templatePath = join(this.appRoot, '.env.example');
    const template = existsSync(templatePath) ? readFileSync(templatePath, 'utf8') : '';
    writeFileSync(this.envPath, renderEnv(template, this.env), { mode: 0o600 });
    this.changed();
  }

  // --- Événements vers l'interface -----------------------------------------------------------------

  subscribe(fn: (event: string, data: unknown) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(event: string, data: unknown): void {
    for (const fn of this.listeners) fn(event, data);
  }

  /** Regroupe les changements rapprochés (progression des téléchargements) en un seul envoi. */
  private changed(): void {
    if (this.emitTimer) return;
    this.emitTimer = setTimeout(() => {
      this.emitTimer = undefined;
      this.emit('state', this.state());
    }, 100);
  }

  state(): AppState {
    const bot = this.settings.bot;
    return {
      version: this.version,
      platform: process.platform,
      dataDir: this.dataDir,
      termsAccepted: Boolean(this.settings.termsAcceptedAt),
      setupDone: Boolean(this.settings.setupDone),
      tools: this.tools.list(),
      toolsReady: this.tools.ready,
      dj: this.dj.state,
      bot: bot && this.env.DISCORD_TOKEN ? { ...bot, inviteUrl: inviteUrl(bot.id) } : undefined,
      guilds: this.guilds,
      spotify: Boolean(this.env.SPOTIFY_CLIENT_ID && this.env.SPOTIFY_CLIENT_SECRET),
      activity: { enabled: Boolean(this.env.DISCORD_CLIENT_SECRET), host: this.settings.activityHost, tailscale: this.tailscalePath ? true : undefined },
      process: this.bot.state,
      autostart: this.autostartEnabled(),
      runBotOnLaunch: this.settings.runBotOnLaunch,
    };
  }

  // --- Configuration -------------------------------------------------------------------------------

  acceptTerms(): Result {
    this.saveSettings({ termsAcceptedAt: new Date().toISOString() });
    return { ok: true };
  }

  finishSetup(): Result {
    if (!this.env.DISCORD_TOKEN) return failure('Le bot Discord n’est pas encore configuré.');
    this.saveSettings({ setupDone: true });
    return { ok: true };
  }

  async setToken(raw: string): Promise<Result> {
    const token = cleanInput(raw);
    if (!looksLikeBotToken(token)) return failure('Ça ne ressemble pas à un token : trois blocs séparés par des points. Recopie-le depuis la page « Bot » du portail.');
    const r = await checkBotToken(token);
    if (!r.ok) return failure(r.message);
    const changedApp = this.env.DISCORD_APP_ID && this.env.DISCORD_APP_ID !== r.value.id;
    this.saveEnv({ DISCORD_TOKEN: token, DISCORD_APP_ID: r.value.id, ...(changedApp ? { DISCORD_CLIENT_SECRET: '' } : {}) });
    this.saveSettings({ bot: r.value, ...(changedApp ? { activityHost: undefined } : {}) });
    this.guilds = undefined;
    await this.refreshGuilds();
    if (this.bot.running) await this.restartBot();
    return { ok: true };
  }

  async refreshGuilds(): Promise<Result> {
    const token = this.env.DISCORD_TOKEN;
    if (!token) return failure('Le bot Discord n’est pas encore configuré.');
    const r = await listBotGuilds(token);
    if (!r.ok) return failure(r.message);
    this.guilds = r.value;
    this.changed();
    return { ok: true };
  }

  async setSpotify(id: string | undefined, secret: string | undefined): Promise<Result> {
    if (!id || !secret) {
      this.saveEnv({ SPOTIFY_CLIENT_ID: '', SPOTIFY_CLIENT_SECRET: '' });
    } else {
      const r = await checkSpotify(cleanInput(id), cleanInput(secret));
      if (!r.ok) return failure(r.message);
      this.saveEnv({ SPOTIFY_CLIENT_ID: cleanInput(id), SPOTIFY_CLIENT_SECRET: cleanInput(secret) });
    }
    if (this.bot.running) await this.restartBot();
    return { ok: true };
  }

  async setActivity(secret: string | undefined): Promise<Result> {
    const appId = this.env.DISCORD_APP_ID;
    if (secret && !appId) return failure('Configure d’abord le bot Discord.');
    if (secret) {
      const r = await checkDiscordClientSecret(appId!, cleanInput(secret));
      if (!r.ok && r.reason === 'refused') return failure(r.message);
      this.saveEnv({ DISCORD_CLIENT_SECRET: cleanInput(secret) });
    } else {
      this.saveEnv({ DISCORD_CLIENT_SECRET: '' });
    }
    if (this.bot.running) await this.restartBot();
    return { ok: true };
  }

  // --- Écran du salon : publication HTTPS via Tailscale Funnel ---------------------------------------

  private async findTailscale(): Promise<string | undefined> {
    if (this.tailscalePath !== undefined) return this.tailscalePath ?? undefined;
    for (const c of tailscaleCandidates(process.platform, process.env)) {
      try {
        await run(c, ['version'], { timeout: 10_000, windowsHide: true });
        this.tailscalePath = c;
        return c;
      } catch {
        // Candidat suivant.
      }
    }
    this.tailscalePath = null;
    return undefined;
  }

  async detectTailscale(): Promise<void> {
    this.tailscalePath = undefined;
    await this.findTailscale();
    this.changed();
  }

  async publishActivity(): Promise<Result> {
    const ts = await this.findTailscale();
    this.changed();
    if (!ts) return failure('Tailscale n’est pas installé (ou pas encore démarré). Installe-le, connecte-toi, puis réessaie.');
    const port = this.env.ACTIVITY_PORT || '8787';
    try {
      const { stdout } = await run(ts, ['status', '--json'], { timeout: 15_000, windowsHide: true });
      const status = JSON.parse(stdout) as { BackendState?: string; Self?: { DNSName?: string } };
      if (status.BackendState !== 'Running') return failure('Tailscale n’est pas connecté : ouvre Tailscale et connecte-toi à ton compte.');
      await run(ts, ['funnel', '--bg', port], { timeout: 30_000, windowsHide: true });
      const host = status.Self?.DNSName?.replace(/\.$/, '');
      if (!host) return failure('Tailscale ne donne pas d’adresse : active « HTTPS Certificates » dans sa console.');
      this.saveSettings({ activityHost: host });
      return { ok: true };
    } catch (e) {
      const msg = `${(e as { stderr?: string }).stderr ?? ''} ${(e as Error).message}`;
      if (/funnel.*not (enabled|allowed)|requires.*funnel|nodeAttrs/i.test(msg)) {
        return failure('Funnel n’est pas autorisé sur ton compte Tailscale : console Tailscale → Access controls → ajoute l’attribut Funnel.');
      }
      if (/https.*(not enabled|disabled)|certificates/i.test(msg)) return failure('Active « HTTPS Certificates » dans la console Tailscale (onglet DNS), puis réessaie.');
      return failure(`Tailscale a refusé : ${msg.trim().split('\n')[0]}`);
    }
  }

  // --- Processus du bot ----------------------------------------------------------------------------

  private tsxUrl(): string {
    return import.meta.resolve('tsx');
  }

  async startBot(): Promise<Result> {
    if (!this.env.DISCORD_TOKEN || !this.env.DISCORD_APP_ID) return failure('Configure d’abord le bot Discord.');
    if (!this.tools.ready) return failure('Il manque des outils : installe-les d’abord.');
    if (this.bot.running) return { ok: true };
    if (Date.now() - (this.settings.ytdlpCheckedAt ?? 0) > YTDLP_UPDATE_EVERY_MS) {
      this.bot.note('Vérification des mises à jour de yt-dlp…');
      const msg = await this.tools.updateYtdlp();
      if (msg) this.bot.note(msg);
      this.saveSettings({ ytdlpCheckedAt: Date.now() });
    }
    const toolDirs = [...new Set([join(this.dataDir, 'tools'), ...(['ffmpeg', 'deno'] as const).map((t) => this.tools.path(t)).filter((p) => p?.includes('/') || p?.includes('\\')).map((p) => dirname(p!))])];
    // Sous Windows, la variable s'appelle « Path » : on retire toutes les variantes avant de la redéfinir.
    const env: NodeJS.ProcessEnv = { ...process.env, ...this.env };
    const systemPath = Object.entries(env).find(([k]) => k.toUpperCase() === 'PATH')?.[1] ?? '';
    for (const k of Object.keys(env)) if (k.toUpperCase() === 'PATH') delete env[k];
    this.bot.start({
      command: process.execPath,
      args: ['--disable-warning=ExperimentalWarning', '--import', this.tsxUrl(), join(this.appRoot, 'src', 'index.ts')],
      cwd: this.appRoot,
      env: {
        ...env,
        DATA_DIR: join(this.dataDir, 'data'),
        FFMPEG_PATH: this.tools.path('ffmpeg')!,
        YTDLP_PATH: this.tools.path('ytdlp')!,
        ACTIVITY_DIST: join(this.appRoot, 'activity', 'dist'),
        // Mode DJ : seulement s'il est installé (sinon le bot garde les enchaînements classiques).
        ...(this.dj.python
          ? { ANALYSIS_PYTHON: this.dj.python, TORCH_HOME: join(this.dj.modelsDir, 'torch'), HF_HOME: join(this.dj.modelsDir, 'hf') }
          : { ANALYSIS_PYTHON: '' }),
        // Deno (utilisé par yt-dlp pour YouTube) doit être trouvable : outils de l'application en tête du PATH.
        PATH: [toolDirs, systemPath].join(delimiter),
        NO_COLOR: '1',
      },
    });
    return { ok: true };
  }

  async stopBot(): Promise<Result> {
    await this.bot.stop();
    return { ok: true };
  }

  async restartBot(): Promise<Result> {
    await this.bot.stop();
    return this.startBot();
  }

  setRunOnLaunch(on: boolean): Result {
    this.saveSettings({ runBotOnLaunch: on });
    return { ok: true };
  }

  // --- Lancement à l'ouverture de session ----------------------------------------------------------

  private autostart() {
    return autostartFile(process.platform, process.env, homedir(), this.selfCommand, this.appRoot);
  }

  autostartEnabled(): boolean {
    const f = this.autostart();
    return Boolean(f && existsSync(f.path));
  }

  setAutostart(on: boolean): Result {
    const f = this.autostart();
    if (!f) return failure('Lancement automatique non pris en charge sur ce système.');
    try {
      if (on) {
        mkdirSync(dirname(f.path), { recursive: true });
        writeFileSync(f.path, f.content);
      } else {
        rmSync(f.path, { force: true });
      }
    } catch (e) {
      return failure(`Impossible de modifier le lancement automatique : ${(e as Error).message}`);
    }
    this.changed();
    return { ok: true };
  }

  /** Si le dossier de l'application a bougé, le fichier de lancement automatique pointe au mauvais endroit : on le réécrit. */
  refreshAutostart(): void {
    if (this.autostartEnabled()) this.setAutostart(true);
  }

  async shutdown(): Promise<void> {
    await this.bot.stop();
  }
}
