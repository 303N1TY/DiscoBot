export type SourceKind = 'youtube' | 'soundcloud' | 'other';

/**
 * Informations nécessaires pour lire un flux. YouTube refuse désormais les lectures directes
 * de l'URL média par ffmpeg (403) : c'est yt-dlp qui télécharge, à partir du JSON d'extraction
 * mis en cache (--load-info-json), ce qui évite une deuxième extraction.
 */
export interface StreamInfo {
  kind: SourceKind;
  /** Fichier JSON produit par `yt-dlp -J`. */
  infoPath: string;
  /** Sélecteur de format yt-dlp à réutiliser au téléchargement. */
  format: string;
  /** Codec audio tel que rapporté par yt-dlp (opus, mp4a.40.2, mp3...). */
  acodec: string;
  /** Débit moyen de la source en kbps, si connu. */
  abrKbps?: number;
  /** Timestamp (ms) après lequel l'URL média n'est plus valide. */
  expiresAt: number;
}

/** Métadonnées d'un morceau Spotify (API ou embed). */
export interface SpotifyTrack {
  id: string;
  title: string;
  artists: string[];
  durationSec?: number;
  isrc?: string;
}

export interface TrackMeta {
  title: string;
  artist?: string;
  durationSec?: number;
  thumbnail?: string;
}

/** Un élément de la file d'attente. Résolu paresseusement (au préchargement). */
export interface QueueItem {
  id: string;
  requestedBy: string;
  /** Identifiant Discord du demandeur (file équitable, votes, statistiques). Absent pour l'autoplay. */
  requesterId?: string;
  meta: TrackMeta;
  /** Démarrer à cette position (reprise de session, intro coupée, blind test). */
  startAtSec?: number;
  /** URL de page lisible par yt-dlp (YouTube, SoundCloud...). Absente tant qu'un morceau Spotify n'est pas associé. */
  pageUrl?: string;
  /** Morceau Spotify d'origine, à associer à une source lisible. */
  spotify?: SpotifyTrack;
  /** Note d'association Spotify -> source, pour /nowplaying. */
  matchInfo?: string;
  stream?: StreamInfo;
}

export interface Loudness {
  /** Loudness intégrée (LUFS). */
  integrated: number;
  /** Pic réel (dBTP). */
  truePeak: number;
}
