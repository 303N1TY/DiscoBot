/**
 * Application DiscoBot : ouvre l'interface dans le navigateur et fait tourner le bot.
 *
 *   node --import tsx src/manager/main.ts [--background]
 *
 * --background : sans ouvrir le navigateur (lancement à l'ouverture de session).
 * DISCOBOT_HOME : dossier des données (par défaut celui du système, voir platform.ts).
 */
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { App } from './app.js';
import { openExternal } from './open.js';
import { appDataDir } from './platform.js';
import { startServer } from './server.js';

const PREFERRED_PORT = 47380;

const { values: args } = parseArgs({ options: { background: { type: 'boolean', default: false } } });
const here = dirname(fileURLToPath(import.meta.url));
const appRoot = resolve(here, '..', '..');
process.chdir(appRoot);

const [major = 0, minor = 0] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 12)) {
  console.error(`DiscoBot a besoin de Node 22.12 ou plus récent (installé : ${process.versions.node}).`);
  process.exit(1);
}

const dataDir = process.env.DISCOBOT_HOME ? resolve(process.env.DISCOBOT_HOME) : appDataDir(process.platform, process.env, homedir());
const instancePath = join(dataDir, 'instance.json');
const version = (JSON.parse(readFileSync(join(appRoot, 'package.json'), 'utf8')) as { version: string }).version;

/** DiscoBot tourne déjà ? On ouvre simplement son interface. */
async function reuseRunning(): Promise<boolean> {
  if (!existsSync(instancePath)) return false;
  try {
    const { port, key } = JSON.parse(readFileSync(instancePath, 'utf8')) as { port: number; key: string };
    const res = await fetch(`http://127.0.0.1:${port}/api/ping`, { signal: AbortSignal.timeout(2000) });
    if (((await res.json()) as { app?: string }).app !== 'discobot') return false;
    if (!args.background) openExternal(`http://127.0.0.1:${port}/#key=${key}`);
    console.log(`DiscoBot est déjà ouvert : http://127.0.0.1:${port}`);
    return true;
  } catch {
    return false;
  }
}

if (await reuseRunning()) process.exit(0);

const selfCommand = [process.execPath, '--disable-warning=ExperimentalWarning', '--import', import.meta.resolve('tsx'), fileURLToPath(import.meta.url), '--background'];
const app = new App(appRoot, dataDir, selfCommand, version);
app.refreshAutostart();
await Promise.all([app.tools.detect(), app.dj.detect()]);
void app.detectTailscale();

const key = randomBytes(24).toString('base64url');
let quitting = false;
async function quit(): Promise<void> {
  if (quitting) return;
  quitting = true;
  console.log('Arrêt de DiscoBot…');
  await app.shutdown();
  rmSync(instancePath, { force: true });
  process.exit(0);
}

const { port } = await startServer(app, join(here, 'ui'), key, PREFERRED_PORT, () => void quit());
writeFileSync(instancePath, JSON.stringify({ port, key, pid: process.pid }), { mode: 0o600 });
const url = `http://127.0.0.1:${port}/#key=${key}`;

for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'] as const) process.on(sig, () => void quit());

console.log('');
console.log(args.background ? '  🎵 DiscoBot tourne en arrière-plan.' : '  🎵 DiscoBot est ouvert dans ton navigateur.');
console.log(`     Interface : ${url}`);
console.log('');
if (!args.background) console.log('  Laisse cette fenêtre ouverte (tu peux la réduire) : la fermer arrête le bot.\n');

if (!args.background) openExternal(url);

const st = app.state();
if (st.setupDone && st.runBotOnLaunch && st.toolsReady && st.bot) {
  const r = await app.startBot();
  if (!r.ok) app.bot.note(r.message);
}
