---
kind: phase
name: phase-03-videos
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-19T16:32:50-03:00"
  docs/phases/phase-03-videos/validation.md: "2026-12-19T16:32:50-03:00"
  docs/phases/phase-03-videos/library-refs.md: "2026-12-19T16:32:50-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-19T16:32:34-03:00"
---

# Phase 03 — Upload e Processamento de Vídeos

## Objective

Deliver video upload of files up to 10GB directly to S3-compatible object storage (the API never carries the file body), automatic draft pre-registration, asynchronous processing by a dedicated FFmpeg worker fed by a BullMQ/Redis queue (duration, metadata, thumbnail), a unique short URL per video, HTTP Range streaming and download — with storage, queue and worker running as real services in `nestjs-project/compose.yaml`.

**Build note — storage engine (TD-10 Revision 2026-12-19):** the official community images `minio/minio` and `minio/mc` are no longer published (Docker Hub: "repository does not exist"; `quay.io/minio/*`: 401; the current official `quay.io/minio/aistor/minio` requires a `MINIO_LICENSE`). The S3-compatible engine for local development is therefore **SeaweedFS** (`chrislusf/seaweedfs`, S3 gateway with multipart, presigned URLs, Range and `PutBucketCors` per its Context7 docs), exposed as the Compose service `storage`. Code only speaks the S3 API, so swapping the engine (MinIO with a license, S3 in production) changes Compose and `.env` only. The bucket bootstrap runs from the project image (`storage-init`, AWS SDK script) instead of `mc`.

---

## Step Implementations

### SI-03.1 — Infrastructure: Redis, S3 storage, FFmpeg image, config namespaces

**Description:** Add the queue broker and the S3-compatible storage to Compose, install FFmpeg in the dev image, install the phase libraries and create the configuration namespaces + env contract (TD-11) the rest of the phase depends on. Fixes the inherited `.env.example` quoting defect (DG-1) and pins the in-container presign host for tests (AMB-3).

**Technical actions:**

