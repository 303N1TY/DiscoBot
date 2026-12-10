/** Réactions horodatées : barre d'emojis, repères sur la progression, rejeu aux écoutes suivantes. */
import { useEffect, useRef, useState } from 'preact/hooks';
import { api, getState, onFloat, positionNow, spawnFloat, type Float } from './store';
import { REACTIONS, type ReactionView } from './types';

function ago(t: number): string {
  const d = Math.floor((Date.now() - t) / 86_400_000);
  if (d < 1) return 'aujourd’hui';
  if (d === 1) return 'hier';
  if (d < 30) return `il y a ${d} j`;
  const m = Math.floor(d / 30);
  return m < 12 ? `il y a ${m} mois` : `il y a ${Math.floor(m / 12)} an${m >= 24 ? 's' : ''}`;
}

export function ReactionBar() {
  const [cool, setCool] = useState(false);
  return (
    <fieldset class="react-bar" aria-label="Réagir à ce moment du morceau">
      {REACTIONS.map((e) => (
        <button type="button"
          key={e}
          class="react"
          disabled={cool}
          title="Réagir à ce moment (rejoué aux prochaines écoutes)"
          onClick={() => {
            api().react(e, positionNow());
            setCool(true);
            setTimeout(() => setCool(false), 700);
          }}
        >
          {e}
        </button>
      ))}
    </fieldset>
  );
}

/** Repères au-dessus de la barre de progression : l'emoji le plus fréquent par tranche de 2 %. */
export function Markers({ list, dur }: { list: ReactionView[]; dur?: number }) {
  if (!dur || !list.length) return null;
  const buckets = new Map<number, Map<string, number>>();
  for (const r of list) {
    const b = Math.min(49, Math.floor((r.atSec / dur) * 50));
    const m = buckets.get(b) ?? new Map<string, number>();
    m.set(r.emoji, (m.get(r.emoji) ?? 0) + 1);
    buckets.set(b, m);
  }
  return (
    <div class="markers">
      {[...buckets.entries()].map(([b, m]) => {
        const [emoji, n] = [...m.entries()].sort((x, y) => y[1] - x[1])[0]!;
        const total = [...m.values()].reduce((a, v) => a + v, 0);
        return (
          <span key={b} class="mk" style={{ left: `${(b + 0.5) * 2}%`, fontSize: `${Math.min(20, 11 + total * 2)}px` }} title={`${total} réaction${total > 1 ? 's' : ''}`}>
            {emoji}
            {n > 1 && <sup>{total}</sup>}
          </span>
        );
      })}
    </div>
  );
}

/** Rejoue les réactions des écoutes passées quand la lecture passe à leur moment. */
export function useReplay(itemId: string | undefined, paused: boolean): void {
  const last = useRef<{ id?: string; pos: number }>({ pos: 0 });
  useEffect(() => {
    if (paused) return;
    const t = setInterval(() => {
      const s = getState();
      const pos = positionNow(s);
      const prev = last.current;
      if (prev.id !== itemId) {
        last.current = { id: itemId, pos };
        return;
      }
      // Saut (seek) : on ne rejoue pas tout ce qui a été survolé.
      if (pos < prev.pos || pos - prev.pos > 2) {
        last.current.pos = pos;
        return;
      }
      if (s.reactions.itemId === itemId) {
        for (const r of s.reactions.list) {
          if (!r.live && r.atSec > prev.pos && r.atSec <= pos) spawnFloat(r.emoji, `${r.userName} · ${ago(r.createdAt)}`, true);
        }
      }
      last.current.pos = pos;
    }, 150);
    return () => clearInterval(t);
  }, [itemId, paused]);
}

/** Emojis qui montent depuis le bas de l'écran. */
export function Floats() {
  const [items, setItems] = useState<(Float & { x: number })[]>([]);
  useEffect(
    () =>
      onFloat((f) => {
        const x = 8 + Math.random() * 30;
        setItems((l) => [...l.slice(-24), { ...f, x }]);
        setTimeout(() => setItems((l) => l.filter((i) => i.id !== f.id)), 3200);
      }),
    [],
  );
  return (
    <div class="floats" aria-hidden="true">
      {items.map((f) => (
        <div key={f.id} class={`float ${f.ghost ? 'ghost' : ''}`} style={{ right: `${f.x}%` }}>
          <span class="fe">{f.emoji}</span>
          {f.label && <span class="fl">{f.label}</span>}
        </div>
      ))}
    </div>
  );
}
