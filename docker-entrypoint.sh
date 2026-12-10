#!/bin/sh
set -e

# YouTube change souvent : on met yt-dlp à jour à chaque démarrage (rapide si déjà à jour).
if [ "${YTDLP_AUTO_UPDATE:-1}" = "1" ]; then
  pip install --quiet --no-cache-dir --upgrade "yt-dlp[default]" >/dev/null 2>&1 || echo "[entrypoint] mise à jour de yt-dlp impossible, on continue"
fi
echo "[entrypoint] yt-dlp $(yt-dlp --version), $(ffmpeg -version | head -n1 | cut -d' ' -f1-3), deno $(deno --version | head -n1 | cut -d' ' -f2)"

# Image construite avec WITH_ANALYSIS=1 : l'analyse tempo/tonalité est activée d'office.
# Un ANALYSIS_PYTHON venu du .env de l'hôte (venv local) n'existe pas dans l'image : on l'ignore.
if [ -n "${ANALYSIS_PYTHON:-}" ] && [ ! -x "$ANALYSIS_PYTHON" ]; then
  unset ANALYSIS_PYTHON
fi
if [ -z "${ANALYSIS_PYTHON:-}" ] && [ -x /opt/analysis/bin/python ]; then
  export ANALYSIS_PYTHON=/opt/analysis/bin/python
fi

# Le bot enregistre ses commandes sur chaque serveur au démarrage et quand il en rejoint un.
# Ceci force en plus l'enregistrement via scripts/deploy-commands.ts (DEV_GUILD_ID ou global).
if [ "${DEPLOY_COMMANDS_ON_START:-0}" = "1" ]; then
  ./node_modules/.bin/tsx scripts/deploy-commands.ts || echo "[entrypoint] enregistrement des commandes échoué, on continue"
fi

exec ./node_modules/.bin/tsx src/index.ts
