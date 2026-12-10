# Installer DiscoBot pas à pas

Ce guide ne suppose **aucune connaissance technique**. Compter une dizaine de minutes. Il faut seulement
un ordinateur (Windows, macOS ou Linux) qui reste allumé quand on veut écouter de la musique — c’est lui qui
fait tourner le bot — et un serveur Discord sur lequel on a le droit **Gérer le serveur**.

> **À lire avant d’installer** : DiscoBot est fourni « tel quel », sans garantie (licence MIT). Tu crées et
> héberges **ton propre** bot avec **tes propres** comptes ; l’auteur n’héberge rien et ne voit aucune donnée.
> Tu es responsable de ton usage (conditions de Discord, YouTube, SoundCloud, Spotify, droits d’auteur) :
> à réserver à un usage privé. Détails : [Licence et responsabilité](../README.md#licence-et-responsabilité).

## 1. Télécharger

Sur la page des versions : **https://github.com/303N1TY/DiscoBot/releases/latest**, rubrique *Assets*,
prendre le fichier correspondant à son ordinateur :

| Ordinateur | Fichier |
|---|---|
| Windows 10 / 11 | `DiscoBot-…-windows-x64.zip` |
| Mac avec puce Apple (M1, M2, M3…) | `DiscoBot-…-macos-arm64.tar.gz` |
| Mac Intel | `DiscoBot-…-macos-x64.tar.gz` |
| Linux (PC) | `DiscoBot-…-linux-x64.tar.gz` |
| Linux ARM (Raspberry Pi 4/5) | `DiscoBot-…-linux-arm64.tar.gz` |

> Mac : menu  → *À propos de ce Mac* indique « Puce Apple » ou « Processeur Intel ».

**Extraire** l’archive dans un dossier qui ne bougera pas (ex. `Documents`) :
Windows : clic droit sur le zip → *Extraire tout…* ; Mac : double-clic sur le fichier.

## 2. Lancer DiscoBot

| | |
|---|---|
| **Windows** | double-clic sur **`DiscoBot.cmd`**. Si Windows affiche « Windows a protégé votre ordinateur » : *Informations complémentaires* → *Exécuter quand même*. |
| **macOS** | **clic droit** sur **`DiscoBot.command`** → *Ouvrir* → *Ouvrir* (la première fois seulement : l’application n’est pas signée par Apple). |
| **Linux** | lancer **`discobot.sh`** (double-clic → *Exécuter*, ou `./discobot.sh` dans un terminal). |

DiscoBot **s’ouvre dans le navigateur**. Une petite fenêtre noire reste ouverte : on peut la réduire, mais la fermer arrête le bot.
Rien n’est installé dans le système : pas besoin d’être administrateur, pas de Docker, pas de Node à installer.

## 3. Suivre l’assistant

L’assistant enchaîne cinq étapes et vérifie chaque réponse :

1. **Bienvenue** : lire et accepter les conditions ci-dessus.
2. **Outils** : DiscoBot a besoin de *ffmpeg* (son), *yt-dlp* (YouTube/SoundCloud) et *Deno* (utilisé par yt-dlp).
   Ceux déjà présents sur l’ordinateur sont détectés ; un clic sur **Installer ce qui manque** télécharge les autres
   (≈ 150 Mo, sommes de contrôle vérifiées) dans le dossier de DiscoBot.
3. **Bot Discord** : le bouton ouvre le portail développeur de Discord.
   1. **New Application**, donner un nom (ce sera le nom du bot), cocher les conditions, **Create** ;
   2. facultatif : une image dans *App Icon* (l’avatar du bot) ;
   3. menu **Bot** → **Reset Token** → confirmer → **Copy** ;
   4. coller le token dans DiscoBot → **Vérifier le token**. Le nom et l’avatar du bot s’affichent.

   Le token est un **mot de passe** : ne jamais le partager. S’il a fuité, refaire *Reset Token* puis
   *Changer de token* dans DiscoBot.
4. **Invitation** : **Ajouter le bot à un serveur** → choisir son serveur → *Continuer* → *Autoriser*.
   Le serveur apparaît tout seul dans DiscoBot.
5. **Options** :
   - **Spotify** (facultatif, il faut un compte Premium) : les liens Spotify marchent sans ; avec des clés, le bot
     retrouve exactement le bon morceau. L’assistant donne les étapes et ouvre le tableau de bord Spotify.
   - **Lancer DiscoBot à l’ouverture de session** (recommandé) : le bot est là sans y penser.

**Terminer et démarrer le bot** : l’état passe à **En ligne**. Dans Discord, rejoindre un salon vocal et taper
`/play` suivi d’un titre ou d’un lien YouTube, SoundCloud ou Spotify. Un panneau avec des boutons apparaît :
tout le reste se fait depuis là. Liste des commandes : [README](../README.md#commandes).

## Au quotidien

Relancer DiscoBot (même lanceur) rouvre son interface s’il tourne déjà.

| Je veux… | Dans DiscoBot |
|---|---|
| Arrêter / redémarrer le bot | boutons en haut du tableau de bord |
| Voir ce que fait le bot | carte **Journal** |
| L’ajouter à un autre serveur | carte **Serveurs** → *Ajouter à un autre serveur* |
| Changer le token, Spotify… | carte **Réglages** |
| Fermer complètement | **Quitter DiscoBot** en bas de page |
| Mettre à jour | télécharger la nouvelle version, l’extraire, la lancer : configuration, favoris et playlists sont gardés. Supprimer ensuite l’ancien dossier |
| Désinstaller | décocher *Lancer DiscoBot à l’ouverture de session*, *Quitter DiscoBot*, supprimer le dossier. Pour tout effacer : supprimer aussi le dossier de données (bouton *Ouvrir le dossier des données*) |

yt-dlp se met à jour tout seul (au plus deux fois par jour) : YouTube change souvent.
Dossier des données : `%APPDATA%\DiscoBot` (Windows), `~/Library/Application Support/DiscoBot` (macOS),
`~/.local/share/discobot` (Linux).

## Dépannage

| Problème | Solution |
|---|---|
| Rien ne s’ouvre dans le navigateur | ouvrir l’adresse affichée dans la petite fenêtre noire (`http://127.0.0.1:…`) |
| « Discord refuse le token » | refaire *Reset Token* sur la page **Bot** du portail, puis *Changer de token* |
| Un outil reste en « Échec » | vérifier la connexion Internet, puis *Installer ce qui manque*. Un antivirus peut bloquer le téléchargement : autoriser le dossier de DiscoBot |
| Le bot n’apparaît pas sur le serveur | *Ajouter à un autre serveur* et bien choisir le serveur ; il faut le droit *Gérer le serveur* |
| Les commandes `/play`… n’apparaissent pas | attendre une minute que le bot soit **En ligne**, puis redémarrer Discord (Ctrl+R) |
| Le bot rejoint le salon mais aucun son | vérifier qu’il a la permission *Parler* dans ce salon ; regarder le **Journal** |
| YouTube : « confirmez que vous n’êtes pas un robot » | voir *Cookies* dans le [README](../README.md#comptes) (`YOUTUBE_COOKIES` dans `config.env` du dossier de données) |
| Le bot répond deux fois | deux copies tournent (ex. une ancienne version ou Docker en plus) : en arrêter une |
| macOS : « impossible d’ouvrir, développeur non identifié » | clic droit sur `DiscoBot.command` → *Ouvrir* (pas de double-clic la première fois) |

## Écran du salon

Option avancée. Un bouton **🖥️ Ouvrir l’écran** sous le panneau du bot ouvre une page interactive dans Discord
(pochette, paroles, file, blind test…). Le reste du bot marche très bien sans. Discord doit joindre l’ordinateur
en HTTPS : DiscoBot s’appuie sur **Tailscale Funnel**, gratuit et sans nom de domaine.

Dans DiscoBot : **Réglages** → *Écran du salon* → **Configurer**. Le panneau guide chaque étape et ouvre les bonnes pages :

1. Portail Discord → *OAuth2* : **Reset Secret**, coller le *Client Secret* dans DiscoBot ; dans *Redirects*, ajouter `https://127.0.0.1`.
2. Portail Discord → *Activities* → *Settings* : **Enable Activities**.
3. Installer [Tailscale](https://tailscale.com/download) et s’y connecter (compte gratuit).
4. Console Tailscale : *DNS* → **HTTPS Certificates** ; *Access controls* → ajouter l’attribut **Funnel**.
5. **Publier avec Tailscale** : DiscoBot affiche l’adresse à recopier dans le portail Discord,
   *Activities* → *URL Mappings* (PREFIX `/`, TARGET l’adresse affichée).

Tant que l’application n’est pas vérifiée par Discord, l’écran est réservé aux petits serveurs (ou aux testeurs
déclarés dans le portail) : largement suffisant pour un serveur d’amis.

## Serveur ou NAS (Docker)

Pour un serveur toujours allumé (VPS, NAS, Raspberry Pi sans écran), DiscoBot existe aussi en conteneur Docker.
Depuis le code source (*Code* → *Download ZIP* ou `git clone`) :

- **Windows** : double-clic sur **`installer.cmd`** (propose d’installer Docker Desktop si besoin) ;
- **macOS / Linux** : `sh installer.sh`.

L’installeur construit l’image, lance l’assistant de configuration en console (mêmes vérifications) puis démarre
le conteneur, qui redémarre tout seul. Le relancer permet de changer la configuration ou de mettre à jour.
Journal : `docker logs -f discobot` · arrêt : `docker compose stop`. Détails dans le [README](../README.md#serveur-ou-nas-docker).

## Mode DJ (facultatif)

Les transitions calées sur le temps, la radio qui apprend, `/soiree`, `/battle` et la séparation des voix demandent
un Python d’analyse (≈ 1 Go). Dans l’application : carte **🎧 Mode DJ** du tableau de bord, « Activer le mode DJ ».
En Docker, répondre « Oui » à la question de l’installeur (ou `WITH_ANALYSIS=1` dans `.env`, puis `npm run up`) ;
depuis le code source, suivre [Mode DJ](../README.md#mode-dj-facultatif) dans le README. Sans lui, le bot
fonctionne normalement, avec des enchaînements classiques.

## Depuis le code source (développeurs)

Avec Node ≥ 22.12 : `npm install`, `npm run activity:install && npm run activity:build`, puis `npm run app`
(la même application) ou `npm run setup` (assistant en console) suivi de `npm start` avec ffmpeg, yt-dlp et Deno
installés. Voir [CONTRIBUTING.md](../CONTRIBUTING.md).