- `Dockerfile.dev`: add `ffmpeg` to the `apt install` line (TD-04/TD-05).
- `compose.yaml`: add `redis` (`redis:7-alpine`, `redis-server --appendonly yes --maxmemory-policy noeviction`, healthcheck `redis-cli ping`, port `6379`) and `storage` (`chrislusf/seaweedfs`, `server -dir=/data -filer -s3 -s3.port=8333`, credentials via `AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY` env from `S3_ACCESS_KEY`/`S3_SECRET_KEY`, named volume, port `8333`); `nestjs-api` gains `depends_on` on both. Named volumes `redis-data`, `storage-data`.
- Install: `bullmq@^6.9.0`, `@nestjs/bullmq@^12.0.2`, `@aws-sdk/client-s3@^3.1194.0`, `@aws-sdk/s3-request-presigner@^3.1194.0`.
- `src/config/storage.config.ts` — `registerAs('storage')`: `endpoint` (`S3_ENDPOINT`), `publicEndpoint` (`S3_PUBLIC_ENDPOINT`), `region` (`S3_REGION`), `accessKey`, `secretKey`, `bucket` (`S3_BUCKET`).
- `src/config/queue.config.ts` — `registerAs('queue')`: `host` (`REDIS_HOST`), `port` (`REDIS_PORT`).
- `src/config/videos.config.ts` — `registerAs('videos')`: `maxUploadBytes`, `uploadPartSizeBytes`, `uploadUrlTtlSeconds`, `presignedGetTtlSeconds` (TD-02/TD-08/TD-11 defaults).
- Extract the `ConfigModule.forRoot` options into `src/config/config-module.options.ts` and the TypeORM options factory into `src/database/typeorm-options.factory.ts` (reused by `AppModule` and, in SI-03.7, `WorkerModule` — single source, no duplication).
- `src/config/env.validation.ts`: add every TD-11 key (`S3_*` required except `S3_REGION`; `REDIS_HOST` default `redis`, `REDIS_PORT` default `6379`; `VIDEO_*` numeric defaults).
- `.env.example`: add all new keys with Compose-service hosts (`S3_ENDPOINT=http://storage:8333`, `S3_PUBLIC_ENDPOINT=http://localhost:8333`, `REDIS_HOST=redis`) and quote `MAIL_FROM` correctly (DG-1).
- `src/test/setup-env.ts` (Jest `setupFiles` after `dotenv/config`, in both `package.json` jest config and `test/jest-e2e.json`): sets `S3_PUBLIC_ENDPOINT=http://storage:8333` so presigned URLs are reachable from inside `nestjs-api` (AMB-3).

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/config/env.validation.integration-spec.ts` | Integration | Missing `S3_BUCKET`/`S3_ACCESS_KEY` fails validation; `REDIS_*`/`VIDEO_*` defaults applied |

**Dependencies:** None

**Acceptance criteria:**

- `docker compose up -d` starts `db`, `mailpit`, `redis`, `storage`, `nestjs-api` from a `.env` copied verbatim from `.env.example`.
- `docker compose exec redis redis-cli ping` → `PONG`; `docker compose exec nestjs-api ffprobe -version` exits 0.
- Existing unit/integration/e2e suites stay green.

---

### SI-03.2 — Storage module (S3 client, presign, multipart, range reads) + bucket bootstrap

**Description:** Single owner of every object-storage interaction (TD-10): an internal client for server-side calls and a signing client bound to the public endpoint for presigned URLs, plus the idempotent bucket bootstrap.

**Technical actions:**

- `src/storage/storage.constants.ts` — DI tokens `S3_CLIENT`, `S3_SIGNING_CLIENT`; key builders `videoObjectKey(videoId)` → `videos/<id>/original`, `thumbnailObjectKey(videoId)` → `thumbnails/<id>.jpg`.
- `src/storage/storage.module.ts` — provides both `S3Client`s from `storageConfig` (`forcePathStyle: true`, `requestChecksumCalculation`/`responseChecksumValidation: 'WHEN_REQUIRED'` per `library-refs.md`), exports `StorageService`.
- `src/storage/storage.service.ts` — `createMultipartUpload(key, contentType)`, `presignUploadParts(key, uploadId, partCount, ttl)`, `completeMultipartUpload(key, uploadId, parts)`, `abortMultipartUpload`, `headObject(key)`, `getObjectStream(key, range?)`, `presignGetObject(key, { ttl, downloadFileName?, internal? })` (`internal: true` signs with the internal endpoint — used by the worker for FFmpeg), `putObject(key, body, contentType)`, `deleteObject(key)`, `ensureBucket(corsOrigins)` (create if absent + `PutBucketCors` exposing `ETag`).
- `src/storage/init-storage.ts` + npm script `storage:init` — standalone script that calls `ensureBucket` with bounded retries while the storage boots.
- `compose.yaml`: one-shot `storage-init` service from `Dockerfile.dev` (waits for `node_modules`, runs `npm run storage:init`, `restart: "no"`, `depends_on: storage`).

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/storage/storage.service.integration-spec.ts` | Integration (real S3 storage) | multipart create → `fetch PUT` on presigned part URLs → complete → `headObject` size; range `getObjectStream` returns the exact slice; presigned GET with attachment disposition; `ensureBucket` idempotent |
| `src/storage/storage.module.spec.ts` | Unit (compilation) | module resolves both clients + service from config |

**Dependencies:** SI-03.1

**Acceptance criteria:**

- After `docker compose up`, bucket `streamtube` exists (created by `storage-init`) with CORS exposing `ETag`.
- A file uploaded through presigned part URLs (no API in the path) is readable back with a byte range.

---

### SI-03.3 — Video entity and CreateVideos migration

**Description:** Persist videos linked to the owner channel with the status lifecycle (TD-09), storage keys (TD-10), unique slug (TD-06) and processing metadata. Fixes the migrations test enum defect (DG-2).

**Technical actions:**

