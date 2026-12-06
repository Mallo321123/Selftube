# ---------- build ----------
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY web/package.json web/
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build

# ---------- production deps (server only) ----------
FROM node:24-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY web/package.json web/
RUN npm ci --omit=dev --workspace server --no-audit --no-fund

# ---------- runtime ----------
FROM node:24-alpine
RUN apk add --no-cache python3 tini ffmpeg \
 && python3 -m venv /opt/yt-dlp \
 && /opt/yt-dlp/bin/pip install --no-cache-dir "yt-dlp[default]" "bgutil-ytdlp-pot-provider==2.0.2" \
 && ln -s /opt/yt-dlp/bin/yt-dlp /usr/local/bin/yt-dlp \
 && chown -R node:node /opt/yt-dlp \
 && mkdir -p /data/archive && chown node:node /data/archive
ENV NODE_ENV=production \
    PORT=3000 \
    ARCHIVE_DIR=/data/archive \
    YTDLP_PATH=/usr/local/bin/yt-dlp \
    YTDLP_EXTRA_ARGS="--js-runtimes node" \
    YTDLP_UPDATE_CMD="/opt/yt-dlp/bin/pip install --no-cache-dir -q -U 'yt-dlp[default]' 'bgutil-ytdlp-pot-provider==2.0.2' && /opt/yt-dlp/bin/yt-dlp --version"
WORKDIR /app
COPY --from=deps /app/node_modules node_modules
COPY --from=build /app/server/dist server/dist
COPY --from=build /app/server/src/migrations server/dist/migrations
COPY --from=build /app/web/dist web/dist
COPY package.json ./
COPY server/package.json server/
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD wget -qO- http://127.0.0.1:3000/api/healthz || exit 1
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "server/dist/index.js"]
