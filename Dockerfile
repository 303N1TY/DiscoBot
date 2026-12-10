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

ENV PATH="/opt/ytdlp/bin:${PATH}" \
    NODE_ENV=production \
    DATA_DIR=/data

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY tsconfig.json ./
COPY src ./src
COPY scripts ./scripts
COPY --from=activity /activity/dist ./activity/dist
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh

RUN mkdir -p /data && chown node:node /data && chmod +x /usr/local/bin/docker-entrypoint.sh
VOLUME /data
USER node

ENTRYPOINT ["/usr/bin/tini", "--", "docker-entrypoint.sh"]
