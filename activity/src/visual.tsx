/** Forme d'onde (barre de lecture) et visualiseur, synchronisés sur la position entendue. */
import { useEffect, useRef } from 'preact/hooks';
import { CITIES, CONTINENTS, GRATICULE, sphere } from './earth';
import { api, getScope, getState, levelAt, positionNow, type AppState, type ScopeWindow } from './store';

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

type V3 = readonly [number, number, number];

/** Faisceau : halo large, cœur fin et brillant. */
function beam(ctx: CanvasRenderingContext2D, path: Path2D, alpha: number, glow: number): void {
  for (const [lw, al, blur] of [
    [9, 0.06, 0],
    [3.5, 0.22, 12],
    [1.4, 0.95, 3],
  ] as const) {
    ctx.lineWidth = lw;
    ctx.globalAlpha = Math.min(1, al * alpha * glow);
    ctx.shadowBlur = blur;
    ctx.stroke(path);
  }
}

/** Échantillon (-1..1) de la voie `ch` (0 = gauche, 1 = droite) à une position, ou undefined hors fenêtre. */
function sampleAt(sc: ScopeWindow | undefined, sec: number, ch: 0 | 1): number | undefined {
  if (!sc || sc.none) return undefined;
  const i = Math.floor((sec - sc.from) * sc.rate);
  if (i < 0 || i * 2 + 1 >= sc.data.length) return undefined;
  return sc.data[i * 2 + ch]! / 127;
}

/** `rgb(r, g, b)` → `rgba(r, g, b, a)`. */
const withAlpha = (rgb: string, a: number) => rgb.replace(/^rgba?\(([^,]+),([^,]+),([^,)]+).*$/, `rgba($1,$2,$3,${a})`);

// Étoiles fixes autour du globe : [x, y, éclat, profondeur de parallaxe].
const STARS = Array.from({ length: 110 }, (_, i) => [((i * 7919) % 1000) / 1000, ((i * 104729) % 997) / 997, (i % 5) / 5, 0.2 + ((i * 31) % 7) / 7] as const);
/** Soleil, dans le repère de la caméra (x à droite, y en haut, z vers l'écran). */
const SUN: V3 = (() => {
  const v = [-0.55, 0.45, 0.7];
  const n = Math.hypot(...v);
  return [v[0]! / n, v[1]! / n, v[2]! / n];
})();
/** Arc lancé entre deux villes sur un temps fort. */
interface Arc {
  a: V3;
  b: V3;
  born: number;
}

/**
 * Écran à tube cathodique : globe en fil de fer éclairé (jour, nuit et lumières des villes), atmosphère,
 * anneau d'orbite dessiné par le vrai signal stéréo, et sur les temps forts : arcs entre villes, ondes de choc,
 * aberration chromatique et bandes qui décrochent.
 */
