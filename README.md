<div align="center">

<img src="docs/images/logo.svg" width="96" height="96" alt="Logo DiscoBot">

# DiscoBot

**Le bot musical Discord qui respecte le son.**

YouTube, SoundCloud et Spotify dans ton salon vocal, transmis **bit à bit** quand c’est possible,
avec un écran interactif, des paroles synchronisées et un blind test. Tu l’héberges toi-même, en un double-clic.

[![Dernière version](https://img.shields.io/github/v/release/303N1TY/DiscoBot?label=version&color=7983f5)](https://github.com/303N1TY/DiscoBot/releases/latest)
[![CI](https://github.com/303N1TY/DiscoBot/actions/workflows/ci.yml/badge.svg)](https://github.com/303N1TY/DiscoBot/actions/workflows/ci.yml)
[![Licence MIT](https://img.shields.io/badge/licence-MIT-22c55e)](LICENSE)
![Windows · macOS · Linux](https://img.shields.io/badge/Windows%20·%20macOS%20·%20Linux-4752c4)

[**Télécharger**](https://github.com/303N1TY/DiscoBot/releases/latest) ·
[Guide d’installation](docs/INSTALLATION.md) ·
[Fonctionnalités](#ce-quil-sait-faire) ·
[Commandes](#commandes)

<br>

<img src="docs/images/ecran-lecteur.jpg" alt="L’écran du salon de DiscoBot dans Discord : pochette, forme d’onde avec réactions, contrôles et file d’attente" width="900">

<sub>L’écran du salon, ouvert directement dans Discord (données de démonstration).</sub>

</div>

---

## Pourquoi DiscoBot

<table>
<tr>
<td width="33%" valign="top">

### ◆ Bit-perfect
Les bots classiques décodent puis ré-encodent tout à 64–96 kbps. DiscoBot **transmet l’Opus de YouTube tel quel** :
les paquets qui arrivent dans Discord sont identiques à la source.

</td>
<td width="33%" valign="top">

### 🎯 Le bon morceau
Un lien Spotify ? Pas de « titre + artiste » au hasard : DiscoBot compare **ISRC, durée, titre et artiste**
et écarte les lives, remix et reprises.

</td>
<td width="33%" valign="top">

### ⏭️ Sans blanc
Le morceau suivant est préparé pendant la lecture, et le volume est **égalisé (EBU R128)**
seulement quand l’écart s’entend.

</td>
</tr>
<tr>
<td valign="top">

### 🖥️ Un vrai écran
Pochette, forme d’onde cliquable, paroles plein écran, visualiseur, file en glisser-déposer :
**une page interactive dans Discord**, sur ordinateur et mobile.

</td>
<td valign="top">

### 🎉 Fait pour les soirées
**Mode DJ** : enchaînements calés sur le temps, radio qui apprend du salon, `/soiree` et `/battle`.
**Blind test** avec buzzer et saisie libre, **réactions horodatées**, file **équitable**, bilan de la semaine.

</td>
<td valign="top">

### 🔒 Chez toi
**Ton** bot, **tes** clés, **ta** machine. Aucun serveur central, aucune donnée envoyée à l’auteur.
Licence MIT.

</td>
</tr>
</table>

## Installation en 10 minutes

Aucune connaissance technique, rien à installer (ni Node, ni Docker, ni droits administrateur).

1. **Télécharger** le fichier de ton système sur la page des [versions](https://github.com/303N1TY/DiscoBot/releases/latest)
   (Windows, macOS Apple ou Intel, Linux x64 ou ARM) et l’extraire.
2. **Double-cliquer** sur `DiscoBot`. L’application s’ouvre dans ton navigateur.
3. **Suivre l’assistant** : il télécharge les outils manquants, ouvre les bonnes pages du portail Discord,
   vérifie ton token, attend que tu invites le bot, puis le démarre.

<table>
<tr>
<td width="33%"><img src="docs/images/app-bienvenue.png" alt="Assistant : écran de bienvenue et conditions"></td>
<td width="33%"><img src="docs/images/app-outils.png" alt="Assistant : détection et téléchargement de ffmpeg, yt-dlp et Deno"></td>
<td width="33%"><img src="docs/images/app-bot.png" alt="Assistant : création du bot sur le portail Discord, étape par étape"></td>
</tr>
<tr align="center">
<td><sub>Bienvenue</sub></td>
<td><sub>Outils installés pour toi</sub></td>
<td><sub>Création du bot guidée</sub></td>
</tr>
</table>

Ensuite, un tableau de bord permet de démarrer ou d’arrêter le bot, de suivre son journal, de l’inviter sur
d’autres serveurs et de le lancer avec l’ordinateur. yt-dlp se met à jour tout seul.

**→ Guide illustré et dépannage : [docs/INSTALLATION.md](docs/INSTALLATION.md)**

## Ce qu’il sait faire

### Dans le salon textuel

À chaque morceau, DiscoBot poste un **panneau** (pochette, couleur tirée de la pochette) qui se pilote entièrement aux boutons :

| Bouton | Effet |
|---|---|
| ⏮️ ⏯️ ⏭️ ⏹️ | précédent, pause/lecture, suivant (vote à partir de 3 personnes), arrêt |
| ❤️ | ajoute le morceau à **tes** favoris (réponse visible de toi seul) |
| 🔀 🔁 | mélanger, boucle (file → morceau → non) |
| 📻 | radio quand la file est vide : *Similaires* → *Salon* (favoris des personnes présentes) → coupée |
| 🎤 | **karaoké** : paroles synchronisées (LRCLIB) affichées ligne par ligne dans le panneau |
| ➕ | fenêtre pour ajouter un lien ou une recherche, sans taper de commande |
| ℹ️ Audio | détail de la chaîne : badge **◆ Bit-perfect** (Opus transmis tel quel) ou **◇ Encodé une fois** |
| 📜 File / menu | file d’attente : choisir un morceau → *Jouer maintenant*, *Mettre ensuite*, *Retirer* |

Une ligne d’activité en bas du panneau indique qui a fait quoi, sans inonder le salon. Le statut du salon vocal
et l’activité du bot affichent le morceau en cours. **Clic droit sur un message → Applications → « Jouer avec DiscoBot »**
joue le lien qu’il contient.

### Sur l’écran du salon

Un bouton **🖥️ Ouvrir l’écran** sous le panneau lance une Activity Discord. Le son ne change pas : il passe toujours
par la connexion vocale du bot. Seules les personnes présentes dans le salon vocal peuvent piloter.

<table>
<tr>
<td width="50%"><img src="docs/images/ecran-visu.jpg" alt="Visualiseur : couronne de barres autour de la pochette"></td>
<td width="50%"><img src="docs/images/ecran-salon.jpg" alt="Onglet Salon : statistiques de la soirée, artistes de chacun et affinités"></td>
</tr>
<tr>
<td><b>Visu</b> · une couronne de barres qui suit l’énergie du morceau.</td>
<td><b>Salon</b> · la soirée en chiffres, les artistes de chacun et les affinités entre vous.</td>
</tr>
<tr>
<td colspan="2"><img src="docs/images/ecran-blindtest.jpg" alt="Blind test : révélation du morceau, points de la manche et classement"></td>
</tr>
<tr>
<td colspan="2"><b>Blind test</b> · compte à rebours, buzzer sur 4 propositions (touches 1-4) ou <b>saisie libre</b> pour +300 pts
(fautes de frappe, accents et « (Remastered) » tolérés), révélation, classement et podium.</td>
</tr>
</table>

Et aussi : **réactions** 🔥 😍 😂 🤯 💃 👏 posées au bon moment du morceau et rejouées aux écoutes suivantes
(« 🔥 Léa · il y a 3 j »), **paroles** plein écran (clic sur une ligne = aller à ce moment), **file** en glisser-déposer
et **recherche instantanée** (YouTube Music).

L’écran est facultatif : le reste du bot marche très bien sans. Sa mise en place (gratuite, sans nom de domaine)
est guidée par l’application : voir [Écran du salon](docs/INSTALLATION.md#écran-du-salon).

### Commandes

| Commande | |
|---|---|
| `/play recherche [ensuite] [melanger] [derniers]` | champ vide : propose tes 10 derniers morceaux et tes favoris |
| `/skip` · `/stop` · `/seek position` | |
| `/lecteur` | ramène le panneau en bas du salon |
| `/reprendre` | reprend la session coupée par un redémarrage (proposé aussi automatiquement) |
| `/file voir\|retirer\|deplacer\|aller\|vider\|melanger\|boucle\|equitable` | **file équitable** : les demandes alternent entre les personnes |
| `/radio mode:salon\|similaires\|coupée` | |
| `/favoris voir\|jouer\|ajouter [membre]` | |
| `/playlist save\|load\|list\|delete` | |
| `/paroles [recherche]` | |
| `/audio volume\|qualite` | un volume ≠ 100 % oblige à ré-encoder : préférer le volume utilisateur Discord |
| `/blindtest lancer source [manches] [duree] [acapella]` · `stop` · `classement` | source : favoris du salon, classiques du serveur, playlist sauvegardée ou lien ; `acapella` : on n’entend que la voix (mode DJ) |
| `/soiree arc duree` | réordonne la file selon un arc d’énergie : montée, plateau, descente ou vagues (mode DJ) |
| `/battle debut\|choisir\|score\|fin` | deux équipes choisissent à tour de rôle, le salon vote 🔥/💤 sur le panneau |
| `/bilan [periode]` | tops, DJ du serveur, défricheur, heure de pointe, morceau mal-aimé |
| `/config` (gérer le serveur) | salon de requêtes, bilan hebdo (lundi 10 h), vote, SponsorBlock, `transitions`, `edit`, `karaoke-sans-voix` |

### Extras

- **SponsorBlock** : les intros et outros parlées des clips YouTube sont coupées (`/config sponsorblock actif:false` pour désactiver).
- **Reprise de session** : la file est sauvegardée en continu ; après un redémarrage ou un plantage, le bot propose
  « ▶️ Reprendre » au bon endroit du morceau.
- **Salon de requêtes** (`/config salon-requetes`) : tout message posté dans ce salon est ajouté à la file.
  Nécessite d’activer **Message Content Intent** (portail développeur → *Bot*) ; sans lui, le bot démarre quand même, sans cette fonction.
- **Radio qui apprend** : la radio du salon note chaque candidat d’après les écoutes complètes, les skips et ce qui a
  bien suivi le morceau en cours, en ne comptant que les personnes casque ouvert. Comme un DJ, elle **reste dans
  l’ambiance** : le morceau suivant doit aller avec celui qui joue (proche selon YouTube Music, tempo et énergie voisins).
  Les favoris de chacun passent quand ils s’enchaînent bien, sinon un morceau proche fait le pont ; un changement
  d’ambiance n’arrive que faute de mieux. Une personne qui arrive entend vite un de ses favoris (parmi ceux qui vont
  avec la musique en cours) ; une jauge d’ambiance s’affiche sur le panneau.
- **Permissions conseillées** : *Définir le statut du salon vocal* et *Ajouter des réactions*. Le lien d’invitation les inclut.

## Mode DJ (facultatif)

Avec un Python d’analyse installé, le bot mesure le **tempo**, la **tonalité** (roue Camelot) et la **structure**
(phrases de 8 mesures, intro, outro, début et fin de la musique) de chaque morceau mis en cache, puis enchaîne
comme un DJ (`/config transitions`, actif par défaut) :

- **Points de sortie et d’entrée choisis sur la structure** : A sort au début de son outro, sur la grille des phrases ;
  B entre sur son intro de façon que sa première phrase pleine tombe quand A s’en va. Une intro calme interminable
  est écourtée, un fondu de fin ou un silence n’est pas joué.
- **La technique dépend de la paire** :
  - tempos à moins de 6 % et temps réguliers → **mix calé** sur 8, 4 ou 2 mesures (court si les tonalités se heurtent),
    égaliseur 3 bandes : B entre par les aigus, les basses s’échangent sur un temps fort, A s’efface ;
  - tempos trop éloignés → **sortie en écho** : A finit sa phrase, son dernier temps se répète en s’éteignant,
    B démarre pile sur le temps fort suivant ;
  - pas d’analyse (Python absent, analyse ratée) → **fondu enchaîné** de 6 s à puissance constante.
- Seul le raccord est encodé : A et B restent transmis bit à bit.
- Fonctionne aussi en **radio** : le morceau suivant est choisi dès le début du morceau en cours, pour avoir le temps
  de le télécharger, de l’analyser et de préparer l’enchaînement.
- **Séparation des voix** (demucs, `STEMS=1`) : la voix de A s’efface pendant la transition,
  `/config karaoke-sans-voix` joue l’instrumental, `/blindtest … acapella:true` ne garde que la voix.

Activation :

- **Application** (`npm run app` ou paquet) : carte **🎧 Mode DJ** du tableau de bord → « Activer le mode DJ ».
  L'application télécharge un Python privé et les bibliothèques (~1 Go) dans son dossier, puis redémarre le bot.
- **Docker** : l'installeur pose la question ; sinon `WITH_ANALYSIS=1` dans `.env`, puis `npm run up`
  (modèles téléchargés dans le volume, `/data/models`).
- **Code source** :

  ```bash
  python -m venv .venv-analysis
  .venv-analysis/Scripts/pip install torch torchaudio --index-url https://download.pytorch.org/whl/cpu --extra-index-url https://pypi.org/simple   # bin/ sous Linux/macOS
  .venv-analysis/Scripts/pip install -r analysis/requirements.txt
  ```

  puis dans `.env` : `ANALYSIS_PYTHON=.venv-analysis/Scripts/python.exe` (`.venv-analysis/bin/python` sous Linux/macOS).

Une fois actif, une ligne **🎧 DJ** apparaît sous le morceau, sur le panneau et sur l'écran du salon : tempo, tonalité
(Camelot) et l'enchaînement prévu (« mix calé sur 8 mesures, échange des basses à 3:12 »). L'analyse d'un morceau
prend ~10 s en tâche de fond (le morceau en cours et le suivant passent en priorité, un échec est retenté une fois,
et si beat_this échoue, librosa prend le relais). Les réglages (transitions, karaoké sans la voix) se changent avec `/config`
ou depuis l'écran du salon.
Le cache des fichiers audio (`AUDIO_CACHE_MB`, 3 Go par défaut) est nécessaire au mode DJ.

## La qualité audio, en chiffres

| | Bot classique (Lavalink, discord-player) | DiscoBot |
|---|---|---|
| Source Opus (YouTube) | décodée puis ré-encodée | **transmise telle quelle**, paquets identiques bit à bit |
| Autres sources (SoundCloud AAC) | ré-encodée au débit du salon (64–96 kbps) | **un seul encodage**, 128–384 kbps, réglages musique |
| Liens Spotify | recherche « titre artiste », souvent le clip ou un live | **score** : ISRC, durée ±2 s, titre, artiste, rejet live/remix/cover |
| Volume entre morceaux | variable | normalisation EBU R128 mise en cache (mode `auto` : seulement si l’écart est net) |
| Entre deux morceaux | blanc pendant le chargement | morceau suivant préparé à l’avance, **sans blanc** |

Mesures (`npm run bench`, 60 s de « Get Lucky », erreur résiduelle source − sortie, plus bas = mieux) :

| Chaîne | Débit | Erreur résiduelle |
|---|---|---|
| **DiscoBot, transmission directe** | 137 kbps | **−91 dB** (paquets identiques) |
| DiscoBot, encodage unique | 271 kbps | −37,8 dB |
| Classique, salon à 96 kbps | 101 kbps | −31,6 dB |
| Classique, salon à 64 kbps | 66 kbps | −29,0 dB |

```
yt-dlp (extraction, JSON en cache) ──► yt-dlp (téléchargement) ──► ffmpeg ──► Ogg Opus ──► @discordjs/voice (DAVE) ──► Discord
                                                                     │
                                       copy   : Opus natif, aucun ré-encodage
                                       encode : libopus 1 fois (gain/volume/AAC)
```

`@discordjs/voice` démultiplexe l’Ogg sans décoder ; le chiffrement de bout en bout DAVE
(obligatoire depuis mars 2026) est géré par `@snazzah/davey` (natif, Rust).

## Comptes

- **Discord** (obligatoire) : une application et son bot, créés gratuitement sur le
  [portail développeur](https://discord.com/developers/applications) (l’assistant guide chaque clic).
  Aucun intent privilégié requis.
- **Spotify** (facultatif) : sans clé, les liens Spotify sont lus via la page publique (titre, artiste, durée,
  playlists éditoriales comprises). Avec des clés, le bot récupère aussi l’**ISRC** pour une correspondance exacte.
  Depuis février 2026, le propriétaire d’une app Spotify en mode développement doit avoir **Spotify Premium**.
- **SoundCloud** (facultatif) : cookies d’un compte Go+ pour l’AAC 256 kbps et les morceaux Go+ complets.
- **YouTube** (rarement) : si YouTube demande de « confirmer que vous n’êtes pas un robot » (fréquent sur une IP de
  datacenter), des cookies d’un compte (`YOUTUBE_COOKIES`) règlent le problème.

## Serveur ou NAS (Docker)

Pour une machine toujours allumée (VPS, NAS, Raspberry Pi sans écran), DiscoBot existe aussi en conteneur, qui
embarque Node, ffmpeg, yt-dlp (mis à jour à chaque démarrage) et Deno, et redémarre tout seul.
Depuis le code source : **`installer.cmd`** (Windows, propose d’installer Docker Desktop) ou **`sh installer.sh`**
(macOS/Linux). L’installeur construit l’image, lance l’assistant de configuration en console et démarre le conteneur.

<details>
<summary>Commandes utiles</summary>

- Après une modification du code : `npm run up` (reconstruit et relance), ou relancer l’installeur.
- Changer la configuration : `docker compose run --rm setup`, puis `npm run up`.
- Journal : `npm run logs` · arrêt : `npm run down`.
- Écran du salon : `npm run up:activity` (bot + conteneur Tailscale qui publie `https://discobot.<tailnet>.ts.net`),
  avec `DISCORD_CLIENT_SECRET` et `TS_AUTHKEY` dans `.env`. Vérifier : `https://discobot.<tailnet>.ts.net/healthz`.
- Les données (cache, playlists, favoris, statistiques, sessions) sont dans le volume `discobot-data`.
- **Ne pas lancer `npm start` en même temps** que le conteneur : deux instances avec le même token répondent en double.

</details>

## Développement

<details>
<summary>Lancer depuis le code source</summary>

Prérequis : Node ≥ 22.12, ffmpeg, yt-dlp, Deno (utilisé par yt-dlp pour YouTube).

```bash
npm install
npm run activity:install && npm run activity:build
npm run app                         # l'application (interface web locale), ou :
npm run setup                       # assistant en console : écrit le .env
npm run smoke -- <id_salon_vocal>   # test vocal DAVE de 30 s
npm start
```

Écran du salon sans Docker : `npm start`, puis `tailscale funnel 8787` sur le PC et reporter
`https://<nom-du-pc>.<tailnet>.ts.net` dans *Activities → URL Mappings* du portail Discord.

**Développer l’écran** : `npm run activity:dev` puis `http://localhost:5173/?mock` (faux lecteur local ;
`&tab=queue|lyrics|visual|room` pour ouvrir un onglet, `?mock=bt|reveal|end` pour le blind test).
Les captures de ce README viennent de ce mode.

</details>

<details>
<summary>Outils</summary>

- `npm run check` : types, lint (Biome) et tests. Rejouée par la CI à chaque push.
- `npm test` : tests unitaires (décision de la chaîne audio, arguments ffmpeg, score de correspondance, parsing,
  persistance SQLite, configuration). `npm run test:coverage` pour la couverture.
- `npm run bench -- <lien> [kbps]` : compare notre sortie à une chaîne classique, spectrogrammes dans `bench-out/`.
- `npm run match -- <lien spotify> [n]` : affiche l’association Spotify → source et son score.
- Publier une version : pousser un tag `v*` ; la CI construit les paquets de chaque système (voir [CONTRIBUTING.md](CONTRIBUTING.md)).

</details>

Contributions bienvenues : voir [CONTRIBUTING.md](CONTRIBUTING.md) et [CHANGELOG.md](CHANGELOG.md).

## Limites connues

- **YouTube impose ~6 s d’attente** entre l’extraction et le téléchargement : le tout premier morceau
  démarre en ~8 s ; les suivants sont préparés pendant la lecture.
- Discord accepte-t-il un débit supérieur à celui du salon ? Non documenté : à vérifier à l’écoute
  (`/audio qualite debit:256` sur un salon à 64 kbps).
- Tant que l’application n’est pas vérifiée par Discord, l’écran du salon est réservé aux petits serveurs
  (ou aux testeurs déclarés dans le portail) : largement suffisant pour un serveur d’amis.

## Licence et responsabilité

DiscoBot est un logiciel libre sous licence [MIT](LICENSE), fourni **« tel quel », sans aucune garantie**.

- **Chacun héberge sa propre instance** : son bot Discord, ses clés (Discord, Spotify, Tailscale), sur sa machine.
  L’auteur n’héberge rien, ne fournit aucun service et ne reçoit aucune donnée.
- **Chaque utilisateur est seul responsable de son usage** : respect des conditions d’utilisation de Discord,
  YouTube, SoundCloud et Spotify, et des droits d’auteur sur les contenus diffusés. Le bot rediffuse du contenu
  tiers : il est prévu pour un usage privé, entre amis.
- Ce projet n’est ni affilié à, ni approuvé par Discord, YouTube, SoundCloud ou Spotify.