- `src/videos/video-status.enum.ts` — `VideoStatus { DRAFT='draft', PROCESSING='processing', READY='ready', FAILED='failed' }`.
- `src/videos/entities/video.entity.ts` — per Data Model below; `ManyToOne(() => Channel, { onDelete: 'CASCADE' })`; numeric transformers for `size_bytes` (bigint) and `duration_seconds` (numeric).
- `src/database/migrations/<timestamp>-CreateVideos.ts` — `videos_status_enum`, table, FK `channel_id → channels(id) ON DELETE CASCADE`, unique index on `slug`, index on `channel_id`; `down` drops table and enum.
- `src/database/migrations.integration-spec.ts`: include the new migration and `videos` table; drop enum types (`verification_tokens_type_enum`, `videos_status_enum`) together with the tables (DG-2).
- `src/test/create-test-data-source.ts` `cleanAllTables`: delete `videos` first.

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/videos/entities/video.entity.integration-spec.ts` | Integration | default status `draft`; unique `slug`; FK cascade on channel delete; bigint/numeric round-trip as numbers |
| `src/database/migrations.integration-spec.ts` | Integration | all 3 migrations apply and revert on an already-migrated DB |

**Dependencies:** SI-03.1

**Acceptance criteria:**

- `npm run migration:run` creates `videos`; `migration:revert` removes table and enum.

---

### SI-03.4 — Upload initiation: draft pre-registration + presigned multipart handshake

**Description:** `POST /videos` creates the draft video in the caller's channel with a unique slug and returns the presigned part URLs (TD-02, TD-06, TD-09). No file bytes reach the API.

**Technical actions:**

- `src/videos/slug.util.ts` — `generateVideoSlug()` = `randomBytes(8).toString('base64url')` (11 chars).
- `src/videos/upload-plan.util.ts` — `computePartCount(fileSize, partSize)` (ceil, ≥1, ≤10,000).
- `src/videos/dto/initiate-upload.dto.ts` (`title` 1–100, `fileName` 1–255, `fileSize` int ≥ 1, `mimeType` matching `^video\/[\w.+-]+$`); response DTOs `upload-session.dto.ts`, `video-owner-view.dto.ts`.
- `src/common/exceptions/domain.exception.ts`: add `VideoFileTooLargeException`, `ChannelNotFoundException` (catalog below).
- `src/videos/videos.service.ts` — `initiateUpload(userId, dto)`: resolve channel by `user_id` (404 if absent), reject `fileSize > maxUploadBytes`, generate id (`randomUUID`) + slug (retry ≤3 on `23505` on `slug`, same pattern as `ChannelsService`), `createMultipartUpload`, persist draft with `upload_id`, presign parts; returns the upload session.
- `src/videos/videos.controller.ts` — `@Controller('videos')`, `@ApiTags('videos')`, `@SkipThrottle()` (TD-08 of phase 02 limits auth only), `POST /videos` 201 with `@ApiBearerAuth('access-token')`.
- `src/videos/videos.module.ts` registered in `AppModule`; imports `TypeOrmModule.forFeature([Video])`, `ChannelsModule`, `StorageModule`.

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/videos/slug.util.spec.ts` | Unit | 11-char base64url, distinct values |
| `src/videos/upload-plan.util.spec.ts` | Unit | 10 GiB / 100 MiB → 103 parts; exact multiples; 1 byte → 1 part |
| `src/videos/videos.service.spec.ts` | Unit | too-large rejection; slug collision retry then success; retries exhausted |
| `src/videos/videos.service.integration-spec.ts` | Integration (DB + storage) | draft persisted with `upload_id`, `storage_key`; part URLs count; missing channel → `CHANNEL_NOT_FOUND` |
| `test/videos.e2e-spec.ts` | E2E | 201 shape; 401 without token; 400 validation wiring; 400 `VIDEO_FILE_TOO_LARGE` for 10 GiB + 1 |

**Dependencies:** SI-03.2, SI-03.3

**Acceptance criteria:**

- `POST /videos` with `fileSize = 10737418240` returns 201, `status: "draft"`, 103 part URLs; the row exists in `videos` with `status = 'draft'`.

---

### SI-03.5 — Upload completion and processing job producer

**Description:** `POST /videos/:slug/upload/complete` closes the multipart upload, flips `draft → processing` and enqueues `process-video` atomically (TD-03, TD-01, TD-09).

**Technical actions:**