export function Visualizer({ title, artist }: { title?: string; artist?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const readout = useRef<HTMLSpanElement>(null);
  const status = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    let amp = 0; // énergie lissée (rapide)
    let floor = 0; // énergie moyenne (lente), sert à détecter les temps forts
    let kick = 0; // impulsion d'un temps fort, retombe vite
    let rot = 0;
    let lastAsk = 0;
    let itemId: string | undefined;
    let reveal = 0; // 0 → 1 : le globe se trace au début de chaque morceau
    let bands: [number, number, number][] = []; // glitch : [y, hauteur, décalage]
    let arcs: Arc[] = [];
    let waves: number[] = []; // naissance des ondes de choc
    let beats = 0;
    const ring = 300;
    const xs = new Float32Array(ring + 1);
    const ys = new Float32Array(ring + 1);
    const zs = new Float32Array(ring + 1);

    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      const cv = ref.current;
      if (!cv) return;
      const ctx = setupCanvas(cv);
      if (!ctx) return;
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const t = now / 1000;
      const s = getState();
      const c = s.player?.current;
      const wave = s.wave && c && s.wave.itemId === c.id ? s.wave : undefined;
      const playing = !!c && !c.paused;
      const pos = positionNow(s);
      const w = cv.clientWidth;
      const h = cv.clientHeight;
      const color = getComputedStyle(cv).color;

      // --- signal stéréo : on garde toujours quelques secondes d'avance
      let sc = getScope();
      if (sc && c && sc.itemId !== c.id) sc = undefined;
      if (playing && c && now - lastAsk > 700 && !sc?.none) {
        const end = sc ? sc.from + sc.data.length / 2 / sc.rate : -1;
        if (!sc || pos < sc.from || pos > end - 1.5) {
          lastAsk = now;
          try {
            api().scope(c.id, Math.max(0, pos - 0.3), 4);
          } catch {}
        }
      }
      const live = playing && sampleAt(sc, pos, 0) !== undefined;
      if (c?.id !== itemId) {
        itemId = c?.id;
        reveal = 0;
      }
      reveal = Math.min(1, reveal + dt / 2.5);

      // --- énergie, temps forts
      const e = Math.min(1, playing ? (wave ? levelAt(wave, pos) : 0.45 + 0.25 * Math.max(0, Math.sin(t * 8.2)) ** 6) : 0);
      amp += (e - amp) * Math.min(1, dt * 14);
      floor += (e - floor) * Math.min(1, dt * 1.5);
      if (playing && e - floor > 0.12 && kick < 0.35) {
        kick = 1;
        beats++;
        // Quelques bandes horizontales décalées, comme un balayage qui décroche.
        bands = Array.from({ length: 1 + Math.floor(Math.random() * 3) }, () => [Math.random() * h, 4 + Math.random() * 26, (Math.random() - 0.5) * 50]);
        waves.push(t);
        // Un arc entre deux villes, deux sur les temps forts les plus marqués.
        for (let n = e - floor > 0.25 ? 2 : 1; n > 0; n--) {
          const a = CITIES[Math.floor(Math.random() * CITIES.length)]!;
          let b = CITIES[Math.floor(Math.random() * CITIES.length)]!;
          if (b === a) b = CITIES[(CITIES.indexOf(a) + 5) % CITIES.length]!;
          arcs.push({ a, b, born: t });
        }
      }
      kick = Math.max(0, kick - dt * 3.2);
      arcs = arcs.filter((a) => t - a.born < 2);
      waves = waves.filter((b) => t - b < 1.3);
      const shift = (y: number) => {
        if (kick < 0.4) return 0;
        for (const [by, bh, dx] of bands) if (y > by && y < by + bh) return dx * kick;
        return 0;
      };

      // --- rémanence du phosphore
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      ctx.shadowBlur = 0;
      ctx.fillStyle = `rgba(14, 11, 9, ${0.3 - kick * 0.1})`;
      ctx.fillRect(0, 0, w, h);
      ctx.globalCompositeOperation = 'lighter';
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.shadowColor = color;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      const cx = w / 2;
      const cy = h / 2;
      const glow = 0.8 + kick * 0.5;

      // --- globe : rotation, inclinaison de l'axe, perspective (la caméra s'approche sur les temps forts)
      rot += dt * (0.16 + amp * 0.25 + kick * 1.1);
      const R = Math.min(w, h) * 0.3 * (1 + amp * 0.05 + kick * 0.05);
      const tilt = 0.41 + 0.06 * Math.sin(t * 0.23);
      const [cr, sr, ct, st] = [Math.cos(rot), Math.sin(rot), Math.cos(tilt), Math.sin(tilt)];

      // --- étoiles, qui défilent lentement avec la rotation
      ctx.shadowBlur = 0;
      for (const [sx, sy, b, d] of STARS) {
        const x = (((sx - rot * 0.02 * d) % 1) + 1) % 1;
        if (Math.hypot(x * w - cx, sy * h - cy) < R * 1.1) continue;
        ctx.globalAlpha = (0.1 + 0.3 * b * (0.5 + 0.5 * Math.sin(t * (1 + b * 3) + sx * 50))) * (1 + kick * 0.6);
        ctx.fillRect(x * w, sy * h, 1 + d, 1 + d);
      }

      // --- atmosphère : halo qui déborde du limbe, plus vif côté soleil et sur les temps forts
      const limbR = R * (3.2 / Math.sqrt(3.2 * 3.2 - 1)) * 0.995;
      const atm = ctx.createRadialGradient(cx + SUN[0] * R * 0.15, cy - SUN[1] * R * 0.15, limbR * 0.85, cx, cy, limbR * (1.3 + amp * 0.1 + kick * 0.12));
      atm.addColorStop(0, withAlpha(color, 0));
      atm.addColorStop(0.35, withAlpha(color, 0.1 + amp * 0.06 + kick * 0.1));
      atm.addColorStop(1, withAlpha(color, 0));
      ctx.globalAlpha = 1;
      ctx.fillStyle = atm;
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = color;

      // Grain : le faisceau tremble avec le vrai signal (ou un bruit doux s'il n'est pas encore là).
      const fuzz = R * (0.005 + kick * 0.018);
      let j = 0;
      /** Projette un point : [x écran, y écran, profondeur, éclairement]. */
      const project = (v: V3, r = 1): [number, number, number, number] => {
        const x1 = (v[0] * cr + v[2] * sr) * r;
        const z1 = (-v[0] * sr + v[2] * cr) * r;
        const y1 = v[1] * r;
        const y2 = y1 * ct - z1 * st;
        const z2 = y1 * st + z1 * ct;
        const p = 3.2 / (3.2 - z2);
        const g = (live ? (sampleAt(sc, pos - j++ / 16000, 0) ?? 0) : Math.sin(j++ * 1.7 + t * 20) * 0.3) * fuzz;
        const Y = cy - y2 * R * p + g;
        return [cx + x1 * R * p + shift(Y), Y, z2, (x1 * SUN[0] + y2 * SUN[1] + z2 * SUN[2]) / r];
      };
      // Lignes réparties par éclairement : jour, crépuscule, nuit ; et face cachée.
      const lines = (set: V3[][], lit: Path2D[], back: Path2D) => {
        for (const line of set) {
          const n = Math.max(2, Math.ceil(line.length * reveal));
          let prev: [number, number, number, number] | undefined;
          for (let i = 0; i < n; i++) {
            const q = project(line[i]!);
            if (prev) {
              const l = (q[3] + prev[3]) / 2;
              const p = q[2] < 0 || prev[2] < 0 ? back : lit[l > 0.45 ? 0 : l > 0.05 ? 1 : 2]!;
              p.moveTo(prev[0], prev[1]);
              p.lineTo(q[0], q[1]);
            }
            prev = q;
          }
        }
      };
      const grid = [new Path2D(), new Path2D(), new Path2D()];
      const gb = new Path2D();
      const land = [new Path2D(), new Path2D(), new Path2D()];
      const cb = new Path2D();
      lines(GRATICULE, grid, gb);
      lines(CONTINENTS, land, cb);
      beam(ctx, gb, 0.04, 1);
      grid.forEach((p, k) => {
        beam(ctx, p, [0.2, 0.12, 0.06][k]!, 1);
      });
      beam(ctx, cb, 0.1, 1);

      // Limbe, puis balayage d'une latitude qui monte et descend comme un faisceau de lecture.
      const limb = new Path2D();
      limb.arc(cx, cy, limbR, 0, Math.PI * 2);
      beam(ctx, limb, 0.35 + amp * 0.3, glow);
      const lat = Math.sin(t * 0.45) * 75;
      const sweep = new Path2D();
      let prev: [number, number, number, number] | undefined;
      for (let i = 0; i <= 90; i++) {
        const q = project(sphere(i * 4, lat), 1.005);
        if (prev && q[2] > 0 && prev[2] > 0) {
          sweep.moveTo(prev[0], prev[1]);
          sweep.lineTo(q[0], q[1]);
        }
        prev = q;
      }
      beam(ctx, sweep, 0.35 + amp * 0.3, glow);

      // Continents, avec aberration chromatique sur les temps forts.
      land.forEach((p, k) => {
        beam(ctx, p, [1, 0.6, 0.3][k]!, glow);
      });
      if (kick > 0.25) {
        const dx = 2 + kick * 4;
        for (const [col, sx] of [
          ['rgb(255, 70, 50)', dx],
          ['rgb(255, 200, 90)', -dx],
        ] as const) {
          ctx.save();
          ctx.translate(sx, 0);
          ctx.strokeStyle = col;
          ctx.shadowColor = col;
          beam(ctx, land[0]!, kick * 0.45, 1);
          beam(ctx, land[1]!, kick * 0.3, 1);
          ctx.restore();
        }
        ctx.strokeStyle = color;
        ctx.shadowColor = color;
      }

      // Villes : lumières sur la face de nuit, simples points côté jour ; un éclat sur les temps forts.
      ctx.shadowBlur = 10;
      for (const [k, v] of CITIES.entries()) {
        const q = project(v, 1.004);
        if (q[2] < 0.05) continue;
        const night = Math.max(0, 0.2 - q[3]) * 5;
        ctx.globalAlpha = Math.min(1, (0.25 + night * 0.7 + kick * 0.3) * (0.75 + 0.25 * Math.sin(t * 3 + k)) * Math.min(1, q[2] * 4) * reveal);
        ctx.beginPath();
        ctx.arc(q[0], q[1], 1.2 + night * 1.3 + kick, 0, Math.PI * 2);
        ctx.fill();
      }

      // --- arcs entre villes : une trajectoire qui s'élève puis retombe, avec une traînée
      for (const a of arcs) {
        const age = (t - a.born) / 1.4;
        const head = Math.min(1, age);
        const tail = Math.max(0, age - 0.45);
        if (tail >= 1) continue;
        const path = new Path2D();
        const fade = 1 - Math.max(0, (age - 1) / 0.45);
        let p0: [number, number, number, number] | undefined;
        const N = 48;
        for (let i = Math.floor(tail * N); i <= Math.ceil(head * N); i++) {
          const u = Math.min(head, i / N);
          const v: V3 = [a.a[0] + (a.b[0] - a.a[0]) * u, a.a[1] + (a.b[1] - a.a[1]) * u, a.a[2] + (a.b[2] - a.a[2]) * u];
          const n = Math.hypot(...v) || 1;
          const q = project([v[0] / n, v[1] / n, v[2] / n], 1 + Math.sin(Math.PI * u) * 0.35);
          // Caché quand il passe derrière le globe.
          const hidden = q[2] < 0 && Math.hypot(q[0] - cx, q[1] - cy) < limbR;
          if (p0 && !hidden) {
            path.moveTo(p0[0], p0[1]);
            path.lineTo(q[0], q[1]);
          }
          p0 = hidden ? undefined : q;
        }
        beam(ctx, path, 0.9 * fade, glow);
        if (p0 && age < 1) {
          ctx.globalAlpha = 0.9 * fade;
          ctx.shadowBlur = 16;
          ctx.fillStyle = '#fff4e4';
          ctx.beginPath();
          ctx.arc(p0[0], p0[1], 2.2, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = color;
        }
      }

      // --- ondes de choc parties du limbe
      for (const b of waves) {
        const age = (t - b) / 1.3;
        const r = new Path2D();
        r.arc(cx, cy, limbR * (1.02 + age * 1.4), 0, Math.PI * 2);
        beam(ctx, r, (1 - age) ** 2 * 0.45, 1);
      }

      // --- anneau d'orbite dessiné par le signal : forme d'onde en polaire autour du globe
      const ringTilt = 1.15 + 0.1 * Math.sin(t * 0.17);
      const [rc, rs] = [Math.cos(ringTilt), Math.sin(ringTilt)];
      for (let i = 0; i <= ring; i++) {
        const a = (i / ring) * Math.PI * 2 + t * 0.05;
        const sig = live ? ((sampleAt(sc, pos - (ring - i) / 8000, 0) ?? 0) + (sampleAt(sc, pos - (ring - i) / 8000, 1) ?? 0)) / 2 : amp * 0.4 * Math.sin(a * 12 + t * 5);
        const r = 1.6 + sig * (0.12 + kick * 0.1);
        const x = Math.cos(a) * r;
        const z = Math.sin(a) * r;
        const y2 = -z * rc * 0.35;
        const z2 = z * rs;
        const p = 3.2 / (3.2 - z2 * 0.5);
        ys[i] = cy - y2 * R * p;
        xs[i] = cx + x * R * p + shift(ys[i]!);
        zs[i] = z2;
      }
      const rf = new Path2D();
      const rb = new Path2D();
      for (let i = 1; i <= ring; i++) {
        // Derrière le globe, l'anneau est caché.
        const hidden = zs[i]! < 0 && Math.hypot(xs[i]! - cx, ys[i]! - cy) < limbR * 1.02;
        const p = hidden ? rb : rf;
        p.moveTo(xs[i - 1]!, ys[i - 1]!);
        p.lineTo(xs[i]!, ys[i]!);
      }
      beam(ctx, rb, 0.04, 1);
      beam(ctx, rf, 0.7, glow);
      // Satellite qui fait le tour.
      const k = Math.floor(((((t * 0.08) % 1) + 1) % 1) * ring);
      if (!(zs[k]! < 0 && Math.hypot(xs[k]! - cx, ys[k]! - cy) < limbR)) {
        ctx.globalAlpha = 0.95;
        ctx.shadowBlur = 14;
        ctx.fillStyle = '#fff4e4';
        ctx.beginPath();
        ctx.arc(xs[k]!, ys[k]!, 2.4 + kick * 1.5, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.shadowBlur = 0;
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';

      if (readout.current) {
        const lon = (((((-rot * 180) / Math.PI) % 360) + 540) % 360) - 180;
        const r = `LON ${Math.abs(lon).toFixed(1).padStart(5, '0')}°${lon < 0 ? 'O' : 'E'} · ${String(beats).padStart(3, '0')}`;
        if (readout.current.textContent !== r) readout.current.textContent = r;
      }
      if (status.current) {
        const r = !playing ? 'EN ATTENTE' : live ? 'SIGNAL STÉRÉO' : sc?.none ? 'SIGNAL INDISPONIBLE' : 'ACQUISITION…';
        if (status.current.textContent !== r) status.current.textContent = r;
      }
      cv.parentElement?.style.setProperty('--kick', kick.toFixed(3));
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, []);

  return (
    <div class="vis">
      <div class="vis-head">
        <span class="rv-label">Oscilloscope · globe</span>
        <span class="vis-led" />
      </div>
      <div class="vis-screen">
        <canvas ref={ref} />
        <div class="vis-crt" />
        <div class="vis-track">
          <span class="vis-title">{title ?? 'Aucune lecture'}</span>
          {artist && <span class="vis-artist">{artist}</span>}
        </div>
        <div class="vis-read tl">VECTEUR · GLOBE</div>
        <div class="vis-read tr">
          <span ref={readout} />
        </div>
        <div class="vis-read bl" ref={status} />
        <div class="vis-read br">PHOSPHORE P31</div>
      </div>
    </div>
  );
}
