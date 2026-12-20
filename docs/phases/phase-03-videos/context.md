---
kind: phase
name: phase-03-videos
sources_mtime:
  docs/project-plan.md: "2026-12-19T16:04:16-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-19T16:32:34-03:00"
  docs/decisions/technical-decisions-phase-02-auth.md: "2026-12-19T16:04:51-03:00"
  docs/decisions/technical-decisions-phase-01-configuracao-base.md: "2026-12-19T16:04:51-03:00"
  docs/phases/phase-02-auth/context.md: "2026-12-19T16:04:51-03:00"
  docs/phases/phase-02-auth/phase-02-auth.md: "2026-12-19T16:04:51-03:00"
  .claude/skills/testing-guide-nestjs-project/SKILL.md: "2026-12-19T16:04:16-03:00"
  docs/phases/phase-03-videos/library-refs.md: "2026-12-19T16:32:50-03:00"
---

# phase-03-videos — Context

## Scope

**Phase name:** Fase 03 — Upload e Processamento de Vídeos

**Capabilities** (literal, `docs/project-plan.md`):

- Serviço de armazenamento de arquivos (vídeos e thumbnails)
- Serviço de processamento em segundo plano (filas)
- Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance
- Pré-cadastro automático do vídeo como rascunho ao iniciar o upload
- Processamento automático do vídeo após upload (extração de duração e metadados)
- Geração automática de thumbnail a partir de um frame do vídeo
- URL única por vídeo, sem conflito com outros vídeos
- Reprodução via streaming (sem necessidade de download completo)
- Download do vídeo pelo usuário

**Out of scope:** edição de título/descrição/categoria/thumbnail customizada, visibilidade (público/unlisted) e fluxo de publicação (Fase 04); página de visualização, contagem de views, likes e comentários (Fase 05+); interface de vídeo no `next-frontend/`.

**Deliverables:** upload de até 10GB funcional, processamento automático do vídeo, streaming funcionando, URLs únicas geradas.

**Affected subprojects:** `nestjs-project/`

**Deferred subprojects:** `next-frontend/` — a interface de vídeo não faz parte do escopo desta fase; o contrato de upload (TD-02, Cross-layer) fica registrado para a fase de frontend correspondente.

