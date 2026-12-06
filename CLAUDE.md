# CLAUDE.md

Guidance for working in this repository (the **API** of the Squish video compressor — repo name keeps the legacy `saturn` prefix).

## What this is

The **NestJS control-plane API** of Squish: authenticates users, issues presigned upload/download URLs, tracks the lifecycle of each compression in Postgres, enqueues jobs to BullMQ, and streams status over SSE.

This API runs on **Railway**; the worker and the queue Redis run on an ARM VPS (Oracle Cloud), both owned by the worker repo; object storage is Cloudflare R2; Postgres is Neon. The ffmpeg work runs in a **separate repo** ([`saturn-compression-worker`](https://github.com/vitozaap/saturn-compression-worker)); the two communicate only through shared contracts (queue + its events, database) — never by importing each other's code.

## Tech stack

- **Runtime/framework:** Node.js + NestJS 11, TypeScript strict
- **Database:** PostgreSQL (Neon) via Prisma 7 (generated client in `src/db/generated/prisma`)
- **Auth:** better-auth (`@thallesp/nestjs-better-auth`, Prisma adapter, anonymous sessions)
- **Object storage:** Cloudflare R2 (S3 API) — AWS SDK v3 + presigned URLs
- **Queue:** BullMQ producer (`@nestjs/bullmq`) on the VPS Redis
- **Realtime:** SSE (RxJS `Observable`) fed by BullMQ `QueueEvents`
- **Scheduling:** `@nestjs/schedule` crons (cleanup)
- **Validation:** zod (env), class-validator (DTOs)
- **Observability:** Sentry. **Docs:** Swagger + Scalar at `/reference`. **Tests:** Vitest. **Lint/format:** Biome.

## Redis

A single self-hosted Redis on the VPS, **owned and deployed by the worker repo** (`compose.queue.yml` there). The API reaches it over the internet: **`REDIS_QUEUE_URL=rediss://api:<pass>@<vps-host>:6380`** — native Redis TLS on `6380`, ACL user `api` (keys `~bull:*`, no dangerous commands). The server cert is signed by a **private CA** (worker repo, `scripts/redis-tls.sh`), so the API must trust it via **`REDIS_TLS_CA`** (PEM); `app.module.ts` passes it as `tls.ca` to the BullMQ connection. The worker uses the internal plaintext port `6379` on the Docker network. Locally, `compose.dev.yml` runs a plain Redis (`redis://localhost:6379`, no CA). It serves:

- **BullMQ producer** (`@nestjs/bullmq`) — enqueue on `confirm-upload`.
- **Queue events** — `compression.listener.ts` (`QueueEventsHost`) keeps one `QueueEvents` connection for the whole API and feeds the SSE streams.

The worker repo calls this instance `WORKER_QUEUE_URL`. There is no pub/sub and no Upstash anymore (both dropped in favour of the queue events).

## SSE stream (`GET /compressor/:id/stream`)

Built in `compressor.service.ts` → `streamCompression`, with the pure state logic in `compression.stream.ts`:

- **Live:** queue events for the job (`jobId === compressionId`). `progress` (the worker's `job.updateProgress(n)`, `n` in 0–100) goes straight to the client with no DB read. `completed`/`failed` trigger **one** DB read — the row, not the event, is the source of truth for the outcome (`completed` also fires for a skipped duplicate). On BullMQ 5.80 `failed` only fires when the job fails for good (a retried attempt emits `delayed`), but reading on every `failed` keeps it correct either way.
- **Snapshot on open:** reads the row + the job's last stored progress (`queue.getJob(id).progress`), so a late joiner gets the current state at once.
- The listener is subscribed **before** the snapshot read (`merge` order), so no event is lost in between; the reducer never lets status go backwards, so a late/stale snapshot is dropped.
- Event payload: `{ status, progress, compression }` — `progress` only while `PROCESSING`, `compression` (full DTO) only on the final `COMPLETED`/`FAILED` event. The stream closes after it.
- **Contract with the worker:** call `job.updateProgress(...)` right after claiming the row (that is what flips the client to `PROCESSING`), and write the row **before** the processor returns/throws (so `completed`/`failed` see the final state).

## Object storage (Cloudflare R2)

`s3.service.ts` is a single `S3Client` (`region: "auto"`, path-style) pointed at `S3_ENDPOINT` = `https://<ACCOUNT_ID>.r2.cloudflarestorage.com`, bucket in `BUCKET`, credentials from an R2 API token (`S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY`, Object Read & Write scoped to the bucket). The same client serves server calls and presigned URLs.

- **Presigned URLs only work on the S3 API domain**, never on a custom domain — don't put the bucket behind `storage.squish.digital` again.
- `requestChecksumCalculation` / `responseChecksumValidation` are `WHEN_REQUIRED`: otherwise the SDK bakes a CRC32 checksum into presigned PUTs that the browser can't reproduce (403).
- **Configured in the Cloudflare dashboard, not in code:**
  - **CORS** on the bucket — `AllowedOrigins` = `WEB_URL` (and `http://localhost:3000` on the dev bucket), methods `PUT`/`GET`, header `content-type`, expose `ETag`. Without it every browser upload/download fails even with a valid presigned URL.
  - **Lifecycle** — expire `uploads/` (`UPLOADS_PATH`) after 1 day; abort incomplete multipart uploads after 1 day (the worker uploads multipart).
- **Dev uses its own R2 bucket** (e.g. `proteu-compressions-dev`); there is no local MinIO anymore.

## Application flow

1. **Request compression** — `POST /compressor`: generates `sourceKey` (`uploads/{userId}/{randomUUID}/{filename}` — UUID independent of the compression id), creates a `Compression` row as `PENDING_UPLOAD`, returns a presigned R2 upload URL.
2. **Upload** — the user PUTs the video directly to R2 (never through the API).
3. **Confirm** — `POST /compressor/confirm-upload`: the API HEADs the object to validate the upload, sets `QUEUED`, and enqueues `{ compressionId }` to BullMQ (`compression.producer.ts`: `jobId = compressionId` for dedup, 3 attempts, exponential backoff).
4. **Compress** — the worker claims the row with a guarded `UPDATE ... WHERE status IN ('QUEUED','PROCESSING')` (at-least-once idempotency) and runs ffmpeg.
5. **Deliver** — output goes to `compressed/{userId}/{compressionId}`; the row becomes `COMPLETED` (`outputKey`/`outputSize`) or `FAILED` (`error`). Progress and the final outcome reach the client through the SSE stream (`GET /compressor/:id/stream`, see above); the stream closes on `COMPLETED`/`FAILED`.

### Status lifecycle

`PENDING_UPLOAD → QUEUED → PROCESSING → COMPLETED | FAILED`, plus **`EXPIRED`** set by the cleanup crons (`src/modules/cleanup/`):

- weekly: `PENDING_UPLOAD`/`FAILED` older than 15 min → delete object, mark `EXPIRED`
- weekly: `COMPLETED` older than 7 days → delete output, mark `EXPIRED`

Both sweeps run weekly on purpose: they were per-minute/daily, which burned CPU and Neon compute hours for almost always empty result sets. The R2 lifecycle rule is what actually keeps storage bounded between sweeps.

Rows are only marked after the S3 delete succeeds, so failed sweeps retry naturally. The R2 bucket also has a lifecycle rule expiring raw uploads after 1 day.

## Endpoints

| Method | Route | Description |
|--------|-------|-------------|
| `POST` | `/compressor` | Create compression, return presigned upload URL |
| `POST` | `/compressor/confirm-upload` | Validate upload (HEAD), enqueue job |
| `POST` | `/compressor/download` | Presigned download URL for the output |
| `GET` | `/compressor` | List the authenticated user's compressions |
| `GET` | `/compressor/:id/stream` | SSE status + progress stream |
| `*` | `/api/auth/*` | better-auth routes |

## Data model

A single `Compression` model owns the full lifecycle (source → job → output) — intentionally no separate `Video`/`Compressed` tables. See `prisma/schema.prisma`. Conventions:

- `id` is `uuidv7()`. It is **not** embedded in the S3 key; `sourceKey` (unique) is the object↔row link.
- File sizes are `BigInt` (videos exceed `Int` / ~2GB).
- Compression ratio is **derived** (`outputSize / sourceSize`), never stored.
- `preset` (`HIGH | MID | LOW`) is chosen at request time and executed by the worker. The API owns the schema and migrations; the worker only reads/updates rows.

## Project structure

- `src/modules/compressor/` — controller, service, repository, DTOs, BullMQ producer (`compression.producer.ts`, `compressor.queue.ts`), queue events listener (`compression.listener.ts`), SSE state (`compression.stream.ts`)
- `src/modules/cleanup/` — cron sweeps (expired uploads/outputs)
- `src/modules/cloud/s3.service.ts` — S3 client + presigned URLs (R2)
- `src/db/` — Prisma service, generated client
- `src/config/` — zod env (`env.ts`), better-auth config
- `compose.dev.yml` — local infra only (Postgres + plain Redis). Production has no compose here: the API runs on Railway.
- `railway.json` — Railway config as code (Dockerfile build, `prisma migrate deploy` as pre-deploy command).

## Common commands

```bash
npm run start:dev     # run API in watch mode
npm run build         # nest build
npm run test          # vitest run
npm run lint          # biome lint
npm run format        # biome format --write
npm run check         # biome check --write (format + safe lint fixes)
npm run db:generate   # prisma generate
npm run db:migrate    # prisma migrate dev
npm run db:push       # prisma db push (dev only)
```

## Lint / format (Biome)

`biome.jsonc`. Style: 4 spaces, no semicolons, double quotes, 120 cols; only TS/JS/JSON are formatted (Markdown/YAML off, JSON at 2 spaces). CI runs `biome ci .`. Two NestJS-specific settings — **don't undo them**:

- `javascript.parser.unsafeParameterDecoratorsEnabled: true` — otherwise `@Body()`, `@InjectQueue()`, etc. don't parse.
- `style/useImportType: off` — with `emitDecoratorMetadata`, injected services and `@Body()` DTOs look type-only but are needed at runtime; `import type` would break DI and `ValidationPipe`. Prefer plain imports for anything used in a constructor or as a decorated parameter type.

Organize-imports is off. The Biome editor extension only finds `biome.jsonc` at the root of the opened folder — open `backend/` itself, not the parent `squish/`.

## Deploy

**Railway**, connected to the GitHub repo: a push to `main` builds the `Dockerfile` and deploys (`railway.json`). There is no deploy workflow in this repo anymore (CI in `.github/workflows/ci.yml` still runs Biome + tests on PRs to `main`).

- **Migrations:** `npx prisma migrate deploy` runs as Railway's **pre-deploy command**, inside the built image, before the new version takes traffic; a failure stops the deploy. That is why `prisma` is a regular dependency (kept by `npm prune --omit=dev`) and the image ships `prisma.config.ts` + `prisma/`. It connects with `DATABASE_URL_DIRECT` (Neon direct, non-pooled) when set, else `DATABASE_URL`. Every deploy runs it; it's a no-op when nothing is pending.
- **Dashboard settings** (not in `railway.json`): app **sleeping off** (it would kill the `QueueEvents` connection, open SSE streams and the cleanup crons), **1 replica** (the crons would run once per replica), region close to Neon, custom domain `api.squish.digital`.
- **Env vars:** everything in `env.schema.ts`, notably `REDIS_QUEUE_URL` (`rediss://...:6380`), `REDIS_TLS_CA`, `DATABASE_URL_DIRECT`. `PORT` is injected by Railway; `main.ts` reads it.
- SSE goes through Railway's proxy; if it ever cuts a long stream, `EventSource` reconnects and the snapshot on open restores the state.

## GitHub / Git workflow

- Issues and PRs managed on GitHub via the `gh` CLI. PRs open against `develop`; reviewed before merge.
- Development branches always branch off `develop` — never off `main`.
- Branch names, commits, and PR titles/descriptions in English, following [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `refactor:`, `chore:`).
