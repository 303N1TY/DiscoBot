/**
 * Banc qualité, hors Discord :  npm run bench -- <lien> [débit_kbps]
 *
 * Le serveur vocal de Discord relaie les paquets Opus sans les toucher : le fichier Ogg que
 * produit notre chaîne est exactement ce que reçoivent les auditeurs. On compare :
 *   - ours-copy     : notre mode « transmission directe » (si source Opus)
 *   - ours-encode   : notre mode « encodage unique » au débit choisi
 *   - classic-64k/96k : chaîne typique d'un bot (décodage puis ré-encodage au débit du salon)
 * L'erreur résiduelle est un indicateur de fidélité au signal (type rapport signal/bruit),
 * pas une note perceptive.
 * Sorties dans bench-out/ : .ogg, spectrogrammes .png, rapport.md
 */
import { execFile } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { buildFfmpegArgs, decide, isOpus } from '../src/audio/pipeline.js';
import { config } from '../src/config.js';
import { downloadArgs, probe } from '../src/sources/ytdlp.js';

const exec = promisify(execFile);
const [url, kbpsArg] = process.argv.slice(2);
if (!url) {
  console.error('Usage : npm run bench -- <lien> [débit_kbps]');
  process.exit(1);
}
const kbps = Number(kbpsArg ?? 256);
const out = resolve('bench-out');
mkdirSync(out, { recursive: true });
const big = { maxBuffer: 128 * 1024 * 1024 };
const ff = (args: string[]) => exec(config.ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-y', ...args], big);

console.log('Résolution…');
const p = await probe(url);
const s = p.stream;
console.log(`${p.meta.title} — source ${s.acodec} ${s.abrKbps ?? '?'} kbps (format ${s.format})`);

// Téléchargement de la source exacte (mêmes octets que ceux envoyés à ffmpeg par le bot).
const sourceFile = join(out, 'source.bin');
const dl = downloadArgs(s);
dl.splice(dl.indexOf('-o'), 2, '-o', sourceFile, '--force-overwrites');
await exec(config.ytdlpPath, dl, big);

const T = ['-t', '60']; // une minute suffit pour comparer
/** Notre chaîne, appliquée au fichier source au lieu du tube yt-dlp. */
const ours = (decision: Parameters<typeof buildFfmpegArgs>[0]['decision'], file: string) => {
  const a = buildFfmpegArgs({ input: sourceFile, decision, bitrateKbps: kbps });
  a.splice(a.indexOf('-i') + 2, 0, ...T);
  a.splice(a.length - 1, 1, file);
  return ff(a.filter((x, k, arr) => !(x === '-hide_banner' || (x === '-loglevel' && arr[k + 1] === 'error') || (x === 'error' && arr[k - 1] === '-loglevel'))));
};

const files: Record<string, string> = {};
if (isOpus(s.acodec)) {
  files['ours-copy'] = join(out, 'ours-copy.ogg');
  await ours(decide({ acodec: s.acodec, volume: 1, qualityMode: 'pure', targetLufs: -14 }), files['ours-copy']);
}
files['ours-encode'] = join(out, `ours-encode-${kbps}k.ogg`);
await ours({ mode: 'encode', gainDb: 0, reason: '' }, files['ours-encode']);
files['classic-64k'] = join(out, 'classic-64k.ogg');
// Même encodeur et même profil « audio » que Lavalink / discord.js : seul le débit diffère.
await ff(['-i', sourceFile, ...T, '-map', '0:a:0', '-c:a', 'libopus', '-b:a', '64k', '-application', 'audio', files['classic-64k']]);
files['classic-96k'] = join(out, 'classic-96k.ogg');
await ff(['-i', sourceFile, ...T, '-map', '0:a:0', '-c:a', 'libopus', '-b:a', '96k', '-application', 'audio', files['classic-96k']]);

async function probeJson(file: string, entries: string): Promise<string> {
  const { stdout } = await exec('ffprobe', ['-v', 'error', '-select_streams', 'a:0', ...entries.split(' '), '-of', 'csv=p=0', file], big);
  return stdout.trim();
}
/** Empreinte de chaque paquet (sans décodage) sur les 30 premières secondes. */
async function packetHashes(file: string): Promise<string[]> {
  const { stdout } = await exec(config.ffmpegPath, ['-loglevel', 'error', '-i', file, '-t', '30', '-map', '0:a:0', '-c:a', 'copy', '-f', 'framemd5', '-'], big);
  return stdout.split(/\r?\n/).filter((l) => l && !l.startsWith('#')).map((l) => l.split(',').pop()!.trim());
}
/** Erreur résiduelle : niveau moyen de (source − sortie). Plus c'est bas, plus c'est fidèle. */
async function residualDb(file: string): Promise<string> {
  const fmt = 'aformat=sample_fmts=dbl:sample_rates=48000:channel_layouts=stereo';
  const { stderr } = await exec(
    config.ffmpegPath,
    [
      '-hide_banner', '-i', sourceFile, '-i', file, '-filter_complex',
      `[0:a]atrim=0:60,${fmt}[a];[1:a]atrim=0:60,${fmt},volume=-1[b];[a][b]amix=inputs=2:normalize=0,volumedetect`,
      '-f', 'null', '-',
    ],
    big,
  );
  const m = stderr.match(/mean_volume:\s*(-?[\d.]+|-inf) dB/);
  return !m || m[1] === '-inf' ? 'nulle (identique)' : `${m[1]} dB`;
}

const report: string[] = [
  `# Banc qualité — ${p.meta.title}`,
  `Source : ${s.acodec} ${s.abrKbps ?? '?'} kbps (format ${s.format})`,
  '',
  '| Chaîne | Débit | Trame | Erreur résiduelle (plus bas = mieux) | Paquets = source |',
  '|---|---|---|---|---|',
];
await ff(['-i', sourceFile, ...T, '-lavfi', 'showspectrumpic=s=1200x500:legend=1:scale=log', join(out, 'source.png')]);

for (const [name, file] of Object.entries(files)) {
  await ff(['-i', file, '-lavfi', 'showspectrumpic=s=1200x500:legend=1:scale=log', join(out, `${name}.png`)]);
  const br = Math.round(Number(await probeJson(file, '-show_entries format=bit_rate')) / 1000);
  const frames = new Set(
    (await probeJson(file, '-show_entries packet=duration_time -read_intervals %+5')).split(/\r?\n/).filter(Boolean).map((d) => `${(Number(d) * 1000).toFixed(0)} ms`),
  );
  let identical = '—';
  if (name === 'ours-copy') {
    const [a, b] = await Promise.all([packetHashes(sourceFile), packetHashes(file)]);
    const n = Math.min(a.length, b.length);
    identical = n > 0 && a.slice(0, n).every((x, k) => x === b[k]) ? `oui (${n} paquets bit à bit)` : 'NON';
  }
  report.push(`| ${name} | ${br} kbps | ${[...frames].join(', ')} | ${await residualDb(file)} | ${identical} |`);
}

report.push('', `Spectrogrammes : ${out}\\*.png`);
const reportFile = join(out, 'rapport.md');
writeFileSync(reportFile, report.join('\n') + '\n');
console.log(report.join('\n'));