**Sequencing notes:** Depends on Fase 01 — Configuração Base do Projeto and Fase 02 — Cadastro, Login e Gerenciamento de Conta (videos belong to the user's channel, created at registration; endpoints rely on the global JWT guard).

**Neighbors (for boundary detection only):**

- **Phase 02:** Cadastro, Login e Gerenciamento de Conta — provides `users`, `channels` (1:1 with user), global `JwtAuthGuard` + `@Public()`, `DomainException` + filter.
- **Phase 04:** Gerenciamento de Vídeos e Canal — edits video info, visibility and draft → publish flow; consumes the `videos` table created here.

## Decisions Index

| Ref | Source | Scope | Topic | Status | Decision | Libraries |
|-----|--------|-------|-------|--------|----------|-----------|
| phase-03-videos/TD-01 | technical-decisions-phase-03-videos.md | Backend | Message Queue Technology | decided | A (BullMQ + Redis) | bullmq@^6.9.0, @nestjs/bullmq@^11.0.5 |
| phase-03-videos/TD-02 | technical-decisions-phase-03-videos.md | Cross-layer | Upload Strategy for Files up to 10GB | decided | B (Presigned S3 multipart) | @aws-sdk/client-s3@^3.1194.0, @aws-sdk/s3-request-presigner@^3.1194.0 |
| phase-03-videos/TD-03 | technical-decisions-phase-03-videos.md | Backend | Upload Completion Signal and Processing Trigger | decided | A (Completion endpoint + transactional enqueue) | — |
| phase-03-videos/TD-04 | technical-decisions-phase-03-videos.md | Repo-wide | Video Worker Runtime | decided | A (Same codebase, separate worker container) | ffmpeg (apt) |
| phase-03-videos/TD-05 | technical-decisions-phase-03-videos.md | Backend | Metadata Extraction and Thumbnail Generation | decided | A (ffprobe/ffmpeg spawn over presigned URL) | ffmpeg (apt) |
| phase-03-videos/TD-06 | technical-decisions-phase-03-videos.md | Backend | Unique Video URL Identifier | decided | B (11-char base64url slug + UNIQUE) | — |
| phase-03-videos/TD-07 | technical-decisions-phase-03-videos.md | Backend | Streaming Strategy | decided | A (API Range proxy, 206) | @aws-sdk/client-s3@^3.1194.0 |
| phase-03-videos/TD-08 | technical-decisions-phase-03-videos.md | Backend | Download Strategy | decided | A (302 to presigned GET, attachment) | @aws-sdk/s3-request-presigner@^3.1194.0 |
| phase-03-videos/TD-09 | technical-decisions-phase-03-videos.md | Backend | Video Status Lifecycle and Failure Handling | decided | A (Status enum + BullMQ retries) | bullmq@^6.9.0 |
| phase-03-videos/TD-10 | technical-decisions-phase-03-videos.md | Repo-wide | Object Storage Layout and Presigned URL Host | decided | A (Single bucket, mc init, dual endpoint) — rev. 2026-12-19 | chrislusf/seaweedfs (image) |
| phase-03-videos/TD-11 | technical-decisions-phase-03-videos.md | Repo-wide | Canonical Environment Variables for Storage and Queue | decided | A (Flat service-prefixed keys) | — |

_Source files:_

- phase-03-videos — `docs/decisions/technical-decisions-phase-03-videos.md` (scope_type: phase)

## Capability Coverage

| Capability (from project-plan.md) | Covered by |
|-----------------------------------|------------|
| Serviço de armazenamento de arquivos (vídeos e thumbnails) | phase-03-videos/TD-10, phase-03-videos/TD-11 |
| Serviço de processamento em segundo plano (filas) | phase-03-videos/TD-01, phase-03-videos/TD-04, phase-03-videos/TD-11 |
| Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance | phase-03-videos/TD-02, phase-03-videos/TD-11 |
| Pré-cadastro automático do vídeo como rascunho ao iniciar o upload | phase-03-videos/TD-09 |
| Processamento automático do vídeo após upload (extração de duração e metadados) | phase-03-videos/TD-03, phase-03-videos/TD-04, phase-03-videos/TD-05, phase-03-videos/TD-09 |
| Geração automática de thumbnail a partir de um frame do vídeo | phase-03-videos/TD-04, phase-03-videos/TD-05 |
| URL única por vídeo, sem conflito com outros vídeos | phase-03-videos/TD-06 |
| Reprodução via streaming (sem necessidade de download completo) | phase-03-videos/TD-07 |
| Download do vídeo pelo usuário | phase-03-videos/TD-08 |

## Decisions Detail

### phase-03-videos/TD-01

**Recommendation:** BullMQ + Redis — one job type with retries/backoff is exactly BullMQ's sweet spot, `@nestjs/bullmq` 11 (CommonJS) matches the installed NestJS 11, and Redis gives the architecture's "Message Queue" box a dedicated, observable service in `compose.yaml` without loading PostgreSQL with polling. The at-least-once cost is absorbed by TD-09 (idempotent processor keyed by video status).

**Decision:** A (BullMQ + Redis)

**Libraries:** bullmq@^6.9.0, @nestjs/bullmq@^11.0.5

### phase-03-videos/TD-02

**Recommendation:** Presigned S3 multipart — the API never touches the 10GB body; relies on a primitive both MinIO (dev) and S3 (prod) implement natively; no new server component. Parameters: fixed part size 100 MiB, max declared size 10 GiB (10,737,418,240 bytes) validated at handshake, presigned part URL TTL 12 h (configurable).

**Decision:** B (Presigned S3 multipart)

**Libraries:** @aws-sdk/client-s3@^3.1194.0, @aws-sdk/s3-request-presigner@^3.1194.0

### phase-03-videos/TD-03

**Recommendation:** Client calls `POST /videos/:slug/upload/complete` with part ETags; API completes the multipart upload, moves the video to `processing` and enqueues the job inside one DB transaction; worker re-checks status (no-op on rolled-back transitions).

**Decision:** A (Completion endpoint + transactional enqueue)

**Libraries:** —

### phase-03-videos/TD-04

**Recommendation:** Same NestJS codebase, separate entrypoint (`src/worker.ts` with `createApplicationContext(WorkerModule)`) and separate `video-worker` Compose service from the same image with FFmpeg installed — job contract and entities cannot drift; DoD stays one test/tsc/lint run.

**Decision:** A (Same codebase, separate worker container)

**Libraries:** ffmpeg (apt)

### phase-03-videos/TD-05

**Recommendation:** Spawn `ffprobe`/`ffmpeg` directly over a presigned GET URL (HTTP range seeks, no full download); thumbnail at 10% of duration (0 s when unknown), 1280 px wide, JPEG; no video stream → processing failure. `fluent-ffmpeg` rejected (deprecated on npm).

**Decision:** A (ffprobe/ffmpeg spawn over presigned URL)

**Libraries:** ffmpeg (apt)

### phase-03-videos/TD-06

**Recommendation:** Random 11-char base64url slug (`crypto.randomBytes(8)`), UNIQUE column, regenerate on unique violation (max 3 attempts) — immutable across Phase 04 title edits, non-enumerable, zero dependencies.

**Decision:** B (11-char base64url slug + UNIQUE)

**Libraries:** —

### phase-03-videos/TD-07

**Recommendation:** API endpoint `GET /videos/:slug/stream` proxying byte ranges from S3 (`206`, `Content-Range`, `Accept-Ranges: bytes`; `200` without Range; `416` when unsatisfiable), streamed never buffered; only `ready` videos.

**Decision:** A (API Range proxy, 206)

**Libraries:** @aws-sdk/client-s3@^3.1194.0

### phase-03-videos/TD-08

**Recommendation:** `302` redirect to a presigned GET URL with `ResponseContentDisposition: attachment` — storage serves the full transfer.

**Decision:** A (302 to presigned GET, attachment)

**Libraries:** @aws-sdk/s3-request-presigner@^3.1194.0

### phase-03-videos/TD-09

**Recommendation:** Status enum `draft → processing → ready | failed`; BullMQ `attempts: 3`, exponential backoff from 5 s, `jobId = video id`; `failed` + `failure_reason` persisted only after the last attempt; processor acts only on `processing` videos (idempotent). `failed` is terminal in this phase.

**Decision:** A (Status enum + BullMQ retries)

**Libraries:** bullmq@^6.9.0

### phase-03-videos/TD-10

**Recommendation:** Single private bucket `streamtube`, keys `videos/<videoId>/original` and `thumbnails/<videoId>.jpg`, bucket + CORS (expose `ETag`) created by a one-shot init Compose service (revised: `storage-init`, see Revisions); server-side calls use `S3_ENDPOINT` (`http://storage:8333`), presigned URLs are signed against `S3_PUBLIC_ENDPOINT`.

**Decision:** A (Single bucket, mc init, dual endpoint)

**Libraries:** chrislusf/seaweedfs (image)

**Revisions (latest):** 2026-12-19 — engine MinIO → SeaweedFS (`storage` service), bootstrap `storage-init` via AWS SDK; MinIO community images discontinued.

### phase-03-videos/TD-11

**Recommendation:** Flat service-prefixed keys validated by Joi: `S3_ENDPOINT`, `S3_PUBLIC_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_BUCKET`, `REDIS_HOST`, `REDIS_PORT`, `VIDEO_MAX_UPLOAD_BYTES`, `VIDEO_UPLOAD_PART_SIZE_BYTES`, `VIDEO_UPLOAD_URL_TTL_SECONDS`, `VIDEO_PRESIGNED_GET_TTL_SECONDS`.

**Decision:** A (Flat service-prefixed keys)

**Libraries:** —

## Inherited Decisions Detail

### phase-01-configuracao-base/TD-01

**Recommendation:** Option A (@nestjs/config) — official, `registerAs()` factory pattern shared with the TypeORM CLI.

**Libraries:** `@nestjs/config@^4.x`

### phase-01-configuracao-base/TD-02

**Recommendation:** Option A (Joi) — first-class `validationSchema` integration.

**Libraries:** `joi@^18.x` (installed)

### phase-01-configuracao-base/TD-03

**Recommendation:** Option B (Namespaced `registerAs`) — one config file per domain, typed injection via `ConfigType<typeof xxxConfig>`.

**Libraries:** —

### phase-02-auth/TD-02

**Recommendation (as decided):** Custom global JWT guard with `@nestjs/jwt`; routes opt out with `@Public()`; `@CurrentUser()` yields `JwtPayload { sub, email }`.

**Libraries:** `@nestjs/jwt@^11.0.0`

### phase-02-auth/TD-06

**Recommendation:** class-validator + class-transformer with global `ValidationPipe({ whitelist, forbidNonWhitelisted, transform })`.

**Libraries:** `class-validator@^0.14.x`, `class-transformer@^0.5.x`

### phase-02-auth/TD-07

**Recommendation:** Custom domain exception filter — services throw `DomainException(errorCode, httpStatus, message)`; response envelope `{ statusCode, error, message }` (`ApiErrorEnvelope`).

**Libraries:** —

## Inherited Conventions

- Config per domain via `registerAs()` in `src/config/`, env validated by the Joi schema in `src/config/env.validation.ts`. _(from phase 01)_
- `TypeOrmModule.forRootAsync` with `autoLoadEntities: true`, `synchronize: false`; schema changes only via versioned migrations in `src/database/migrations/`. _(from phase 01)_
- Containers talk via Compose service names (`db`, `mailpit`, …), never `localhost`. _(from phase 01 / CLAUDE.md)_
- Every endpoint is protected by the global `JwtAuthGuard`; public routes opt out with `@Public()`. _(from phase 02)_
- Services throw `DomainException` subclasses, never Nest HTTP exceptions; `DomainExceptionFilter` maps them to the envelope. _(from phase 02)_
- Controllers carry full OpenAPI decorators (`@ApiTags`, `@ApiOperation`, `@ApiResponse` per status, `ApiErrorEnvelope` for errors, `@ApiBearerAuth('access-token')` on protected routes); `openapi.json` is regenerated. _(from phase 02 / rules)_
- Unique-violation retry pattern on generated identifiers (`23505` detection, bounded retries) — `ChannelsService.createChannel`. _(from phase 02)_
- Test suffixes: `*.spec.ts` (unit), `*.integration-spec.ts` (real DB/services), `*.e2e-spec.ts` (supertest); integration/e2e run `--runInBand` on the shared DB. _(from phase 01/02)_

## Inherited Deferred Capabilities

| Capability | Origin | Note |
|------------|--------|------|
| Telas de cadastro, login, confirmação de conta e recuperação de senha | phase-02-auth | Delivered later by `phase-02-auth-frontend`; informational only. |

## Non-UI / Deferred Capabilities

_No capability of this phase is deferred. No UI signal (`Tela`, `Página`, `Área`, `Login`, `UI`) in the phase bullets — no `## UI Inventory` section._

## Resolved Constraints (from plan-resolve)

_Obligations recorded by `/plan-resolve 03` (2026-12-19) for `/plan-build`; each maps to an issue in `validation.md`._

- **AMB-1** — Owner-scoped, authenticated listing `GET /channels/me/videos` returns the caller's videos in every status (with `failure_reason`); public reads by slug only see `ready` videos (`404 VIDEO_NOT_FOUND` otherwise).
- **AMB-2** — Queue-state tests use BullMQ prefix `streamtube-test`; only the e2e upload→processing flow uses the default prefix (real `video-worker`).
- **AMB-3** — Jest `setupFiles` (unit/integration and e2e) force `S3_PUBLIC_ENDPOINT=http://storage:8333` inside containers.
- **ICC-1** — TD-10 kept; `testing-guide-nestjs-project/references/external-systems.md` updated to real MinIO/Redis.
- **DG-1** — The infrastructure SI fixes `MAIL_FROM` quoting in `nestjs-project/.env.example` (required for `docker compose up` with the new services).
- **DG-2** — The migration SI makes `src/database/migrations.integration-spec.ts` drop enum types (including the new `videos_status_enum`) before re-running migrations.

## Testing Requirements

Refer to the `testing-guide-nestjs-project` Skill for layer requirements per artifact type in `nestjs-project/`. Rows relevant to this phase (from its §3 checklist): entity → integration (constraints/defaults); services with branching + DB → unit + integration; service with side-effect dependency (storage, queue) → integration against the real Compose service; modules with configured imports (`BullModule.registerQueue`, storage) → compilation test; controllers → E2E only; DTOs → one E2E validation-wiring test per endpoint. Storage and queue are exercised against the **real** Compose services (MinIO, Redis) — `references/external-systems.md` updated accordingly in this phase (ICC-1). Queue-state assertions use the dedicated `streamtube-test` prefix (AMB-2); tests inside `nestjs-api` sign presigned URLs for `http://storage:8333` (AMB-3).
