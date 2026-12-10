/** Onglet « Salon » : la soirée, les goûts de chacun, qui s'accorde avec qui. */
import { useEffect, useState } from 'preact/hooks';
import { api } from './store';
import type { RoomProfile } from './types';

function hhmm(t: number): string {
  return new Date(t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
}

export function Room() {
  const [p, setP] = useState<RoomProfile>();
  const [err, setErr] = useState(false);
  useEffect(() => {
    let alive = true;
    const load = () =>
      api()
        .profile()
        .then((x) => {
          if (!alive) return;
          if (x) setP(x);
          else setErr(true);
        });
    void load();
    const t = setInterval(load, 30_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  if (!p) return <div class="room-wait">{err ? 'Profil indisponible pour le moment.' : 'Chargement du profil du salon…'}</div>;
  const t = p.tonight;
  return (
    <div class="room">
      <div class="stats">
        <Stat value={t.tracks} label={`morceau${t.tracks > 1 ? 'x' : ''} ce soir`} />
        <Stat value={`${t.minutes} min`} label="d’écoute" />
        <Stat value={t.skipped} label={`passé${t.skipped > 1 ? 's' : ''}`} />
        {p.cohesion !== undefined && <Stat value={`${p.cohesion} %`} label="cohésion du salon" accent />}
      </div>

      <section>
        <h3>Dans le salon</h3>
        <div class="people">
          {p.people.map((x) => (
            <div class="person" key={x.id}>
              <img src={x.avatar} alt="" />
              <div class="pinfo">
                <b>{x.name}</b>
                {x.topArtists.length ? (
                  <div class="tags">
                    {x.topArtists.map((a) => (
                      <span key={a}>{a}</span>
                    ))}
                  </div>
                ) : (
                  <small class="muted">Pas encore d’historique</small>
                )}
              </div>
            </div>
          ))}
        </div>
      </section>

      {p.pairs.length > 0 && (
        <section>
          <h3>Affinités</h3>
          <ul class="pairs">
            {p.pairs.map((x) => (
              <li key={`${x.a}-${x.b}`}>
                <div class="prow">
                  <span>
                    {x.a} <span class="muted">&</span> {x.b}
                  </span>
                  <b>{x.score} %</b>
                </div>
                <div class="meter">
                  <div style={{ width: `${x.score}%` }} />
                </div>
                {x.shared.length > 0 && <small class="muted">En commun : {x.shared.join(', ')}</small>}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section>
        <h3>La soirée{t.requesters.length ? ` · ${t.requesters.map((r) => `${r.name} ${r.n}`).join(' · ')}` : ''}</h3>
        {t.timeline.length ? (
          <ol class="timeline">
            {t.timeline.map((x, k) => (
              <li key={k} class={x.skipped ? 'skipped' : ''}>
                <time>{hhmm(x.at)}</time>
                <span class="tt">
                  {x.title}
                  {x.artist && <span class="muted"> — {x.artist}</span>}
                </span>
                <span class="muted">{x.by}</span>
              </li>
            ))}
          </ol>
        ) : (
          <p class="muted">Rien d’écouté jusqu’au bout pour l’instant.</p>
        )}
      </section>
    </div>
  );
}

function Stat({ value, label, accent }: { value: string | number; label: string; accent?: boolean }) {
  return (
    <div class={`stat ${accent ? 'accent' : ''}`}>
      <b>{value}</b>
      <span>{label}</span>
    </div>
  );
}
