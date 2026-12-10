import { describe, expect, it } from 'vitest';
import { buildFfmpegArgs, decide, normalizationGain, pickBitrateKbps } from '../src/audio/pipeline.js';
import { parseLoudnormOutput } from '../src/audio/loudness.js';

describe('decide', () => {
  const base = { volume: 1, targetLufs: -14 } as const;
  const modern = { integrated: -9, truePeak: -0.5 }; // master actuel typique
  const quiet = { integrated: -19, truePeak: -6 }; // vieux master
  const loud = { integrated: -5, truePeak: 0.8 }; // très compressé

  it('transmet Opus tel quel à 100 % sans loudness connue', () => {
    expect(decide({ ...base, acodec: 'opus', qualityMode: 'auto' }).mode).toBe('copy');
  });
  it('ré-encode une source AAC', () => {
    const d = decide({ ...base, acodec: 'mp4a.40.2', qualityMode: 'auto' });
    expect(d.mode).toBe('encode');
    expect(d.gainDb).toBe(0);
  });
  it('auto : un master actuel reste en transmission directe', () => {
    expect(decide({ ...base, acodec: 'opus', qualityMode: 'auto', loudness: modern }).mode).toBe('copy');
  });
  it('auto : un vieux master calme est remonté', () => {
    const d = decide({ ...base, acodec: 'opus', qualityMode: 'auto', loudness: quiet });
    expect(d).toMatchObject({ mode: 'encode', gainDb: 5 }); // plafonné par le pic (−6 → −1)
  });
  it('auto : un master très fort est baissé', () => {
    expect(decide({ ...base, acodec: 'opus', qualityMode: 'auto', loudness: loud }).gainDb).toBe(-6);
  });
  it('auto : une source AAC (ré-encodée de toute façon) est corrigée même pour un petit écart', () => {
    expect(decide({ ...base, acodec: 'mp4a.40.2', qualityMode: 'auto', loudness: modern }).gainDb).toBe(-2);
  });
  it('normalized : vise la cible stricte', () => {
    expect(decide({ ...base, acodec: 'opus', qualityMode: 'normalized', loudness: modern })).toMatchObject({ mode: 'encode', gainDb: -5 });
  });
  it('pure : jamais de normalisation', () => {
    expect(decide({ ...base, acodec: 'opus', qualityMode: 'pure', loudness: loud }).mode).toBe('copy');
  });
  it('volume ≠ 100 % force le ré-encodage et cumule les gains', () => {
    const d = decide({ ...base, acodec: 'opus', volume: 0.5, qualityMode: 'normalized', loudness: { integrated: -11, truePeak: -2 } });
    expect(d.mode).toBe('encode');
    expect(d.gainDb).toBeCloseTo(-9, 1);
  });
});

describe('normalizationGain', () => {
  it('vise la cible', () => {
    expect(normalizationGain({ integrated: -8, truePeak: 0.5 }, -14)).toBe(-6);
  });
  it('plafonne le gain par le pic réel', () => {
    expect(normalizationGain({ integrated: -20, truePeak: -3 }, -14)).toBe(2);
  });
  it('limite le gain maximal', () => {
    expect(normalizationGain({ integrated: -40, truePeak: -30 }, -14)).toBe(10);
  });
});

describe('pickBitrateKbps', () => {
  it('auto : plancher à 128 kbps sur un salon à 64 kbps', () => {
    expect(pickBitrateKbps({ guildKbps: 0, channelBitrate: 64000 })).toBe(128);
  });
  it('auto : suit un salon boosté', () => {
    expect(pickBitrateKbps({ guildKbps: 0, channelBitrate: 384000 })).toBe(384);
  });
  it('réglage serveur borné', () => {
    expect(pickBitrateKbps({ guildKbps: 1000, channelBitrate: 64000 })).toBe(384);
    expect(pickBitrateKbps({ guildKbps: 8, channelBitrate: 64000 })).toBe(64);
  });
});

describe('buildFfmpegArgs', () => {
  const base = { input: 'https://example.com/a.webm', headers: { 'User-Agent': 'x' }, bitrateKbps: 256 };
  it('copy : aucun encodeur, sortie Ogg', () => {
    const a = buildFfmpegArgs({ ...base, decision: { mode: 'copy', gainDb: 0, reason: '' } });
    expect(a).toContain('copy');
    expect(a).not.toContain('libopus');
    expect(a.slice(-3)).toEqual(['-flush_packets', '1', 'pipe:1'].slice(-3));
    expect(a[a.indexOf('-f') + 1]).toBe('ogg');
    expect(a).not.toContain('-af');
  });
  it('encode : libopus haute qualité, gain et débit', () => {
    const a = buildFfmpegArgs({ ...base, seekSec: 12.5, decision: { mode: 'encode', gainDb: -4, reason: '' } });
    expect(a).toEqual(expect.arrayContaining(['libopus', '256k', 'audio', '10', '20']));
    expect(a[a.indexOf('-af') + 1]).toBe('volume=-4dB');
    expect(a[a.indexOf('-ss') + 1]).toBe('12.500');
    expect(a.indexOf('-ss')).toBeLessThan(a.indexOf('-i'));
  });
  it('copy : seek après -i, au paquet près (pas de pré-roll joué)', () => {
    const a = buildFfmpegArgs({ ...base, seekSec: 100, decision: { mode: 'copy', gainDb: 0, reason: '' } });
    expect(a[a.indexOf('-ss') + 1]).toBe('100.000');
    expect(a.indexOf('-ss')).toBeGreaterThan(a.indexOf('-i'));
    expect(a.indexOf('-ss')).toBeLessThan(a.indexOf('-c:a'));
  });
  it('gain positif : ajoute un limiteur', () => {
    const a = buildFfmpegArgs({ ...base, decision: { mode: 'encode', gainDb: 3, reason: '' } });
    expect(a[a.indexOf('-af') + 1]).toContain('alimiter');
  });
  it('pipe : pas de -nostdin (stdin = flux yt-dlp)', () => {
    const a = buildFfmpegArgs({ ...base, input: 'pipe:0', decision: { mode: 'copy', gainDb: 0, reason: '' } });
    expect(a).not.toContain('-nostdin');
    expect(a[a.indexOf('-i') + 1]).toBe('pipe:0');
  });
  it('fichier local : pas d’options HTTP', () => {
    const a = buildFfmpegArgs({ ...base, input: 'C:/music/a.ogg', decision: { mode: 'copy', gainDb: 0, reason: '' } });
    expect(a).not.toContain('-reconnect');
    expect(a).not.toContain('-headers');
  });
});

describe('parseLoudnormOutput', () => {
  it('lit le JSON de loudnorm', () => {
    const stderr = `size=N/A time=00:03:00\n[Parsed_loudnorm_0 @ 0x1]\n{\n\t"input_i" : "-9.12",\n\t"input_tp" : "0.40",\n\t"input_lra" : "5.10"\n}\n`;
    expect(parseLoudnormOutput(stderr)).toEqual({ integrated: -9.12, truePeak: 0.4 });
  });
  it('retourne undefined sur une sortie invalide', () => {
    expect(parseLoudnormOutput('nothing here')).toBeUndefined();
  });
});
