# Image of the site. Build and start: docker compose up -d --build      (see docs/DEPLOY.md)
FROM node:24-alpine

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8080 \
    DATA_DIR=/data

WORKDIR /app
COPY . .

# For the WhatsApp connection "baileys" only (docs/WHATSAPP.md), remove the "#" of the next line:
# RUN npm install baileys

# Everything that must survive an update lives in /data: ALWAYS mount a volume there. There is no VOLUME line on
# purpose, because some hosting services (Railway) refuse to build a Dockerfile that has one.
RUN mkdir -p /data && chown node:node /data && chmod 700 /data

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 8080) + '/healthz', { signal: AbortSignal.timeout(4000) }).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]

STOPSIGNAL SIGTERM
# Switches to the unprivileged user "node" before the site starts; no shell in between, so SIGTERM reaches the site.
CMD ["node", "deploy/container.js"]
