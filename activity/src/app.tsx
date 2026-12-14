import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { ArtistRow, Browser, type Page } from './artist';
import { Blindtest } from './blindtest';
import { Icon } from './icons';
import { Floats, Markers, ReactionBar, useReplay } from './reactions';
import { Room } from './room';
import { Visualizer, WaveBar } from './visual';
import { act, fmt, hex, report, toast, toastSet } from './ui';
import { api, getLatency, getState, positionNow, setLatency, useApp, useFrame, type AppState } from './store';
import type { ArtistHit, LyricsView, PlayerAction, PlayerView, SearchItem, TrackView } from './types';

function useWide(): boolean {
  const q = '(min-width: 860px)';
  const [wide, setWide] = useState(() => matchMedia(q).matches);
  useEffect(() => {
    const m = matchMedia(q);
    const f = () => setWide(m.matches);
    m.addEventListener('change', f);
    return () => m.removeEventListener('change', f);
  }, []);
  return wide;
}

// ------------------------------------------------------------------ racine

export function App() {
  const s = useApp();
  const [t, setT] = useState<{ text: string; bad?: boolean }>();
  toastSet.current = setT;

  let body: import('preact').JSX.Element;
  if (s.status === 'outside') body = <Splash title="Ouvre-moi depuis Discord" text="Cette page est l’écran du lecteur DiscoBot. Lance-la avec le bouton « Ouvrir l’écran » du panneau, dans un salon vocal." />;
  else if (s.status === 'error') body = <Splash title="Impossible de se connecter" text={s.error ?? 'Erreur inconnue.'} />;
  else if (s.status === 'auth' || s.status === 'connecting' || s.player === undefined) body = <Splash title="Connexion au lecteur…" spinner />;
  else body = <Main s={s} />;

  const accent = hex(s.player?.current?.accent);
  return (
    <div class="root" style={{ '--accent': accent }}>
      <Backdrop cover={s.player?.current?.cover} />
      {body}
      {s.status === 'reconnecting' && <div class="banner">Connexion perdue, reconnexion…</div>}
      <Floats />
      {t && <div class={`toast ${t.bad ? 'bad' : ''}`}>{t.text}</div>}
    </div>
  );
}

function Backdrop({ cover }: { cover?: string }) {
  return <div class="backdrop">{cover && <img src={cover} alt="" />}</div>;
}

function Splash({ title, text, spinner }: { title: string; text?: string; spinner?: boolean }) {
  return (
    <div class="splash">
      {spinner && <div class="spinner" />}
      <h1>{title}</h1>
      {text && <p>{text}</p>}
    </div>
  );
}

type Tab = 'player' | 'lyrics' | 'visual' | 'room' | 'queue';

function Main({ s }: { s: AppState }) {
  const wide = useWide();
  const [tab, setTab] = useState<Tab>(() => (new URLSearchParams(location.search).get('tab') as Tab | null) ?? 'player');
  const [settings, setSettings] = useState(false);
  const p = s.player;
  const left: Tab = tab === 'queue' && wide ? 'player' : tab;
  useShortcuts(!s.game && !settings, setTab);

  return (
    <div class="main">
      <header class="top">
        <div class="where">
          <span class="plate">
            Discobot <small>DB-1</small>
          </span>
          <span class="dot" title="Connecté" />
          <span class="guild">{s.guild?.name}</span>
        </div>
        <nav class="tabs" style={s.game ? { visibility: 'hidden' } : undefined}>
          <TabBtn on={left === 'player'} onClick={() => setTab('player')}>
            Lecteur
          </TabBtn>
          <TabBtn on={left === 'lyrics'} onClick={() => setTab('lyrics')}>
            Paroles
          </TabBtn>
          <TabBtn on={left === 'visual'} onClick={() => setTab('visual')}>
            Visu
          </TabBtn>
          <TabBtn on={left === 'room'} onClick={() => setTab('room')}>
            Salon
          </TabBtn>
          {!wide && (
            <TabBtn on={tab === 'queue'} onClick={() => setTab('queue')}>
              File{p?.queue.length ? ` · ${p.queue.length}` : ''}
            </TabBtn>
          )}
        </nav>
        <div class="right">
          <Listeners p={p} />
          <button type="button" class="icon-btn" title="Réglages" onClick={() => setSettings(true)}>
            <Icon name="gear" size={18} />
          </button>
        </div>
      </header>

      {s.game ? (
        <div class="content">
          <section class="pane left">
            <Blindtest g={s.game} userId={s.user?.id} canStop={false} />
          </section>
        </div>
      ) : (
      <div class={`content ${wide ? 'wide' : ''}`}>
        <section class="pane left">
          {left === 'room' ? (
            <Room />
          ) : !p ? (
            <Idle />
          ) : left === 'lyrics' ? (
            <Lyrics s={s} />
          ) : left === 'visual' ? (
            <Visualizer title={p.current?.title} artist={p.current?.artist} />
          ) : tab === 'queue' ? (
            <Queue p={p} />
          ) : (
            <NowPlaying p={p} />
          )}
        </section>
        {wide && (
          <section class="pane side">
            {p ? <Queue p={p} /> : <AddBox />}
          </section>
        )}
      </div>
      )}
      {settings && <Settings onClose={() => setSettings(false)} />}
    </div>
  );
}

