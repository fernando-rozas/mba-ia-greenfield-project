---
scope_type: phase
related_phases: [3]
status: decided
date: 2026-12-19
scope_description: "Backend foundation for video upload and processing: queue technology, 10GB direct-to-storage upload, upload completion trigger, worker runtime, FFmpeg metadata/thumbnail extraction, unique video URL, streaming, download, status lifecycle with failure handling, storage layout and the canonical env-var set for storage/queue."
---

# Technical Decisions — Phase 03: Upload e Processamento de Vídeos

_Subprojects in scope:_

- `nestjs-project/` — backend that delivers the videos module (draft pre-registration, upload handshake, unique URL, streaming, download), the new infrastructure in `compose.yaml` (object storage, queue, video worker) and the worker process itself (FFmpeg/ffprobe).
- `next-frontend/` — no open decision in this document. The video UI is explicitly out of scope for this phase (challenge statement: "a interface de vídeo não faz parte do escopo desta fase"). The only frontend-facing contract — the upload handshake — is recorded once as `Scope: Cross-layer` in TD-02 so a future frontend phase inherits it instead of re-deciding it.

_Inherited constraints (not reopened):_ object storage is **S3-compatible** (`docs/project-plan.md` → Stack: "Armazenamento: S3 (compatível)"; `CLAUDE.md` → "Object Storage (S3/MinIO)"), so MinIO runs locally and S3 in production. Error contract, global JWT guard + `@Public()`, `ValidationPipe`, migrations-only schema changes and the TypeORM/PostgreSQL stack come from `technical-decisions-phase-01-configuracao-base` and `technical-decisions-phase-02-auth`.

_Versions consulted (npm registry, 2026-12-19, and Context7 `/taskforcesh/bullmq`, `/aws/aws-sdk-js-v3`):_ `bullmq` 6.9.0, `@nestjs/bullmq` 12.0.2 (peer `@nestjs/common ^11 || ^12`, `bullmq ^3–^6`), `@aws-sdk/client-s3` / `@aws-sdk/s3-request-presigner` 3.1194.0, `pg-boss` 12.43.0, `@golevelup/nestjs-rabbitmq` 9.3.0, `fluent-ffmpeg` 2.1.3 (**deprecated** on npm: "Package no longer supported"). Installed backend: NestJS 11, TypeORM 0.3.28, Node 25 (Dockerfile.dev).

---

## TD-01: Message Queue Technology

**Scope:** Backend

**Capability:** Serviço de processamento em segundo plano (filas)

**Context:** `docs/project-plan.md` leaves the queue as "TBD" and `docs/diagrams/software-arch.mermaid` already shows `API → Message Queue → Video Worker`. The queue must survive API restarts, support retries with backoff for a CPU/IO-heavy FFmpeg job, and run as a real service in `compose.yaml`. It is the main stack decision of the phase.

**Options:**

### Option A: BullMQ on Redis (`bullmq` + `@nestjs/bullmq`)
- Redis-backed job queue with first-class NestJS integration (`BullModule.forRoot/registerQueue`, `@InjectQueue`, `@Processor` + `WorkerHost`). Jobs carry `attempts` + `backoff`, deduplication by `jobId`, stalled-job recovery and lifecycle events (`completed`, `failed`).
- **Pros:** official Nest module documented in Context7; retries/backoff/stall detection built-in (no hand-rolled state machine); producer (API) and consumer (worker) share the same TypeScript job contract; Redis is a single small container; mature and widely used for exactly this workload.
- **Cons:** adds Redis as a new stateful dependency (must be persisted with AOF/`noeviction` in production); at-least-once delivery means the processor must be idempotent.

### Option B: RabbitMQ (`amqplib` / `@golevelup/nestjs-rabbitmq`)
- AMQP broker; API publishes a `video.uploaded` message, worker consumes with manual ack; retries via dead-letter exchanges + TTL queues.
- **Pros:** real broker semantics (routing, fan-out) useful if more consumers appear later (e.g., notifications); language-agnostic consumers.
- **Cons:** retry with backoff needs DLX/TTL topology wired by hand; no job state/progress API; heavier container (Erlang, management UI); the Nest integration is community-maintained; more moving parts than a single job type needs.

