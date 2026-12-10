import { afterEach, describe, expect, it, vi } from 'vitest';

/** config.ts lit process.env à l'import : on recharge le module après chaque modification. */
async function loadConfig(env: Record<string, string>) {
  vi.resetModules();
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
  return import('../src/config.js');
}

afterEach(() => vi.unstubAllEnvs());

describe('config', () => {
  it('applique les valeurs par défaut', async () => {
    const { config } = await loadConfig({ DEFAULT_BITRATE_KBPS: '', TARGET_LUFS: '', DEFAULT_QUALITY_MODE: '', ACTIVITY_PORT: '' });
    expect(config.audio).toEqual({ defaultBitrateKbps: 0, targetLufs: -14, defaultMode: 'auto' });
    expect(config.activity.port).toBe(8787);
  });

  it('ignore les espaces et traite une valeur vide comme absente', async () => {
    const { config } = await loadConfig({ DEV_GUILD_ID: '   ', FFMPEG_PATH: '  /usr/bin/ffmpeg ' });
    expect(config.devGuildId).toBeUndefined();
    expect(config.ffmpegPath).toBe('/usr/bin/ffmpeg');
  });

  it('refuse un nombre invalide', async () => {
    await expect(loadConfig({ TARGET_LUFS: 'fort' })).rejects.toThrow(/TARGET_LUFS/);
  });

  it('refuse un mode de qualité inconnu', async () => {
    await expect(loadConfig({ DEFAULT_QUALITY_MODE: 'max' })).rejects.toThrow(/DEFAULT_QUALITY_MODE/);
  });

  it('requireDiscord exige le token et l’app id', async () => {
    const off = await loadConfig({ DISCORD_TOKEN: '', DISCORD_APP_ID: '' });
    expect(() => off.requireDiscord()).toThrow(/DISCORD_TOKEN/);
    const on = await loadConfig({ DISCORD_TOKEN: 't', DISCORD_APP_ID: 'a' });
    expect(on.requireDiscord()).toEqual({ token: 't', appId: 'a' });
  });

  it('active l’Activity seulement avec le secret OAuth2 et l’app id', async () => {
    expect((await loadConfig({ DISCORD_CLIENT_SECRET: '', DISCORD_APP_ID: 'a' })).activityEnabled()).toBe(false);
    expect((await loadConfig({ DISCORD_CLIENT_SECRET: 's', DISCORD_APP_ID: 'a' })).activityEnabled()).toBe(true);
  });
});