/** Raccourcis clavier, affichés dans les réglages. */
const SHORTCUTS: [string, string][] = [
  ['Espace', 'Lecture / pause'],
  ['← / →', 'Reculer / avancer de 10 s'],
  ['N', 'Morceau suivant'],
  ['P', 'Morceau précédent'],
  ['L', 'Ajouter / retirer des favoris'],
  ['/', 'Chercher un morceau'],
  ['1 à 4', 'Lecteur, paroles, visu, salon'],
];

/** L'action d'une touche, ou undefined si la touche ne fait rien. */
function shortcutFor(key: string): PlayerAction | 'fav' | 'search' | Tab | { seekBy: number } | undefined {
  switch (key) {
    case ' ':
      return { type: 'toggle' };
    case 'ArrowLeft':
      return { seekBy: -10 };
    case 'ArrowRight':
      return { seekBy: 10 };
    case 'n':
    case 'N':
      return { type: 'skip' };
    case 'p':
    case 'P':
      return { type: 'prev' };
    case 'l':
    case 'L':
      return 'fav';
    case '/':
      return 'search';
    case '1':
      return 'player';
    case '2':
      return 'lyrics';
    case '3':
      return 'visual';
    case '4':
      return 'room';
  }
  return undefined;
}

function useShortcuts(on: boolean, setTab: (t: Tab) => void): void {
  useEffect(() => {
    if (!on) return;
    const f = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
      const el = e.target as HTMLElement | null;
      // Pas de raccourci pendant la saisie, ni sur un bouton (Espace l'active déjà).
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
      if (e.key === ' ' && el?.tagName === 'BUTTON') return;
      const s = shortcutFor(e.key);
      if (!s) return;
      const cur = getState().player?.current;
      e.preventDefault();
      if (s === 'search') {
        const input = document.querySelector<HTMLInputElement>('.search input');
        if (input) input.focus();
        else setTab('queue');
      } else if (s === 'fav') {
        if (cur) void favToggle();
      } else if (typeof s === 'string') setTab(s);
      else if ('seekBy' in s) {
        if (cur?.durationSec) void act({ type: 'seek', sec: Math.max(0, Math.min(cur.durationSec - 1, positionNow() + s.seekBy)) });
      } else if (cur) void act(s);
    };
    addEventListener('keydown', f);
    return () => removeEventListener('keydown', f);
  }, [on]);
}

async function favToggle(): Promise<void> {
  report(await api().fav());
}

function TabBtn({ on, onClick, children }: { on: boolean; onClick: () => void; children: preact.ComponentChildren }) {
  return (
    <button type="button" class={`tab ${on ? 'on' : ''}`} onClick={onClick}>
      {children}
    </button>
  );
}

