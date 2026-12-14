// Pages artiste et album : titres populaires, discographie, pistes d'un album, ajout à la file depuis la page.
import { useEffect, useState } from 'preact/hooks';
import { Icon } from './icons';
import { api } from './store';
import { fmt, report } from './ui';
import type { AlbumCard, AlbumPage, ArtistHit, ArtistPage, SearchItem } from './types';

/** Une page de la navigation : on peut aller d'un artiste à un album, puis à un artiste similaire, etc. */
export type Page = { kind: 'artist'; id: string; name?: string } | { kind: 'album'; id: string; name?: string };

/** Feuille plein écran avec sa pile de pages (retour arrière par le bouton ou Échap). */
export function Browser({ start, onClose }: { start: Page; onClose: () => void }) {
  const [stack, setStack] = useState<Page[]>([start]);
  const page = stack[stack.length - 1]!;
  const open = (p: Page) => setStack((s) => [...s, p]);
  const back = () => (stack.length > 1 ? setStack((s) => s.slice(0, -1)) : onClose());

  useEffect(() => {
    const f = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      back();
    };
    addEventListener('keydown', f, true);
    return () => removeEventListener('keydown', f, true);
  }, [stack.length]);

  return (
    <div class="sheet-bg">
      <button type="button" class="sheet-scrim" aria-label="Fermer" onClick={onClose} />
      <div class="sheet browser" role="dialog" aria-modal="true" aria-label={page.name ?? (page.kind === 'artist' ? 'Artiste' : 'Album')}>
        <div class="browser-bar">
          <button type="button" class="icon-btn" title={stack.length > 1 ? 'Retour' : 'Fermer'} onClick={back}>
            <Icon name={stack.length > 1 ? 'back' : 'close'} size={18} />
          </button>
          <span class="crumb">{page.name}</span>
          {stack.length > 1 && (
            <button type="button" class="icon-btn" title="Fermer" onClick={onClose}>
              <Icon name="close" size={18} />
            </button>
          )}
        </div>
        <div class="browser-body" key={`${page.kind}:${page.id}`}>
          {page.kind === 'artist' ? <Artist id={page.id} open={open} /> : <Album id={page.id} open={open} />}
        </div>
      </div>
    </div>
  );
}

/** Charge une page ; `null` = échec. */
function useLoad<T>(load: () => Promise<T | undefined>, deps: unknown[]): T | null | undefined {
  const [v, setV] = useState<T | null>();
  useEffect(() => {
    let live = true;
    setV(undefined);
    load().then((r) => live && setV(r ?? null));
    return () => {
      live = false;
    };
  }, deps);
  return v;
}

function Loading({ v }: { v: unknown }) {
  return v === null ? <p class="browser-msg">Page indisponible pour le moment.</p> : <div class="browser-msg"><span class="spinner" /></div>;
}

async function add(url: string, next = false): Promise<void> {
  report(await api().add(url, next));
}

function Track({ t, n }: { t: SearchItem; n?: number }) {
  return (
    <li>
      {n !== undefined ? <span class="num">{n}</span> : t.cover ? <img class="thumb" src={t.cover} alt="" /> : <span class="thumb" />}
      <span class="info">
        <span class="t">{t.title}</span>
        <span class="a">
          {t.artist}
          {n === undefined && t.album && t.album !== t.title ? ` · ${t.album}` : ''}
        </span>
      </span>
      <span class="dur">{fmt(t.durationSec)}</span>
      <button type="button" class="icon-btn" title="Jouer ensuite" onClick={() => void add(t.url, true)}>
        <Icon name="up" size={16} />
      </button>
      <button type="button" class="icon-btn accent" title="Ajouter à la file" onClick={() => void add(t.url)}>
        <Icon name="plus" size={18} />
      </button>
    </li>
  );
}

