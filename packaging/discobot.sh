#!/bin/sh
# DiscoBot : lancer ce fichier (double-clic > « Exécuter », ou ./discobot.sh dans un terminal).
cd "$(dirname "$0")/app" || exit 1
exec ./runtime/node --disable-warning=ExperimentalWarning --import tsx src/manager/main.ts "$@"
