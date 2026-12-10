/** Forme d'onde (barre de lecture) et visualiseur, synchronisés sur la position entendue. */
import { useEffect, useRef } from 'preact/hooks';
import { getState, levelAt, positionNow, type AppState } from './store';

function setupCanvas(cv: HTMLCanvasElement): CanvasRenderingContext2D | null {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = cv.clientWidth;
  const h = cv.clientHeight;
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
    cv.width = Math.round(w * dpr);
    cv.height = Math.round(h * dpr);
  }
  const ctx = cv.getContext('2d');
  ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}

/** Barres de la forme d'onde : partie jouée pleine, le reste estompé. */
export function WaveBar({ wave, ratio, preview }: { wave: NonNullable<AppState['wave']>; ratio: number; preview?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    const ctx = setupCanvas(cv);
    if (!ctx) return;
    const w = cv.clientWidth;
    const h = cv.clientHeight;
    const gap = 2;
    const bw = 3;
    const n = Math.max(10, Math.floor(w / (bw + gap)));
    const per = wave.data.length / n;
    const text = getComputedStyle(cv).color;
    ctx.clearRect(0, 0, w, h);
    for (let i = 0; i < n; i++) {
      let m = 0;
      for (let k = Math.floor(i * per); k < Math.floor((i + 1) * per); k++) m = Math.max(m, wave.data[k] ?? 0);
      const bh = Math.max(2, (m / 255) * (h - 2));
      const x = i * (bw + gap);
      const f = (i + 0.5) / n;
      ctx.globalAlpha = f <= ratio ? 1 : preview !== undefined && f <= preview ? 0.55 : 0.25;
      ctx.fillStyle = text;
      ctx.beginPath();
      ctx.roundRect(x, (h - bh) / 2, bw, bh, 1.5);
      ctx.fill();
    }
  });
  return <canvas ref={ref} class="wave" />;
}

/** Visualiseur : couronne de barres autour de la pochette, pilotée par l'énergie du morceau. */
export function Visualizer({ cover, accent }: { cover?: string; accent: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let raf = 0;
    const N = 96;
    const smooth = new Float32Array(N);
    let pulse = 0;
    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      const cv = ref.current;
      if (!cv) return;
      const ctx = setupCanvas(cv);
      if (!ctx) return;
      const s = getState();
      const c = s.player?.current;
      const wave = s.wave && c && s.wave.itemId === c.id ? s.wave : undefined;
      const pos = positionNow(s);
      const playing = c && !c.paused;
      const w = cv.clientWidth;
      const h = cv.clientHeight;
      const cx = w / 2;
      const cy = h / 2;
      const R = Math.min(w, h) * 0.24;
      const t = now / 1000;
      const level = playing ? (wave ? levelAt(wave, pos) : 0.35 + 0.15 * Math.sin(t * 4)) : 0;
      pulse += (level - pulse) * 0.25;

      ctx.clearRect(0, 0, w, h);
      // Halo qui respire avec l'énergie.
      const g = ctx.createRadialGradient(cx, cy, R * 0.8, cx, cy, R * (2.2 + pulse));
      g.addColorStop(0, `${accent}66`);
      g.addColorStop(1, `${accent}00`);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);

      ctx.lineCap = 'round';
      for (let i = 0; i < N; i++) {
        // Chaque barre lit l'énergie un peu avant / après, pondérée par une « bande » qui ondule.
        const off = ((i % 12) - 6) * 0.04;
        const band = 0.55 + 0.45 * Math.sin(i * 0.7 + t * 1.3) * Math.cos(i * 0.23 - t * 0.6);
        const v = playing ? (wave ? levelAt(wave, pos + off) : level) * (0.4 + 0.6 * Math.abs(band)) : 0.04;
        smooth[i] = smooth[i]! + (v - smooth[i]!) * 0.3;
        const len = 4 + smooth[i]! * R * 0.9;
        const a = (i / N) * Math.PI * 2 - Math.PI / 2;
        const r0 = R * (1.08 + pulse * 0.06);
        ctx.strokeStyle = i % 2 ? accent : '#ffffff';
        ctx.globalAlpha = 0.35 + smooth[i]! * 0.65;
        ctx.lineWidth = Math.max(2, (Math.PI * 2 * r0) / N - 3);
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
        ctx.lineTo(cx + Math.cos(a) * (r0 + len), cy + Math.sin(a) * (r0 + len));
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      const img = cv.parentElement?.querySelector<HTMLElement>('.vis-cover');
      if (img) img.style.transform = `translate(-50%, -50%) scale(${1 + pulse * 0.05})`;
      if (img) img.style.width = img.style.height = `${R * 2}px`;
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [accent]);

  return (
    <div class="vis">
      <canvas ref={ref} />
      {cover ? <img class="vis-cover" src={cover} alt="" /> : <div class="vis-cover art-empty">♪</div>}
    </div>
  );
}
