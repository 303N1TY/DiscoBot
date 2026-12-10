/**
 * Cache de fichiers audio sources, sans transcodage (le conteneur d'origine est gardé tel quel).
 * Sert la lecture (seek local, pas de nouvel appel à yt-dlp), la mesure de loudness et, plus tard,
 * l'analyse (tempo, temps forts) et les transitions. Éviction LRU sur la date de dernier accès (mtime).
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { config } from '../config.js';
import { downloadArgs } from '../sources/ytdlp.js';
import type { StreamInfo } from '../types.js';
import { analyzeTrack } from './analysis.js';

const dir = () => join(config.dataDir, 'audio');
const inFlight = new Map<string, Promise<string | undefined>>();

export interface CacheEntry {
  name: string;
  size: number;
  /** Dernier accès (ms). */
  mtimeMs: number;
}

/** Nom de fichier stable pour une page : hash de l'URL + extension du conteneur source. */
export function cacheFileName(pageUrl: string, acodec: string): string {
  const hash = createHash('sha1').update(pageUrl).digest('hex');
  return `${hash}.${containerExt(acodec)}`;
}

/** Extension du conteneur tel que yt-dlp le livre (Opus YouTube = WebM, AAC = M4A). */
export function containerExt(acodec: string): string {
  const c = acodec.toLowerCase();
  if (c.startsWith('opus')) return 'webm';
  if (c.startsWith('mp4a') || c === 'aac') return 'm4a';
  if (c === 'mp3') return 'mp3';
  return 'audio';
}

/** Fichiers à supprimer pour repasser sous `maxBytes`, les moins récemment utilisés d'abord. */
export function planEviction(entries: CacheEntry[], maxBytes: number): string[] {
  let total = entries.reduce((n, e) => n + e.size, 0);
  const out: string[] = [];
  for (const e of [...entries].sort((a, b) => a.mtimeMs - b.mtimeMs)) {
    if (total <= maxBytes) break;
    out.push(e.name);
    total -= e.size;
  }
  return out;
}

export function cacheEnabled(): boolean {
  return config.audioCacheMb > 0;
}

/** Chemin du fichier en cache s'il est complet ; marque l'accès pour le LRU. */
export function cachedFile(pageUrl: string, acodec: string): string | undefined {
  if (!cacheEnabled()) return undefined;
  const p = join(dir(), cacheFileName(pageUrl, acodec));
  if (!existsSync(p)) return undefined;
  try {
    const now = new Date();
    utimesSync(p, now, now);
  } catch {
    /* lecture seule : sans importance */
  }
  return p;
}

/**
 * Télécharge la source dans le cache (une seule fois même si plusieurs appels se croisent).
 * Résout le chemin du fichier, ou undefined si le cache est désactivé ou le téléchargement a échoué.
 */
/**
 * Tempo, temps forts, tonalité : en arrière-plan, une analyse à la fois. Une erreur est journalisée, jamais avalée.
 * `urgent` : morceau en cours ou suivant, analysé avant les autres.
 */
export function startAnalysis(pageUrl: string, file: string, urgent = false): void {
  try {
    void analyzeTrack(pageUrl, file, { urgent }).catch((e: Error) => console.warn(`[dj] analyse interrompue (${pageUrl}) : ${e.message}`));
  } catch (e) {
    console.warn(`[dj] analyse non lancée (${pageUrl}) : ${(e as Error).message}`);
  }
}

export function ensureCached(pageUrl: string, stream: StreamInfo): Promise<string | undefined> {
  if (!cacheEnabled()) return Promise.resolve(undefined);
  const hit = cachedFile(pageUrl, stream.acodec);
  if (hit) {
    startAnalysis(pageUrl, hit);
    return Promise.resolve(hit);
  }
  const pending = inFlight.get(pageUrl);
  if (pending) return pending;

  mkdirSync(dir(), { recursive: true });
  const final = join(dir(), cacheFileName(pageUrl, stream.acodec));
  const part = `${final}.part`;
  const p = new Promise<string | undefined>((resolve) => {
    // Sortie dans un fichier : on remplace `-o -` par le .part, yt-dlp ne doit rien renommer lui-même.
    const args = downloadArgs(stream).map((a) => (a === '-' ? part : a));
    const dl = spawn(config.ytdlpPath, ['--no-part', ...args], { windowsHide: true });
    const timer = setTimeout(() => dl.kill(), 5 * 60_000);
    dl.on('error', () => resolve(undefined));
    dl.on('close', (code) => {
      clearTimeout(timer);
      try {
        if (code === 0 && existsSync(part) && statSync(part).size > 0) {
          renameSync(part, final);
        } else {
          if (existsSync(part)) unlinkSync(part);
          return resolve(undefined);
        }
      } catch (e) {
        console.warn(`[cache] fichier impossible à finaliser (${pageUrl}) : ${(e as Error).message}`);
        return resolve(undefined);
      }
      try {
        pruneAudioCache();
      } catch (e) {
        console.warn(`[cache] nettoyage impossible : ${(e as Error).message}`);
      }
      startAnalysis(pageUrl, final);
      resolve(final);
      resolve(undefined);
    });
  }).finally(() => inFlight.delete(pageUrl));

  inFlight.set(pageUrl, p);
  return p;
}

/** Applique la limite de taille (et supprime les .part orphelins au démarrage). */
export function pruneAudioCache(opts: { orphans?: boolean } = {}): void {
  const d = dir();
  if (!existsSync(d)) return;
  const entries: CacheEntry[] = [];
  for (const name of readdirSync(d)) {
    const p = join(d, name);
    try {
      if (name.endsWith('.part')) {
        if (opts.orphans) unlinkSync(p);
        continue;
      }
      const s = statSync(p);
      entries.push({ name, size: s.size, mtimeMs: s.mtimeMs });
    } catch {
      /* ignore */
    }
  }
  for (const name of planEviction(entries, config.audioCacheMb * 1024 * 1024)) {
    try {
      unlinkSync(join(d, name));
    } catch {
      /* ignore */
    }
  }
}
