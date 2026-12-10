# Changelog

Format : [Keep a Changelog](https://keepachangelog.com/fr/1.1.0/) · versions : [SemVer](https://semver.org/lang/fr/).

## [Non publié]

### Ajouté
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
