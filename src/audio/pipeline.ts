/**
 * Décision de la chaîne audio + construction des arguments ffmpeg. Fonctions pures, testées.
 *
 *  A) copy   : la source est déjà en Opus => paquets transmis tels quels (aucune perte ajoutée).
 *  B) encode : un seul encodage libopus haute qualité (AAC SoundCloud, gain, volume ≠ 100 %).
 */
import type { QualityMode } from '../config.js';
import type { Loudness } from '../types.js';

export type PipelineMode = 'copy' | 'encode';

/**
 * Mode auto : la plupart des masters actuels sont entre −7 et −11 LUFS. On ne corrige que les
 * écarts nettement audibles autour de −11 LUFS, pour garder la transmission directe le plus souvent.
 */
export const AUTO_TARGET_LUFS = -11;
export const AUTO_GAIN_TOLERANCE_DB = 4;
/** Plafond du pic réel après gain, pour éviter la saturation. */
export const TRUE_PEAK_CEILING_DB = -1;
export const MAX_BOOST_DB = 10;

export const MIN_BITRATE_KBPS = 64;
export const MAX_BITRATE_KBPS = 384;
/** En mode auto, on n'envoie jamais moins que ça, même si le salon est à 64 kbps. */
export const AUTO_FLOOR_KBPS = 128;

/** Gain de normalisation (dB) pour atteindre la cible, plafonné par le pic réel. */
export function normalizationGain(l: Loudness, targetLufs: number): number {
  const wanted = targetLufs - l.integrated;
  const headroom = TRUE_PEAK_CEILING_DB - l.truePeak;
  const gain = Math.min(wanted, headroom, MAX_BOOST_DB);
  return Math.round(gain * 10) / 10;
}

export interface DecisionInput {
  acodec: string;
  /** Volume utilisateur, 1 = 100 %. */
  volume: number;
  qualityMode: QualityMode;
  /** Loudness mesurée, undefined si pas encore connue (première écoute). */
  loudness?: Loudness;
  /** Cible du mode normalized (LUFS). */
  targetLufs: number;
}

export interface Decision {
  mode: PipelineMode;
  /** Gain total à appliquer (normalisation + volume), en dB. */
  gainDb: number;
  reason: string;
}

export function isOpus(acodec: string): boolean {
  return acodec.toLowerCase().startsWith('opus');
}

export function volumeToDb(volume: number): number {
  return volume <= 0 ? -100 : 20 * Math.log10(volume);
}

export function decide(i: DecisionInput): Decision {
  const volDb = volumeToDb(i.volume);
  const opus = isOpus(i.acodec);
  let normDb = 0;
  if (i.loudness && i.qualityMode === 'normalized') {
    normDb = normalizationGain(i.loudness, i.targetLufs);
  } else if (i.loudness && i.qualityMode === 'auto') {
    normDb = normalizationGain(i.loudness, AUTO_TARGET_LUFS);
    // Source Opus : un écart modéré ne justifie pas de perdre la transmission directe.
    // Autre codec : on ré-encode de toute façon, autant corriger.
    if (opus && Math.abs(normDb) < AUTO_GAIN_TOLERANCE_DB) normDb = 0;
  }
  const gainDb = Math.round((normDb + volDb) * 10) / 10;

  if (opus && gainDb === 0) {
    return { mode: 'copy', gainDb: 0, reason: 'Opus natif transmis sans ré-encodage' };
  }
  const why = !opus ? `source ${i.acodec}` : normDb !== 0 ? `normalisation ${fmtDb(normDb)}` : `volume ${Math.round(i.volume * 100)}%`;
  return { mode: 'encode', gainDb, reason: `ré-encodage unique (${why})` };
}

function fmtDb(db: number): string {
  return `${db > 0 ? '+' : ''}${db.toFixed(1)} dB`;
}

/** Débit d'encodage : réglage du serveur s'il existe, sinon celui du salon (avec un plancher). */
export function pickBitrateKbps(opts: { guildKbps: number; channelBitrate?: number | null }): number {
  const clamp = (k: number) => Math.max(MIN_BITRATE_KBPS, Math.min(MAX_BITRATE_KBPS, Math.round(k)));
  if (opts.guildKbps > 0) return clamp(opts.guildKbps);
  const channelKbps = opts.channelBitrate ? opts.channelBitrate / 1000 : 0;
  return clamp(Math.max(channelKbps, AUTO_FLOOR_KBPS));
}

export interface FfmpegInput {
  /** `pipe:0` (flux de yt-dlp), un fichier local ou une URL HTTP. */
  input: string;
  headers?: Record<string, string>;
  seekSec?: number;
  decision: Decision;
  bitrateKbps: number;
}

export function buildFfmpegArgs(i: FfmpegInput): string[] {
  const args = ['-hide_banner', '-loglevel', 'error'];
  const fromPipe = i.input.startsWith('pipe:');
  if (!fromPipe) args.push('-nostdin');
  if (/^https?:/i.test(i.input)) {
    args.push('-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_on_network_error', '1', '-reconnect_delay_max', '5');
    const headers = Object.entries(i.headers ?? {})
      .map(([k, v]) => `${k}: ${v}\r\n`)
      .join('');
    if (headers) args.push('-headers', headers);
  }
  const seek = i.seekSec && i.seekSec > 0 ? ['-ss', i.seekSec.toFixed(3)] : [];
  // Encodage : seek avant -i (rapide, exact après décodage).
  // Copie : seek après -i. Avant -i, ffmpeg repart du point d'index précédent (jusqu'à ~10 s en WebM) et garde
  // ce pré-roll avec des timestamps négatifs ; Discord joue les paquets bruts, donc on l'entendrait.
  if (i.decision.mode !== 'copy') args.push(...seek);
  args.push('-i', i.input, '-vn', '-sn', '-dn', '-map', '0:a:0');
  if (i.decision.mode === 'copy') args.push(...seek);

  if (i.decision.mode === 'copy') {
    args.push('-c:a', 'copy');
  } else {
    const filters: string[] = [];
    if (i.decision.gainDb !== 0) filters.push(`volume=${i.decision.gainDb}dB`);
    // Un gain positif (volume > 100 %) peut saturer : limiteur transparent en sécurité.
    if (i.decision.gainDb > 0) filters.push('alimiter=limit=0.95:level=0');
    if (filters.length) args.push('-af', filters.join(','));
    args.push(
      '-c:a', 'libopus',
      '-b:a', `${i.bitrateKbps}k`,
      '-vbr', 'on',
      '-compression_level', '10',
      '-application', 'audio',
      '-frame_duration', '20',
      '-ar', '48000',
      '-ac', '2',
    );
  }
  // Ogg Opus => @discordjs/voice démultiplexe sans décoder (StreamType.OggOpus).
  args.push('-f', 'ogg', '-flush_packets', '1', 'pipe:1');
  return args;
}
