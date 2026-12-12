# ───────────────────────────────────────────────────────────────────
# Multi-stage Dockerfile — minimal final image (~150MB).
# Build: docker build -t stanley-hub:latest .
# ───────────────────────────────────────────────────────────────────

# ─── Stage 1: deps ────────────────────────────────────────────────
FROM node:20-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json* ./
RUN apk add --no-cache openssl3 && \
    npm ci --omit=dev --ignore-scripts

# ─── Stage 2: build ───────────────────────────────────────────────
FROM node:20-alpine AS build
WORKDIR /app
RUN apk add --no-cache openssl3
COPY package.json package-lock.json* ./
RUN npm ci
COPY prisma ./prisma
COPY tsconfig.json ./
COPY src ./src
RUN npx prisma generate && npx tsc -p tsconfig.json

# ─── Stage 3: runtime ─────────────────────────────────────────────
FROM node:20-alpine AS runtime
WORKDIR /app
# font-dejavu + fontconfig: кирилиця на картинках сторіс/постів (sharp малює текст через SVG).
# sharp ставить готовий libvips для musl із npm (@img/sharp-linuxmusl-x64) — компілювати нічого не треба.
RUN apk add --no-cache openssl3 tini fontconfig font-dejavu && \
    addgroup -S app && adduser -S app -G app && \
    mkdir -p /app/data/media && chown -R app:app /app/data

ENV NODE_ENV=production
ENV NODE_OPTIONS="--enable-source-maps"

COPY --from=deps  --chown=app:app /app/node_modules ./node_modules
COPY --from=build --chown=app:app /app/dist ./dist
COPY --from=build --chown=app:app /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=build --chown=app:app /app/node_modules/@prisma ./node_modules/@prisma

# The Prisma CLI (a devDependency, so absent from the deps stage) ships in the
# runtime image on purpose: the container runs `prisma migrate deploy` on start.
# Without it `npx prisma` would fetch ~45MB from the npm registry on every boot —
# slow, and a hard failure whenever the registry is unreachable.
COPY --from=build --chown=app:app /app/node_modules/prisma ./node_modules/prisma

COPY --chown=app:app prisma ./prisma
COPY --chown=app:app public ./public
COPY --chown=app:app healthcheck.mjs ./
COPY --chown=app:app package.json ./

USER app

# Probes the health server when PORT is set; a bare liveness pass otherwise.
HEALTHCHECK --interval=30s --timeout=10s --start-period=30s --retries=3 \
    CMD node healthcheck.mjs || exit 1

ENTRYPOINT ["/sbin/tini", "--"]
# Apply pending Prisma migrations, then start. Railway ignores server/railway.json
# when Root Directory is /server, so the migration step must live in the image.
CMD ["sh", "-c", "node node_modules/prisma/build/index.js migrate deploy && exec node dist/main.js"]