### Option C: PostgreSQL-backed queue (`pg-boss`, or BullMQ 6's PostgreSQL backend)
- Jobs stored in tables of the existing PostgreSQL; `SKIP LOCKED` polling. BullMQ 6 also ships a PostgreSQL backend (explicit `runMigrations`).
- **Pros:** zero new infrastructure; job enqueue can share the business transaction (transactional outbox for free).
- **Cons:** puts queue polling load on the primary database; no separate queue service in Compose (the phase explicitly calls for a queue service + worker running in Docker); BullMQ's Postgres backend is new in v6 (less field mileage than the Redis backend); pg-boss has no official Nest module.

**Recommendation:** **Option A (BullMQ + Redis)** — one job type with retries/backoff is exactly BullMQ's sweet spot, `@nestjs/bullmq` 11 (CommonJS) matches the installed NestJS 11, and Redis gives the architecture's "Message Queue" box a dedicated, observable service in `compose.yaml` without loading PostgreSQL with polling. The at-least-once cost is absorbed by TD-09 (idempotent processor keyed by video status).

**Decision:** A (BullMQ + Redis)
**Libraries:** `bullmq@^6.9.0`, `@nestjs/bullmq@^11.0.5`; Compose image `redis:7-alpine`

---

## TD-02: Upload Strategy for Files up to 10GB

**Scope:** Cross-layer

**Capability:** Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance

**Context:** A 10GB body through the API would hold an Express worker, a socket and memory/disk for the whole transfer, and the API container would become the bottleneck for every upload. S3 limits a single `PUT` to 5GB, so 10GB **requires** multipart upload (max 10,000 parts, parts ≥ 5MiB except the last). The handshake is cross-layer: the backend defines it now, a future frontend phase implements the client side.

**Options:**

### Option A: Multipart through the API, streamed to S3 (`@aws-sdk/lib-storage` `Upload`)
- Client posts `multipart/form-data` to the API; the API pipes the stream to S3 multipart without buffering the whole file.
- **Pros:** simplest client; API sees every byte (can validate on the fly).
- **Cons:** every byte crosses the API (bandwidth, open connection for the whole upload, request timeouts); a dropped connection restarts the whole 10GB; API horizontal scaling is driven by upload traffic — the exact "travar o sistema" failure the phase forbids.

### Option B: Direct-to-storage S3 multipart with presigned part URLs
- API creates the draft video + `CreateMultipartUpload` and returns one presigned `UploadPart` URL per part; the client `PUT`s parts straight to S3/MinIO (in parallel, resumable per part) and finally calls the API with the part ETags so it issues `CompleteMultipartUpload`.
- **Pros:** zero upload bytes through the API (only small JSON calls); parallel and per-part retry; native S3 feature that works identically on MinIO and AWS; no extra server component.
- **Cons:** client must slice the file and collect ETags (bucket CORS must expose `ETag`); presigned URLs expire (TTL must cover a slow 10GB upload); incomplete uploads leave orphan parts (needs a lifecycle rule/abort in a later hardening task).

### Option C: tus resumable protocol (`@tus/server` + `@tus/s3-store`)
- Open resumable-upload protocol; a tus server (in the API or a sidecar) receives `PATCH` chunks and writes them to S3 multipart.
- **Pros:** standardized resume semantics, ready client libs (`tus-js-client`, Uppy).
- **Cons:** bytes still flow through a server we run (same bandwidth problem as A unless deployed as a separate scaled service); new protocol + server dependency; duplicates what S3 multipart already provides.

**Recommendation:** **Option B (presigned S3 multipart)** — it is the only option where the API never touches the 10GB body, it relies on a primitive both MinIO (dev) and S3 (prod) implement natively, and it needs no new server component. Parameters: fixed part size of **100 MiB** (10 GiB → 103 parts, far below the 10,000-part limit and above the 5 MiB minimum), max declared size **10 GiB (10,737,418,240 bytes)** validated at handshake, presigned part URL TTL **12 h** (configurable).

