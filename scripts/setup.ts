/**
 * Assistant d'installation : pose les questions une par une, vérifie chaque valeur auprès de Discord
 * (et de Spotify) puis écrit le `.env`. Relançable : Entrée garde la valeur actuelle.
 *
 *   npm run setup                         (Node installé sur la machine)
 *   docker compose run --rm setup         (via installer.cmd / installer.sh, sans Node)
 */
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { stdin, stdout } from 'node:process';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { openExternal } from '../src/manager/open.js';
import { checkBotToken, checkDiscordClientSecret, checkSpotify, type GuildInfo, listBotGuilds } from '../src/manager/checks.js';
import {
  appIdFromToken,
  cleanInput,
  inviteUrl,
  looksLikeBotToken,
  looksLikeTailscaleKey,
  maskSecret,
  parseEnv,
  renderEnv,
} from '../src/setup.js';

const { values: args } = parseArgs({
  options: {
    env: { type: 'string', default: '.env' },
    template: { type: 'string', default: '.env.example' },
  },
});
const envPath = args.env;
const templatePath = args.template;
const inDocker = existsSync('/.dockerenv');

// --- Affichage -------------------------------------------------------------------------------------

const tty = stdout.isTTY;
const paint = (code: string) => (s: string) => (tty ? `\x1b[${code}m${s}\x1b[0m` : s);
const bold = paint('1');
const dim = paint('2');
const green = paint('32');
const yellow = paint('33');
const red = paint('31');
const cyan = paint('36');

const ok = (s: string) => console.log(`  ${green('✔')} ${s}`);
const warn = (s: string) => console.log(`  ${yellow('!')} ${s}`);
const fail = (s: string) => console.log(`  ${red('✖')} ${s}`);
const info = (s: string) => console.log(`  ${s}`);

function section(n: number, total: number, title: string): void {
  console.log(`\n${bold(cyan(`── Étape ${n}/${total} · ${title} `))}${cyan('─'.repeat(Math.max(0, 50 - title.length)))}\n`);
}

// --- Saisie ----------------------------------------------------------------------------------------

const rl = createInterface({ input: stdin, output: stdout });
rl.on('SIGINT', () => {
  console.log(`\n\n${yellow('Installation annulée')} : ${envPath} n’a pas été modifié.`);
  process.exit(130);
});
let finished = false;
rl.on('close', () => {
  if (finished) return;
  console.log(`\n\n${yellow('Saisie interrompue')} : ${envPath} n’a pas été modifié.`);
  process.exit(1);
});

/** Pose une question ; Entrée garde la valeur actuelle (affichée masquée si c'est un secret). */
async function ask(question: string, current?: string, secret = false): Promise<string> {
  const hint = current ? dim(` [Entrée = garder ${secret ? maskSecret(current) : current}]`) : '';
  const answer = cleanInput(await rl.question(`  ${bold('›')} ${question}${hint} : `));
  return answer || current || '';
}

async function confirm(question: string, byDefault: boolean): Promise<boolean> {
  const answer = (await rl.question(`  ${bold('›')} ${question} ${dim(byDefault ? '[O/n]' : '[o/N]')} : `)).trim().toLowerCase();
  if (!answer) return byDefault;
  return ['o', 'oui', 'y', 'yes'].includes(answer);
}

/** Ouvre un lien dans le navigateur, sauf dans un conteneur (on ne fait alors que l'afficher). */
function openBrowser(url: string): void {
  if (!inDocker) openExternal(url);
}

// --- Étapes ----------------------------------------------------------------------------------------

const STEPS = 4;
const current = existsSync(envPath) ? parseEnv(readFileSync(envPath, 'utf8')) : {};
const values: Record<string, string | undefined> = { ...current };

console.log(`\n${bold('🎵 DiscoBot · assistant d’installation')}`);
console.log(dim(`  Les réponses sont enregistrées dans ${envPath}. Ctrl+C pour annuler à tout moment.`));