function Shelf({ title, items, open }: { title: string; items: AlbumCard[]; open: (p: Page) => void }) {
  if (!items.length) return null;
  return (
    <section>
      <h2>{title}</h2>
      <div class="covers">
        {items.map((a) => (
          <button type="button" key={a.id} class="cover-card" onClick={() => open({ kind: 'album', id: a.id, name: a.title })}>
            {a.cover ? <img src={a.cover} alt="" loading="lazy" /> : <span class="ph" />}
            <span class="t">{a.title}</span>
            <span class="a">{a.subtitle ?? a.year}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

function Artist({ id, open }: { id: string; open: (p: Page) => void }) {
  const a = useLoad<ArtistPage>(() => api().artist(id), [id]);
  const [more, setMore] = useState(false);
  if (!a) return <Loading v={a} />;
  return (
    <>
      <header class="artist-head" style={a.banner ? { backgroundImage: `url("${a.banner}")` } : undefined}>
        <h1>{a.name}</h1>
      </header>
      {a.description && (
        <button type="button" class={`bio ${more ? 'open' : ''}`} aria-expanded={more} onClick={() => setMore(!more)}>
          {a.description}
        </button>
      )}
      {a.top.length > 0 && (
        <section>
          <h2>Titres populaires</h2>
          <ul class="tracks">
            {a.top.map((t) => (
              <Track key={t.url} t={t} />
            ))}
          </ul>
        </section>
      )}
      <Shelf title="Albums" items={a.albums} open={open} />
      <Shelf title="Singles et EP" items={a.singles} open={open} />
      {a.similar.length > 0 && (
        <section>
          <h2>Artistes similaires</h2>
          <div class="covers">
            {a.similar.map((s) => (
              <button type="button" key={s.id} class="cover-card round" onClick={() => open({ kind: 'artist', id: s.id, name: s.name })}>
                {s.thumb ? <img src={s.thumb} alt="" loading="lazy" /> : <span class="ph" />}
                <span class="t">{s.name}</span>
                <span class="a">{s.subtitle}</span>
              </button>
            ))}
          </div>
        </section>
      )}
    </>
  );
}

function Album({ id }: { id: string; open: (p: Page) => void }) {
  const l = useLoad<AlbumPage>(() => api().album(id), [id]);
  const [busy, setBusy] = useState(false);
  if (!l) return <Loading v={l} />;
  const addAll = async (next: boolean) => {
    if (!l.url) return;
    setBusy(true);
    await add(l.url, next);
    setBusy(false);
  };
  return (
    <>
      <header class="album-head">
        {l.cover ? <img src={l.cover} alt="" /> : <span class="ph" />}
        <div>
          <span class="kicker">{l.subtitle}</span>
          <h1>{l.title}</h1>
          {l.artist && <span class="a">{l.artist}</span>}
          {l.info && <span class="a faint">{l.info}</span>}
          {l.url && (
            <div class="album-actions">
              <button type="button" class="primary-btn" disabled={busy} onClick={() => void addAll(false)}>
                <Icon name="plus" size={16} /> Tout ajouter
              </button>
              <button type="button" class="ghost-btn" disabled={busy} onClick={() => void addAll(true)}>
                <Icon name="up" size={16} /> Jouer ensuite
              </button>
              {busy && <span class="spinner small" />}
            </div>
          )}
        </div>
      </header>
      <ul class="tracks numbered">
        {l.tracks.map((t, k) => (
          <Track key={t.url} t={t} n={k + 1} />
        ))}
      </ul>
    </>
  );
}

/** Ligne « artiste » en tête des résultats de recherche. */
export function ArtistRow({ a, onOpen }: { a: ArtistHit; onOpen: () => void }) {
  return (
    <li class="artist-row">
      <button type="button" class="artist-link" onClick={onOpen}>
        {a.thumb ? <img class="thumb round" src={a.thumb} alt="" /> : <span class="thumb round" />}
        <span class="info">
          <span class="t">{a.name}</span>
          <span class="a">Artiste{a.subtitle ? ` · ${a.subtitle}` : ''}</span>
        </span>
        <Icon name="chevron" size={18} />
      </button>
    </li>
  );
}