function Listeners({ p }: { p?: PlayerView | null }) {
  if (!p?.listeners.length) return null;
  const shown = p.listeners.slice(0, 5);
  return (
    <div class="listeners" title={p.listeners.map((l) => l.name).join(', ')}>
      {shown.map((l) => (
        <img key={l.id} src={l.avatar} alt={l.name} />
      ))}
      {p.listeners.length > shown.length && <span class="more">+{p.listeners.length - shown.length}</span>}
    </div>
  );
}

function Idle() {
  const { resume } = useApp();
  const [busy, setBusy] = useState(false);
  return (
    <div class="idle">
      <h1>Rien ne joue</h1>
      {resume && (
        <div class="resume">
          <div>
            <strong>Session interrompue</strong>
            <span>
              {resume.count} morceau{resume.count > 1 ? 'x' : ''}, à partir de « {resume.first} »
            </span>
          </div>
          <button
            type="button"
            class="primary"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              report(await api().resume());
              setBusy(false);
            }}
          >
            <Icon name="play" size={16} /> Reprendre
          </button>
        </div>
      )}
      <p>Cherche un morceau pour lancer la musique dans ton salon vocal.</p>
      <AddBox />
    </div>
  );
}

// ------------------------------------------------------------------ lecteur

function NowPlaying({ p }: { p: PlayerView }) {
  const c = p.current;
  useReplay(c?.id, !c || c.paused);
  if (!c) {
    return (
      <div class="idle">
        <h1>File terminée</h1>
        <p>Ajoute un morceau pour relancer.</p>
        <AddBox />
      </div>
    );
  }
  return (
    <div class="now">
      <div class="vfd">
        <Turntable cover={c.cover} paused={c.paused} />
        <div class="meta">
          <div class="vfd-line">
            <span>{c.paused ? '❚❚ PAUSE' : '▶ LECTURE'}</span>
            <span class={`badge ${c.bitPerfect ? 'gold' : ''}`} title={c.bitPerfect ? 'Le son YouTube est transmis tel quel, sans ré-encodage' : 'Ré-encodé une seule fois'}>
              {c.badge}
            </span>
          </div>
          <div class="title-row">
            <h1 class="title" title={c.title}>
              {c.title}
            </h1>
            <button type="button" class={`like ${c.liked ? 'on' : ''}`} title={c.liked ? 'Retirer de mes favoris (L)' : 'Ajouter à mes favoris (L)'} aria-pressed={Boolean(c.liked)} onClick={() => void favToggle()}>
              <Icon name={c.liked ? 'heart' : 'heartLine'} size={22} />
            </button>
          </div>
          {c.artist && <div class="artist">{c.artist}</div>}
          <div class="sub">
            <span class="by">mis par {c.requestedBy}</span>
          </div>
          <Progress c={c} />
        </div>
      </div>
      <Controls p={p} />
      <ReactionBar />
      <Modes p={p} />
      {p.activity && <div class="activity">{p.activity}</div>}
    </div>
  );
}

/** Platine : le disque tourne à 33 tours, la pochette sert d'étiquette ; le bras se lève à la pause. */
function Turntable({ cover, paused }: { cover?: string; paused: boolean }) {
  return (
    <div class={`deck ${paused ? 'paused' : ''}`} aria-hidden="true">
      <div class="disc">
        <div class="label">{cover ? <img src={cover} alt="" /> : <span>♪</span>}</div>
      </div>
      <div class="sheen" />
      <div class="pivot" />
      <div class="tonearm" />
    </div>
  );
}