async function stepDiscord(): Promise<{ token: string; appId: string }> {
  section(1, STEPS, 'Le bot Discord');
  if (!current.DISCORD_TOKEN) {
    info('Il faut d’abord créer le bot sur le portail développeur de Discord :');
    info(`  1. Ouvre ${cyan('https://discord.com/developers/applications')} et clique sur ${bold('New Application')}.`);
    info(`  2. Donne-lui un nom (ex. « DiscoBot »), accepte les conditions, ${bold('Create')}.`);
    info(`  3. Menu de gauche ${bold('Bot')} → bouton ${bold('Reset Token')} → ${bold('Copy')}.`);
    info(dim('     Le token est un mot de passe : ne le partage avec personne.'));
    console.log();
  }
  for (;;) {
    const token = await ask('Colle le token du bot', current.DISCORD_TOKEN, true);
    if (!token) {
      fail('Le token est obligatoire.');
      continue;
    }
    if (!looksLikeBotToken(token)) {
      fail('Ça ne ressemble pas à un token (trois blocs séparés par des points). Recopie-le depuis la page « Bot ».');
      continue;
    }
    const r = await checkBotToken(token);
    if (r.ok) {
      ok(`Bot reconnu : ${bold(r.value.name)}`);
      if (!r.value.messageContent) {
        info(dim('  (Facultatif : pour le « salon de requêtes », active Message Content Intent dans la page Bot. Le reste marche sans.)'));
      }
      return { token, appId: r.value.id };
    }
    if (r.reason === 'refused') {
      fail(r.message);
      continue;
    }
    warn(r.message);
    const appId = appIdFromToken(token);
    if (appId && (await confirm('Garder ce token sans vérification ?', true))) return { token, appId };
  }
}

async function stepInvite(token: string, appId: string): Promise<void> {
  section(2, STEPS, 'Inviter le bot sur ton serveur');
  const listGuilds = async (): Promise<GuildInfo[] | undefined> => {
    const r = await listBotGuilds(token);
    if (r.ok) return r.value;
    warn(r.message);
    return undefined;
  };
  let guilds = (await listGuilds()) ?? [];
  if (guilds.length) {
    ok(`Le bot est déjà sur : ${guilds.map((g) => bold(g.name)).join(', ')}`);
    if (!(await confirm('L’inviter sur un autre serveur ?', false))) return;
  }
  const url = inviteUrl(appId);
  info('Ouvre ce lien, choisis ton serveur puis clique sur « Autoriser » :');
  console.log(`\n    ${cyan(url)}\n`);
  if (inDocker) info(dim('(Ctrl+clic sur le lien, ou copie-le dans ton navigateur.)'));
  openBrowser(url);
  const before = guilds.length;
  for (;;) {
    await rl.question(`  ${bold('›')} Appuie sur Entrée une fois le bot ajouté… `);
    const next = await listGuilds();
    if (!next) return;
    guilds = next;
    if (guilds.length > before) {
      ok(`Bot présent sur : ${guilds.map((g) => bold(g.name)).join(', ')}`);
      return;
    }
    warn('Je ne vois pas encore le bot sur un nouveau serveur.');
    info(dim('Il faut avoir la permission « Gérer le serveur » sur le serveur choisi.'));
    if (!(await confirm('Réessayer ?', true))) return;
  }
}

async function stepSpotify(): Promise<void> {
  section(3, STEPS, 'Spotify (facultatif)');
  info('Sans rien configurer, les liens Spotify fonctionnent déjà.');
  info('Avec des clés, le bot retrouve le morceau exact (code ISRC) au lieu de chercher par titre/artiste.');
  info(dim('Il faut un compte Spotify Premium pour créer les clés.'));
  console.log();
  const had = Boolean(current.SPOTIFY_CLIENT_ID && current.SPOTIFY_CLIENT_SECRET);
  if (!(await confirm(had ? 'Garder Spotify configuré ?' : 'Configurer Spotify maintenant ?', had))) {
    values.SPOTIFY_CLIENT_ID = '';
    values.SPOTIFY_CLIENT_SECRET = '';
    return;
  }
  if (!had) {
    info(`  1. Ouvre ${cyan('https://developer.spotify.com/dashboard')} → ${bold('Create app')}.`);
    info(`  2. Nom et description au choix, Redirect URI : ${bold('https://127.0.0.1')}, coche ${bold('Web API')}, ${bold('Save')}.`);
    info(`  3. ${bold('Settings')} : copie le Client ID, puis ${bold('View client secret')}.`);
    console.log();
  }
  for (;;) {
    const id = await ask('Client ID Spotify', current.SPOTIFY_CLIENT_ID);
    const secret = await ask('Client Secret Spotify', current.SPOTIFY_CLIENT_SECRET, true);
    const r = await checkSpotify(id, secret);
    if (r.ok) {
      ok('Clés Spotify valides.');
      values.SPOTIFY_CLIENT_ID = id;
      values.SPOTIFY_CLIENT_SECRET = secret;
      return;
    }
    (r.reason === 'refused' ? fail : warn)(r.message);
    if (!(await confirm('Réessayer ? (non = continuer sans Spotify)', true))) {
      values.SPOTIFY_CLIENT_ID = '';
      values.SPOTIFY_CLIENT_SECRET = '';
      return;
    }
  }
}

