/** Couleur d'accent d'une pochette : ffmpeg la réduit à 24×24 px, on choisit la teinte la plus présente. */
import { spawn } from 'node:child_process';
import { config } from '../config.js';

const SIZE = 24;
const cache = new Map<string, number | undefined>();

/** RGB (0-255) → HSV (h 0-360, s/v 0-1). */
function hsv(r: number, g: number, b: number): [number, number, number] {
  const max = Math.max(r, g, b) / 255;
  const min = Math.min(r, g, b) / 255;
  const d = max - min;
  let h = 0;
  if (d > 0) {
    const [R, G, B] = [r / 255, g / 255, b / 255];
    if (max === R) h = 60 * (((G - B) / d) % 6);
    else if (max === G) h = 60 * ((B - R) / d + 2);
    else h = 60 * ((R - G) / d + 4);
  }
  return [(h + 360) % 360, max === 0 ? 0 : d / max, max];
}

function fromHsv(h: number, s: number, v: number): number {
  const c = v * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = v - c;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return (Math.round((r + m) * 255) << 16) | (Math.round((g + m) * 255) << 8) | Math.round((b + m) * 255);
}

/**
 * Teinte dominante parmi les pixels colorés (pondérés par saturation × luminosité),
 * ramenée à une luminosité lisible sur fond sombre comme clair. undefined si l'image est grise.
 */
export function pickAccent(rgb: Uint8Array): number | undefined {
  const BINS = 18;
  const weight = new Array<number>(BINS).fill(0);
  const sumS = new Array<number>(BINS).fill(0);
  const sumH = new Array<number>(BINS).fill(0);
  for (let i = 0; i + 2 < rgb.length; i += 3) {
    const [h, s, v] = hsv(rgb[i]!, rgb[i + 1]!, rgb[i + 2]!);
    if (s < 0.25 || v < 0.2) continue;
    const w = s * v;
    const bin = Math.floor(h / (360 / BINS)) % BINS;
    weight[bin]! += w;
    sumS[bin]! += s * w;
    sumH[bin]! += h * w;
  }
  let best = -1;
  for (let k = 0; k < BINS; k++) if (best < 0 || weight[k]! > weight[best]!) best = k;
  const total = weight.reduce((a, b) => a + b, 0);
  // Moins de ~4 % de pixels vraiment colorés : pochette noir et blanc.
  if (best < 0 || total < (rgb.length / 3) * 0.04) return undefined;
  const w = weight[best]!;
  return fromHsv(sumH[best]! / w, Math.min(0.85, Math.max(0.45, sumS[best]! / w)), 0.9);
}

function decode(url: string): Promise<Uint8Array | undefined> {
  return new Promise((resolve) => {
    const ff = spawn(
      config.ffmpegPath,
      ['-v', 'error', '-i', url, '-frames:v', '1', '-vf', `scale=${SIZE}:${SIZE}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'],
      { stdio: ['ignore', 'pipe', 'ignore'] },
    );
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => ff.kill('SIGKILL'), 8000);
    ff.stdout.on('data', (c: Buffer) => chunks.push(c));
    ff.on('error', () => resolve(undefined));
    ff.on('close', (code) => {
      clearTimeout(timer);
      const buf = Buffer.concat(chunks);
      resolve(code === 0 && buf.length >= SIZE * SIZE * 3 ? new Uint8Array(buf) : undefined);
    });
  });
}

export async function accentColor(url: string | undefined): Promise<number | undefined> {
  if (!url) return undefined;
  if (cache.has(url)) return cache.get(url);
  const px = await decode(url);
  const c = px ? pickAccent(px) : undefined;
  if (cache.size > 500) cache.clear();
  cache.set(url, c);
  return c;
}

/** Version atténuée d'une couleur (lecteur en pause). */
export function dim(color: number): number {
  const r = (color >> 16) & 255;
  const g = (color >> 8) & 255;
  const b = color & 255;
  const grey = 0x80;
  const mix = (c: number) => Math.round(c * 0.45 + grey * 0.55);
  return (mix(r) << 16) | (mix(g) << 8) | mix(b);
}
