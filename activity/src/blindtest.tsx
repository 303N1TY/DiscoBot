/** Écran du blind test : buzzer (4 propositions) ou saisie libre avec bonus, révélation, podium. */
import { useEffect, useRef, useState } from 'preact/hooks';
import { api, serverNow, useFrame } from './store';
import type { BlindtestMove, GameView } from './types';
import { report } from './ui';

const COLORS = ['#e5484d', '#3e9bf0', '#f5a524', '#30a46c'];
const KEYS = ['1', '2', '3', '4'];
const TYPED_BONUS = 300;

async function send(m: BlindtestMove): Promise<boolean> {
  const r = await api().bt(m);
  report(r);
  return !r.error;
}

export function Blindtest({ g, userId, canStop }: { g: GameView; userId?: string; canStop: boolean }) {
  return (
    <div class="bt">
      <div class="bt-head">
        <span class="bt-tag">🎯 Blind test</span>
        {g.round > 0 && (
          <span class="bt-round">
            Manche {g.round}/{g.total}
          </span>
        )}
        <span class="grow" />
        {g.phase === 'playing' && (
          <span class="bt-count">
            {g.answers} réponse{g.answers > 1 ? 's' : ''}
          </span>
        )}
        {(canStop || g.hostId === userId) && g.phase !== 'end' && !g.stopped && (
          <button type="button" class="chip" onClick={() => void send({ kind: 'stop' })}>
            Arrêter
          </button>
        )}
      </div>
      <div class="bt-body">
        {g.phase === 'playing' ? (
          <Playing g={g} />
        ) : g.phase === 'reveal' || (g.phase === 'loading' && g.reveal) ? (
          <Reveal g={g} userId={userId} />
        ) : g.phase === 'end' ? (
          <Podium g={g} userId={userId} />
        ) : (
          <div class="bt-wait">
            <div class="spinner" />
            <p>{g.round ? 'Manche suivante…' : 'La partie commence…'}</p>
          </div>
        )}
      </div>
    </div>
  );
}

function Countdown({ g }: { g: GameView }) {
  useFrame(true);
  const total = g.clipSec * 1000;
  const left = Math.max(0, (g.endsAt ?? 0) - serverNow());
  const ratio = Math.min(1, left / total);
  const r = 34;
  const c = 2 * Math.PI * r;
  return (
    <div class={`ring ${left < 5000 ? 'hurry' : ''}`}>
      <svg viewBox="0 0 80 80" width="80" height="80" aria-hidden="true">
        <circle cx="40" cy="40" r={r} class="track" />
        <circle cx="40" cy="40" r={r} class="left" style={{ strokeDasharray: c, strokeDashoffset: c * (1 - ratio) }} />
      </svg>
      <span>{Math.ceil(left / 1000)}</span>
    </div>
  );
}

function Playing({ g }: { g: GameView }) {
  const me = g.me;
  const [guess, setGuess] = useState('');
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  // Nouvelle manche : champ vide et focus.
  useEffect(() => {
    setGuess('');
    input.current?.focus();
  }, [g.round]);

  const choose = async (k: number) => {
    if (busy || me.answered) return;
    setBusy(true);
    await send({ kind: 'choice', choice: k });
    setBusy(false);
  };

  // Clavier : 1-4 pour les propositions (une fois affichées).
  useEffect(() => {
    if (!me.peeked || me.answered) return;
    const f = (e: KeyboardEvent) => {
      const k = KEYS.indexOf(e.key);
      if (k >= 0 && document.activeElement?.tagName !== 'INPUT') void choose(k);
    };
    addEventListener('keydown', f);
    return () => removeEventListener('keydown', f);
  }, [me.peeked, me.answered, g.round]);

  if (me.answered) {
    const picked = me.choice !== undefined ? g.choices?.[me.choice] : undefined;
    return (
      <div class="bt-play">
        <Countdown g={g} />
        <div class="locked">
          <div class="lock">🔒</div>
          <h2>Réponse envoyée</h2>
          <p>{me.typed ? `« ${me.typed} » · bonus saisie libre en jeu` : picked ? `${picked.title}${picked.artist ? ` — ${picked.artist}` : ''}` : 'Verdict à la fin de la manche.'}</p>
        </div>
      </div>
    );
  }

  return (
    <div class="bt-play">
      <Countdown g={g} />
      <h1 class="bt-q">Quel est ce morceau ?</h1>
      <form
        class="guess"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!guess.trim() || busy) return;
          setBusy(true);
          await send({ kind: 'guess', text: guess });
          setBusy(false);
        }}
      >
        <input ref={input} value={guess} onInput={(e) => setGuess((e.target as HTMLInputElement).value)} placeholder="Tape le titre…" maxLength={120} autoComplete="off" />
        <button type="submit" disabled={!guess.trim() || busy}>
          Valider
        </button>
      </form>
      <p class="hint">{me.peeked ? 'Saisie libre sans bonus : tu as vu les propositions.' : `Sans regarder les propositions : +${TYPED_BONUS} pts si c’est juste.`}</p>
      {me.peeked ? (
        <div class="choices">
          {g.choices?.map((c, k) => (
            <button type="button" key={k} class="choice" style={{ '--c': COLORS[k] }} disabled={busy} onClick={() => void choose(k)}>
              <span class="key">{k + 1}</span>
              <span class="ct">
                <b>{c.title}</b>
                {c.artist && <small>{c.artist}</small>}
              </span>
            </button>
          ))}
        </div>
      ) : (
        <button type="button" class="peek" onClick={() => void send({ kind: 'peek' })}>
          Voir les 4 propositions
        </button>
      )}
    </div>
  );
}