async function stepActivity(appId: string): Promise<void> {
  section(4, STEPS, 'Écran du salon (facultatif, avancé)');
  info('Un écran interactif dans Discord (pochette, paroles, file, blind test). Le bot fonctionne très bien sans.');
  info('Il demande un compte Tailscale gratuit et quelques réglages en plus : tu pourras le faire plus tard');
  info(`en relançant l’installation. Guide : ${cyan('docs/INSTALLATION.md#écran-du-salon')}`);
  console.log();
  const had = Boolean(current.DISCORD_CLIENT_SECRET);
  if (!(await confirm(had ? 'Garder l’écran du salon activé ?' : 'Activer l’écran du salon ?', had))) {
    values.DISCORD_CLIENT_SECRET = '';
    values.TS_AUTHKEY = '';
    return;
  }
  info(`Portail Discord → ton application → ${bold('OAuth2')} → ${bold('Reset Secret')} → copie le Client Secret.`);
  for (;;) {
    const secret = await ask('Client Secret Discord', current.DISCORD_CLIENT_SECRET, true);
    const r = await checkDiscordClientSecret(appId, secret);
    if (r.ok || r.reason === 'network') {
      if (r.ok) ok('Client Secret valide.');
      else warn(r.message);
      values.DISCORD_CLIENT_SECRET = secret;
      break;
    }
    fail(r.message);
    if (!(await confirm('Réessayer ? (non = sans écran)', true))) {
      values.DISCORD_CLIENT_SECRET = '';
      values.TS_AUTHKEY = '';
      return;
    }
  }
  info(`Tailscale → ${cyan('https://login.tailscale.com/admin/settings/keys')} → ${bold('Generate auth key')}.`);
  for (;;) {
    const key = await ask('Clé Tailscale (tskey-…)', current.TS_AUTHKEY, true);
    if (looksLikeTailscaleKey(key)) {
      values.TS_AUTHKEY = key;
      break;
    }
    fail('Une clé Tailscale commence par « tskey- ».');
  }
  console.log();
  warn('Il reste deux réglages à faire à la main (détaillés dans docs/INSTALLATION.md) :');
  info('  • Tailscale : activer « HTTPS Certificates » et autoriser « Funnel ».');
  info('  • Portail Discord : activer les Activities et renseigner l’URL Mapping (l’installeur l’affichera à la fin).');
}

// --- Déroulé ---------------------------------------------------------------------------------------

const { token, appId } = await stepDiscord();
values.DISCORD_TOKEN = token;
values.DISCORD_APP_ID = appId;
await stepInvite(token, appId);
await stepSpotify();
await stepActivity(appId);
finished = true;
rl.close();

const template = existsSync(templatePath) ? readFileSync(templatePath, 'utf8') : '';
const backup = existsSync(envPath);
if (backup) copyFileSync(envPath, `${envPath}.bak`);
writeFileSync(envPath, renderEnv(template, values));

console.log(`\n${green(bold('✔ Configuration enregistrée'))} dans ${envPath}${backup ? dim(` (ancienne version : ${envPath}.bak)`) : ''}.`);
if (!inDocker) info(`Démarrer le bot : ${bold('npm run up')} (Docker) ou ${bold('npm start')}.`);
