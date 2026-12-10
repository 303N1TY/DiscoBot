# DiscoBot

Bot musical Discord (YouTube, SoundCloud, Spotify) conçu pour la **qualité audio**.

## Ce qui le distingue

| | Bot classique (Lavalink, discord-player) | DiscoBot |
|---|---|---|
| Source Opus (YouTube) | décodée puis ré-encodée | **transmise telle quelle**, paquets identiques bit à bit |
| Autres sources (SoundCloud AAC) | ré-encodée au débit du salon (64–96 kbps) | **un seul encodage**, 128–384 kbps, réglages musique |
| Liens Spotify | recherche « titre artiste », souvent le clip ou un live | **score** : ISRC, durée ±2 s, titre, artiste, rejet live/remix/cover |
| Volume entre morceaux | variable | normalisation EBU R128 mise en cache (mode `auto` : seulement si l'écart est net) |
| Entre deux morceaux | blanc pendant le chargement | morceau suivant préparé à l'avance, **sans blanc** |

Mesures (`npm run bench`, 60 s de « Get Lucky », erreur résiduelle source − sortie, plus bas = mieux) :

| Chaîne | Débit | Erreur résiduelle |
|---|---|---|
| DiscoBot, transmission directe | 137 kbps | −91 dB (paquets identiques) |
| DiscoBot, encodage unique | 271 kbps | −37,8 dB |
| Classique, salon à 96 kbps | 101 kbps | −31,6 dB |
| Classique, salon à 64 kbps | 66 kbps | −29,0 dB |

## Chaîne audio

```
yt-dlp (extraction, JSON en cache) ──► yt-dlp (téléchargement) ──► ffmpeg ──► Ogg Opus ──► @discordjs/voice (DAVE) ──► Discord
                                                                     │
                                       copy   : Opus natif, aucun ré-encodage
                                       encode : libopus 1 fois (gain/volume/AAC)
```

`@discordjs/voice` démultiplexe l'Ogg sans décoder ; le chiffrement de bout en bout DAVE
(obligatoire depuis mars 2026) est géré par `@snazzah/davey` (natif, Rust).

## Installation

Prérequis (déjà installés sur ce poste) : Node ≥ 22.12, ffmpeg, yt-dlp, Deno (utilisé par yt-dlp pour YouTube).

```bash
npm install
cp .env.example .env        # puis remplir
npm run deploy              # enregistre les commandes slash
npm run smoke -- <id_salon_vocal>   # test vocal DAVE de 30 s
npm start
```

### Comptes

- **Discord** (obligatoire) : application + bot sur https://discord.com/developers/applications.
  Inviter le bot avec les scopes `bot` + `applications.commands` et les permissions
  *Voir les salons*, *Envoyer des messages*, *Se connecter*, *Parler*. Aucun intent privilégié requis.
- **Spotify** (optionnel) : sans clé, les liens Spotify sont lus via la page embed publique
  (titre, artiste, durée — playlists éditoriales comprises). Avec `SPOTIFY_CLIENT_ID/SECRET`,
  le bot récupère aussi l'**ISRC** pour une correspondance exacte. Depuis février 2026, le
  propriétaire d'une app Spotify en mode développement doit avoir **Spotify Premium**.
- **SoundCloud** (optionnel) : cookies d'un compte Go+ pour l'AAC 256 kbps et les morceaux Go+ complets.

## Hébergement permanent (Docker, sur ce PC)

Le bot tourne dans un conteneur Docker (`Dockerfile`, `docker-compose.yml`) qui embarque Node, ffmpeg,
yt-dlp (mis à jour à chaque démarrage) et Deno. Les données (cache, playlists, favoris, statistiques, sessions) sont dans le volume `discobot-data`.

- Docker Desktop démarre avec Windows, et le conteneur redémarre tout seul (`restart: unless-stopped`).
- Après une **modification du code** : `npm run up` (reconstruit et relance).
- Voir ce qui se passe : `npm run logs` · arrêter : `npm run down`.
- **Ne pas lancer `npm start` en même temps** que le conteneur : deux instances avec le même token répondent en double.
- Le bot enregistre ses commandes sur chaque serveur au démarrage et dès qu'on l'invite quelque part.
- Après un redémarrage de Windows, Docker Desktop ne se lance qu'à l'**ouverture de session**.

L'image tourne aussi telle quelle sur un VPS ou un Raspberry Pi (`docker compose up -d --build`).
Sur une IP de datacenter, YouTube peut exiger des cookies (`YOUTUBE_COOKIES`).

## Utilisation

Tout se pilote depuis le **panneau** posté à chaque morceau (carte avec pochette, couleur tirée de la pochette) :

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

Les actions ne postent plus de message : une ligne d’activité en bas du panneau indique qui a fait quoi.
Le salon vocal affiche le morceau en cours dans son statut, et le bot l’affiche dans son activité (« Écoute … »).

**Clic droit sur un message → Applications → « Jouer avec DiscoBot » / « Jouer ensuite »** : joue le lien du message.

### Commandes

| Commande | |
|---|---|
| `/play recherche [ensuite] [melanger] [derniers]` | champ vide : propose tes 10 derniers morceaux et tes favoris |
| `/skip` · `/stop` · `/seek position` | |
| `/lecteur` | ramène le panneau en bas du salon |
| `/reprendre` | reprend la session coupée par un redémarrage (proposé aussi automatiquement) |
| `/file voir|retirer|deplacer|aller|vider|melanger|boucle|equitable` | **file équitable** : les demandes alternent entre les personnes |
| `/radio mode:salon|similaires|coupée` | |
| `/favoris voir|jouer|ajouter [membre]` | |
| `/playlist save|load|list|delete` | |
| `/paroles [recherche]` | |
| `/audio volume|qualite` | un volume ≠ 100 % oblige à ré-encoder : préférer le volume utilisateur Discord |
| `/blindtest lancer source [manches] [duree]` · `stop` · `classement` | source : favoris du salon, classiques du serveur, playlist sauvegardée ou lien |
| `/bilan [periode]` | tops, DJ du serveur, défricheur, heure de pointe, morceau mal-aimé |
| `/config` (gérer le serveur) | salon de requêtes, bilan hebdo (lundi 10 h), vote, SponsorBlock |

### Extras

- **SponsorBlock** : les intros/outros parlées des clips YouTube (catégorie *music_offtopic*) sont coupées.
  Désactivable : `/config sponsorblock actif:false`.
- **Reprise de session** : la file est sauvegardée en continu ; après `npm run up` ou un plantage, le bot propose
  « ▶️ Reprendre » dans le salon (morceau en cours repris à la bonne seconde).
- **Salon de requêtes** (`/config salon-requetes`) : tout message posté dans ce salon est ajouté à la file.
  Nécessite d’activer **Message Content Intent** (portail développeur → *Bot*), puis `npm run up`.
  Sans cet intent, le bot démarre quand même, sans cette fonction.
- **Permission conseillée** : *Définir le statut du salon vocal* (sinon le statut n’est simplement pas affiché)
  et *Ajouter des réactions* (salon de requêtes). Le lien d’invitation affiché au démarrage les inclut.

## Outils

- `npm run check` — vérification complète : types, lint (Biome) et tests. Rejouée par la CI GitHub à chaque push.
- `npm test` — tests unitaires (décision de la chaîne audio, arguments ffmpeg, score de correspondance, parsing,
  persistance SQLite, configuration). `npm run test:coverage` pour la couverture.
- `npm run bench -- <lien> [kbps]` — compare notre sortie à une chaîne classique, spectrogrammes dans `bench-out/`.
- `npm run match -- <lien spotify> [n]` — affiche l'association Spotify → source et son score.

## Contribuer

Voir [CONTRIBUTING.md](CONTRIBUTING.md) et [CHANGELOG.md](CHANGELOG.md).

## Limites connues

- **YouTube impose ~6 s d'attente** entre l'extraction et le téléchargement : le tout premier morceau
  démarre en ~8 s ; les suivants sont préparés pendant la lecture.
- Discord accepte-t-il un débit supérieur à celui du salon ? Non documenté : à vérifier à l'écoute
  (`/quality debit:256` sur un salon à 64 kbps).
- Le bot rediffuse du contenu tiers : à réserver à un usage privé.
