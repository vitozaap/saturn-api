# CLAUDE.md

Guidance for working in this repository (the **API** of Squish/Proteu — video compressor and media converter; repo name keeps the legacy `saturn` prefix).

## What this is

The **NestJS control-plane API** of Squish: authenticates users, issues presigned upload/download URLs, tracks the lifecycle of each job — a **compression** or a **conversion** — in Postgres, enqueues it to BullMQ, streams status over SSE, and serves a unified history.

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
- **Observability:** NestJS Observe (production only, see below). **Docs:** Swagger + Scalar at `/reference`. **Tests:** Vitest. **Lint/format:** Biome.

## Redis

A single self-hosted Redis on the VPS, **owned and deployed by the worker repo** (`compose.queue.yml` there). The API reaches it over the internet: **`REDIS_QUEUE_URL=rediss://api:<pass>@<vps-host>:6380`** — native Redis TLS on `6380`, ACL user `api` (keys `~bull:*`, no dangerous commands). The server cert is signed by a **private CA** (worker repo, `scripts/redis-tls.sh`), so the API must trust it via **`REDIS_TLS_CA`** (PEM); `app.module.ts` passes it as `tls.ca` to the BullMQ connection. The worker uses the internal plaintext port `6379` on the Docker network. Locally, `compose.dev.yml` runs a plain Redis (`redis://localhost:6379`, no CA). It serves:

- **BullMQ producers** (`@nestjs/bullmq`) — enqueue on `confirm-upload`, one queue per job type: `compressions` (job `compress`) and `conversions` (job `convert`). Separate queues so short image conversions never wait behind long video compressions, and the worker can size each one's concurrency.
- **Queue events** — one `QueueEvents` connection per queue for the whole API (`compression.listener.ts`, `conversion.listener.ts`, both thin subclasses of `jobs/job-events.host.ts`), feeding the SSE streams.

The worker repo calls this instance `WORKER_QUEUE_URL`. There is no pub/sub and no Upstash anymore (both dropped in favour of the queue events).

## SSE streams (`GET /compressor/:id/stream`, `GET /converter/:id/stream`)

Both are `buildJobStream()` in `src/modules/jobs/job.stream.ts` (reducer, `toPercent`, `isTerminal`), generic over any row with a `JobStatus`; each service only supplies its queue events, row reader and event mapper (`compression.stream.ts`, `conversion.stream.ts`):