function Reveal({ g, userId }: { g: GameView; userId?: string }) {
  const r = g.reveal!;
  const mine = g.me.result;
  return (
    <div class="bt-reveal">
      <div class="rv-card">
        {r.cover ? <img src={r.cover} alt="" /> : <div class="art-empty">♪</div>}
        <div>
          <div class="rv-label">C’était</div>
          <h1>{r.title}</h1>
          {r.artist && <div class="artist">{r.artist}</div>}
          {mine && <div class={`verdict ${mine.correct ? 'ok' : 'ko'}`}>{mine.correct ? `✔ Bien joué, +${mine.points} pts` : '✘ Raté'}</div>}
        </div>
      </div>
      <div class="rv-cols">
        <div>
          <h3>Cette manche</h3>
          {r.results.length ? (
            <ul class="rv-list">
              {r.results.map((x) => (
                <li key={x.name}>
                  <span>
                    {x.first ? '⚡' : '✅'} {x.name}
                    {x.typed && <em title="Saisie libre"> ⌨️</em>}
                  </span>
                  <span class="muted">{(x.after / 1000).toFixed(1)} s</span>
                  <b>+{x.points}</b>
                </li>
              ))}
            </ul>
          ) : (
            <p class="muted">Personne n’a trouvé…</p>
          )}
          {r.wrong > 0 && (
            <p class="muted small">
              ❌ {r.wrong} mauvaise{r.wrong > 1 ? 's' : ''} réponse{r.wrong > 1 ? 's' : ''}
            </p>
          )}
        </div>
        <Board g={g} userId={userId} />
      </div>
    </div>
  );
}

function Board({ g, userId }: { g: GameView; userId?: string }) {
  if (!g.board.length) return null;
  return (
    <div>
      <h3>Classement</h3>
      <ol class="board">
        {g.board.map((b, k) => (
          <li key={b.id} class={b.id === userId ? 'me' : ''}>
            <span class="rank">{['🥇', '🥈', '🥉'][k] ?? k + 1}</span>
            <span class="who">{b.name}</span>
            <span class="muted">{b.found} ✔</span>
            <b>{b.points}</b>
          </li>
        ))}
      </ol>
    </div>
  );
}

function Podium({ g, userId }: { g: GameView; userId?: string }) {
  const top = g.board.slice(0, 3);
  // Ordre visuel : 2e, 1er, 3e.
  const order = [top[1], top[0], top[2]];
  return (
    <div class="podium-wrap">
      <h1>🏁 Fin de la partie{g.stopped ? ' (arrêtée)' : ''}</h1>
      {top.length && top[0]!.points > 0 ? (
        <div class="podium">
          {order.map((b, k) =>
            b ? (
              <div key={b.id} class={`step s${k === 1 ? 1 : k === 0 ? 2 : 3}`}>
                <div class="pname">{b.name}</div>
                <div class="ppts">{b.points} pts</div>
                <div class="block">{k === 1 ? '🥇' : k === 0 ? '🥈' : '🥉'}</div>
              </div>
            ) : (
              <div key={k} class="step empty" />
            ),
          )}
        </div>
      ) : (
        <p class="muted">Personne n’a marqué de points.</p>
      )}
      <Board g={g} userId={userId} />
      <p class="muted small">La musique reprend là où elle s’était arrêtée.</p>
    </div>
  );
}
