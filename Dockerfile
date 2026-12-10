# Stage 1: Single install (full: prod + dev) — single source of node_modules
FROM node:24-alpine AS deps
WORKDIR /deps
COPY package*.json ./
RUN npm ci

# Stage 2: Build (reuses node_modules from deps — no reinstall)
FROM node:24-alpine AS builder
WORKDIR /build
COPY --from=deps /deps/node_modules ./node_modules
COPY . .

RUN npx prisma generate
RUN npm run build
# Strip devDeps 
RUN npm prune --omit=dev

# Stage 3: Production runner
FROM node:24-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000

# Copy pruned prod node_modules from builder
COPY --from=builder /build/node_modules ./node_modules

# Copy package.json for runtime resolution
COPY package.json ./

# Copy generated Prisma client from builder (app uses it at runtime via driver adapter)
COPY --from=builder /build/src/db/generated ./src/db/generated

# Schema, migrations and config for `prisma migrate deploy`, which runs when
# the container starts (CMD below). The prisma CLI is a regular dependency for
# that reason, so `npm prune --omit=dev` keeps it.
COPY --from=builder /build/prisma.config.ts ./
COPY --from=builder /build/prisma ./prisma

# Copy compiled app
COPY --from=builder /build/dist ./dist

USER node
# Apply pending migrations, then start the API. Railway's pre-deploy command
# was not running them (the converter's tables never reached production).
# `migrate deploy` is idempotent and takes a Postgres advisory lock, so
# replicas starting together are safe; if it fails, the container exits
# instead of serving a schema the code does not match.
CMD ["sh", "-c", "./node_modules/.bin/prisma migrate deploy && exec node dist/main.js"]
