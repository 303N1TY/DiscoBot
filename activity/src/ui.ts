import { api } from './store';
import type { Ack, PlayerAction } from './types';

export function fmt(sec?: number): string {
  if (sec === undefined || !Number.isFinite(sec)) return '--:--';
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`;
}

export function hex(c?: number): string {
  return c === undefined ? '#8b5cf6' : `#${c.toString(16).padStart(6, '0')}`;
}

export const toastSet: { current?: (t: { text: string; bad?: boolean } | undefined) => void } = {};
let toastTimer: number | undefined;
export function toast(text: string, bad = false): void {
  toastSet.current?.({ text, bad });
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toastSet.current?.(undefined), 4000);
}

export function report(r: Ack): void {
  if (r.error) toast(r.error, true);
  else if (r.reply) toast(r.reply);
}

export async function act(a: PlayerAction): Promise<void> {
  report(await api().act(a));
}

