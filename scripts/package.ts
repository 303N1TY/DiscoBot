/**
 * Fabrique le paquet prêt à l'emploi pour le système courant (lancé par la CI sur chaque système) :
 *
 *   release/DiscoBot-<version>-<système>/
 *     DiscoBot.cmd | DiscoBot.command | discobot.sh    lanceur à double-cliquer
 *     LISEZMOI.txt, LICENSE.txt
 *     app/                                            programme + Node embarqué (app/runtime/)
 *
 * puis l'archive .zip (Windows) ou .tar.gz (macOS, Linux). Prérequis : npm run activity:build.
 */
import { execFileSync, execSync } from 'node:child_process';
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string };
const os = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : process.platform;
const name = `DiscoBot-${version}-${os}-${process.arch}`;
const out = join(root, 'release');
const dest = join(out, name);
const app = join(dest, 'app');

if (!existsSync(join(root, 'activity', 'dist', 'index.html'))) {
  console.error('activity/dist manquant : lance d’abord « npm run activity:install && npm run activity:build ».');
  process.exit(1);
}

console.log(`Paquet ${name}`);
rmSync(dest, { recursive: true, force: true });
mkdirSync(app, { recursive: true });

for (const f of ['package.json', 'package-lock.json', 'tsconfig.json', '.env.example']) copyFileSync(join(root, f), join(app, f));
cpSync(join(root, 'src'), join(app, 'src'), { recursive: true });
// Scripts Python du mode DJ (l'application installe leur environnement sur demande).
cpSync(join(root, 'analysis'), join(app, 'analysis'), { recursive: true });
cpSync(join(root, 'activity', 'dist'), join(app, 'activity', 'dist'), { recursive: true });

// Dépendances de production, natives comprises (@snazzah/davey) : propres à ce système.
execSync('npm ci --omit=dev --no-audit --no-fund', { cwd: app, stdio: 'inherit' });

// Node embarqué : le même binaire officiel que celui qui exécute ce script.
const node = join(app, 'runtime', process.platform === 'win32' ? 'node.exe' : 'node');
mkdirSync(join(app, 'runtime'), { recursive: true });
copyFileSync(process.execPath, node);

const launcher = process.platform === 'win32' ? 'DiscoBot.cmd' : process.platform === 'darwin' ? 'DiscoBot.command' : 'discobot.sh';
copyFileSync(join(root, 'packaging', launcher), join(dest, launcher));
copyFileSync(join(root, 'packaging', 'LISEZMOI.txt'), join(dest, 'LISEZMOI.txt'));
copyFileSync(join(root, 'LICENSE'), join(dest, 'LICENSE.txt'));
if (process.platform !== 'win32') {
  chmodSync(node, 0o755);
  chmodSync(join(dest, launcher), 0o755);
}

// Vérification : le paquet démarre-t-il avec son propre Node (chargeur TypeScript, module natif, SQLite) ?
execFileSync(
  node,
  [
    '--disable-warning=ExperimentalWarning',
    '--import',
    'tsx',
    '--input-type=module',
    '-e',
    "await import('./src/manager/platform.ts'); await import('@snazzah/davey'); await import('node:sqlite'); console.log('Paquet vérifié : Node ' + process.version);",
  ],
  { cwd: app, stdio: 'inherit' },
);

const archive = process.platform === 'win32' ? `${name}.zip` : `${name}.tar.gz`;
rmSync(join(out, archive), { force: true });
if (process.platform === 'win32') {
  // tar de Windows (bsdtar) : sait écrire du zip, contrairement à celui de Git Bash éventuellement dans le PATH.
  execFileSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'), ['-a', '-cf', archive, name], { cwd: out, stdio: 'inherit' });
} else {
  execFileSync('tar', ['-czf', archive, name], { cwd: out, stdio: 'inherit' });
}
console.log(`→ release/${archive}`);
