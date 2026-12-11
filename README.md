# Saturn/Squish API 

> Control plane do **Squish**, um serviço de compressão de vídeo com upload direto pra object storage, fila de jobs e realtime status via SSE (Server-Sent-Events).

[![CI](https://github.com/vitozaap/saturn-api/actions/workflows/ci.yml/badge.svg)](https://github.com/vitozaap/saturn-api/actions/workflows/ci.yml)
[![Último commit](https://img.shields.io/github/last-commit/vitozaap/saturn-api)](https://github.com/vitozaap/saturn-api/commits)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![NestJS](https://img.shields.io/badge/NestJS-11-E0234E?logo=nestjs&logoColor=white)](https://nestjs.com/)

O sistema é dividido em dois repositórios que se comunicam apenas por contratos (fila + eventos da fila, e banco):

| Repo | O que faz |
|------|-------|
| **saturn-api** (este) | Gerencia autenticação, presigned URLs, ciclo de vida das compressões, SSE |
| [saturn-compression-worker](https://github.com/vitozaap/saturn-compression-worker) | Consome a fila, roda ffmpeg, devolve o resultado |

## Arquitetura

```mermaid
sequenceDiagram
    actor U as Usuário
    participant A as Saturn API (NestJS)
    participant M as Cloudflare R2 (S3)
    participant Q as Redis (BullMQ)
    participant W as Worker (ffmpeg)

    U->>A: POST /compressor (filename, contentType, preset)
    A->>A: cria row PENDING_UPLOAD
    A-->>U: presigned URL de upload
    U->>M: PUT vídeo (direto, sem passar pela API)
    U->>A: POST /compressor/confirm-upload
    A->>M: HEAD no objeto (valida upload)
    A->>Q: enqueue { compressionId }
    A-->>U: status QUEUED
    U->>A: GET /compressor/:id/stream (SSE)
    A-->>U: evento SSE → estado atual (snapshot)
    Q->>W: job
    W->>W: claim da row → PROCESSING
    W->>M: download da fonte
    W->>W: ffmpeg (preset HIGH/MID/LOW)
    W-->>Q: job.updateProgress(n)
    Q-->>A: evento progress (QueueEvents)
    A-->>U: evento SSE → PROCESSING, progress n
    W->>M: upload do resultado
    W->>W: row → COMPLETED
    Q-->>A: evento completed (QueueEvents)
    A-->>U: evento SSE → COMPLETED (fecha o stream)
```

**Decisões de arquitetura:**

- **Upload direto pro storage** Via presigned URL, evitando que o vídeo trafegue pela API. A API só emite a URL e valida depois (`HEAD`).
- **Status e progresso em tempo real sem polling** usando SSE alimentado pelos eventos da própria fila (`QueueEvents` do BullMQ). O progresso (`job.updateProgress`) vai direto pro cliente sem tocar no banco; `completed`/`failed` fazem uma leitura do banco pra confirmar o resultado final. Ao abrir o stream, o cliente recebe na hora o estado atual (status do banco + último progresso salvo no job).
- **Idempotência na fila** — `jobId = compressionId` deduplica enqueue; o worker "pega" o job com `UPDATE ... WHERE status IN ('QUEUED','PROCESSING')`, então entregas duplicadas são no-op.
- **Um Redis só** — o Redis da fila roda na VPS, junto do worker (que é dono dele). A API, no Railway, conecta pela internet com **TLS nativo** do Redis (porta `6380`, certificado de uma CA própria) e um usuário ACL restrito às chaves do BullMQ. O banco guarda só as transições de status (histórico); o progresso é efêmero e fica no job.
- **Ciclo de vida:** `PENDING_UPLOAD → QUEUED → PROCESSING → COMPLETED | FAILED`.

## Tecnologias

| Camada | Stack |
|--------|-------|
| Framework | [NestJS](https://nestjs.com/) (Node.js, TypeScript strict) |
| Banco | PostgreSQL ([Neon](https://neon.tech/)) via [Prisma 7](https://www.prisma.io/) |
| Autenticação | [better-auth](https://www.better-auth.com/) (sessões anônimas, adapter Prisma) |
| Fila | [BullMQ](https://docs.bullmq.io/) (producer) + Redis |
| Object storage | [Cloudflare R2](https://developers.cloudflare.com/r2/) — API S3, AWS SDK v3 + presigned URLs |
| Tempo real | Server-Sent Events (RxJS `Observable`) + BullMQ `QueueEvents` |
| Docs de API | Swagger (OpenAPI) + [Scalar](https://scalar.com/) em `/reference` |
| Observabilidade | [NestJS Observe](https://observe.nestjs.com) (só em produção) |
| Testes | [Vitest](https://vitest.dev/) (unit, rodando no CI em ARM) |
| Lint / format | [Biome](https://biomejs.dev/) |
| Deploy | [Railway](https://railway.com/) (Dockerfile, migrations na subida do container) |

## Endpoints

Documentação completa em **`/reference`** (Scalar) com o schema do better-auth incluído.

| Método | Rota | Descrição |
|--------|------|-----------|
| `POST` | `/compressor` | Cria a compressão e retorna a presigned URL de upload |
| `POST` | `/compressor/confirm-upload` | Valida o upload no storage e enfileira o job |
| `GET` | `/compressor` | Lista as compressões do usuário autenticado |
| `GET` | `/compressor/:id/stream` | **SSE** Emite `{ status, progress, compression }`: estado atual ao abrir, cada mudança de status/progresso, e fecha em `COMPLETED`/`FAILED` |
| `*` | `/api/auth/*` | Rotas do better-auth (sessão anônima, etc.) |

## Modelo de dados

Tabela `Compression` carrega o ciclo de vida inteiro (fonte → job → resultado):

- `id` usando `uuidv7()` (ordenável por tempo); `sourceKey` (único) é o link objeto↔row.
- Tamanhos usando `BigInt`, pois vídeo passa fácil de 2 GB, `Int` não aguentaria.
- Taxa de compressão é **derivada** (`outputSize / sourceSize`), nunca armazenada.
- `preset` (`HIGH | MID | LOW`) escolhido no request, executado pelo worker.

## Rodando localmente

Pré-requisitos: Node 24+, Docker.

```bash
# 1. Dependências
npm ci

# 2. Configura o ambiente (já funciona como está, sem serviços em nuvem)
cp .env.example .env.local

# 3. Infra local (Postgres, Redis, SeaweedFS como S3), lê o .env.local e aplica as migrations
npm run dev:infra

# 4. Prisma client (db:migrate só quando você mudar o schema.prisma)
npm run db:generate

# 5. Sobe em watch mode
npm run start:dev      # http://localhost:3001, docs em /reference; OTP de cadastro sai no log
```

Testes:

```bash
npm run test        # vitest run
npm run test:cov    # tests + coverage
```

Lint e formatação (Biome, config em `biome.jsonc`):

```bash
npm run lint        # biome lint
npm run format      # biome format --write
npm run check       # formatação + correções seguras de lint
```

## Deploy

A API roda no **Railway**, conectado ao repositório: push na `main` builda o `Dockerfile` e faz o deploy (config em `railway.json`).

1. Build da imagem (multi-stage) pelo próprio Railway.
2. **Pre-deploy:** `npx prisma migrate deploy` roda dentro da imagem antes da versão nova receber tráfego; se falhar, o deploy para. Usa `DATABASE_URL_DIRECT` (conexão direta do Neon) quando definida.
3. A versão nova sobe; o Railway injeta `PORT`.

No painel do Railway: **sleep desligado** (derrubaria o `QueueEvents`, os SSE abertos e os crons), **1 réplica** (os crons de limpeza rodariam uma vez por réplica), região perto do Neon e domínio `api.squish.digital`.

O worker e o Redis da fila ficam na VPS, deployados pelo repo do worker. O storage é o Cloudflare R2: o bucket tem lifecycle rule que expira uploads brutos em 1 dia (permanece somente o resultado comprimido) e CORS liberando o front — os dois configurados no painel da Cloudflare.

## Referências

- [BullMQ — patterns de retry e idempotência](https://docs.bullmq.io/guide/retrying-failing-jobs)
- [Presigned URLs — AWS S3](https://docs.aws.amazon.com/AmazonS3/latest/userguide/PresignedUrlUploadObject.html)
- [Server-Sent Events — MDN](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events)
- [Prisma 7 — driver adapters](https://www.prisma.io/docs/orm/overview/databases/database-drivers)
- [better-auth — anonymous plugin](https://www.better-auth.com/docs/plugins/anonymous)