- `src/video-processing/video-processing.constants.ts` — `VIDEO_PROCESSING_QUEUE = 'video-processing'`, `PROCESS_VIDEO_JOB = 'process-video'`, `ProcessVideoJobData { videoId }`, `PROCESS_VIDEO_JOB_OPTIONS` (`attempts: 3`, `backoff: { type: 'exponential', delay: 5000 }`, `removeOnComplete: true`, `removeOnFail: false`).
- `AppModule`: `BullModule.forRootAsync` from `queueConfig`. `VideosModule`: `BullModule.registerQueue({ name: VIDEO_PROCESSING_QUEUE })`.
- `src/videos/dto/complete-upload.dto.ts` — `parts: { partNumber: int 1..10000, etag: string }[]` (min 1, nested validation).
- Domain exceptions: `VideoNotFoundException`, `VideoUploadAlreadyCompletedException`, `VideoUploadIncompleteException`.
- `VideosService.completeUpload(userId, slug, dto)`: load video by slug **owned by the caller's channel** (else 404); status ≠ `draft` → 409; parts must be exactly `1..partCount` (else 400); `completeMultipartUpload` (S3 `InvalidPart`/`NoSuchUpload` → 400); in one transaction set `status = processing`, clear `upload_id`, `queue.add(PROCESS_VIDEO_JOB, { videoId }, { ...options, jobId: videoId })` before commit.
- Controller: `POST /videos/:slug/upload/complete`, `@HttpCode(202)`.

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/videos/videos.service.spec.ts` | Unit | 404 non-owner; 409 non-draft; 400 part-set mismatch; storage error mapped to 400 |
| `src/videos/videos.service.integration-spec.ts` | Integration (DB + storage + Redis, prefix `streamtube-test`) | status `processing`, `upload_id` null, job `jobId = videoId` with `attempts: 3`, object exists |
| `src/videos/videos.module.spec.ts` | Unit (compilation) | queue + storage + repositories wired |
| `test/videos.e2e-spec.ts` | E2E | 202 after real part uploads; 409 on second call; 404 for another user's video; 400 validation wiring |

**Dependencies:** SI-03.4

**Acceptance criteria:**

- After completing a real multipart upload the row is `processing` and exactly one job exists for it.

---

### SI-03.6 — Media probing (ffprobe) and thumbnail extraction (ffmpeg)

**Description:** Typed wrapper around the FFmpeg binaries reading a URL (TD-05) — no wrapper library.

**Technical actions:**

- `src/video-processing/ffmpeg.service.ts` — `probe(input): Promise<MediaMetadata>` (`ffprobe -v error -print_format json -show_format -show_streams`; maps duration, width, height, codecs, frame rate, bit rate, format); throws `InvalidMediaError` when no video stream or ffprobe exits non-zero; `extractThumbnail(input, atSeconds): Promise<Buffer>` (`ffmpeg -ss <t> -i <input> -frames:v 1 -vf scale=1280:-2 -f image2 -c:v mjpeg pipe:1`); `thumbnailOffset(duration)` → 10% of duration (0 when unknown).
- `src/test/media.ts` — test helper generating a short sample video with `ffmpeg -f lavfi -i testsrc=duration=3:size=640x360:rate=25` (+ `sine` audio) into `os.tmpdir()`.

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/video-processing/ffmpeg.service.integration-spec.ts` | Integration (real ffmpeg) | duration ≈ 3 s, 640×360, codec names; JPEG magic bytes and width 1280 in thumbnail; text file → `InvalidMediaError` |

**Dependencies:** SI-03.1

**Acceptance criteria:**

- `probe` on the generated sample returns duration 3 s (±0.1) and dimensions 640×360.

---

### SI-03.7 — Video worker: processor, failure policy, entrypoint and Compose service

**Description:** The `video-worker` container consumes `process-video`, extracts metadata over a presigned URL, uploads the thumbnail and finalizes the status; persistent failures end in `failed` (TD-04, TD-05, TD-09).

**Technical actions:**