function Progress({ c }: { c: NonNullable<PlayerView['current']> }) {
  useFrame(!c.paused);
  const app = useApp();
  const reactions = app.reactions.itemId === c.id ? app.reactions.list : [];
  const wave = app.wave?.itemId === c.id ? app.wave : undefined;
  const bar = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<number>();
  const dur = c.durationSec;
  const pos = drag ?? positionNow();
  const ratio = dur ? Math.min(1, pos / dur) : 0;

  const at = (e: PointerEvent) => {
    const r = bar.current!.getBoundingClientRect();
    return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * (dur ?? 0);
  };
  const down = (e: PointerEvent) => {
    if (!dur) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setDrag(at(e));
  };
  const move = (e: PointerEvent) => drag !== undefined && setDrag(at(e));
  const up = (e: PointerEvent) => {
    if (drag === undefined) return;
    const sec = at(e);
    setDrag(undefined);
    void act({ type: 'seek', sec });
  };

  return (
    <div class="progress">
      <Markers list={reactions} dur={c.durationSec} />
      <div
        class={`bar ${dur ? '' : 'live'} ${drag !== undefined ? 'dragging' : ''} ${wave ? 'wavebar' : ''}`}
        ref={bar}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={() => setDrag(undefined)}
      >
        {wave ? (
          <WaveBar wave={wave} ratio={ratio} />
        ) : (
          <>
            <div class="fill" style={{ width: `${ratio * 100}%` }} />
            <div class="knob" style={{ left: `${ratio * 100}%` }} />
          </>
        )}
      </div>
      <div class="times">
        <span>{fmt(pos)}</span>
        <span>{dur ? `-${fmt(dur - pos)}` : 'direct'}</span>
      </div>
    </div>
  );
}

function Controls({ p }: { p: PlayerView }) {
  const c = p.current!;
  const votes = c.skipVotes && c.skipNeeded ? `${c.skipVotes}/${c.skipNeeded}` : undefined;
  return (
    <div class="controls">
      <button type="button" class={`ctl ${p.settings.loop !== 'off' ? 'active' : ''}`} title="Boucle" onClick={() => void act({ type: 'loop' })}>
        <Icon name="loop" />
        {p.settings.loop === 'track' && <span class="pip">1</span>}
      </button>
      <button type="button" class="ctl" title="Précédent" data-key="P" onClick={() => void act({ type: 'prev' })}>
        <Icon name="prev" size={26} />
      </button>
      <button type="button" class="ctl big" title={c.paused ? 'Lecture' : 'Pause'} data-key="␣" onClick={() => void act({ type: 'toggle' })}>
        <Icon name={c.paused ? 'play' : 'pause'} size={32} />
      </button>
      <button type="button" class="ctl" title={c.skipNeeded ? 'Voter pour passer' : 'Suivant'} data-key="N" onClick={() => void act({ type: 'skip' })}>
        <Icon name="next" size={26} />
        {votes && <span class="pip wide">{votes}</span>}
      </button>
      <button type="button" class="ctl" title="Mélanger la file" disabled={p.queue.length < 2} onClick={() => void act({ type: 'shuffle' })}>
        <Icon name="shuffle" />
      </button>
    </div>
  );
}

const RADIO_LABEL = { off: 'Radio coupée', similar: 'Radio : similaires', room: 'Radio du salon' } as const;

function Modes({ p }: { p: PlayerView }) {
  const st = p.settings;
  return (
    <div class="modes">
      <button type="button" class={`chip ${st.radio !== 'off' ? 'on' : ''}`} onClick={() => void act({ type: 'radio' })} title="Quand la file est vide">
        <Icon name="radio" size={16} /> {RADIO_LABEL[st.radio]}
      </button>
      <button type="button" class={`chip ${st.fair ? 'on' : ''}`} onClick={() => void act({ type: 'fair' })} title="Alterne les morceaux de chaque personne">
        <Icon name="scale" size={16} /> File équitable
      </button>
      <button type="button" class={`chip ${st.karaoke ? 'on' : ''}`} onClick={() => void act({ type: 'karaoke' })} title="Paroles dans le panneau Discord">
        <Icon name="mic" size={16} /> Karaoké
      </button>
    </div>
  );
}

// ------------------------------------------------------------------ paroles

function lineIndex(lines: { t: number }[], t: number): number {
  let lo = 0;
  let hi = lines.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid]!.t <= t) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}