**Decision:** B (Presigned S3 multipart)
**Libraries:** `@aws-sdk/client-s3@^3.1194.0`, `@aws-sdk/s3-request-presigner@^3.1194.0`

---

## TD-03: Upload Completion Signal and Processing Trigger

**Scope:** Backend

**Capability:** Processamento automático do vídeo após upload (extração de duração e metadados)

**Context:** With TD-02 B the API does not see the bytes arrive, so something must tell the system "upload finished → start processing". Depends on TD-01 and TD-02.

**Options:**

### Option A: Client calls a completion endpoint; API completes the multipart upload and enqueues the job
- `POST /videos/:slug/upload/complete` with the part ETags → API calls `CompleteMultipartUpload`, moves the video to `processing` and adds the job, inside one DB transaction (job added before commit; worker re-checks the status so a rolled-back transaction yields a no-op job).
- **Pros:** explicit, synchronous feedback to the client (400 on missing parts); the API stays the single writer of the `draft → processing` transition; no storage-specific wiring.
- **Cons:** if the client never calls `complete`, the video stays `draft` (acceptable: it is exactly what a draft is).

### Option B: Storage event notification (MinIO/S3 bucket notification → queue)
- Configure MinIO to publish `s3:ObjectCreated:CompleteMultipartUpload` to Redis/AMQP; the worker reacts.
- **Pros:** works even if the client disappears after the last part.
- **Cons:** the client must still call `CompleteMultipartUpload` (needs credentials or another presigned call); notification target config differs between MinIO and AWS (SQS/EventBridge); the event payload is not in our job contract; harder to test deterministically.

**Recommendation:** **Option A** — keeps the trigger in our own code and contract, behaves identically on MinIO and S3, and is fully testable with the Compose stack.

**Decision:** A (Client completion endpoint + transactional enqueue)
**Libraries:** —

---

## TD-04: Video Worker Runtime

**Scope:** Repo-wide

**Capability:** Transversal — covers: Serviço de processamento em segundo plano (filas); Processamento automático do vídeo após upload (extração de duração e metadados); Geração automática de thumbnail a partir de um frame do vídeo

**Context:** The architecture diagram has a separate "Video Worker (FFmpeg)" container. The worker needs the FFmpeg binaries, DB access (status/metadata) and storage access. Where its code lives and how it is started changes `compose.yaml`, the Dockerfile and `package.json`.

**Options:**

### Option A: Same NestJS codebase, separate entrypoint, separate Compose service
- `src/worker.ts` boots `NestFactory.createApplicationContext(WorkerModule)` (no HTTP server); a `video-worker` service in `compose.yaml` runs it from the same image (with `ffmpeg` installed in `Dockerfile.dev`).
- **Pros:** reuses entities, config, storage service and the job contract with full type safety; one lint/test/tsc pipeline (DoD stays one command set); independent scaling/restarts of API and worker.
- **Cons:** the image carries FFmpeg also for the API container (needed anyway to run worker integration tests inside `nestjs-api`).

### Option B: In-process processor inside the API
- Register the BullMQ `@Processor` in the API app itself.
- **Pros:** no new container.
- **Cons:** FFmpeg CPU spikes compete with HTTP requests in the same process — contradicts "sem travar o sistema"; contradicts the target architecture (separate Video Worker container).

### Option C: Separate project/package (`video-worker/` with its own `package.json`)
- Standalone Node (or other language) project consuming the queue.
- **Pros:** smallest runtime image per service; total isolation.
- **Cons:** duplicates entity/config/storage code or requires a shared package (monorepo tooling not decided); second test/lint/tsc pipeline; job contract drift risk.

**Recommendation:** **Option A** — matches the target architecture (worker is its own container) while keeping a single TypeScript codebase, so the job contract and entities cannot drift and the Definition of Done remains one test/tsc/lint run.

**Decision:** A (Same codebase, `src/worker.ts` entrypoint, `video-worker` Compose service)
**Libraries:** `ffmpeg` (Debian package in `Dockerfile.dev`)