- **Live:** queue events for the job (`jobId` === the row id). `progress` (the worker's `job.updateProgress(n)`, `n` in 0–100) goes straight to the client with no DB read. `completed`/`failed` trigger **one** DB read — the row, not the event, is the source of truth for the outcome (`completed` also fires for a skipped duplicate). On BullMQ 5.80 `failed` only fires when the job fails for good (a retried attempt emits `delayed`), but reading on every `failed` keeps it correct either way.
- **Snapshot on open:** reads the row + the job's last stored progress (`queue.getJob(id).progress`), so a late joiner gets the current state at once.
- The listener is subscribed **before** the snapshot read (`merge` order), so no event is lost in between; the reducer never lets status go backwards, so a late/stale snapshot is dropped.
- Event payload: `{ status, progress, compression }` / `{ status, progress, conversion }` — `progress` only while `PROCESSING`, the full DTO only on the final `COMPLETED`/`FAILED` event. The stream closes after it.
- **Contract with the worker:** call `job.updateProgress(...)` right after claiming the row (that is what flips the client to `PROCESSING`), and write the row **before** the processor returns/throws (so `completed`/`failed` see the final state).

## Object storage (Cloudflare R2)

`s3.service.ts` is a single `S3Client` (`region: "auto"`, path-style) pointed at `S3_ENDPOINT` = `https://<ACCOUNT_ID>.r2.cloudflarestorage.com`, bucket in `BUCKET`, credentials from an R2 API token (`S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY`, Object Read & Write scoped to the bucket). The same client serves server calls and presigned URLs.

- **Presigned URLs only work on the S3 API domain**, never on a custom domain — don't put the bucket behind `storage.squish.digital` again.
- `requestChecksumCalculation` / `responseChecksumValidation` are `WHEN_REQUIRED`: otherwise the SDK bakes a CRC32 checksum into presigned PUTs that the browser can't reproduce (403).
- **Configured in the Cloudflare dashboard, not in code:**
  - **CORS** on the bucket — `AllowedOrigins` = `WEB_URL` methods `PUT`/`GET`, header `content-type`, expose `ETag`. Without it every browser upload/download fails even with a valid presigned URL.
  - **Lifecycle** — expire `uploads/` (`UPLOADS_PATH`) after 1 day; abort incomplete multipart uploads after 1 day (the worker uploads multipart). `compressed/` and `converted/` have no rule: they rely on the weekly cleanup.
- **Key layout:** sources `uploads/{userId}/{uuid}/{filename}` (built by the API, `S3Service.generateSourceKey`); outputs `compressed/{userId}/{compressionId}` and `converted/{userId}/{conversionId}.{ext}` (built by the worker, which writes them to `outputKey`). The API only ever reads `outputKey` from the row.
- **Dev doesn't touch R2:** `compose.dev.yml` runs **SeaweedFS** (`weed mini`, S3 on `http://localhost:8333`), which creates `BUCKET` and the key pair from `.env.local` on start and allows any CORS origin. The API runs on the host so presigned URLs are signed for `localhost:8333`, reachable by the browser.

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

Rows are only marked after the S3 delete succeeds, so failed sweeps retry naturally. The R2 bucket also has a lifecycle rule expiring raw uploads after 1 day. Both sweeps cover both tables (`JOB_TABLES` in `cleanup.contract.ts`).

## Converter

Same flow as a compression (request → PUT → confirm → queue → worker → SSE → download), **one file per request** (batch/zip is a later iteration), in `src/modules/converter/`.

- **Conversion matrix:** `conversion.formats.ts` is the single source of truth, served publicly at `GET /converter/formats`. Video (MP4, MOV, WEBM, MKV, AVI) → MP4, WEBM, MOV, MKV, GIF, MP3, M4A, WAV; GIF → MP4, WEBM; image (JPG, PNG, WEBP, HEIC, AVIF) → JPG, PNG, WEBP, AVIF. Never to itself; audio is output only.
- **Source format = file extension** (`jpeg`/`heif` aliases), because browsers send empty/generic MIME for HEIC/MKV. The declared MIME must agree (`video/*` for videos, `image/*` for images and GIF). Unsupported extension, mismatched MIME or a pair outside the matrix → `400` before anything is written. The worker's probe is the real content check.
- **Download name** is derived, not stored: original basename + target extension (`IMG_4821.HEIC` → `IMG_4821.jpg`), via `outputFilename()`.
- **Contract with the worker:** queue `conversions`, job `convert`, data `{ conversionId }`, `jobId = conversionId`, 3 attempts with exponential backoff. Same claim/progress/write-before-return rules as compressions; output to `converted/{userId}/{conversionId}.{ext}` (extension of `targetFormat`), then `outputKey`/`outputSize`/`completedAt` or `error`.

## History (`GET /history`)

`src/modules/history/` lists the user's compressions and conversions together, newest first. It reads both tables directly through Prisma and does **not** depend on the compressor/converter modules.

- **Keyset pagination on `id`:** uuidv7 is time-ordered, so `id < cursor ORDER BY id DESC` works in both tables with one cursor. Each table returns `limit + 1` rows; the service merges, cuts at `limit` and the extra row decides `nextCursor`. No raw `UNION`, everything stays typed. Served by the `(userId, id)` indexes.
- `?cursor=<uuid>&limit=<1..50>` (default 20) → `{ items, nextCursor }`; items carry `kind` (`COMPRESSION | CONVERSION`), the shared fields and the kind-specific ones (`preset`/`ratio` or `sourceFormat`/`targetFormat`, `null` otherwise).
- `GET /compressor` is **deprecated** in favour of it; remove it once the web app reads `/history`.

## Endpoints

| Method | Route | Description |
|--------|-------|-------------|
| `POST` | `/compressor` | Create compression, return presigned upload URL |
| `POST` | `/compressor/confirm-upload` | Validate upload (HEAD), enqueue job |
| `POST` | `/compressor/download` | Presigned download URL for the output |
| `GET` | `/compressor` | List the user's compressions (**deprecated**, use `/history`) |
| `GET` | `/compressor/:id/stream` | SSE status + progress stream |
| `DELETE` | `/compressor/:id` | Delete a compression (S3 first, then the row) |
| `GET` | `/converter/formats` | Conversion matrix (public) |
| `POST` | `/converter` | Create conversion, return presigned upload URL |
| `POST` | `/converter/confirm-upload` | Validate upload (HEAD), enqueue job |
| `POST` | `/converter/download` | Presigned download URL, named with the target extension |
| `GET` | `/converter/:id/stream` | SSE status + progress stream |
| `DELETE` | `/converter/:id` | Delete a conversion (S3 first, then the row) |
| `GET` | `/history` | Compressions + conversions, newest first, cursor-paginated |
| `*` | `/api/auth/*` | better-auth routes |

## Data model

One model per job type owns its full lifecycle (source → job → output): `Compression` and `Conversion` — intentionally no separate `Video`/`Compressed` tables. See `prisma/schema.prisma`. Conventions:

- `id` is `uuidv7()`. It is **not** embedded in the S3 key; `sourceKey` (unique) is the object↔row link.
- File sizes are `BigInt` (videos exceed `Int` / ~2GB).
- Compression ratio is **derived** (`outputSize / sourceSize`), never stored.
- `preset` (`HIGH | MID | LOW`) is chosen at request time and executed by the worker. The API owns the schema and migrations; the worker only reads/updates rows.
- Both tables share the **`JobStatus`** enum, mapped (`@@map`) to the original Postgres type name `CompressionStatus` — the rename needed no migration, and the DB type keeps that name.
- `Conversion` stores `sourceFormat`/`targetFormat` (`MediaFormat` enum); the media kind (video/image) is derived from the format, never stored. `outputKey` stays `null` until the worker finishes — the cleanup relies on `outputKey ?? sourceKey`.

## Project structure

- `src/modules/compressor/` — controller, service, repository, DTOs, BullMQ producer (`compression.producer.ts`, `compressor.queue.ts`), queue events listener (`compression.listener.ts`), SSE state (`compression.stream.ts`)
- `src/modules/jobs/` — code shared by every queued job: `job.stream.ts` (SSE reducer + `buildJobStream`), `job-events.host.ts` (queue events base listener)
- `src/modules/converter/` — same layout as the compressor, plus `conversion.formats.ts` (conversion matrix)
- `src/modules/history/` — unified, paginated history over both tables
- `src/modules/cleanup/` — cron sweeps (expired uploads/outputs, both tables)
- `src/modules/cloud/s3.service.ts` — S3 client + presigned URLs (R2)
- `src/db/` — Prisma service, generated client
- `src/config/` — zod env (`env.ts`), better-auth config
- `compose.dev.yml` — local infra only (Postgres, plain Redis, SeaweedFS), configured by `.env.local`. Production has no compose here: the API runs on Railway.
- `railway.json` — Railway config as code (Dockerfile build, restart policy). Migrations run in the image's `CMD`, not as a pre-deploy command.

## Local environment

`cp .env.example .env.local` runs as is — no cloud services. **The API (and Prisma) load `.env.local` only, never `.env`** (`src/config/dotenv.ts`), so a stray file with production values can't leak into a local run; in production everything comes from Railway's environment. Outside production `RESEND_API_KEY` and the `OBSERVE_*` key pair are optional (`env.schema.ts` requires them only when `NODE_ENV=production`): Observe stays off and OTP codes are logged instead of emailed (`ResendService.sendOtp`).

## Common commands

```bash
npm run dev:infra     # local Postgres + Redis + SeaweedFS (compose.dev.yml, reads .env.local), then migrate deploy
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

- **Migrations:** `prisma migrate deploy` runs when the **container starts** (the Dockerfile's `CMD`), before the API listens; if it fails, the container exits instead of serving a schema the code doesn't match. (It used to be Railway's pre-deploy command, which wasn't running: the converter's tables never reached production.) `migrate deploy` takes a Postgres advisory lock, so replicas starting together are safe. That is why `prisma` is a regular dependency (kept by `npm prune --omit=dev`) and the image ships `prisma.config.ts` + `prisma/`. It connects with `DATABASE_URL_DIRECT` (Neon direct, non-pooled) when set, else `DATABASE_URL`. Every deploy runs it; it's a no-op when nothing is pending.
- **Dashboard settings** (not in `railway.json`): app **sleeping off** (it would kill the `QueueEvents` connection, open SSE streams and the cleanup crons), **1 replica** (the crons would run once per replica), region close to Neon, custom domain `api.squish.digital`.
- **Env vars:** everything in `env.schema.ts`, notably `REDIS_QUEUE_URL` (`rediss://...:6380`), `REDIS_TLS_CA`, `DATABASE_URL_DIRECT`. `PORT` is injected by Railway; `main.ts` reads it.
- SSE goes through Railway's proxy; if it ever cuts a long stream, `EventSource` reconnects and the snapshot on open restores the state.

## GitHub / Git workflow

- Issues and PRs managed on GitHub via the `gh` CLI; PRs are reviewed before merge.
- Branch off `main`: `git fetch && git switch -c <type>/<short-name> origin/main` (`feat`, `fix`, `refactor`, `chore`, `docs`…). There is no `develop` branch.
- When the work is finished, open **one** PR straight to `main`. Merging it is the release: `main` is what deploys (Railway).
- Branch names, commits, and PR titles/descriptions in English, following [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `refactor:`, `chore:`).

## Production data: NestJS Observe

This app reports its traces, errors, logs and metrics to [NestJS Observe](https://observe.nestjs.com) through `ObserveModule` (`src/observe.ts`, imported first in `src/app.module.ts`; `ObserveInstrument` goes into `NestFactory.create`). It reports **only in production** (`enabled: NODE_ENV === "production"`), with the key pair from `OBSERVE_APP_KEY` / `OBSERVE_APP_SECRET` in Railway (required there by `env.schema.ts`). Don't run `npx @nestjs/observe link` again: it writes the keys into `.env` and adds `--env-file .env` to the start scripts, which loads production values into local runs.

When a task depends on how the app behaves in production - an error users hit, a slow endpoint, a failing job, whether a release made things worse - work from that data, not from the code alone:

- The Observe MCP server answers those questions directly: errors with their traces and logs, slow operations, jobs, and what a release changed (`find_regressions`, `diff_release`). It is included on the Pro plan and above. In Claude Code: `claude mcp add observe --transport http https://observe-api.nestjs.com/mcp`, and the client opens a browser to approve. Other clients: https://www.observe.nestjs.com/documentation/mcp
- Without it, the user can open the request or error in the Observe dashboard and click **Copy agent prompt**, which hands over that page's trace, stack and logs as text.
