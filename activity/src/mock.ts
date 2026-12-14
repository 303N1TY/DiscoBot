/** Mode démo (?mock) : faux lecteur local pour travailler l'interface hors de Discord. */
import { getState, liveReaction, setBackend, setScope, setState } from './store';
import type { AlbumPage, ArtistPage, Backend, GameView, LyricsView, PlayerAction, PlayerView, TrackView } from './types';

function cover(h: number): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${h},70%,55%)"/><stop offset="1" stop-color="hsl(${(h + 60) % 360},70%,25%)"/></linearGradient></defs><rect width="300" height="300" fill="url(#g)"/><circle cx="150" cy="150" r="70" fill="none" stroke="rgba(255,255,255,.35)" stroke-width="18"/></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

const people = [
  { id: '1', name: 'Léa' },
  { id: '2', name: 'Malik' },
  { id: '3', name: 'Jo' },
];

const tracks: Array<[string, string, number]> = [
  ['Midnight Drive', 'Neon Coast', 214],
  ['Paper Lanterns', 'Ama Rivers', 187],
  ['Static Bloom', 'The Lowlights', 245],
  ['Gold Hour', 'Sunset Arcade', 201],
  ['Northbound', 'Kite Season', 233],
  ['Velvet Rooms', 'Juno & the Tides', 198],
  ['Glass Garden', 'Orla Vance', 222],
];

let n = 0;
function make(i: number): TrackView {
  const [title, artist, d] = tracks[i % tracks.length]!;
  const who = people[i % people.length]!;
  return { id: `t${n++}`, title, artist, durationSec: d, cover: cover((i * 47) % 360), requestedBy: who.name, requesterId: who.id };
}

const lines: LyricsView['lines'] = Array.from({ length: 40 }, (_, k) => ({
  t: 8 + k * 5,
  text: ['On roule sous les néons', 'La ville respire en stéréo', 'Tes mains dessinent la route', '♪', 'Et le jour peut attendre', 'Encore un refrain, encore un', 'Les phares comme des étoiles', 'On n’a rien à prouver'][k % 8]!,
}));

/** Fausse forme d'onde : couplets, refrains plus forts, battement. */
function fakeWave(itemId: string, dur: number) {
  const rate = 20;
  const data = new Uint8Array(Math.floor(dur * rate));
  for (let k = 0; k < data.length; k++) {
    const t = k / rate;
    const section = Math.floor(t / 24) % 2 ? 0.9 : 0.55;
    const intro = Math.min(1, t / 8) * Math.min(1, (dur - t) / 6);
    const beat = 0.75 + 0.25 * Math.abs(Math.sin((t * Math.PI * 120) / 60));
    data[k] = Math.round(255 * Math.max(0, Math.min(1, section * intro * beat + (Math.random() - 0.5) * 0.08)));
  }
  return { itemId, rate, data };
}

function pastReactions() {
  const out = [];
  const emojis = ['🔥', '🔥', '😍', '💃', '🤯', '👏'];
  for (let k = 0; k < 14; k++) {
    out.push({ emoji: emojis[k % emojis.length]!, atSec: 30 + ((k * 37) % 170), userName: people[k % 3]!.name, createdAt: Date.now() - (k + 1) * 86_400_000 });
  }
  return out.sort((a, b) => a.atSec - b.atSec);
}

export function startMock(): void {
  const queue = Array.from({ length: 6 }, (_, k) => make(k + 1));
  let cur = { ...make(0), positionSec: 42, paused: false, bitPerfect: true, badge: 'Bit-perfect · Opus 160 kbps', accent: 0x8b5cf6, skipVotes: 0, skipNeeded: 2 };
  let at = Date.now();
  const settings: PlayerView['settings'] = { loop: 'off', radio: 'similar', karaoke: false, fair: true };
  let activity: string | undefined = '➕ Malik a ajouté « Glass Garden »';
  const history: TrackView[] = [make(4), make(5), make(2)];
  const liked = new Set<string>(['Gold Hour']);

  const pos = () => (cur.paused ? cur.positionSec : cur.positionSec + (Date.now() - at) / 1000);
  const push = () => {
    cur.positionSec = pos();
    at = Date.now();
    const player: PlayerView = {
      ts: at,
      game: false,
      current: { ...cur, liked: liked.has(cur.title) },
      queue: [...queue],
      history: history.slice(0, 10),
      settings: { ...settings },
      activity,
      lyricsKey: `${cur.id}:ok`,
      listeners: people.map((p) => ({ ...p, avatar: cover(Number(p.id) * 90) })),
    };
    const wave = getState().wave?.itemId === cur.id ? getState().wave : fakeWave(cur.id, cur.durationSec ?? 200);
    const reactions = getState().reactions.itemId === cur.id ? getState().reactions : { itemId: cur.id, list: pastReactions() };
    setState({ player, receivedAt: Date.now(), lyrics: { itemId: cur.id, state: 'ok', lines }, reactions, wave });
  };
  const next = () => {
    const nx = queue.shift();
    if (!nx) return;
    history.unshift({ ...cur });
    cur = { ...cur, ...nx, positionSec: 0, skipVotes: 0 };
  };

  // ?mock=bt : une partie de blind test simulée (manche, révélation, podium en boucle).
  const btMode = new URLSearchParams(location.search).get('mock');
  let game: GameView | null = null;
  if (btMode === 'bt' || btMode === 'reveal' || btMode === 'end') {
    const choices = tracks.slice(0, 4).map(([title, artist]) => ({ title, artist }));
    const board = [
      { id: '1', name: 'Léa', points: 3120, found: 3 },
      { id: '0', name: 'Toi', points: 2650, found: 3 },
      { id: '2', name: 'Malik', points: 1480, found: 2 },
      { id: '3', name: 'Jo', points: 600, found: 1 },
    ];
    game = {
      id: 'g',
      hostId: '0',
      round: 4,
      total: 10,
      clipSec: 20,
      phase: btMode === 'bt' ? 'playing' : btMode === 'reveal' ? 'reveal' : 'end',
      endsAt: Date.now() + 14_000,
      choices,
      answers: 1,
      me: { peeked: false, answered: false, result: btMode === 'reveal' ? { correct: true, points: 1140 } : undefined },
      reveal: {
        correct: 2,
        title: 'Static Bloom',
        artist: 'The Lowlights',
        cover: cover(94),
        results: [
          { name: 'Léa', points: 1310, after: 3200, typed: true, first: true },
          { name: 'Toi', points: 1140, after: 4100, typed: false, first: false },
        ],
        wrong: 1,
      },
      board,
      stopped: false,
    };
  }

  const backend: Backend = {
    async profile() {
      const now = Date.now();
      return {
        tonight: {
          since: now - 3 * 3600_000,
          tracks: 27,
          minutes: 94,
          skipped: 4,
          requesters: [
            { name: 'Léa', n: 11 },
            { name: 'Malik', n: 9 },
            { name: 'Jo', n: 7 },
          ],
          timeline: tracks.map(([title, artist], k) => ({ title, artist, by: people[k % 3]!.name, at: now - (k + 1) * 220_000, skipped: k === 2 })),
        },
        people: people.map((p, k) => ({
          ...p,
          avatar: cover(Number(p.id) * 90),
          topArtists: [['Neon Coast', 'Kite Season', 'Orla Vance'], ['The Lowlights', 'Neon Coast', 'Juno & the Tides'], ['Sunset Arcade', 'Ama Rivers']][k]!,
          plays: [140, 96, 51][k]!,
        })),
        pairs: [
          { a: 'Léa', b: 'Malik', score: 78, shared: ['Neon Coast', 'Kite Season'] },
          { a: 'Malik', b: 'Jo', score: 54, shared: ['Sunset Arcade'] },
          { a: 'Léa', b: 'Jo', score: 31, shared: [] },
        ],
        cohesion: 54,
      };
    },
    react(emoji, atSec) {
      liveReaction({ itemId: cur.id, emoji, atSec, userName: 'Toi', createdAt: Date.now() });
    },
    async bt(m) {
      if (!game) return { error: 'Pas de partie.' };
      if (m.kind === 'peek') game = { ...game, me: { ...game.me, peeked: true } };
      else if (m.kind === 'choice') game = { ...game, me: { ...game.me, answered: true, choice: m.choice }, answers: game.answers + 1 };
      else if (m.kind === 'guess') game = { ...game, me: { ...game.me, answered: true, typed: m.text }, answers: game.answers + 1 };
      else if (m.kind === 'stop') game = { ...game, phase: 'end', stopped: true };
      setState({ game });
      return {};
    },
    async act(a: PlayerAction) {
      const me = 'Toi';
      switch (a.type) {
        case 'toggle':
          cur.positionSec = pos();
          at = Date.now();
          cur.paused = !cur.paused;
          activity = `${cur.paused ? '⏸️' : '▶️'} ${me} a ${cur.paused ? 'mis en pause' : 'relancé la lecture'}`;
          break;
        case 'skip':
          next();
          break;
        case 'prev':
          cur.positionSec = 0;
          break;
        case 'seek':
          cur.positionSec = a.sec;
          break;
        case 'shuffle':
          queue.sort(() => Math.random() - 0.5);
          break;
        case 'loop':
          settings.loop = settings.loop === 'off' ? 'queue' : settings.loop === 'queue' ? 'track' : 'off';
          break;
        case 'radio':
          settings.radio = a.mode ?? (settings.radio === 'off' ? 'similar' : settings.radio === 'similar' ? 'room' : 'off');
          break;
        case 'karaoke':
          settings.karaoke = !settings.karaoke;
          break;
        case 'fair':
          settings.fair = !settings.fair;
          break;
        case 'move': {
          const i = queue.findIndex((q) => q.id === a.id);
          const [it] = queue.splice(i, 1);
          queue.splice(a.to - 1, 0, it!);
          activity = `↕️ ${me} a déplacé « ${it!.title} » en position ${a.to}`;
          break;
        }
        case 'remove':
          queue.splice(
            queue.findIndex((q) => q.id === a.id),
            1,
          );
          break;
        case 'playNow': {
          const i = queue.findIndex((q) => q.id === a.id);
          const [it] = queue.splice(i, 1);
          queue.unshift(it!);
          next();
          break;
        }
        case 'stop':
          setState({ player: null, resume: { count: queue.length + 1, first: `${cur.title} — ${cur.artist}` } });
          return {};
      }
      push();
      return a.type === 'skip' && Math.random() < 0.3 ? { reply: '🗳️ Vote enregistré : 1/2.' } : {};
    },
    async resume() {
      push();
      setState({ resume: null });
      return { reply: `💾 Session reprise : ${queue.length + 1} morceaux.` };
    },
    async add(query, nextUp) {
      const t = { ...make(n), title: query, artist: 'Recherche' };
      if (nextUp) queue.unshift(t);
      else queue.push(t);
      push();
      return { reply: `➕ En file (#${nextUp ? 1 : queue.length}) : ${query}` };
    },
    async search(q) {
      await new Promise((r) => setTimeout(r, 250));
      return tracks.slice(0, 5).map(([title, artist, d], k) => ({ url: `https://music.youtube.com/watch?v=${k}`, title: `${title} (${q})`, artist, durationSec: d, cover: cover(k * 70) }));
    },
    async artists(q) {
      await new Promise((r) => setTimeout(r, 200));
      return [{ id: 'UCdemo-artiste-1', name: q.trim().replace(/^./, (c) => c.toUpperCase()), thumb: cover(200), subtitle: '12,4 M auditeurs par mois' }];
    },
    async artist(id) {
      await new Promise((r) => setTimeout(r, 300));
      const albums = ['Lumières de nuit', 'Sous la boule', 'Basse fréquence', 'Rétroviseur', 'Premier jet'];
      const page: ArtistPage = {
        id,
        name: 'Artiste de démo',
        description: 'Duo fictif de musique électronique, inventé pour développer l’écran sans Discord. Les pochettes sont des dégradés.',
        banner: cover(200),
        top: tracks.slice(0, 5).map(([title, , d], k) => ({ url: `https://music.youtube.com/watch?v=a${k}`, title, artist: 'Artiste de démo', durationSec: d, album: albums[k % 3], cover: cover(k * 50) })),
        albums: albums.map((title, k) => ({ id: `MPREb_demo${k}`, title, subtitle: `Album • ${2024 - k * 3}`, year: String(2024 - k * 3), cover: cover(k * 70 + 20) })),
        singles: albums.slice(0, 3).map((title, k) => ({ id: `MPREb_single${k}`, title: `${title} (Edit)`, subtitle: `Single • ${2025 - k}`, cover: cover(k * 90 + 140) })),
        similar: ['Les Voisins', 'Néon Club', 'Satellite'].map((name, k) => ({ id: `UCdemo-similaire-${k}`, name, thumb: cover(k * 110 + 30), subtitle: `${k + 2} M auditeurs` })),
      };
      return page;
    },
    async album(id) {
      await new Promise((r) => setTimeout(r, 300));
      const page: AlbumPage = {
        id,
        title: 'Lumières de nuit',
        artist: 'Artiste de démo',
        subtitle: 'Album • 2024',
        info: `${tracks.length} titres • 42 minutes`,
        cover: cover(20),
        url: `https://music.youtube.com/playlist?list=OLAK5uy_${id}`,
        tracks: tracks.map(([title, , d], k) => ({ url: `https://music.youtube.com/watch?v=l${k}`, title, artist: 'Artiste de démo', durationSec: d, cover: cover(20) })),
      };
      return page;
    },
    async fav() {
      const on = !liked.has(cur.title);
      if (on) liked.add(cur.title);
      else liked.delete(cur.title);
      push();
      return { reply: on ? `❤️ ${cur.title} ajouté à tes favoris (${liked.size}).` : `💔 ${cur.title} retiré de tes favoris.` };
    },
    scope(itemId, from, len) {
      // Signal de démo : une figure de Lissajous dont le rapport dérive lentement, avec un peu de grain.
      const rate = 16_000;
      const n = Math.round(Math.min(4, len) * rate);
      const data = new Int8Array(n * 2);
      for (let k = 0; k < n; k++) {
        const t = from + k / rate;
        const a = Math.PI * 2 * 70 * t;
        const ratio = 1.5 + 0.5 * Math.sin(t * 0.21);
        const g = 0.75 + 0.2 * Math.sin(t * 3.1);
        data[k * 2] = Math.round(127 * g * (0.9 * Math.sin(a) + 0.1 * Math.sin(a * 7 + t)));
        data[k * 2 + 1] = Math.round(127 * g * (0.9 * Math.sin(a * ratio + t * 0.7) + 0.1 * Math.sin(a * 5)));
      }
      setTimeout(() => setScope({ itemId, rate, from, data }), 30);
    },
    async favorites() {
      return tracks
        .filter(([title]) => liked.has(title))
        .map(([title, artist, d], k) => ({ url: `https://music.youtube.com/watch?v=f${k}`, title, artist, durationSec: d, cover: cover(k * 70) }));
    },
  };
  setBackend(backend);
  setState({ status: 'open', user: { id: '0', name: 'Toi' }, guild: { id: '0', name: 'Les potes (démo)' }, game });
  push();
  setInterval(() => {
    if (!cur.paused && pos() >= (cur.durationSec ?? 0)) next();
    if (getState().player) push();
  }, 5000);
}