---

## TD-05: Metadata Extraction and Thumbnail Generation

**Scope:** Backend

**Capability:** Transversal — covers: Processamento automático do vídeo após upload (extração de duração e metadados); Geração automática de thumbnail a partir de um frame do vídeo

**Context:** The worker must obtain duration/metadata and one frame as thumbnail from a file that may be 10GB, stored in S3/MinIO.

**Options:**

### Option A: Spawn `ffprobe`/`ffmpeg` directly (`child_process.spawn`) reading a presigned GET URL
- `ffprobe -v error -print_format json -show_format -show_streams <url>` for metadata; `ffmpeg -ss <t> -i <url> -frames:v 1 -vf scale=1280:-2 -f image2 pipe:1` for the thumbnail. FFmpeg seeks inside the remote object via HTTP Range requests, so the worker never downloads the full file.
- **Pros:** no wrapper dependency; JSON output is stable and typed by us; constant disk usage regardless of file size; works on MinIO and S3.
- **Cons:** we own argument building and process error handling (exit code / stderr).

### Option B: `fluent-ffmpeg` wrapper
- Fluent API over the same binaries.
- **Pros:** ergonomic API, many examples.
- **Cons:** **deprecated on npm** ("Package no longer supported") and archived upstream — unacceptable for new code.

### Option C: Download the object to a temp file, then run FFmpeg locally
- `GetObject` stream → `/tmp/<id>` → ffprobe/ffmpeg on the local file.
- **Pros:** simplest FFmpeg invocation; no network seeks.
- **Cons:** up to 10GB of temp disk and a full transfer per job just to read a header and one frame.

**Recommendation:** **Option A** — no deprecated dependency, and reading through a presigned URL keeps worker disk/IO constant for 10GB files. Thumbnail parameters: frame at **10% of the duration** (or `0s` when duration is unknown/zero), scaled to **1280 px wide** (aspect preserved), JPEG. A file without a video stream fails processing (TD-09).

**Decision:** A (`ffprobe`/`ffmpeg` via `child_process.spawn` over presigned GET URL)
**Libraries:** `ffmpeg` (Debian package in `Dockerfile.dev`)

---

## TD-06: Unique Video URL Identifier

**Scope:** Backend

**Capability:** URL única por vídeo, sem conflito com outros vídeos

**Context:** Each video needs a public, stable, collision-free identifier for its URL. Phase 04 lets the owner edit the title, so the identifier must not depend on mutable fields.

**Options:**

### Option A: Expose the UUID primary key
- URL `/videos/<uuid>`.
- **Pros:** already unique; zero code.
- **Cons:** long, ugly URLs; leaks the internal PK into public links.

### Option B: Random short slug (11-char base64url from 64 random bits), unique index + retry
- `crypto.randomBytes(8).toString('base64url')` → 11 chars, stored in `videos.slug` with a UNIQUE constraint; on the (astronomically rare) unique violation, regenerate (max 3 attempts).
- **Pros:** short, YouTube-like, non-enumerable; uniqueness guaranteed by the DB, not by probability; independent of the title; no new dependency (`node:crypto`).
- **Cons:** one extra column/index; retry loop to test.

### Option C: Title-based slug + random suffix (`my-video-x7k2`)
- **Pros:** human-readable/SEO.
- **Cons:** the title is editable in Phase 04 → URL changes or diverges from the title; needs transliteration rules.

**Recommendation:** **Option B** — guaranteed uniqueness by constraint, immutable across Phase 04 title edits, short and non-enumerable, zero dependencies.

**Decision:** B (Random 11-char base64url slug + UNIQUE + bounded retry)
**Libraries:** —

---

## TD-07: Streaming Strategy

**Scope:** Backend

**Capability:** Reprodução via streaming (sem necessidade de download completo)

**Context:** Players must start playback and seek without downloading the whole file. Browsers do this with HTTP `Range` requests answered with `206 Partial Content`.

**Options:**

