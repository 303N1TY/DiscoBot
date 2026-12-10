# CLAUDE.md

Guide pour les agents (Claude Code) qui travaillent sur ce dépôt. Le README décrit le produit ; ce fichier décrit **comment travailler dans le code**.

## Projet

DiscoBot : bot musical Discord (YouTube, SoundCloud, Spotify) centré sur la **qualité audio**
(Opus transmis bit à bit quand c'est possible, sinon un seul encodage). TypeScript ESM, Node ≥ 22.12,
exécuté directement par `tsx` (pas d'étape de build pour le bot). Code, commentaires, messages et docs **en français**.

## Commandes

| | |
|---|---|
| `npm run check` | typecheck + lint + tests : **à lancer avant de rendre la main** |
| `npm test` / `npm run test:watch` | tests unitaires (Vitest) |
| `npm run test:coverage` | couverture (rapport HTML dans `coverage/`) |
| `npm run typecheck` | `tsc --noEmit` (strict, `noUncheckedIndexedAccess`) |
| `npm run lint` / `lint:fix` | Biome (lint seulement, le formateur est désactivé) |
| `npm run dev` | bot en mode watch (nécessite `.env`) |
| `npm run app` | application avec interface (données dans `DISCOBOT_HOME` si défini, sinon dossier utilisateur) |
| `npm run setup` | assistant interactif qui écrit `.env` (aussi : `docker compose run --rm setup`) |
| `npm run activity:build` | front de l'Activity (Vite + Preact, dossier `activity/`) |

Ne pas lancer `npm start`/`npm run dev` si le conteneur Docker tourne : deux instances avec le même token répondent en double.

## Git

- **Aucune mention de Claude ou d'Anthropic dans l'historique** : pas de ligne `Co-Authored-By: Claude …`,
  pas de « Generated with Claude Code » dans les commits, pull requests, tags ou notes de version.
  L'auteur des commits est toujours le propriétaire du dépôt.
- Messages au format Conventional Commits, en français (voir `CONTRIBUTING.md`).

## Architecture (`src/`)

- `index.ts` — démarrage du client Discord, enregistrement des commandes, routage des interactions.
- `manager/` — application pour débutants (`npm run app`) : `main.ts` (point d'entrée, instance unique), `server.ts` (HTTP local
  127.0.0.1 + clé de session + contrôle Host/Origin), `app.ts` (configuration, actions), `tools.ts` (téléchargement ffmpeg/yt-dlp/Deno),
  `bot.ts` (processus du bot, arrêt par IPC), `dj.ts` (installation du mode DJ via uv, Python privé), `platform.ts` / `zip.ts` (pur), `ui/` (HTML/JS sans build, CSP stricte : pas de style ni script inline).
- `setup.ts` — logique pure de l'assistant d'installation (`scripts/setup.ts`) : rendu du `.env`, contrôle des saisies, lien d'invitation.
- `config.ts` — lecture et validation de `.env` (lu **à l'import** : dans les tests, `vi.stubEnv` + `vi.resetModules`).
- `audio/` — `pipeline.ts` décide *copy* (Opus natif) vs *encode* et construit les arguments ffmpeg ; `loudness.ts` (EBU R128) ; `stream.ts` ;
  `waveform.ts` (forme d'onde pour l'écran, passe séparée qui ne touche pas au son joué) ; `filecache.ts` (cache LRU des fichiers sources) ;
  mode DJ : `analysis.ts` (tempo, tonalité, Camelot ; worker `analysis/analyze.py`), `structure.ts` (phrases, intro/outro, début/fin de la musique par énergie de mesure),
  `transition.ts` (choix de la technique — mix calé, écho, fondu — et des points de sortie/entrée + graphes ffmpeg, pur), `splice.ts` (flux de paquets Opus raccord → B), `stems.ts` (demucs, `analysis/stems.py`).
- `sources/` — `resolve.ts` transforme une requête en éléments de file ; `matcher.ts` score Spotify → YouTube/SoundCloud ;
  `ytdlp.ts`, `ytmusic.ts`, `spotify.ts`, `lyrics.ts` (LRCLIB), `sponsorblock.ts`.
- `player/` — `GuildPlayer.ts` (un lecteur par serveur : file, préchargement, boucle, radio, votes) ;
  `panel.ts` (rendu Components V2 du panneau) ; `actions.ts` (actions partagées panneau / Activity) ; `fair.ts` (file équitable) ;
  `radioscore.ts` (radio qui apprend, jauge du salon) ; `continuity.ts` (continuité de la radio : style, tempo, énergie) ; `soiree.ts` (arc d'énergie de `/soiree`).
- `commands/` — commandes slash et gestion des boutons/menus (`interactions.ts`).
- `cache/` — SQLite via `node:sqlite` (`db.ts` : schéma + cache technique, `store.ts` : favoris, écoutes, sessions, réglages).
- `activity/` — serveur HTTP/WebSocket de l'écran Activity (`server.ts`) ; `state.ts` produit l'instantané JSON envoyé au front ;
  `http.ts` regroupe les règles HTTP pures (préfixe `/.proxy`, domaines d'images relayés, chemins statiques).
- `game/blindtest.ts` (boutons Discord **et** écran passent par `submit()` ; `view()` donne l'état vu par une personne), `game/battle.ts` (règles de `/battle`),
  `stats/recap.ts` (bilan hebdo), `stats/room.ts` (profil du salon), `util/`.

Hors `src/` : `packaging/` (lanceurs des paquets) + `scripts/package.ts` + `.github/workflows/release.yml` (paquets avec Node embarqué) ;
`installer.cmd` / `installer.sh` → `scripts/install.ps1` (installation guidée via Docker, voir `docs/INSTALLATION.md`) ;
`scripts/` (assistant `setup.ts`, déploiement des commandes, smoke test vocal, diagnostic), `tools/bench.ts` (mesures audio),
`activity/` (front Vite + Preact, projet npm séparé ; `?mock` pour le développer sans Discord), `test/`, `tailscale/` (exposition HTTPS de l'Activity).

## Conventions

- Imports relatifs **avec l'extension `.js`** (résolution NodeNext), même vers des fichiers `.ts`.
- Garder la logique testable dans des **fonctions pures** exportées (ex. `decide`, `buildFfmpegArgs`, `scoreCandidate`, `fairInsert`) ;
  les effets (Discord, ffmpeg, yt-dlp, réseau) restent en bordure.
- Préférer `undefined` à `null`, `!` seulement quand l'invariant est évident (`noUncheckedIndexedAccess`).
- Style existant : 2 espaces, guillemets simples, lignes jusqu'à ~160 colonnes, commentaires JSDoc courts en français.
- Ne jamais committer `.env`, les cookies (`*.cookies.txt`), `data/` ni `bench-out/`.

## Tests

- Fichiers dans `test/*.test.ts`, noms de `describe`/`it` en français.
- Tout changement de logique pure (pipeline audio, matcher, parsing, file, scoring) s'accompagne d'un test.
- Pas d'appel réseau ni de binaire externe (ffmpeg, yt-dlp) dans les tests unitaires : tester les fonctions qui préparent
  les arguments ou parsent les sorties. Les tests manuels de bout en bout passent par `npm run smoke` et `npm run match`.
- La persistance se teste sur une vraie base SQLite dans un dossier temporaire (voir `test/store.test.ts`).

## Pièges

- Le moindre ré-encodage casse le *bit-perfect* : un changement dans `audio/pipeline.ts` doit garder la décision `copy`
  quand la source est Opus et qu'aucun gain/volume n'est requis (couvert par `test/pipeline.test.ts`).
- YouTube impose ~6 s entre extraction et téléchargement : ne pas « optimiser » le préchargement sans le mesurer.
- En *copy*, le seek reste **après** `-i` : avant, ffmpeg garde le pré-roll WebM (timestamps négatifs) et Discord, qui joue les paquets
  bruts, l'entendrait. Une transition de DJ ne ré-encode que le raccord : A et B restent copiés (`splice.ts`, StreamType.Opus).
- Analyse et stems : Python facultatif (`ANALYSIS_PYTHON`, venv local `.venv-analysis/`). Bumper `ANALYSIS_VERSION` si le calcul change.
- Le chiffrement DAVE est géré par `@discordjs/voice` + `@snazzah/davey` (natif) : ne pas changer ces versions à la légère.
