# DiscoBot — image de production : Node + ffmpeg (libopus) + yt-dlp + Deno

# Front de l'Activity (écran du salon), compilé à part : seul dist/ part dans l'image.
FROM node:24-bookworm-slim AS activity
WORKDIR /activity
COPY activity/package.json activity/package-lock.json ./
RUN npm ci
COPY activity/ ./
RUN npm run build

FROM node:24-bookworm-slim

# Deno : moteur JS dont yt-dlp a besoin pour YouTube
COPY --from=denoland/deno:bin /deno /usr/local/bin/deno

RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg python3 python3-venv ca-certificates tini \
 && rm -rf /var/lib/apt/lists/* \
 && python3 -m venv /opt/ytdlp \
 && /opt/ytdlp/bin/pip install --no-cache-dir "yt-dlp[default]" \
 && chown -R node:node /opt/ytdlp

# Analyse tempo/tonalité (mode DJ), facultative : ~2 Go de plus (torch CPU).
# WITH_ANALYSIS=1 dans .env (lu par docker-compose.yml), ou --build-arg WITH_ANALYSIS=1
ARG WITH_ANALYSIS=0
COPY analysis/requirements.txt /tmp/analysis-requirements.txt
RUN if [ "$WITH_ANALYSIS" = "1" ]; then \
      apt-get update && apt-get install -y --no-install-recommends git && rm -rf /var/lib/apt/lists/* \
      && python3 -m venv /opt/analysis \
      && /opt/analysis/bin/pip install --no-cache-dir torch torchaudio --index-url https://download.pytorch.org/whl/cpu --extra-index-url https://pypi.org/simple \
      && /opt/analysis/bin/pip install --no-cache-dir -r /tmp/analysis-requirements.txt; \
    fi

ENV PATH="/opt/ytdlp/bin:${PATH}" \
    NODE_ENV=production \
    DATA_DIR=/data \
    TORCH_HOME=/data/models/torch \
    HF_HOME=/data/models/hf

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY tsconfig.json ./
COPY src ./src
COPY scripts ./scripts
COPY analysis ./analysis
COPY --from=activity /activity/dist ./activity/dist
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh

RUN mkdir -p /data && chown node:node /data && chmod +x /usr/local/bin/docker-entrypoint.sh
VOLUME /data
USER node

ENTRYPOINT ["/usr/bin/tini", "--", "docker-entrypoint.sh"]