### Option A: API endpoint proxying byte ranges from S3 (`GET /videos/:slug/stream`)
- API parses `Range`, calls `GetObject` with the same `Range`, and pipes the S3 body stream to the response with `206`, `Content-Range`, `Accept-Ranges: bytes` (`200` without Range, `416` for unsatisfiable ranges).
- **Pros:** stable public URL tied to the unique slug; the API can enforce status/visibility rules (only `ready` now, Phase 04 visibility later) on every request; storage stays private; constant memory (streamed, never buffered).
- **Cons:** playback bandwidth flows through the API (mitigated later by a CDN in front of the API route).

### Option B: Redirect (`302`) to a presigned S3 GET URL
- API checks permissions and redirects; S3 itself serves ranges.
- **Pros:** offloads bandwidth to storage.
- **Cons:** short-lived URL gets cached by players/seeks after expiry fail mid-playback; harder to enforce per-request rules; the "streaming" URL is no longer stable.

### Option C: Adaptive streaming (HLS/DASH transcoding)
- Worker transcodes renditions + playlists.
- **Pros:** adaptive bitrate, best UX.
- **Cons:** multiplies processing time and storage; not required by the phase (no transcoding capability listed) — over-scope.

**Recommendation:** **Option A** — satisfies "streaming without full download" with standard Range/206 semantics on a stable URL, keeps the bucket private and gives Phase 04 a single choke point for visibility rules. HLS can be added later without changing the URL scheme.

**Decision:** A (API Range proxy, 206)
**Libraries:** `@aws-sdk/client-s3@^3.1194.0`

---

## TD-08: Download Strategy

**Scope:** Backend

**Capability:** Download do vídeo pelo usuário

**Context:** A download moves the whole file (up to 10GB) at once; unlike playback there are no seeks after expiry.

**Options:**

### Option A: Redirect (`302`) to a presigned GET URL with `ResponseContentDisposition: attachment`
- **Pros:** the whole transfer is served by storage, not by the API; browser saves with a proper file name; URL expiry is irrelevant once the transfer started.
- **Cons:** the presigned host must be reachable by the client (`S3_PUBLIC_ENDPOINT`, TD-10).

### Option B: Proxy through the API with `Content-Disposition: attachment`
- **Pros:** single host for clients.
- **Cons:** each download holds an API connection for a 10GB transfer.

**Recommendation:** **Option A** — a full-file transfer is exactly what storage should serve directly; the API only authorizes and signs.

**Decision:** A (302 to presigned GET with attachment disposition)
**Libraries:** `@aws-sdk/s3-request-presigner@^3.1194.0`

---

## TD-09: Video Status Lifecycle and Failure Handling

**Scope:** Backend

**Capability:** Transversal — covers: Pré-cadastro automático do vídeo como rascunho ao iniciar o upload; Processamento automático do vídeo após upload (extração de duração e metadados)

**Context:** The video row is created before the bytes exist (draft) and is updated asynchronously by the worker. The lifecycle must be explicit in the DB and failures must be visible, not silent. Depends on TD-01 and TD-03.

**Options:**

### Option A: Status enum on `videos` (`draft → processing → ready | failed`) + BullMQ retries, final failure persisted
- `draft` at handshake; `processing` when the upload is completed and the job enqueued; worker sets `ready` with metadata/thumbnail. Job options: `attempts: 3`, exponential backoff starting at 5 s, `jobId = video id` (dedupe). Only when the **last** attempt fails the worker sets `failed` and stores `failure_reason`. The processor only acts on videos in `processing` (idempotent under at-least-once delivery).
- **Pros:** single source of truth in the video row; transient errors (storage hiccup) are retried; terminal errors are visible to the owner.
- **Cons:** permanent errors (corrupt file) also burn 3 attempts before failing.

### Option B: Separate `video_processing_jobs` table tracking attempts/errors
- **Pros:** full audit history per attempt.
- **Cons:** duplicates state BullMQ already keeps; two sources of truth for "is it ready?".

