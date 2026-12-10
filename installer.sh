#!/bin/sh
# DiscoBot : installation guidée pour Linux et macOS (équivalent de installer.cmd sous Windows).
# Vérifie Docker, construit l'image, lance l'assistant de configuration puis démarre le bot.
# Relançable à volonté : c'est aussi la façon de mettre à jour le bot après avoir remplacé les fichiers.
#   sh installer.sh
set -u
cd "$(dirname "$0")" || exit 1

if [ -t 1 ]; then C='\033[36m'; G='\033[32m'; Y='\033[33m'; R='\033[31m'; N='\033[0m'; else C=''; G=''; Y=''; R=''; N=''; fi
title() { printf "\n${C}== %s ==${N}\n" "$1"; }
ok() { printf "  ${G}[OK]${N} %s\n" "$1"; }
warn() { printf "  ${Y}[!]${N} %s\n" "$1"; }
info() { printf "  %s\n" "$1"; }
die() { printf "\n  ${R}[X]${N} %s\n\n" "$1"; exit 1; }
confirm() { # confirm "question" o|n
  if [ "$2" = o ]; then s='[O/n]'; else s='[o/N]'; fi
  printf "  > %s %s : " "$1" "$s"; read -r a
  a=$(printf '%s' "$a" | tr 'A-Z' 'a-z')
  [ -z "$a" ] && a=$2
  case "$a" in o|oui|y|yes) return 0 ;; *) return 1 ;; esac
}
set_env() { # set_env CLÉ valeur : remplace ou ajoute la ligne dans .env
  touch .env
  if grep -q "^[[:space:]]*$1[[:space:]]*=" .env; then
    sed "s|^[[:space:]]*$1[[:space:]]*=.*|$1=$2|" .env > .env.tmp && mv .env.tmp .env
  else
    printf '%s=%s\n' "$1" "$2" >> .env
  fi
}
env_value() { # valeur d'une clé du .env (vide si absente)
  [ -f .env ] || return 0
  sed -n "s/^[[:space:]]*$1[[:space:]]*=[[:space:]]*//p" .env | head -n 1 | tr -d "\"'\r"
}

printf "\n  DiscoBot - installation\n  ------------------------\n"

# --- 1. Docker ----------------------------------------------------------------------------------
title '1/4 Docker'
if ! command -v docker >/dev/null 2>&1; then
  warn "Docker n'est pas installé. C'est le seul logiciel nécessaire : il contient tout le reste."
  case "$(uname -s)" in
    Darwin) info 'Installe Docker Desktop : https://www.docker.com/products/docker-desktop/' ;;
    *) info 'Installe Docker : curl -fsSL https://get.docker.com | sudo sh'
       info "puis ajoute-toi au groupe docker : sudo usermod -aG docker \$USER (et reconnecte-toi)" ;;
  esac
  die 'Relance ce script une fois Docker installé.'
fi

if ! docker info >/dev/null 2>&1; then
  if [ "$(uname -s)" = Darwin ]; then
    info 'Démarrage de Docker Desktop...'
    open -a Docker 2>/dev/null
    i=0
    while ! docker info >/dev/null 2>&1; do
      i=$((i + 1)); [ $i -gt 60 ] && die "Docker ne répond pas. Ouvre Docker Desktop puis relance ce script."
      printf '.'; sleep 3
    done
    printf '\n'
  elif docker info 2>&1 | grep -qi 'permission denied'; then
    die "Pas le droit d'utiliser Docker : sudo usermod -aG docker \$USER, reconnecte-toi, puis relance ce script."
  else
    die 'Docker est arrêté : sudo systemctl enable --now docker, puis relance ce script.'
  fi
fi
docker compose version >/dev/null 2>&1 || die 'Docker Compose est introuvable : installe le paquet docker-compose-plugin.'
ok 'Docker est prêt.'

# --- 2. Image ------------------------------------------------------------------------------------
title '2/4 Préparation du bot (5 à 10 minutes la première fois)'
if [ -z "$(env_value WITH_ANALYSIS)" ]; then
  info 'Mode DJ : transitions calées sur le temps, radio qui apprend, /soiree, /battle, karaoké sans la voix.'
  info "Il ajoute environ 2 Go et 5 minutes à la préparation. Sans lui, le bot marche normalement."
  if confirm 'Activer le mode DJ ?' o; then set_env WITH_ANALYSIS 1; else set_env WITH_ANALYSIS 0; fi
fi
docker compose build discobot || die 'La préparation a échoué (voir les messages ci-dessus). Vérifie la connexion Internet et réessaie.'
ok 'Bot prêt.'

# --- 3. Configuration ----------------------------------------------------------------------------
title '3/4 Configuration'
configure=1
if [ -n "$(env_value DISCORD_TOKEN)" ]; then
  ok 'Une configuration existe déjà.'
  confirm 'La modifier ?' n || configure=0
fi
if [ $configure = 1 ]; then
  # Le .env doit appartenir à la personne qui lance le script, pas à l'utilisateur du conteneur.
  HOST_UID=$(id -u) HOST_GID=$(id -g) docker compose run --rm setup \
    || die "Configuration interrompue : rien n'a été démarré. Relance ce script quand tu veux."
fi

# --- 4. Démarrage --------------------------------------------------------------------------------
title '4/4 Démarrage'
if [ -n "$(env_value TS_AUTHKEY)" ] && [ -n "$(env_value DISCORD_CLIENT_SECRET)" ]; then
  activity=1
  docker compose --profile activity up -d || die 'Le démarrage a échoué (voir les messages ci-dessus).'
else
  activity=0
  docker compose --profile activity rm --stop --force funnel >/dev/null 2>&1
  docker compose up -d discobot || die 'Le démarrage a échoué (voir les messages ci-dessus).'
fi

info 'Connexion à Discord...'
i=0
until docker logs discobot 2>&1 | grep -q 'Connecté en tant que'; do
  i=$((i + 1))
  if [ $i -gt 30 ]; then
    warn "Le bot ne s'est pas encore connecté. Dernières lignes du journal :"
    docker logs --tail 20 discobot
    break
  fi
  sleep 3
done
[ $i -le 30 ] && ok 'DiscoBot est en ligne !'

if [ $activity = 1 ]; then
  dns=''
  i=0
  while [ -z "$dns" ] && [ $i -lt 20 ]; do
    dns=$(docker exec discobot-funnel tailscale status --json 2>/dev/null \
      | sed -n '/"Self"/,/}/s/.*"DNSName": *"\([^"]*\)\.".*/\1/p' | head -n 1)
    [ -z "$dns" ] && sleep 3
    i=$((i + 1))
  done
  echo
  if [ -n "$dns" ]; then
    info 'Écran du salon : dans le portail Discord, Activities > URL Mappings, mets'
    printf "      ${C}PREFIX  /      TARGET  %s${N}\n" "$dns"
    info "  Vérification : https://$dns/healthz doit afficher {\"ok\":true}"
  else
    warn 'Tailscale ne répond pas encore : regarde « docker logs discobot-funnel » (clé expirée ? Funnel autorisé ?).'
  fi
fi

echo
info "Dans Discord : rejoins un salon vocal et tape /play suivi d'un titre ou d'un lien."
info 'Le bot redémarre tout seul avec Docker. Journal : docker logs -f discobot · arrêt : docker compose stop'
info 'Aide et dépannage : docs/INSTALLATION.md'
echo
