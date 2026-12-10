# Changelog

Format : [Keep a Changelog](https://keepachangelog.com/fr/1.1.0/) · versions : [SemVer](https://semver.org/lang/fr/).

## [Non publié]

### Ajouté
- Application DiscoBot pour les débutants (`npm run app`, `src/manager/`) : interface web locale avec assistant de premier
  lancement (conditions, installation automatique de ffmpeg/yt-dlp/Deno avec sommes de contrôle, création du bot guidée,
  invitation détectée automatiquement, Spotify) puis tableau de bord (état, démarrer/arrêter, serveurs, réglages, journal,
  lancement à l'ouverture de session, publication de l'écran du salon via Tailscale). Sans Docker ni Node à installer.
- Paquets prêts à l'emploi avec Node embarqué (Windows, macOS Intel/Apple, Linux x64/ARM) publiés sur GitHub Releases
  à chaque tag `v*` (`scripts/package.ts`, workflow `release.yml`).
- Licence MIT et section « Licence et responsabilité » (chacun héberge sa propre instance, usage privé).
- Installation guidée pour les débutants : `installer.cmd` (Windows) / `installer.sh` (macOS, Linux) vérifient Docker,
  construisent le bot, lancent un assistant de configuration (`npm run setup` ou `docker compose run --rm setup`)
  qui vérifie le token, aide à inviter le bot et valide les clés Spotify / Activity, puis démarrent le bot.
  Guide pas à pas : `docs/INSTALLATION.md`.
- Écran du salon (Activity Discord) servi par le bot et exposé via Tailscale Funnel.
- Actions du lecteur partagées entre le panneau et l'Activity (`src/player/actions.ts`).
- Outillage : Biome (lint), couverture Vitest, CI GitHub Actions (bot, Activity, Docker), `CLAUDE.md`, `CONTRIBUTING.md`.
- Tests : configuration, persistance SQLite, utilitaires.
- Écran : blind test en direct (compte à rebours, buzzer sur 4 propositions avec touches 1-4, saisie libre
  à +300 pts si on n'a pas affiché les propositions, révélation, classement, podium) ; bouton « Jouer sur l'écran »
  dans le message d'ouverture de la partie.
- Écran : réactions horodatées (🔥 😍 😂 🤯 💃 👏) montrées en direct, repérées sur la barre de lecture
  et rejouées aux écoutes suivantes.
- Écran : forme d'onde du morceau (calculée une fois en arrière-plan, mise en cache) comme barre de lecture,
  et onglet « Visu » animé.
- Écran : onglet « Salon » (soirée en cours, artistes de chacun, affinités entre les personnes présentes).
- Écran : mode démo `?mock` (`&tab=…`, `?mock=bt|reveal|end`) pour travailler l'interface hors de Discord.

### Corrigé
- Écran : sans lecteur actif, le premier état arrivait au bout de 5 s (écran bloqué sur « Connexion… »).
- Écran : le relais d'images ne suit plus les redirections et refuse les URL avec identifiants.

## [0.1.0]

### Ajouté
- Première version : lecture YouTube/SoundCloud/Spotify, transmission Opus bit-perfect, normalisation EBU R128,
  correspondance Spotify par score, panneau interactif, favoris, playlists, radio, karaoké, blind test, bilan.
