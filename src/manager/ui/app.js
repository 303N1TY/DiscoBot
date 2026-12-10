// Interface de l'application DiscoBot : assistant de premier lancement puis tableau de bord.
// Pas de framework ni de build : l'état arrive du serveur local (EventSource) et tout est re-rendu à chaque changement.

// --- Session ---------------------------------------------------------------------------------------
const fromHash = new URLSearchParams(location.hash.slice(1)).get('key');
if (fromHash) {
  sessionStorage.setItem('discobot-key', fromHash);
  history.replaceState(null, '', location.pathname);
}
const KEY = sessionStorage.getItem('discobot-key') ?? '';

const root = document.getElementById('root');
const topStatus = document.getElementById('top-status');
const toastEl = document.getElementById('toast');

/** État reçu du serveur (voir AppState dans src/manager/app.ts). */
let S;
let logs = [];
let closed = false;
let lost = false;
/** Étape de l'assistant choisie par la personne (sinon : première étape non faite). */
let step;
const ui = { busy: new Set(), errors: {}, editing: undefined, showToken: false, spotifyOn: undefined, autostart: true };

const STEPS = ['Bienvenue', 'Outils', 'Bot Discord', 'Invitation', 'Options'];
const PORTAL = 'https://discord.com/developers/applications';

// --- Utilitaires -----------------------------------------------------------------------------------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const ext = (href, label, cls = '') => `<a class="button ${cls}" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${label} ↗</a>`;
const busy = (a) => ui.busy.has(a);
const err = (a) => (ui.errors[a] ? `<div class="note bad">${esc(ui.errors[a])}</div>` : '');

let toastTimer;
function toast(text, bad = false) {
  toastEl.textContent = text;
  toastEl.className = bad ? 'bad' : '';
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toastEl.hidden = true), 3500);
}

