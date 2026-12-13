# Changelog

Format : [Keep a Changelog](https://keepachangelog.com/fr/1.1.0/) · versions : [SemVer](https://semver.org/lang/fr/).

## [Non publié]

## [1.1.0] - 2026-12-13

### Ajouté
- Écran du salon : favoris et historique des morceaux joués (côté serveur), raccourcis clavier (espace, N, P…).
- Nouvelle identité visuelle : logo boule à facettes, avatar du bot, logotype dans l'application.
- README : captures et animations de l'écran du salon.

### Modifié
- Écran du salon : thème « récepteur de salon » (aluminium brossé, afficheur fluorescent, vinyle qui tourne avec la
  pochette au centre, touches mécaniques), polices embarquées pour respecter la CSP de Discord.
- Radio du salon : elle reste dans l'ambiance du morceau en cours (liste « à suivre » de YouTube Music, artistes proches) ;
  les favoris passent quand ils s'enchaînent bien, sinon un morceau proche fait le pont. Accueil des nouveaux venus sur
  3 choix, équité entre les goûts des personnes présentes. La radio « similaires » part du morceau en cours.
- Écran du salon : plus de résultats de recherche, dans une liste qui défile.

### Retiré
- Mode DJ, mis de côté (pas assez mûr) : analyse tempo/tonalité et son Python facultatif (`ANALYSIS_PYTHON`,
  `WITH_ANALYSIS`, carte de l'application), transitions calées, mode Edit, 🔥 Drop / ⏪ Rewind, `/soiree`, `/battle`,
  séparation des voix (karaoké sans la voix, blind test a cappella). La radio qui apprend et le cache des fichiers audio
  restent. La table `analysis` des bases existantes n'est plus lue.

## [1.0.0] - 2026-12-10

### Ajouté
- Mode DJ (axe A), activé par l'analyse audio facultative (application : carte « Mode DJ » ; Docker : question de l'installeur
  ou `WITH_ANALYSIS=1` ; code source : `ANALYSIS_PYTHON`) :
  - cache des fichiers audio sources (`AUDIO_CACHE_MB`, LRU) : seek local, une seule passe pour la loudness ;
  - analyse tempo / temps forts / tonalité / énergie par mesure (beat_this + librosa, `analysis/analyze.py`) ;
  - transitions calées sur les phrases (`/config transitions`) : seul le raccord de 32 temps est encodé (A étiré au
    tempo de B, échange des basses, voix de A coupée si la séparation est disponible), A et B restent bit-perfect ;
  - radio qui apprend du salon (acceptation par morceau et par artiste, enchaînements réussis, tempo et tonalité,
    exploration), favoris des seules personnes casque ouvert, accueil des nouveaux arrivants, jauge d'ambiance ;
  - `/soiree` (arc d'énergie : montée, plateau, descente, vagues), `/battle` (duel de choix noté par le salon),
    boutons 🔥 Drop et ⏪ Rewind (au vote), mode Edit (`/config edit`) ;
  - séparation de pistes htdemucs (`analysis/stems.py`) : karaoké sans la voix (`/config karaoke-sans-voix`),
    blind test a cappella (`/blindtest lancer acapella:`) ;
  - panneau et écran du salon : tempo, tonalité et transition prévue ; sur l'écran, Drop / Rewind et réglages du DJ ;
  - application : installation en un clic (uv télécharge un Python privé, torch CPU, beat_this, librosa, demucs ; ~1 Go).
- Écran du salon : bouton « Reprendre » quand une session a été coupée par un redémarrage.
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
- Seek en mode *copy* : ffmpeg rejouait jusqu'à ~10 s de pré-roll avant la position demandée (seek avant `-i` sur WebM) ;
  le seek se fait désormais après `-i`, au paquet près.
- Écran : sans lecteur actif, le premier état arrivait au bout de 5 s (écran bloqué sur « Connexion… »).
- Écran : le relais d'images ne suit plus les redirections et refuse les URL avec identifiants.
- Écran : resté ouvert pendant une mise à jour du bot, il se recharge tout seul (avant : ancien code, nouvelles fonctions absentes).
- Mode DJ : l'analyse ne plante plus (segfault numba dans l'estimation d'accordage de librosa, désactivée) ; un morceau
  dont la loudness était déjà connue est bien mis en cache et analysé ; un morceau ajouté pendant l'écoute est analysé
  à temps pour la transition ; un échec d'analyse est affiché et journalisé au lieu de « analyse en cours… » sans fin.

## [0.1.0]

### Ajouté
- Première version : lecture YouTube/SoundCloud/Spotify, transmission Opus bit-perfect, normalisation EBU R128,
  correspondance Spotify par score, panneau interactif, favoris, playlists, radio, karaoké, blind test, bilan.