**Recommendation:** **Option A** — the four statuses are exactly the cycle the phase needs, BullMQ already tracks attempts, and persisting only the terminal outcome avoids dual state. `failed` is terminal in this phase (re-processing/retry endpoint is out of scope).

**Decision:** A (Status enum + BullMQ retries, terminal `failed`)
**Libraries:** `bullmq@^6.9.0`

---

## TD-10: Object Storage Layout and Presigned URL Host

**Scope:** Repo-wide

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** S3/MinIO is given; how it is used is not. Bucket layout, bucket bootstrap and which host is signed into presigned URLs touch `compose.yaml`, env schema and code. Containers reach MinIO at `minio:9000` (CLAUDE.md: always the Compose service name), but the client (browser/host) must reach the URLs it receives.

**Options:**

### Option A: Single private bucket with key prefixes, bootstrapped by an `mc` init container, dual endpoint (internal + public)
- Bucket `streamtube`; keys `videos/<videoId>/original` and `thumbnails/<videoId>.jpg`. A one-shot `minio-init` Compose service (`minio/mc`) creates the bucket and CORS (expose `ETag`) before the API starts. Server-side calls use `S3_ENDPOINT=http://minio:9000`; presigned URLs are signed against `S3_PUBLIC_ENDPOINT` (host-reachable, e.g. `http://localhost:9000`).
- **Pros:** one bucket policy to manage; keys derived from the immutable video id (no collisions, easy cleanup); infra created declaratively with the stack; presigned URLs work from the host while containers keep service-name networking.
- **Cons:** two S3 client configurations (internal vs signing).

### Option B: Two buckets (`videos`, `thumbnails`), created by the API on boot
- **Pros:** per-bucket policies (e.g., public thumbnails later).
- **Cons:** API needs bucket-admin permissions in production; boot-time side effects; still needs the public-endpoint split.

**Recommendation:** **Option A** — least privilege for the API (no bucket creation), declarative bootstrap in Compose, and the dual endpoint is the minimal fix for the container-vs-host hostname problem.

**Decision:** A (Single bucket, `minio-init` with `mc`, dual endpoint)
**Libraries:** Compose image `chrislusf/seaweedfs` (see Revisions)

**Revisions:**
- 2026-12-19 — Local S3-compatible engine changed from MinIO to SeaweedFS (`chrislusf/seaweedfs`, Compose service `storage`, port 8333); bucket bootstrap runs as `storage-init` from the project image (AWS SDK `CreateBucket` + `PutBucketCors`) instead of `minio/mc`. Rationale: the community images `minio/minio`/`minio/mc` are no longer published (Docker Hub: repository does not exist; `quay.io/minio/*`: 401) and the official `quay.io/minio/aistor/minio` requires a `MINIO_LICENSE` that cannot be committed. Layout (single bucket, key prefixes), least-privilege bootstrap and the dual endpoint are unchanged — only the engine and the bootstrap tool changed; production still targets S3.

---

## TD-11: Canonical Environment Variables for Storage and Queue

**Scope:** Repo-wide

**Capability:** Transversal — covers: Serviço de armazenamento de arquivos (vídeos e thumbnails); Serviço de processamento em segundo plano (filas); Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance

**Context:** The new services are referenced by the Joi schema (`env.validation.ts`), `compose.yaml`, `.env.example` and the config factories — a cross-component contract (same rule Phase 01 applied to DB vars).

**Options:**

### Option A: Flat, service-prefixed keys validated by Joi
- `S3_ENDPOINT`, `S3_PUBLIC_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_BUCKET`, `REDIS_HOST`, `REDIS_PORT`, `VIDEO_MAX_UPLOAD_BYTES`, `VIDEO_UPLOAD_PART_SIZE_BYTES`, `VIDEO_UPLOAD_URL_TTL_SECONDS`, `VIDEO_PRESIGNED_GET_TTL_SECONDS`.
- **Pros:** same style as existing `DB_*`, `MAIL_*`; each value validated with a default where safe.
- **Cons:** many keys.