async function call(action, body = {}) {
  ui.busy.add(action);
  delete ui.errors[action];
  render();
  try {
    const res = await fetch(`/api/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-DiscoBot-Key': KEY },
      body: JSON.stringify(body),
    });
    const r = await res.json();
    if (r.state) S = r.state;
    if (!r.ok) ui.errors[action] = r.message || 'Erreur inconnue';
    return r;
  } catch {
    ui.errors[action] = 'DiscoBot ne répond plus. Est-il toujours ouvert ?';
    return { ok: false };
  } finally {
    ui.busy.delete(action);
    render();
  }
}

const val = (id) => document.getElementById(id)?.value.trim() ?? '';

// --- Connexion temps réel --------------------------------------------------------------------------
function connect() {
  const es = new EventSource(`/api/events?key=${encodeURIComponent(KEY)}`);
  es.addEventListener('state', (e) => {
    const first = !S;
    S = JSON.parse(e.data);
    // Liste des serveurs à jour à l'ouverture.
    if (first && S.bot) void call('discord/guilds');
    lost = false;
    render();
  });
  es.addEventListener('logs', (e) => {
    logs = JSON.parse(e.data);
    renderLogs(true);
  });
  es.addEventListener('log', (e) => {
    logs.push(JSON.parse(e.data));
    if (logs.length > 500) logs.shift();
    renderLogs();
  });
  es.onerror = () => {
    if (closed) return es.close();
    lost = true;
    render();
  };
}

// --- Rendu -----------------------------------------------------------------------------------------
const STATUS = {
  stopped: ['Arrêté', ''],
  starting: ['Démarrage…', 'warn busy'],
  online: ['En ligne', 'ok'],
  stopping: ['Arrêt…', 'warn busy'],
  error: ['Erreur', 'bad'],
};
const pill = (status) => {
  const [label, cls] = STATUS[status] ?? STATUS.stopped;
  return `<span class="pill ${cls}">${label}</span>`;
};

function autoStep() {
  if (!S.termsAccepted) return 0;
  if (!S.toolsReady) return 1;
  if (!S.bot) return 2;
  if (!S.guilds?.length) return 3;
  return 4;
}

/** Re-rendu complet en gardant ce que la personne est en train de taper et le focus. */
function render() {
  if (closed) return;
  if (!KEY) {
    root.innerHTML = `<div class="card center"><h2>Session introuvable</h2><p class="muted">Ferme cet onglet et rouvre DiscoBot depuis son raccourci.</p></div>`;
    return;
  }
  if (!S) return;
  const inputs = [...root.querySelectorAll('input[id]:not([data-toggle])')].map((i) => [i.id, i.type === 'checkbox' ? i.checked : i.value]);
  const focus = document.activeElement?.id;
  const sel = document.activeElement?.selectionStart;

  topStatus.innerHTML = S.setupDone ? pill(S.process.status) : '';
  const banner = lost ? `<div class="note bad">Connexion à DiscoBot perdue. S’il a été fermé, relance-le.</div>` : '';
  root.innerHTML = banner + (S.setupDone ? dashboard() : wizard());

  for (const [id, v] of inputs) {
    const el = document.getElementById(id);
    if (!el) continue;
    if (el.type === 'checkbox') el.checked = v;
    else if (!el.value) el.value = v;
  }
  if (focus) {
    const el = document.getElementById(focus);
    el?.focus();
    if (el && sel != null && el.setSelectionRange) el.setSelectionRange(sel, sel);
  }
  renderLogs(true);
  schedulePolling();
}

function renderLogs(forceBottom = false) {
  const pre = document.getElementById('logs');
  if (!pre) return;
  const atBottom = forceBottom || pre.scrollHeight - pre.scrollTop - pre.clientHeight < 30;
  pre.innerHTML = logs.length
    ? logs
        .map((l) => {
          const time = new Date(l.t).toLocaleTimeString('fr-FR');
          const cls = l.err ? 'err' : l.text.startsWith('[DiscoBot]') ? 'app' : '';
          return `<span class="${cls}">${time}  ${esc(l.text)}</span>`;
        })
        .join('\n')
    : '<span class="app">Le journal s’affichera ici quand le bot tournera.</span>';
  if (atBottom) pre.scrollTop = pre.scrollHeight;
}

// --- Assistant -------------------------------------------------------------------------------------
function wizard() {
  const max = autoStep();
  const current = Math.min(step ?? max, max);
  const bar = `<ol class="stepper">${STEPS.map((s, i) => `<li class="${i < current ? 'done' : i === current ? 'current' : ''}">${s}</li>`).join('')}</ol>`;
  const views = [stepWelcome, stepTools, stepToken, stepInvite, stepOptions];
  return bar + views[current]();
}

const back = (n) => `<button data-go="${n - 1}">← Retour</button>`;

function stepWelcome() {
  return `<div class="card">
    <h1>Bienvenue dans DiscoBot 🎵</h1>
    <p>DiscoBot est un bot musical pour Discord : il joue YouTube, SoundCloud et Spotify dans tes salons vocaux, avec un son de grande qualité.</p>
    <p>Cette application t’accompagne pas à pas. Compte environ <strong>10 minutes</strong>. Il te faut :</p>
    <ul>
      <li>un compte Discord ;</li>
      <li>un serveur Discord où tu as le droit <strong>Gérer le serveur</strong> (le tien, par exemple) ;</li>
      <li>cet ordinateur allumé quand tu veux écouter de la musique : c’est lui qui fait tourner le bot.</li>
    </ul>
    <div class="note warn">
      <p><strong>À lire avant de continuer</strong></p>
      <p>Tu vas créer et faire tourner <strong>ton propre bot</strong>, avec <strong>tes propres comptes</strong>. Personne d’autre n’héberge rien pour toi
      et aucune donnée n’est envoyée à l’auteur de DiscoBot.</p>
      <p>DiscoBot est fourni « tel quel », sans garantie (licence MIT). Tu es responsable de ton usage : conditions d’utilisation de Discord, YouTube,
      SoundCloud et Spotify, et droits d’auteur. Il est prévu pour un usage privé, entre amis.</p>
    </div>
    <label class="check"><input type="checkbox" id="terms"> <span>J’ai lu et j’accepte ces conditions.</span></label>
    <div class="actions"><button class="primary" data-action="terms">Commencer</button></div>
  </div>`;
}

const TOOL_INFO = {
  ffmpeg: 'Traite le son (conversion, volume).',
  ytdlp: 'Récupère la musique sur YouTube et SoundCloud. Mis à jour automatiquement.',
  deno: 'Nécessaire à yt-dlp pour lire YouTube.',
};

function djCard() {
  const d = S.dj;
  const installing = d.status === 'installing';
  const pill =
    d.status === 'ok'
      ? `<span class="pill ok">Activé</span>`
      : installing
        ? `<span class="pill warn busy">Installation</span>`
        : d.status === 'error'
          ? `<span class="pill bad">Échec</span>`
          : `<span class="pill">Désactivé</span>`;
  const body =
    d.status === 'ok'
      ? `<div class="note ok">Le bot analyse chaque morceau (tempo, tonalité, structure) et enchaîne comme un DJ : mix calé sur les temps, écho ou fondu selon les morceaux. Dans Discord : <code>/soiree</code>, <code>/battle</code>, <code>/config transitions</code>.</div>`
      : installing
        ? `<p class="small"><strong>Étape ${d.stepIndex}/${d.stepCount} : ${esc(d.step ?? '')}</strong></p>
           <progress max="${d.stepCount}" value="${(d.stepIndex ?? 1) - 1}"></progress>
           <p class="small muted mono">${esc(d.detail ?? '')}</p>
           <p class="small muted">Environ 1 Go à télécharger : de 1 à 15 minutes selon ta connexion. Tu peux laisser cette page ouverte et continuer à utiliser le bot.</p>`
        : `<p class="small muted">Transitions calées sur le temps entre les morceaux, radio qui apprend du salon, <code>/soiree</code>, <code>/battle</code>, karaoké sans la voix, blind test a cappella.
           Demande environ 1 Go d’espace. Rien n’est installé ailleurs que dans le dossier de DiscoBot.</p>`;
  const actions =
    d.status === 'ok'
      ? `<button class="link" data-action="dj-remove" ${busy('dj/remove') ? 'disabled' : ''}>Désinstaller</button>`
      : installing
        ? ''
        : `<button class="primary" data-action="dj-install">${d.status === 'error' ? 'Réessayer' : 'Activer le mode DJ'}</button>`;
  return `<div class="card">
    <div class="row between"><h2>🎧 Mode DJ</h2>${pill}</div>
    ${body}
    ${d.status === 'error' ? `<div class="note bad">${esc(d.error ?? '')}</div>` : ''}
    ${err('dj/install')}${err('dj/remove')}
    ${actions ? `<div class="actions start">${actions}</div>` : ''}
  </div>`;
}

function toolsList() {
  return `<ul class="list">${S.tools
    .map((t) => {
      const badge =
        t.status === 'ok'
          ? `<span class="pill ok">Prêt</span>`
          : t.status === 'installing'
            ? `<span class="pill warn busy">Téléchargement</span>`
            : t.status === 'error'
              ? `<span class="pill bad">Échec</span>`
              : `<span class="pill">À installer</span>`;
      const detail =
        t.status === 'ok'
          ? `<div class="small muted">${esc(t.version)} · ${t.source === 'app' ? 'fourni par DiscoBot' : 'déjà installé sur l’ordinateur'}</div>`
          : t.status === 'installing'
            ? `<progress max="1" value="${t.progress ?? 0}"></progress>`
            : t.status === 'error'
              ? `<div class="small text-bad">${esc(t.error)}</div>`
              : '';
      return `<li><div class="icon">${esc(t.name[0])}</div><div class="grow"><strong>${esc(t.name)}</strong> <span class="small muted">— ${TOOL_INFO[t.id]}</span>${detail}</div>${badge}</li>`;
    })
    .join('')}</ul>`;
}

function stepTools() {
  const installing = S.tools.some((t) => t.status === 'installing');
  const missing = S.tools.some((t) => t.status === 'missing' || t.status === 'error');
  return `<div class="card">
    <h1>Les outils</h1>
    <p>DiscoBot a besoin de trois outils gratuits. Je peux les télécharger pour toi : ils sont rangés dans le dossier de DiscoBot,
    sans rien modifier d’autre sur l’ordinateur (pas besoin d’être administrateur).</p>
    ${toolsList()}
    ${err('tools/install')}
    ${S.toolsReady ? `<div class="note ok">Tout est prêt.</div>` : installing ? `<p class="small muted">Environ 150 Mo à télécharger, quelques minutes selon ta connexion.</p>` : ''}
    <div class="actions">${back(1)}
      ${missing ? `<button class="primary" data-action="tools-install" ${installing ? 'disabled' : ''}>${installing ? 'Installation…' : 'Installer ce qui manque'}</button>` : ''}
      ${S.toolsReady ? `<button class="primary" data-go="2">Continuer</button>` : ''}
    </div>
  </div>`;
}

function botCard() {
  const b = S.bot;
  if (!b) return '';
  return `<div class="bot"><div class="avatar small">${b.avatarUrl ? `<img src="${esc(b.avatarUrl)}" alt="">` : '🤖'}</div>
    <div><strong>${esc(b.name)}</strong><div class="small muted">Bot reconnu par Discord</div></div></div>`;
}

function tokenForm(id = 'token') {
  return `<label class="field">Token du bot
      <div class="input-row">
        <input id="${id}" type="${ui.showToken ? 'text' : 'password'}" autocomplete="off" spellcheck="false" placeholder="Colle le token ici (Ctrl+V)">
        <button data-action="toggle-token" title="Afficher / masquer">${ui.showToken ? '🙈' : '👁️'}</button>
      </div>
    </label>
    <p class="small muted">Le token est un mot de passe : ne le donne à personne. Il reste sur cet ordinateur.</p>
    ${err('discord/token')}`;
}

function stepToken() {
  return `<div class="card">
    <h1>Créer ton bot Discord</h1>
    <p>Chaque personne crée son propre bot sur le portail développeur de Discord. C’est gratuit et ça prend deux minutes.</p>
    <ol class="howto">
      <li>Ouvre le portail et connecte-toi avec ton compte Discord. <div class="row">${ext(PORTAL, 'Ouvrir le portail Discord', 'primary')}</div></li>
      <li>Clique sur <strong>New Application</strong> (en haut à droite), donne-lui un nom — ce sera le nom du bot, par exemple « DiscoBot » — coche la case et valide avec <strong>Create</strong>.</li>
      <li><em>Facultatif :</em> ajoute une image dans <strong>App Icon</strong>, ce sera l’avatar du bot.</li>
      <li>Dans le menu de gauche, ouvre <strong>Bot</strong>, clique sur <strong>Reset Token</strong>, confirme, puis <strong>Copy</strong>.</li>
      <li>Reviens ici et colle le token :</li>
    </ol>
    ${S.bot ? `<div class="note ok">${botCard()}</div>` : ''}
    ${tokenForm()}
    <div class="actions">${back(2)}
      ${S.bot ? `<button data-go="3">Garder ce bot</button>` : ''}
      <button class="primary" data-action="token" ${busy('discord/token') ? 'disabled' : ''}>${busy('discord/token') ? 'Vérification…' : 'Vérifier le token'}</button>
    </div>
  </div>`;
}

function guildList() {
  if (!S.guilds?.length) return `<p class="muted">Le bot n’est encore sur aucun serveur.</p>`;
  return `<ul class="list">${S.guilds
    .map((g) => `<li><div class="icon">${g.iconUrl ? `<img src="${esc(g.iconUrl)}" alt="">` : esc(g.name[0])}</div><div class="grow">${esc(g.name)}</div></li>`)
    .join('')}</ul>`;
}

function stepInvite() {
  return `<div class="card">
    <h1>Inviter le bot sur ton serveur</h1>
    ${botCard()}
    <ol class="howto">
      <li>Clique sur le bouton ci-dessous : une page Discord s’ouvre. <div class="row">${ext(S.bot.inviteUrl, 'Ajouter le bot à un serveur', 'primary')}</div></li>
      <li>Choisis ton serveur dans la liste, puis <strong>Continuer</strong> et <strong>Autoriser</strong>.</li>
      <li>Reviens ici : le serveur apparaît tout seul.</li>
    </ol>
    <div class="note info small">Ton serveur n’apparaît pas dans la liste ? Il faut y avoir le droit <strong>Gérer le serveur</strong>.</div>
    <h3>Serveurs du bot</h3>
    ${guildList()}
    ${err('discord/guilds')}
    <div class="actions">${back(3)}
      <button data-action="guilds">Actualiser</button>
      <button class="primary" data-go="4" ${S.guilds?.length ? '' : 'disabled'}>Continuer</button>
    </div>
  </div>`;
}

function spotifyForm() {
  return `<ol class="howto">
      <li>Ouvre le tableau de bord Spotify et connecte-toi. <div class="row">${ext('https://developer.spotify.com/dashboard', 'Ouvrir Spotify for Developers')}</div></li>
      <li><strong>Create app</strong> : nom et description au choix, Redirect URI <code>https://127.0.0.1</code> (clique sur <em>Add</em>), coche <strong>Web API</strong>, puis <strong>Save</strong>.</li>
      <li>Dans <strong>Settings</strong>, copie le <em>Client ID</em>, puis clique sur <em>View client secret</em> et copie-le.</li>
    </ol>
    <label class="field">Client ID <input id="sp-id" type="text" autocomplete="off" spellcheck="false"></label>
    <label class="field">Client secret <input id="sp-secret" type="password" autocomplete="off" spellcheck="false"></label>
    ${err('spotify')}`;
}

function stepOptions() {
  const sp = ui.spotifyOn ?? S.spotify;
  return `<div class="card">
    <h1>Dernières options</h1>
    <h2>Spotify <span class="small muted">(facultatif)</span></h2>
    <p>Les liens Spotify marchent déjà sans rien faire. Avec des clés Spotify, le bot retrouve <em>exactement</em> le bon morceau.
    Il faut un compte <strong>Spotify Premium</strong>.</p>
    ${S.spotify ? `<div class="note ok">Spotify est configuré.</div>` : `<label class="check"><input type="checkbox" id="sp-on" ${sp ? 'checked' : ''}> <span>Configurer Spotify maintenant</span></label>`}
    ${sp && !S.spotify ? `<div class="stack">${spotifyForm()}<div class="actions start"><button data-action="spotify" ${busy('spotify') ? 'disabled' : ''}>${busy('spotify') ? 'Vérification…' : 'Vérifier les clés'}</button></div></div>` : ''}
    <hr class="sep">
    <h2>Démarrage</h2>
    <label class="check"><input type="checkbox" id="autostart" ${ui.autostart ? 'checked' : ''}>
      <span>Lancer DiscoBot à l’ouverture de session <span class="small muted">(recommandé : le bot sera là sans y penser)</span></span></label>
    <p class="small muted">L’écran interactif dans Discord (option avancée) se règle plus tard depuis le tableau de bord.</p>
    ${err('setup/finish')}${err('bot/start')}
    <div class="actions">${back(4)}<button class="primary" data-action="finish" ${busy('setup/finish') ? 'disabled' : ''}>Terminer et démarrer le bot 🚀</button></div>
  </div>`;
}

// --- Tableau de bord -------------------------------------------------------------------------------
function dashboard() {
  const p = S.process;
  const b = S.bot;
  const running = p.status === 'online' || p.status === 'starting';
  const subtitle =
    p.status === 'online'
      ? `Connecté sur ${p.guilds} serveur${p.guilds > 1 ? 's' : ''}`
      : p.status === 'starting'
        ? 'Connexion à Discord…'
        : p.status === 'error'
          ? 'Le bot s’est arrêté'
          : 'Le bot est arrêté';
  return `
  <div class="card">
    <div class="row between">
      <div class="bot"><div class="avatar">${b?.avatarUrl ? `<img src="${esc(b.avatarUrl)}" alt="">` : '🤖'}</div>
        <div><h1>${esc(b?.name ?? 'DiscoBot')}</h1><div class="row">${pill(p.status)}<span class="muted small">${subtitle}</span></div></div></div>
      <div class="row">
        ${running ? `<button data-action="restart" ${busy('bot/restart') ? 'disabled' : ''}>Redémarrer</button><button class="danger" data-action="stop">Arrêter</button>` : `<button class="primary" data-action="start" ${busy('bot/start') || !S.toolsReady ? 'disabled' : ''}>▶ Démarrer</button>`}
      </div>
    </div>
    ${p.error ? `<div class="note bad">${esc(p.error)}</div>` : ''}
    ${err('bot/start')}${err('bot/stop')}${err('bot/restart')}
    ${!S.toolsReady ? `<div class="note warn">Un outil manque : voir « Outils » plus bas.</div>` : ''}
    ${p.status === 'online' ? `<div class="note info">Dans Discord, rejoins un salon vocal et tape <code>/play</code> suivi d’un titre ou d’un lien. Tout le reste se fait avec les boutons du panneau qui apparaît.</div>` : ''}
  </div>

  <div class="card">
    <div class="row between"><h2>Serveurs</h2><div class="row"><button class="link" data-action="guilds">Actualiser</button></div></div>
    ${guildList()}
    ${err('discord/guilds')}
    <div class="actions start">${b ? ext(b.inviteUrl, 'Ajouter à un autre serveur') : ''}</div>
  </div>

  <div class="card">
    <h2>Réglages</h2>
    <ul class="list">
      <li><div class="grow"><strong>Lancer DiscoBot à l’ouverture de session</strong><div class="small muted">Le bot démarre tout seul quand tu allumes l’ordinateur.</div></div>
        <label class="check"><input type="checkbox" id="set-autostart" data-toggle="settings/autostart" ${S.autostart ? 'checked' : ''}></label></li>
      <li><div class="grow"><strong>Démarrer le bot à l’ouverture de DiscoBot</strong></div>
        <label class="check"><input type="checkbox" id="set-run" data-toggle="settings/run-on-launch" ${S.runBotOnLaunch ? 'checked' : ''}></label></li>
      <li><div class="grow"><strong>Bot Discord</strong><div class="small muted">${esc(b?.name ?? 'non configuré')}</div></div>
        <button data-edit="token">Changer de token</button></li>
      <li><div class="grow"><strong>Spotify</strong><div class="small muted">${S.spotify ? 'Configuré : correspondance exacte des morceaux' : 'Non configuré (les liens Spotify marchent quand même)'}</div></div>
        <button data-edit="spotify">${S.spotify ? 'Modifier' : 'Configurer'}</button></li>
      <li><div class="grow"><strong>Écran du salon</strong> <span class="small muted">(avancé)</span><div class="small muted">${S.activity.enabled ? (S.activity.host ? `Publié sur ${esc(S.activity.host)}` : 'Activé, pas encore publié') : 'Page interactive dans Discord : pochette, paroles, blind test…'}</div></div>
        <button data-edit="activity">${S.activity.enabled ? 'Gérer' : 'Configurer'}</button></li>
    </ul>
    ${editPanel()}
    ${err('settings/autostart')}
  </div>

  ${djCard()}

  <div class="card">
    <div class="row between"><h2>Outils</h2>
      <div class="row"><button class="link" data-action="tools-detect">Revérifier</button>
      ${S.tools.find((t) => t.id === 'ytdlp')?.source === 'app' ? `<button class="link" data-action="ytdlp-update" ${busy('tools/update-ytdlp') ? 'disabled' : ''}>${busy('tools/update-ytdlp') ? 'Mise à jour…' : 'Mettre à jour yt-dlp'}</button>` : ''}</div></div>
    ${toolsList()}
    ${err('tools/install')}${err('tools/update-ytdlp')}
    ${S.toolsReady ? '' : `<div class="actions start"><button class="primary" data-action="tools-install">Installer ce qui manque</button></div>`}
  </div>

  <div class="card">
    <div class="row between"><h2>Journal</h2><button class="link" data-action="open-data">Ouvrir le dossier des données</button></div>
    <pre class="logs" id="logs"></pre>
  </div>

  <footer class="foot">
    <p>DiscoBot ${esc(S.version)} · licence MIT, fourni « tel quel » · ton bot, tes comptes, ta responsabilité.</p>
    <button class="danger" data-action="quit">Quitter DiscoBot</button>
  </footer>`;
}

function editPanel() {
  if (ui.editing === 'token') {
    return `<div class="note stack"><h3>Changer de token</h3>
      <p class="small">Portail Discord → ton application → <strong>Bot</strong> → <strong>Reset Token</strong> → <strong>Copy</strong>. ${ext(PORTAL, 'Ouvrir le portail')}</p>
      ${tokenForm('token')}
      <div class="actions"><button data-edit="">Annuler</button><button class="primary" data-action="token">${busy('discord/token') ? 'Vérification…' : 'Enregistrer'}</button></div></div>`;
  }
  if (ui.editing === 'spotify') {
    return `<div class="note stack"><h3>Spotify</h3>${spotifyForm()}
      <div class="actions">${S.spotify ? `<button class="danger" data-action="spotify-off">Retirer Spotify</button>` : ''}<button data-edit="">Annuler</button>
      <button class="primary" data-action="spotify">${busy('spotify') ? 'Vérification…' : 'Enregistrer'}</button></div></div>`;
  }
  if (ui.editing === 'activity') return activityPanel();
  return '';
}

function activityPanel() {
  const a = S.activity;
  const appUrl = S.bot ? `${PORTAL}/${S.bot.id}` : PORTAL;
  return `<div class="note stack"><h3>Écran du salon</h3>
    <p class="small">Un bouton <strong>🖥️ Ouvrir l’écran</strong> sous le panneau du bot ouvre une page interactive dans Discord. Discord doit pouvoir joindre cet
    ordinateur en HTTPS : on utilise <strong>Tailscale Funnel</strong>, gratuit et sans nom de domaine. Le bot marche très bien sans.</p>
    <ol class="howto">
      <li><strong>Portail Discord</strong> → <strong>OAuth2</strong> : <strong>Reset Secret</strong>, copie le <em>Client Secret</em> et colle-le ici.
        Dans <em>Redirects</em>, ajoute <code>https://127.0.0.1</code> puis <strong>Save Changes</strong>. ${ext(`${appUrl}/oauth2`, 'Ouvrir OAuth2')}
        <label class="field">Client Secret <input id="act-secret" type="password" autocomplete="off" spellcheck="false" placeholder="${a.enabled ? 'déjà enregistré — colle un nouveau secret pour le remplacer' : ''}"></label>
        ${err('activity')}
        <div class="row"><button data-action="activity" ${busy('activity') ? 'disabled' : ''}>${busy('activity') ? 'Vérification…' : 'Enregistrer le secret'}</button>${a.enabled ? '<span class="pill ok">Enregistré</span>' : ''}</div></li>
      <li><strong>Portail Discord</strong> → <strong>Activities</strong> → <strong>Settings</strong> : active <em>Enable Activities</em> (et iOS / Android si tu veux). ${ext(`${appUrl}/embedded/settings`, 'Ouvrir Activities')}</li>
      <li><strong>Tailscale</strong> : installe-le et connecte-toi (compte gratuit). ${ext('https://tailscale.com/download', 'Télécharger Tailscale')}
        ${a.tailscale ? '<span class="pill ok">Tailscale détecté</span>' : '<span class="pill">Non détecté</span> <button class="link" data-action="ts-detect">Revérifier</button>'}</li>
      <li><strong>Console Tailscale</strong> : onglet <em>DNS</em> → active <strong>HTTPS Certificates</strong> ; onglet <em>Access controls</em> → bouton qui ajoute <strong>Funnel</strong>. ${ext('https://login.tailscale.com/admin/dns', 'Ouvrir la console')}</li>
      <li>Publie l’écran sur Internet : <button class="primary" data-action="publish" ${!a.enabled || busy('activity/publish') ? 'disabled' : ''}>${busy('activity/publish') ? 'Publication…' : 'Publier avec Tailscale'}</button>
        ${err('activity/publish')}</li>
      ${
        a.host
          ? `<li><strong>Portail Discord</strong> → <strong>Activities</strong> → <strong>URL Mappings</strong> : recopie exactement ceci, puis <strong>Save</strong>. ${ext(`${appUrl}/embedded/url-mappings`, 'Ouvrir URL Mappings')}
        <div class="mapping"><span class="muted">PREFIX</span><strong>/</strong><span></span><span class="muted">TARGET</span><strong>${esc(a.host)}</strong><button data-copy="${esc(a.host)}">Copier</button></div>
        <p class="small muted">Vérification : ${ext(`https://${a.host}/healthz`, 'ouvrir le test')} doit afficher <code>{"ok":true}</code> quand le bot tourne.</p></li>`
          : ''
      }
    </ol>
    <div class="actions">${a.enabled ? '<button class="danger" data-action="activity-off">Désactiver l’écran</button>' : ''}<button data-edit="">Fermer</button></div>
  </div>`;
}

// --- Actions ---------------------------------------------------------------------------------------
const handlers = {
  terms: async () => {
    if (!document.getElementById('terms')?.checked) return toast('Coche la case pour continuer.', true);
    await call('terms/accept');
    step = undefined;
  },
  'tools-install': () => call('tools/install'),
  'tools-detect': () => call('tools/detect'),
  'dj-install': async () => {
    await call('dj/install');
  },
  'dj-remove': async () => {
    if (!confirm('Désinstaller le mode DJ ? (environ 1 Go libéré)')) return;
    const r = await call('dj/remove');
    if (r.ok) toast('Mode DJ désinstallé.');
  },
  'ytdlp-update': async () => {
    const r = await call('tools/update-ytdlp');
    if (r.ok) toast('yt-dlp est à jour.');
  },
  'toggle-token': () => {
    ui.showToken = !ui.showToken;
    render();
  },
  token: async () => {
    const token = val('token');
    if (!token) return toast('Colle d’abord le token.', true);
    const r = await call('discord/token', { token });
    if (r.ok) {
      toast(`Bot « ${S.bot?.name} » reconnu !`);
      document.getElementById('token') && (document.getElementById('token').value = '');
      ui.editing = undefined;
      step = undefined;
      render();
    }
  },
  guilds: () => call('discord/guilds'),
  spotify: async () => {
    const r = await call('spotify', { id: val('sp-id'), secret: val('sp-secret') });
    if (r.ok) {
      toast('Spotify est configuré.');
      ui.editing = undefined;
      render();
    }
  },
  'spotify-off': async () => {
    await call('spotify', {});
    ui.editing = undefined;
    render();
  },
  activity: async () => {
    const secret = val('act-secret');
    if (!secret) return toast('Colle d’abord le Client Secret.', true);
    const r = await call('activity', { secret });
    if (r.ok) toast('Client Secret enregistré.');
  },
  'activity-off': async () => {
    await call('activity', {});
    ui.editing = undefined;
    render();
  },
  'ts-detect': () => call('activity/detect'),
  publish: async () => {
    const r = await call('activity/publish');
    if (r.ok) toast('Écran publié !');
  },
  finish: async () => {
    if (document.getElementById('sp-on')?.checked && !S.spotify && (val('sp-id') || val('sp-secret'))) {
      const r = await call('spotify', { id: val('sp-id'), secret: val('sp-secret') });
      if (!r.ok) return;
    }
    const auto = document.getElementById('autostart')?.checked ?? false;
    if (auto !== S.autostart) await call('settings/autostart', { on: auto });
    const r = await call('setup/finish');
    if (!r.ok) return;
    await call('bot/start');
  },
  start: () => call('bot/start'),
  stop: () => call('bot/stop'),
  restart: () => call('bot/restart'),
  'open-data': () => call('open/data'),
  quit: async () => {
    if (!confirm('Quitter DiscoBot ? Le bot sera arrêté jusqu’à la prochaine ouverture.')) return;
    await call('quit');
    closed = true;
    topStatus.innerHTML = '';
    root.innerHTML = `<div class="card center"><h2>DiscoBot est fermé</h2><p class="muted">Tu peux fermer cet onglet. Pour le relancer, ouvre DiscoBot depuis son raccourci.</p></div>`;
  },
};

document.addEventListener('click', async (e) => {
  const t = e.target.closest('[data-action],[data-go],[data-edit],[data-copy]');
  if (!t || t.disabled) return;
  if (t.dataset.go !== undefined) {
    step = Number(t.dataset.go);
    window.scrollTo({ top: 0 });
    return render();
  }
  if (t.dataset.edit !== undefined) {
    ui.editing = t.dataset.edit || undefined;
    if (ui.editing === 'activity') void call('activity/detect');
    return render();
  }
  if (t.dataset.copy !== undefined) {
    await navigator.clipboard?.writeText(t.dataset.copy).catch(() => {});
    return toast('Copié !');
  }
  await handlers[t.dataset.action]?.();
});

document.addEventListener('change', async (e) => {
  const t = e.target;
  if (t.id === 'sp-on') {
    ui.spotifyOn = t.checked;
    return render();
  }
  if (t.id === 'autostart') ui.autostart = t.checked;
  if (t.dataset.toggle) await call(t.dataset.toggle, { on: t.checked });
});

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || e.target.tagName !== 'INPUT') return;
  const id = e.target.id;
  if (id === 'token') handlers.token();
  else if (id === 'sp-secret') handlers.spotify();
  else if (id === 'act-secret') handlers.activity();
});

// Pendant l'invitation, on regarde toutes les 4 s si le bot est arrivé sur un serveur.
let pollTimer;
function schedulePolling() {
  const inviting = S && !S.setupDone && S.bot && Math.min(step ?? autoStep(), autoStep()) === 3;
  if (inviting && !pollTimer) pollTimer = setInterval(() => !busy('discord/guilds') && call('discord/guilds'), 4000);
  if (!inviting && pollTimer) {
    clearInterval(pollTimer);
    pollTimer = undefined;
  }
}

if (KEY) connect();
render();