function Lyrics({ s }: { s: AppState }) {
  const c = s.player?.current;
  const l: LyricsView | null = s.lyrics && c && s.lyrics.itemId === c.id ? s.lyrics : null;
  useFrame(Boolean(c && !c.paused && l?.lines));
  const box = useRef<HTMLDivElement>(null);
  const lines = l?.lines ?? [];
  const idx = lineIndex(lines, positionNow());

  useEffect(() => {
    const el = box.current?.querySelector<HTMLElement>(`[data-i="${Math.max(0, idx)}"]`);
    el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [idx, l?.itemId]);

  if (!c) return <Splash title="Rien ne joue" />;
  if (!l || l.state === 'loading') return <Splash title="Recherche des paroles…" spinner />;
  if (l.state === 'none') return <Splash title="Pas de paroles synchronisées" text={`LRCLIB n’a rien pour « ${c.title} ».`} />;
  return (
    <div class="lyrics" ref={box}>
      <div class="pad" />
      {lines.map((ln, i) => (
        <button type="button" key={i} data-i={i} class={`line ${i === idx ? 'cur' : i < idx ? 'past' : ''}`} onClick={() => void act({ type: 'seek', sec: ln.t })}>
          {ln.text || '♪'}
        </button>
      ))}
      <div class="pad" />
    </div>
  );
}

// ------------------------------------------------------------------ file

function Queue({ p }: { p: PlayerView }) {
  const [order, setOrder] = useState<TrackView[]>();
  // Ordre optimiste après un glisser-déposer, jusqu'au prochain état du serveur.
  useEffect(() => setOrder(undefined), [p.ts]);
  const items = order ?? p.queue;
  const total = useMemo(() => p.queue.reduce((a, t) => a + (t.durationSec ?? 0), 0), [p.queue]);

  const [drag, setDrag] = useState<{ id: string; from: number; y0: number; dy: number; h: number }>();
  const target = drag ? Math.max(0, Math.min(items.length - 1, drag.from + Math.round(drag.dy / drag.h))) : -1;

  const start = (e: PointerEvent, i: number) => {
    const row = (e.currentTarget as HTMLElement).closest('li')!;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setDrag({ id: items[i]!.id, from: i, y0: e.clientY, dy: 0, h: row.getBoundingClientRect().height });
  };
  const move = (e: PointerEvent) => drag && setDrag({ ...drag, dy: e.clientY - drag.y0 });
  const end = () => {
    if (!drag) return;
    const to = target;
    setDrag(undefined);
    if (to === drag.from) return;
    const next = [...items];
    const [it] = next.splice(drag.from, 1);
    next.splice(to, 0, it!);
    setOrder(next);
    void act({ type: 'move', id: drag.id, to: to + 1 });
  };

  const shift = (i: number): number => {
    if (!drag || i === drag.from) return 0;
    if (drag.from < target && i > drag.from && i <= target) return -drag.h;
    if (drag.from > target && i < drag.from && i >= target) return drag.h;
    return 0;
  };

  return (
    <div class="queue">
      <AddBox />
      <div class="qhead">
        <h2>À suivre</h2>
        <span>
          {p.queue.length} morceau{p.queue.length > 1 ? 'x' : ''}
          {total ? ` · ${fmt(total)}` : ''}
        </span>
      </div>
      {!items.length && <p class="empty">{p.settings.radio !== 'off' ? 'File vide : la radio prendra le relais.' : 'La file est vide.'}</p>}
      <ol class={drag ? 'dragging' : ''}>
        {items.map((t, i) => (
          <li
            key={t.id}
            class={drag?.id === t.id ? 'lifted' : ''}
            style={{ transform: `translateY(${drag?.id === t.id ? drag.dy : shift(i)}px)` }}
          >
            <span class="grip" onPointerDown={(e) => start(e, i)} onPointerMove={move} onPointerUp={end} onPointerCancel={() => setDrag(undefined)} title="Glisser pour déplacer">
              <Icon name="grip" size={16} />
            </span>
            <span class="pos">{i + 1}</span>
            {t.cover ? <img class="thumb" src={t.cover} alt="" loading="lazy" /> : <span class="thumb" />}
            <span class="info">
              <span class="t">{t.title}</span>
              <span class="a">
                {t.artist ? `${t.artist} · ` : ''}
                {t.requestedBy}
              </span>
            </span>
            <span class="dur">{fmt(t.durationSec)}</span>
            <span class="row-actions">
              <button type="button" class="icon-btn" title="Jouer maintenant" onClick={() => void act({ type: 'playNow', id: t.id })}>
                <Icon name="playSmall" size={16} />
              </button>
              {i > 0 && (
                <button type="button" class="icon-btn" title="Mettre ensuite" onClick={() => void act({ type: 'move', id: t.id, to: 1 })}>
                  <Icon name="up" size={16} />
                </button>
              )}
              <button type="button" class="icon-btn danger" title="Retirer" onClick={() => void act({ type: 'remove', id: t.id })}>
                <Icon name="trash" size={16} />
              </button>
            </span>
          </li>
        ))}
      </ol>
      <History list={p.history} />
    </div>
  );
}

/** Derniers morceaux joués, repliable, avec « rejouer ensuite ». */
function History({ list }: { list: TrackView[] }) {
  const [open, setOpen] = useState(false);
  if (!list.length) return null;
  return (
    <div class="history">
      <button type="button" class="qhead fold" aria-expanded={open} onClick={() => setOpen(!open)}>
        <h2>Déjà joués</h2>
        <span>
          {list.length} · {open ? 'masquer' : 'afficher'}
        </span>
      </button>
      {open && (
        <ol>
          {list.map((t) => (
            <li key={t.id}>
              {t.cover ? <img class="thumb" src={t.cover} alt="" loading="lazy" /> : <span class="thumb" />}
              <span class="info">
                <span class="t">{t.title}</span>
                <span class="a">
                  {t.artist ? `${t.artist} · ` : ''}
                  {t.requestedBy}
                </span>
              </span>
              <span class="dur">{fmt(t.durationSec)}</span>
              {t.url && (
                <span class="row-actions">
                  <button type="button" class="icon-btn" title="Rejouer ensuite" onClick={() => void api().add(t.url!, true).then(report)}>
                    <Icon name="replay" size={16} />
                  </button>
                </span>
              )}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function AddBox() {
  const [q, setQ] = useState('');
  const [res, setRes] = useState<SearchItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [favs, setFavs] = useState<SearchItem[]>();
  const [artists, setArtists] = useState<ArtistHit[]>([]);
  const [page, setPage] = useState<Page>();
  const seq = useRef(0);
  const isLink = /^https?:\/\/|^spotify:/i.test(q.trim());

  const showFavs = async () => {
    if (favs) return setFavs(undefined);
    const r = await api().favorites();
    if (!r.length) return toast('Pas encore de favoris : clique ❤️ (ou L) pendant un morceau que tu aimes.');
    setFavs(r);
  };
  // Favoris ouverts : la saisie filtre la liste au lieu de chercher.
  const shownFavs = favs?.filter((f) => `${f.title} ${f.artist}`.toLowerCase().includes(q.trim().toLowerCase()));

  useEffect(() => {
    const text = q.trim();
    if (favs || text.length < 2 || isLink) {
      setArtists([]);
      return setRes([]);
    }
    const n = ++seq.current;
    const t = setTimeout(() => {
      // Les deux recherches partent ensemble ; chacune s'affiche dès qu'elle arrive.
      void api()
        .search(text)
        .then((r) => n === seq.current && setRes(r));
      void api()
        .artists(text)
        .then((a) => n === seq.current && setArtists(a));
    }, 300);
    return () => clearTimeout(t);
  }, [q]);

  const add = async (query: string, next = false) => {
    setBusy(true);
    const r = await api().add(query, next);
    setBusy(false);
    report(r);
    if (!r.error) {
      setQ('');
      setRes([]);
      setArtists([]);
      setFavs(undefined);
    }
  };
  const openArtist = (a: ArtistHit) => {
    setPage({ kind: 'artist', id: a.id, name: a.name });
    setQ('');
    setRes([]);
    setArtists([]);
  };
  const shownArtists = shownFavs ? [] : artists;
  const list = shownFavs ?? res;

  return (
    <div class="add">
      <form
        class="search"
        onSubmit={(e) => {
          e.preventDefault();
          if (shownFavs) {
            if (shownFavs[0]) void add(shownFavs[0].url);
          } else if (q.trim()) void add(q.trim());
        }}
      >
        <Icon name="search" size={18} />
        <input
          value={q}
          onInput={(e) => setQ((e.target as HTMLInputElement).value)}
          placeholder={favs ? 'Filtrer mes favoris' : 'Ajouter : recherche ou lien YouTube, SoundCloud, Spotify'}
          maxLength={400}
          onKeyDown={(e) => {
            if (e.key !== 'Escape') return;
            setQ('');
            setFavs(undefined);
            (e.target as HTMLInputElement).blur();
          }}
        />
        <button type="button" class={`icon-btn fav-btn ${favs ? 'on' : ''}`} title="Mes favoris" aria-pressed={Boolean(favs)} onClick={() => void showFavs()}>
          <Icon name={favs ? 'heart' : 'heartLine'} size={18} />
        </button>
        {busy ? <span class="spinner small" /> : q && <button type="submit" class="go">{isLink ? 'Ajouter' : 'Entrée'}</button>}
      </form>
      {shownFavs && !shownFavs.length && <p class="results empty">Aucun favori ne correspond.</p>}
      {page && <Browser start={page} onClose={() => setPage(undefined)} />}
      {list.length + shownArtists.length > 0 && (
        <ul class="results">
          {shownArtists.map((a) => (
            <ArtistRow key={a.id} a={a} onOpen={() => openArtist(a)} />
          ))}
          {shownArtists.length > 0 && list.length > 0 && <li class="sep" aria-hidden="true" />}
          {list.map((r) => (
            <li key={r.url}>
              {r.cover ? <img class="thumb" src={r.cover} alt="" /> : <span class="thumb" />}
              <span class="info">
                <span class="t">{r.title}</span>
                <span class="a">
                  {r.artist}
                  {r.album ? ` · ${r.album}` : ''}
                </span>
              </span>
              <span class="dur">{fmt(r.durationSec)}</span>
              <button type="button" class="icon-btn" title="Jouer ensuite" disabled={busy} onClick={() => void add(r.url, true)}>
                <Icon name="up" size={16} />
              </button>
              <button type="button" class="icon-btn accent" title="Ajouter à la file" disabled={busy} onClick={() => void add(r.url)}>
                <Icon name="plus" size={18} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ réglages

function Settings({ onClose }: { onClose: () => void }) {
  const [ms, setMs] = useState(getLatency());
  useEffect(() => {
    const f = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    addEventListener('keydown', f);
    return () => removeEventListener('keydown', f);
  }, []);
  return (
    <div class="sheet-bg">
      <button type="button" class="sheet-scrim" aria-label="Fermer les réglages" onClick={onClose} />
      <div class="sheet" role="dialog" aria-modal="true" aria-label="Réglages de l’écran">
        <div class="sheet-head">
          <h2>Réglages de l’écran</h2>
          <button type="button" class="icon-btn" onClick={onClose} title="Fermer">
            <Icon name="close" size={18} />
          </button>
        </div>
        <label class="field">
          <span>
            Décalage avec le son : <b>{ms} ms</b>
          </span>
          <input
            type="range"
            min={0}
            max={800}
            step={20}
            value={ms}
            onInput={(e) => {
              const v = Number((e.target as HTMLInputElement).value);
              setMs(v);
              setLatency(v);
            }}
          />
          <small>Le son de Discord arrive un peu après l’image. Si les paroles sont en avance, augmente ; en retard, diminue. Réglage propre à cet appareil.</small>
        </label>
        <div class="field">
          <span>Raccourcis clavier</span>
          <dl class="keys">
            {SHORTCUTS.map(([k, d]) => (
              <div key={k}>
                <dt>
                  <kbd>{k}</kbd>
                </dt>
                <dd>{d}</dd>
              </div>
            ))}
          </dl>
        </div>
        <button type="button" class="danger-btn" onClick={() => void act({ type: 'stop' }).then(onClose)}>
          <Icon name="stop" size={16} /> Arrêter la musique et vider la file
        </button>
      </div>
    </div>
  );
}