- `src/video-processing/video-processing.service.ts` — `process(videoId)`: load video; if status ≠ `processing` → no-op (idempotent, at-least-once); presign internal GET; `probe`; `extractThumbnail`; `putObject(thumbnailObjectKey)`; update `status = ready`, `duration_seconds`, `width`, `height`, `metadata`, `thumbnail_key`, `processed_at`. `markFailed(videoId, reason)`: only from `processing`; sets `failed` + `failure_reason` (≤ 500 chars).
- `src/video-processing/video-processing.processor.ts` — `@Processor(VIDEO_PROCESSING_QUEUE)` extending `WorkerHost`; `process(job)` delegates; `InvalidMediaError` is rethrown as BullMQ `UnrecoverableError` (no pointless retries for a corrupt file — refines TD-09's Cons); `@OnWorkerEvent('failed')` calls `markFailed` when the error is unrecoverable or `attemptsMade >= attempts`.
- `src/video-processing/worker.module.ts` — `ConfigModule.forRoot(shared options)`, `TypeOrmModule.forRootAsync(shared factory)`, `TypeOrmModule.forFeature([Video])`, `BullModule.forRootAsync`, `registerQueue`, `StorageModule`; providers `FfmpegService`, `VideoProcessingService`, `VideoProcessingProcessor`.
- `src/worker.ts` — `NestFactory.createApplicationContext(WorkerModule)` + `enableShutdownHooks()`; npm script `start:worker` (ts-node, CommonJS override like `seed`).
- `compose.yaml`: `video-worker` service (same build, waits for `node_modules`, runs `npm run start:worker`, `restart: unless-stopped`, `depends_on` db/redis/storage).

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/video-processing/video-processing.service.integration-spec.ts` | Integration (DB + storage + ffmpeg) | sample uploaded to storage → `ready` with metadata + thumbnail object; non-`processing` → no-op; non-video object → `InvalidMediaError`, `markFailed` persists reason |
| `src/video-processing/video-processing.processor.spec.ts` | Unit | delegation; `InvalidMediaError` → `UnrecoverableError`; `failed` event marks failed only on final attempt |
| `src/video-processing/worker.module.spec.ts` | Unit (compilation) | worker context resolves processor + services |

**Dependencies:** SI-03.5, SI-03.6

**Acceptance criteria:**

- `docker compose ps` shows `video-worker` running; a completed upload reaches `ready` with `duration_seconds`, `thumbnail_key` set, without any API call.

---

### SI-03.8 — Public reads (details, streaming, download, thumbnail) and owner listing

**Description:** Unique URL resolution and consumption endpoints (TD-06, TD-07, TD-08) plus the owner status view (AMB-1).

**Technical actions:**

- `src/videos/range.util.ts` — `parseRange(header, size)` → `{ start, end }` | `null` (absent, malformed or multi-range → full 200) | `'unsatisfiable'` (RFC 9110 §14).
- `DomainException` gains optional `headers` applied by `DomainExceptionFilter`; `RangeNotSatisfiableException(size)` sets `Content-Range: bytes */<size>`.
- `VideosService`: `findReadyBySlug(slug)` (404 unless `ready`), `openStream(slug, rangeHeader)` → `{ status, headers, body }`, `getDownloadUrl(slug)` (presigned, attachment with `original_filename`), `getThumbnailUrl(slug)`, `listOwnVideos(userId)`.
- `VideosController` (`@Public()`): `GET /videos/:slug` (200 public view), `GET /videos/:slug/stream` (200/206, `Accept-Ranges: bytes`, `Content-Type` from `mime_type`, body piped), `GET /videos/:slug/download` (302), `GET /videos/:slug/thumbnail` (302).
- `src/videos/channel-videos.controller.ts` — `@Controller('channels/me/videos')`, `@ApiTags('channels')`: `GET` (authenticated) owner listing, newest first.

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/videos/range.util.spec.ts` | Unit | open-ended, suffix, clamped end, malformed, multi-range, unsatisfiable |
| `src/common/filters/domain-exception.filter.spec.ts` | Unit | exception headers are set on the response |
| `src/videos/videos.service.integration-spec.ts` | Integration | non-ready → 404; owner listing contains drafts with status |
| `test/videos.e2e-spec.ts` | E2E | 206 + `Content-Range` + exact bytes; 200 without Range; 416 + `Content-Range: bytes */size`; 302 with `response-content-disposition=attachment`; following the redirect returns the full file; 404 for draft; owner list 200/401 |

**Dependencies:** SI-03.5

**Acceptance criteria:**

- `curl -H 'Range: bytes=0-1023' /videos/<slug>/stream` → `206`, 1024 bytes; `/download` → `302` to a URL that downloads the file.

---

### SI-03.9 — Full-flow E2E, OpenAPI export and AI documentation

**Description:** Prove the deliverables end-to-end against the real Compose stack and bring the AI foundation in line with the code.

**Technical actions:**

- `test/video-processing.e2e-spec.ts` — register/confirm/login a user, `POST /videos`, `PUT` parts of a generated sample to presigned URLs, `complete`, poll the DB until `ready` (≤ 60 s) — processed by the **real** `video-worker` container — then stream a range and fetch the thumbnail.
- Regenerate `nestjs-project/openapi.json` (`npm run openapi:export`) and `src/metadata.ts` if the Swagger plugin output changes.
- Update `CLAUDE.md` (root: Message Queue = BullMQ/Redis, storage engine, worker) and `nestjs-project/CLAUDE.md` (services, ports, worker/storage commands, videos module, endpoints, env keys, test isolation rules).
- Mark the phase in `progress.md`.

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `test/video-processing.e2e-spec.ts` | E2E (API + real worker + storage + queue) | upload → `processing` → `ready` with duration/thumbnail, then 206 stream |
| `src/openapi-export.integration-spec.ts` | Integration | exported spec contains the new video paths |

**Dependencies:** SI-03.7, SI-03.8

**Acceptance criteria:**

- Definition of Done: `npm test -- --runInBand`, `npm run test:e2e`, `npx tsc --noEmit`, `npm run lint` all pass inside `nestjs-api`.

---

## Technical Specifications

### Data Model

#### Video (`videos`)

| Column | Type | Constraints | Notes |
|--------|------|-------------|-------|
| id | uuid | PK | generated in the service (`randomUUID`) so the storage key exists before insert |
| channel_id | uuid | FK → `channels.id` ON DELETE CASCADE, not null, indexed | owner channel (phase 02: 1 user ↔ 1 channel) |
| slug | varchar(11) | unique, not null | public URL id (TD-06) |
| title | varchar(100) | not null | editable in Phase 04 |
| status | enum `videos_status_enum` (`draft`, `processing`, `ready`, `failed`) | not null, default `draft` | TD-09 |
| original_filename | varchar(255) | not null | download file name |
| mime_type | varchar(100) | not null | declared at handshake; served as `Content-Type` |
| size_bytes | bigint | not null | declared size, ≤ `VIDEO_MAX_UPLOAD_BYTES`; transformer → number |
| storage_key | varchar(255) | not null | `videos/<id>/original` (TD-10) |
| upload_id | varchar(255) | nullable | S3 multipart upload id while `draft`; null after completion |
| thumbnail_key | varchar(255) | nullable | `thumbnails/<id>.jpg` once `ready` |
| duration_seconds | numeric(10,3) | nullable | from ffprobe; transformer → number |
| width | integer | nullable | |
| height | integer | nullable | |
| metadata | jsonb | nullable | `{ formatName, bitRate, videoCodec, audioCodec, frameRate }` |
| failure_reason | text | nullable | set only when `failed` |
| processed_at | timestamptz | nullable | when the worker finished (ready) |
| created_at | timestamp | not null, auto | `@CreateDateColumn` |
| updated_at | timestamp | not null, auto | `@UpdateDateColumn` |

**Relations:** Video → Channel (many-to-one, `onDelete: CASCADE`).
**Indexes:** `UQ_videos_slug (slug)`, `IDX_videos_channel_id (channel_id)`.
**Status transitions:** `draft → processing` (API, completion) · `processing → ready` (worker) · `processing → failed` (worker, final failure). No other transition in this phase.

### API Contracts

Error bodies follow the inherited envelope `{ statusCode, error, message }` (phase-02-auth/TD-07).

#### POST /videos (SI-03.4)

**Auth:** Bearer access token.
**Request body:**
- title: string, required — 1..100
- fileName: string, required — 1..255
- fileSize: integer, required — ≥ 1 (bytes); service rejects > `VIDEO_MAX_UPLOAD_BYTES` (10 GiB)
- mimeType: string, required — `video/*`

**Response 201:**
- id: uuid · slug: string(11) · title · status: `"draft"` · url: `"/videos/<slug>"`
- upload: `{ uploadId: string, partSize: number, partCount: number, expiresAt: ISO-8601, parts: [{ partNumber: number, url: string }] }`

**Client protocol (TD-02, Cross-layer):** slice the file in `partSize` chunks; `PUT` chunk *n* to `parts[n-1].url` (any order/parallel, retry per part); read the `ETag` response header of each part; then call `POST /videos/:slug/upload/complete`.

**Error responses:** 400 `VALIDATION_ERROR`; 400 `VIDEO_FILE_TOO_LARGE`; 401; 404 `CHANNEL_NOT_FOUND`.

---

#### POST /videos/:slug/upload/complete (SI-03.5)

**Auth:** Bearer access token (owner only).
**Request body:** `parts: [{ partNumber: integer 1..10000, etag: string }]`, min 1 item.
**Response 202:** `{ id, slug, status: "processing" }`
**Error responses:** 400 `VALIDATION_ERROR`; 400 `VIDEO_UPLOAD_INCOMPLETE` (part set ≠ `1..partCount` or storage rejects the parts); 401; 404 `VIDEO_NOT_FOUND` (absent or not owned by caller); 409 `VIDEO_UPLOAD_ALREADY_COMPLETED`.

---

#### GET /channels/me/videos (SI-03.8)

**Auth:** Bearer access token.
**Response 200:** array, newest first, of `{ id, slug, title, status, sizeBytes, mimeType, durationSeconds|null, width|null, height|null, thumbnailUrl|null, failureReason|null, createdAt, url }`.
**Error responses:** 401; 404 `CHANNEL_NOT_FOUND`.

---

#### GET /videos/:slug (SI-03.8)

**Auth:** public. Only `ready` videos.
**Response 200:** `{ id, slug, title, durationSeconds, width, height, mimeType, sizeBytes, metadata, createdAt, streamUrl: "/videos/<slug>/stream", downloadUrl: "/videos/<slug>/download", thumbnailUrl: "/videos/<slug>/thumbnail" }`
**Error responses:** 404 `VIDEO_NOT_FOUND`.

---

#### GET /videos/:slug/stream (SI-03.8)

**Auth:** public. Only `ready` videos.
**Request headers:** `Range: bytes=<start>-<end>` optional (single range).
**Response 206:** partial body; headers `Content-Range: bytes <start>-<end>/<size>`, `Content-Length`, `Accept-Ranges: bytes`, `Content-Type: <mime_type>`.
**Response 200:** full body when no/malformed/multi-range header; `Accept-Ranges: bytes`.
**Error responses:** 404 `VIDEO_NOT_FOUND`; 416 `RANGE_NOT_SATISFIABLE` with `Content-Range: bytes */<size>`.

---

#### GET /videos/:slug/download (SI-03.8)

**Auth:** public. Only `ready` videos.
**Response 302:** `Location` = presigned GET on `S3_PUBLIC_ENDPOINT`, `response-content-disposition=attachment; filename="<original_filename>"`, TTL `VIDEO_PRESIGNED_GET_TTL_SECONDS`.
**Error responses:** 404 `VIDEO_NOT_FOUND`.

---

#### GET /videos/:slug/thumbnail (SI-03.8)

**Auth:** public. Only `ready` videos with a thumbnail.
**Response 302:** `Location` = presigned GET of `thumbnails/<id>.jpg`.
**Error responses:** 404 `VIDEO_NOT_FOUND`.

### Authorization Matrix

| Endpoint | Public | Authenticated | Notes |
|----------|--------|---------------|-------|
| POST /videos | | ✓ | video created in the caller's channel |
| POST /videos/:slug/upload/complete | | ✓ | owner only (non-owner → 404, no existence leak) |
| GET /channels/me/videos | | ✓ | caller's channel only; all statuses |
| GET /videos/:slug | ✓ | | `ready` only |
| GET /videos/:slug/stream | ✓ | | `ready` only |
| GET /videos/:slug/download | ✓ | | `ready` only |
| GET /videos/:slug/thumbnail | ✓ | | `ready` only |

Video routes carry `@SkipThrottle()`: the phase-02 throttler (TD-08) targets auth abuse; a player issues many Range requests per minute.

### Error Catalog

| Code | HTTP | Message | Trigger |
|------|------|---------|---------|
| CHANNEL_NOT_FOUND | 404 | Channel not found for the current user | caller has no channel (POST /videos, GET /channels/me/videos) |
| VIDEO_FILE_TOO_LARGE | 400 | Video file exceeds the maximum upload size | `fileSize > VIDEO_MAX_UPLOAD_BYTES` |
| VIDEO_NOT_FOUND | 404 | Video not found | unknown slug; not owner (complete); not `ready` (public reads); no thumbnail |
| VIDEO_UPLOAD_ALREADY_COMPLETED | 409 | Video upload has already been completed | complete on a video whose status ≠ `draft` |
| VIDEO_UPLOAD_INCOMPLETE | 400 | Uploaded parts do not match the upload session | part numbers ≠ `1..partCount`, or storage rejects `CompleteMultipartUpload` (`InvalidPart`, `InvalidPartOrder`, `NoSuchUpload`, `EntityTooSmall`) |
| RANGE_NOT_SATISFIABLE | 416 | Requested range not satisfiable | `Range` start ≥ object size |

Worker-side (not HTTP): `InvalidMediaError` (no video stream / ffprobe failure) → job `UnrecoverableError` → video `failed` with `failure_reason`.

### Events/Messages

#### process-video (queue `video-processing`)

**Payload:**

```json
{ "videoId": "uuid" }
```

**Job options:** `jobId = videoId` (dedupe), `attempts: 3`, `backoff: { type: "exponential", delay: 5000 }`, `removeOnComplete: true`, `removeOnFail: false`.
**Producer:** `VideosService.completeUpload` (per `phase-03-videos/TD-03`, `TD-01`) — added inside the `draft → processing` transaction, before commit.
**Consumer:** `VideoProcessingProcessor` in the `video-worker` container (per `phase-03-videos/TD-04`) → `VideoProcessingService.process`.
**Trigger:** the owner completes the multipart upload.
**Outcome:** success → video `ready` (+ duration, dimensions, metadata, `thumbnail_key`, `processed_at`); final failure → `failed` + `failure_reason`.
**Delivery semantics:** at-least-once (per `phase-03-videos/TD-01`); idempotent consumer — acts only when the video is `processing` (per `phase-03-videos/TD-09`). Tests that inspect queue state use the prefix `streamtube-test` (AMB-2).

---

## Dependency Map

```
SI-03.1 (no deps)
├── SI-03.2
│   └──┐
├── SI-03.3
│   └── SI-03.4 (SI-03.2 + SI-03.3)
│       └── SI-03.5
│           ├── SI-03.8
│           └──┐
└── SI-03.6    │
    └── SI-03.7 (SI-03.5 + SI-03.6)

SI-03.7 + SI-03.8
└── SI-03.9
```

Linearized implementation order: SI-03.1 → SI-03.2, SI-03.3, SI-03.6 (parallel) → SI-03.4 → SI-03.5 → SI-03.7, SI-03.8 (parallel) → SI-03.9

## Deliverables

- [ ] Redis, S3-compatible storage (+ bucket bootstrap) and `video-worker` services start with `docker compose up -d`
- [ ] `videos` table created by migration, linked to `channels` (FK, cascade), status enum `draft/processing/ready/failed`
- [ ] Upload up to 10 GiB via presigned S3 multipart — the API never receives the file body
- [ ] Video pre-registered as `draft` when the upload starts (`POST /videos`)
- [ ] Upload completion enqueues `process-video` atomically with `draft → processing`
- [ ] Worker extracts duration/metadata (ffprobe) and generates a thumbnail (ffmpeg) without downloading the full file; final status `ready` or `failed` persisted
- [ ] Unique 11-char slug per video enforced by a UNIQUE constraint
- [ ] Streaming with HTTP Range (`206`, `416`) at `GET /videos/:slug/stream`
- [ ] Download via `GET /videos/:slug/download` (302 to presigned URL, attachment)
- [ ] Owner listing with status at `GET /channels/me/videos`
- [ ] OpenAPI documented and `openapi.json` regenerated
- [ ] `CLAUDE.md` files updated with videos, queue, worker and storage
- [ ] All SI tests pass (`docker compose exec nestjs-api npm test -- --runInBand`)
- [ ] E2E tests pass (`docker compose exec nestjs-api npm run test:e2e`)
- [ ] Type check passes (`docker compose exec nestjs-api npx tsc --noEmit`)
- [ ] Lint passes (`docker compose exec nestjs-api npm run lint`)
