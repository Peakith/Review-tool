# Productie-image: Ubuntu 24.04 met ffmpeg 6.1 (dezelfde versie als waarmee de tests draaien) en Node 22
# uit het officiële Node-image. ffmpeg is verplicht voor de inhoudscontrole van uploads en de afspeelversies.
FROM node:22-bookworm-slim AS node

FROM ubuntu:24.04
RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
  && rm -rf /var/lib/apt/lists/*
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
  && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
  && (userdel -r ubuntu 2>/dev/null || true) \
  && useradd --uid 1000 --create-home node

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server ./server
COPY public ./public
COPY scripts ./scripts

ENV NODE_ENV=production \
    PORT=3000 \
    DATA_DIR=/data \
    BACKUP_DIR=/backups \
    STUDIO_REVIEW_HOME=/data-home \
    LANG=C.UTF-8
RUN mkdir -p /data /backups /data-home && chown node:node /data /backups /data-home
VOLUME ["/data", "/backups"]
USER node
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>r.json()).then(j=>process.exit(j.database==='ok'?0:1)).catch(()=>process.exit(1))"

CMD ["node", "--disable-warning=ExperimentalWarning", "server/index.js"]
