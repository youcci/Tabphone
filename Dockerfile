# syntax=docker/dockerfile:1

# Stage 1: Bundle the lightweight Node.js production server + Wisp relay into one file
FROM node:22-alpine AS builder
WORKDIR /build

COPY work/unkernel-lab/relay/package.json ./package.json
RUN npm install --omit=dev --no-audit --no-fund && npm install --no-save --no-audit --no-fund esbuild

COPY work/unkernel-lab/frame-trace.mjs ./work/unkernel-lab/frame-trace.mjs
COPY work/unkernel-lab/host-scaling.mjs ./work/unkernel-lab/host-scaling.mjs
COPY work/unkernel-lab/relay/host.mjs ./work/unkernel-lab/relay/host.mjs
COPY work/unkernel-lab/relay/outbound.mjs ./work/unkernel-lab/relay/outbound.mjs
COPY docker/server.mjs ./docker/server.mjs

RUN ./node_modules/.bin/esbuild \
  /build/docker/server.mjs \
  --bundle \
  --platform=node \
  --format=cjs \
  --target=node22 \
  --define:process.env.WS_NO_BUFFER_UTIL=true \
  --define:process.env.WS_NO_UTF_8_VALIDATE=true \
  --outfile=/build/server.cjs

# Stage 2: Minimal non-root runtime image (~25 MB static Tabphone v30 browser assets + server.cjs)
FROM node:22-alpine AS runtime
WORKDIR /app

RUN apk add --no-cache curl && addgroup -S tabphone && adduser -S -G tabphone tabphone

COPY --from=builder /build/server.cjs /app/server.cjs
COPY outputs/Tabphone-v30/browser /app/browser

RUN chown -R tabphone:tabphone /app
USER tabphone

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    ENABLE_RELAY=true \
    MAX_RELAY_CLIENTS=8

EXPOSE 3000

HEALTHCHECK --interval=10s --timeout=5s --start-period=5s --retries=3 \
  CMD curl -fsS http://127.0.0.1:${PORT}/healthz >/dev/null || exit 1

CMD ["node", "/app/server.cjs"]
