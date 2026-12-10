#!/bin/sh
# DiscoBot : double-cliquer sur ce fichier pour ouvrir l'application.
# Première fois : clic droit > Ouvrir (l'application n'est pas signée par Apple).
cd "$(dirname "$0")/app" || exit 1
# Retire la « quarantaine » posée par le navigateur sur les fichiers téléchargés (sinon macOS bloque les modules natifs).
xattr -dr com.apple.quarantine .. 2>/dev/null
exec ./runtime/node --disable-warning=ExperimentalWarning --import tsx src/manager/main.ts "$@"
