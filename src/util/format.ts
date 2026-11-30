export function fmtTime(sec?: number): string {
  if (sec === undefined || !Number.isFinite(sec)) return '?:??';
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`;
}

/** « 90 », « 1:30 », « 1:02:03 », « 1m30 », « 2m », « 45s » → secondes. */
export function parseTime(input: string): number | undefined {
  const s = input.trim().toLowerCase();
  if (/^\d+(\.\d+)?$/.test(s)) return Number(s);
  if (/^\d+(:\d{1,2}){1,2}$/.test(s)) return s.split(':').reduce((acc, p) => acc * 60 + Number(p), 0);
  const m = s.match(/^(?:(\d+)h)?\s*(?:(\d+)m(?:in)?)?\s*(?:(\d+)s?)?$/);
  if (m && (m[1] || m[2] || m[3])) return Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
  return undefined;
}

export function progressBar(elapsed: number, total: number | undefined, width = 18): string {
  if (!total || total <= 0) return '🔴 en direct / durée inconnue';
  const ratio = Math.min(1, Math.max(0, elapsed / total));
  const pos = Math.round(ratio * (width - 1));
  return `${'━'.repeat(pos)}●${'─'.repeat(width - 1 - pos)}`;
}

export function truncate(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
}

/** Échappe le markdown Discord (titres contenant *, _, ~, |...). */
export function esc(s: string): string {
  return s.replace(/([*_~`|>\\[\]])/g, '\\$1');
}