### Option B: Connection URLs (`S3_URL=http://key:secret@minio:9000/streamtube`, `REDIS_URL=redis://redis:6379`)
- **Pros:** fewer keys.
- **Cons:** diverges from the existing `DB_*` style; secrets embedded in URLs; parsing code.

**Recommendation:** **Option A** — consistent with the existing env style and Joi validation; defaults: `S3_REGION=us-east-1`, `VIDEO_MAX_UPLOAD_BYTES=10737418240`, `VIDEO_UPLOAD_PART_SIZE_BYTES=104857600`, `VIDEO_UPLOAD_URL_TTL_SECONDS=43200`, `VIDEO_PRESIGNED_GET_TTL_SECONDS=3600`.

**Decision:** A (Flat service-prefixed keys validated by Joi)
**Libraries:** —

---

## Resolution Notes

Decisions were taken during `/plan-resolve 03` (2026-12-19) by following every Recommendation above; no option diverged. Resolution of the `validation.md` issues that refine these TDs:

- **AMB-1 → TD-09 refinement:** the channel owner observes every status through an authenticated, owner-scoped listing `GET /channels/me/videos` (all statuses, including `failure_reason`). Public reads (`GET /videos/:slug`, `/stream`, `/download`, `/thumbnail`) stay restricted to `ready` videos and answer `404 VIDEO_NOT_FOUND` otherwise (no existence leak).
- **AMB-2 → TD-01 refinement:** tests that inspect queue state register the queue under a dedicated BullMQ `prefix` (`streamtube-test`), invisible to the always-on `video-worker` (default prefix `bull`). Only the e2e upload→processing flow uses the default prefix on purpose, so the real worker container processes the job.
- **AMB-3 → TD-10 refinement:** inside containers the test process sets `S3_PUBLIC_ENDPOINT=http://storage:8333` (Jest `setupFiles`), so presigned URLs are reachable from `nestjs-api`; `.env`/`.env.example` keep `http://localhost:8333` for host clients.
- **ICC-1 → TD-10 kept:** `testing-guide-nestjs-project/references/external-systems.md` is updated in this phase to "Object Storage — Real MinIO (Docker)" and "Message Queue — BullMQ on Redis (Docker)".

## Decisions Summary

| ID | Scope | Decision | Recommendation | Choice |
|----|-------|----------|---------------|--------|
| TD-01 | Backend | Message Queue Technology | BullMQ + Redis | A (BullMQ + Redis) |
| TD-02 | Cross-layer | Upload Strategy for Files up to 10GB | Presigned S3 multipart | B (Presigned S3 multipart) |
| TD-03 | Backend | Upload Completion Signal and Processing Trigger | Client completion endpoint | A (Client completion endpoint + transactional enqueue) |
| TD-04 | Repo-wide | Video Worker Runtime | Same codebase, separate entrypoint/container | A (Same codebase, `src/worker.ts` entrypoint, `video-worker` Compose service) |
| TD-05 | Backend | Metadata Extraction and Thumbnail Generation | ffprobe/ffmpeg via spawn over presigned URL | A (`ffprobe`/`ffmpeg` via `child_process.spawn` over presigned GET URL) |
| TD-06 | Backend | Unique Video URL Identifier | Random 11-char base64url slug + unique index | B (Random 11-char base64url slug + UNIQUE + bounded retry) |
| TD-07 | Backend | Streaming Strategy | API Range proxy (206) | A (API Range proxy, 206) |
| TD-08 | Backend | Download Strategy | 302 to presigned URL (attachment) | A (302 to presigned GET with attachment disposition) |
| TD-09 | Backend | Video Status Lifecycle and Failure Handling | Status enum + BullMQ retries, terminal `failed` | A (Status enum + BullMQ retries, terminal `failed`) |
| TD-10 | Repo-wide | Object Storage Layout and Presigned URL Host | Single bucket, `mc` init, dual endpoint | A (Single bucket, `minio-init` with `mc`, dual endpoint) |
| TD-11 | Repo-wide | Canonical Environment Variables for Storage and Queue | Flat service-prefixed keys | A (Flat service-prefixed keys validated by Joi) |
