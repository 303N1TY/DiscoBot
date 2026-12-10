import { config as loadEnv } from 'dotenv';
import { resolve } from 'node:path';

loadEnv({ quiet: true });

export type QualityMode = 'auto' | 'pure' | 'normalized';

/** Chemin absolu (yt-dlp peut tourner depuis un autre dossier courant). */
const absPath = (p: string | undefined): string | undefined => (p ? resolve(p) : undefined);

function str(name: string): string | undefined {
  const v = process.env[name]?.trim();
  return v ? v : undefined;
}

function num(name: string, fallback: number): number {
  const v = str(name);
  if (v === undefined) return fallback;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`${name} doit être un nombre (reçu "${v}")`);
  return n;
}

function mode(name: string): QualityMode {
  const v = str(name) ?? 'auto';
  if (v !== 'auto' && v !== 'pure' && v !== 'normalized') {
    throw new Error(`${name} doit valoir auto, pure ou normalized (reçu "${v}")`);
  }
  return v;
}

export const config = {
  discordToken: str('DISCORD_TOKEN'),
  discordAppId: str('DISCORD_APP_ID'),
  devGuildId: str('DEV_GUILD_ID'),
  spotify: {
    clientId: str('SPOTIFY_CLIENT_ID'),
    clientSecret: str('SPOTIFY_CLIENT_SECRET'),
  },
  cookies: {
    soundcloud: absPath(str('SOUNDCLOUD_COOKIES')),
    youtube: absPath(str('YOUTUBE_COOKIES')),
  },
  audio: {
    defaultBitrateKbps: num('DEFAULT_BITRATE_KBPS', 0),
    targetLufs: num('TARGET_LUFS', -14),
    defaultMode: mode('DEFAULT_QUALITY_MODE'),
  },
  ffmpegPath: str('FFMPEG_PATH') ?? 'ffmpeg',
  ytdlpPath: str('YTDLP_PATH') ?? 'yt-dlp',
  dataDir: resolve(str('DATA_DIR') ?? './data'),
  /** Taille max du cache de fichiers audio (Mo), 0 = désactivé. */
  audioCacheMb: num('AUDIO_CACHE_MB', 3000),
  /** Python avec beat_this + librosa (analyse tempo/tonalité) ; absent = analyse désactivée. */
  analysisPython: str('ANALYSIS_PYTHON'),
  analysisScript: absPath(str('ANALYSIS_SCRIPT')),
  /** Séparation voix / instrumental (demucs) : active avec l'analyse, sauf STEMS=0. */
  stems: str('STEMS') !== '0',
  stemsScript: absPath(str('STEMS_SCRIPT')),
  activity: {
    /** Secret OAuth2 de l'application : sans lui, l'Activity est désactivée. */
    clientSecret: str('DISCORD_CLIENT_SECRET'),
    port: num('ACTIVITY_PORT', 8787),
    /** Dossier du front compilé (activity/dist). */
    staticDir: resolve(str('ACTIVITY_DIST') ?? './activity/dist'),
  },
};

export function requireDiscord(): { token: string; appId: string } {
  if (!config.discordToken || !config.discordAppId) {
    throw new Error('DISCORD_TOKEN et DISCORD_APP_ID sont requis (voir .env.example)');
  }
  return { token: config.discordToken, appId: config.discordAppId };
}

/** L'écran du lecteur (Activity Discord) n'est servi que si le secret OAuth2 est fourni. */
export function activityEnabled(): boolean {
  return Boolean(config.activity.clientSecret && config.discordAppId);
}
