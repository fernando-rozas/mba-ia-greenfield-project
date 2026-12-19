# CLAUDE.md

## Environment Startup Verification

**Default behavior:** starting the environment means starting **only infrastructure services** (database, mail, etc.) — **never** start the NestJS application server unless the user explicitly asks to run/serve the project (e.g., "rode o projeto", "suba o servidor", "run the app").

After starting infrastructure, always confirm the containers are up before proceeding:

```bash
docker compose ps   # all services must show status "running"
```

Then verify each infrastructure service is actually ready to accept connections — not just running:

- **PostgreSQL:** `docker compose exec db pg_isready -U streamtube` — expect `accepting connections`
- **Redis (queue):** `docker compose exec redis redis-cli ping` — expect `PONG`
- **Object storage:** `docker compose logs storage-init` — expect `Bucket "streamtube" ready` (one-shot service; it waits until `npm install` has populated `node_modules`)
- **Video worker:** `docker compose logs video-worker` — expect `Video worker consuming the video-processing queue` (it also waits for `node_modules`; after the first `npm install`, give it a few seconds)

The `video-worker` is infrastructure, not the HTTP server: it is started by `docker compose up -d` and must be running for uploaded videos to leave `processing`.

Only start the NestJS dev server (`npm run start:dev`) when the user **explicitly** asks to run the application — never as part of "start the environment".

## Development Environment

This project runs inside Docker. Always use the container for development:

```bash
# Start containers
docker compose up -d

# Install dependencies (first time only)
docker compose exec nestjs-api npm install

# Run the dev server (watch mode)
docker compose exec nestjs-api npm run start:dev
```

Services:
- `nestjs-api` — NestJS API, port `3000`
- `db` — PostgreSQL 17, port `5432`, database `streamtube`, user/password `streamtube`
- `mailpit` — SMTP capture, SMTP `1025`, UI `8025`
- `redis` — Redis 7 (BullMQ queue broker), port `6379`, AOF + `noeviction`
- `storage` — S3-compatible object storage (SeaweedFS S3 gateway), port `8333`; credentials from `S3_ACCESS_KEY`/`S3_SECRET_KEY`
- `storage-init` — one-shot: creates bucket `S3_BUCKET` + CORS (`npm run storage:init`)
- `video-worker` — FFmpeg video worker (`npm run start:worker`, entrypoint `src/worker.ts`), restarts unless stopped

All verification and teardown commands run on the **host machine**:

```bash
# Verify NestJS is running (expect 200 + "Hello World!")
curl http://localhost:3000

# Verify PostgreSQL is ready (runs inside the db container)
docker compose exec db pg_isready -U streamtube

# Check container logs
docker compose logs nestjs-api
docker compose logs db
docker compose logs video-worker

# Restart the worker after changing worker code (it runs ts-node without watch)
docker compose restart video-worker

# Tear down the entire environment
docker compose down
```

## Commands

**Strict rule:** every `npm`, `npx`, `node`, `tsc`, and test command runs **inside the container**, never on the host. Running on the host causes env-var divergence (`DB_HOST` resolves to `localhost` instead of the Compose service), uses a different Node version, and produces results that do not reflect what runs in CI/prod.

### Container-only commands (always prefix with `docker compose exec nestjs-api`)

```bash
npm run start:dev                        # Dev server with hot-reload
npm run build                            # Compile to dist/
npm run start:prod                       # Run compiled build

npm test                                 # Unit tests
npm run test:watch                       # Unit tests in watch mode
npm run test:cov                         # Coverage report
npm run test:e2e                         # End-to-end tests (always with --runInBand)

npx tsc --noEmit                         # Type-check (required before declaring a task done)
npm run lint                             # ESLint with auto-fix
npm run format                           # Prettier formatting
npm run migration:run                    # Apply migrations (videos table: CreateVideos)
npm run openapi:export                   # Regenerate openapi.json after changing endpoints/DTOs
npm run storage:init                     # Idempotent bucket + CORS bootstrap (also run by storage-init)
```

### Host-only commands (Docker / connectivity probes)

```bash
docker compose ps
docker compose logs nestjs-api
docker compose exec db pg_isready -U streamtube
curl http://localhost:3000
```

### Test execution

Integration and e2e suites share a single test database. They **must** be run with `--runInBand`:

```bash
docker compose exec nestjs-api npm test -- --runInBand
docker compose exec nestjs-api npm run test:e2e   # already configured
```

Parallel execution causes FK violations, deadlocks, and cross-suite contamination because suites truncate or seed shared tables concurrently.

During active development, run only the tests related to the file being changed (`npm test -- path/to/file.spec.ts`). Before declaring a task done, run the full suite — see the global `CLAUDE.md` → "Definition of Done (Technical)".

## Long-running Processes

Commands that never exit (dev server, watch modes) must be run in background in the Bash tool — otherwise the agent blocks indefinitely waiting for the process to return.

This applies to: `start:dev`, `start:prod`, `test:watch`, and any other persistent process.

## Test Type Selection

Choose the suffix by what the test really does, not by where the code under test lives. The suffix is a contract that drives Jest config (`testRegex`, parallelism), CI steps, and reader expectations.

| Suffix                  | Purpose                                                              | DB / external I/O | Location                     |
|-------------------------|----------------------------------------------------------------------|-------------------|------------------------------|
| `*.spec.ts`             | **Unit** — pure logic, all collaborators mocked                      | Forbidden         | Next to the source file      |
| `*.integration-spec.ts` | **Integration** — exercises real DB, real repositories, real modules | Required          | Next to the source file      |
| `*.e2e-spec.ts`         | **End-to-end** — full HTTP cycle via `supertest`                     | Required          | `nestjs-project/test/`       |

A test that constructs a `TypeOrmModule.forRoot`, opens a connection, or hits the `db` service **must** be `*.integration-spec.ts`, never `*.spec.ts`. A test that boots the full Nest application and makes HTTP calls **must** be `*.e2e-spec.ts`.

Conventions for **how to write** each kind of test (mocking patterns, AAA structure, override strategies for global guards, etc.) live in `.claude/rules/nestjs-testing.md` and load when you edit a test file.

### Tests against storage, queue and worker

Storage, queue and FFmpeg are exercised for real (no mocks of `S3Client`, BullMQ or ffmpeg):

- `src/test/setup-env.ts` (Jest `setupFiles`, unit + e2e) sets `S3_PUBLIC_ENDPOINT=http://storage:8333` so presigned URLs signed in tests are reachable from inside `nestjs-api` (the `.env` value `http://localhost:8333` is for host clients).
- Tests that inspect queue state register the queue with `prefix: TEST_QUEUE_PREFIX` (`streamtube-test`) so the always-on `video-worker` never consumes them.
- `test/video-processing.e2e-spec.ts` relies on the running `video-worker` container to process the job (polls the DB up to 60 s).
- Sample media is generated on the fly with `src/test/media.ts` (`generateSampleVideo`, FFmpeg `testsrc`) — no binaries are committed.
- The test DataSources list `Video` alongside `User`/`Channel` (Channel ↔ Video relation); `cleanAllTables` deletes `videos` first.

## Jest Configuration

These settings are required in `package.json` (jest config) and `test/jest-e2e.json` for the project's tests to work correctly:

- `setupFiles: ["dotenv/config", "<rootDir>/test/setup-env.ts"]` (e2e: `<rootDir>/../src/test/setup-env.ts`) — without `dotenv/config`, `.env` is not loaded inside the Jest process. `DB_HOST`, `JWT_SECRET`, etc. fall back to undefined or to the host's `localhost`, breaking container-to-container DNS.
- `testRegex: '.*\\.(spec|integration-spec)\\.ts$'` — covers both unit (`*.spec.ts`) and integration (`*.integration-spec.ts`) suffixes.

Do not add new test-file suffixes; if a new test type is needed, update the regex deliberately.

## Environment File Conventions

`.env` is parsed by both Docker Compose and `dotenv` — values containing shell-special characters (`<`, `>`, `|`, `&`, spaces) **must be quoted** or rewritten:

```dotenv
# Wrong — the unquoted angle brackets are shell redirection syntax and break parsing
MAIL_FROM=StreamTube <noreply@streamtube.local>

# Right — quote the value
MAIL_FROM="StreamTube <noreply@streamtube.local>"
```

Whenever possible, prefer storing only the bare address in `.env` and composing display names in code (e.g., in `mail.config.ts`) so the file stays shell-safe.

## Build Assets

`tsc` (and therefore `nest build`) only emits compiled `.ts` files to `dist/`. Any non-TypeScript runtime asset — Handlebars templates (`.hbs`), JSON fixtures, static config files, etc. — must be declared in `nest-cli.json` under `compilerOptions.assets` (with `watchAssets: true` for dev). Without that, the file exists in `src/` but is missing in `dist/` and runtime fails only after build.

## Architecture

NestJS with standard module structure. Source lives in `src/`, compiled output in `dist/`.

- Each domain feature gets its own module (e.g., `UsersModule`, `VideosModule`) registered in `AppModule`
- Controllers handle HTTP routing; Services hold business logic; both are scoped to their module

## Videos module (Phase 03)

Plan: `docs/phases/phase-03-videos/phase-03-videos.md` · decisions: `docs/decisions/technical-decisions-phase-03-videos.md`.

| Path | Role |
|------|------|
| `src/videos/` | `VideosModule` (API): `Video` entity (`videos` table, FK `channel_id → channels` ON DELETE CASCADE), `VideosService`, `VideosController`, `ChannelVideosController`, DTOs, `slug.util.ts`, `range.util.ts`, `upload-plan.util.ts` |
| `src/storage/` | `StorageModule`/`StorageService` — the only code that talks to S3: two clients (`S3_CLIENT` → `S3_ENDPOINT`, `S3_SIGNING_CLIENT` → `S3_PUBLIC_ENDPOINT`), multipart, presign, range reads, `ensureBucket`; `init-storage.ts` bootstrap script |
| `src/video-processing/` | Worker side: `WorkerModule`, `VideoProcessingProcessor` (BullMQ `WorkerHost`), `VideoProcessingService`, `FfmpegService`; `video-processing.constants.ts` is the queue contract shared with the API |
| `src/worker.ts` | Worker entrypoint (`createApplicationContext(WorkerModule)`) |
| `src/config/{storage,queue,videos}.config.ts` | Config namespaces; `config-module.options.ts`, `bull-root.options.ts` and `src/database/typeorm-options.factory.ts` are shared by `AppModule` and `WorkerModule` |

Endpoints (all video routes `@SkipThrottle()`):

| Method & path | Auth | Result |
|---------------|------|--------|
| `POST /videos` | Bearer | 201 — draft + `upload` session (presigned part URLs, `partSize` 100 MiB); 400 `VIDEO_FILE_TOO_LARGE` above 10 GiB |
| `POST /videos/:slug/upload/complete` | Bearer, owner | 202 — `processing` + job enqueued; 409 `VIDEO_UPLOAD_ALREADY_COMPLETED`; 400 `VIDEO_UPLOAD_INCOMPLETE`; 404 for non-owners |
| `GET /channels/me/videos` | Bearer | 200 — caller's videos in every status |
| `GET /videos/:slug` | Public | 200 — `ready` only, else 404 `VIDEO_NOT_FOUND` |
| `GET /videos/:slug/stream` | Public | 200 / 206 (`Range`), 416 `RANGE_NOT_SATISFIABLE` with `Content-Range: bytes */size` |
| `GET /videos/:slug/download` | Public | 302 to presigned URL (`attachment; filename=original`) |
| `GET /videos/:slug/thumbnail` | Public | 302 to presigned JPEG URL |

Rules that are easy to break:

- The API never receives video bytes. Do not add multipart/form-data upload endpoints for videos.
- Status transitions are only `draft → processing` (API, `completeUpload`, inside a DB transaction that also enqueues the job) and `processing → ready | failed` (worker). Updates are guarded with `WHERE status = <expected>` — keep it that way; the worker is idempotent under at-least-once delivery.
- Never register `VideoProcessingProcessor` in `AppModule`: any module that provides a `@Processor` starts consuming the queue.
- `DomainException` accepts optional response headers (used by `RangeNotSatisfiableException`); `DomainExceptionFilter` sets them.
- `InvalidMediaError` (no video stream) becomes a BullMQ `UnrecoverableError` → immediate `failed`; other errors retry (3 attempts, exponential backoff from 5 s).
- Pinned libs: `@nestjs/bullmq@^11` (12.x is ESM-only and breaks Jest/ts-node here), `bullmq@^6` + `ioredis` (optional peer in BullMQ 6, must stay installed), `@aws-sdk/client-s3` with `requestChecksumCalculation/responseChecksumValidation: 'WHEN_REQUIRED'`.

Env keys (validated in `env.validation.ts`): `S3_ENDPOINT`, `S3_PUBLIC_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_BUCKET`, `REDIS_HOST`, `REDIS_PORT`, `VIDEO_MAX_UPLOAD_BYTES`, `VIDEO_UPLOAD_PART_SIZE_BYTES`, `VIDEO_UPLOAD_URL_TTL_SECONDS`, `VIDEO_PRESIGNED_GET_TTL_SECONDS`.

## Code Conventions

- **TypeScript:** `nodenext` module resolution, `ES2023` target, `strictNullChecks` on, `noImplicitAny` off
- **Decorators:** `emitDecoratorMetadata` + `experimentalDecorators` enabled — required for NestJS DI
- **Prettier:** single quotes, trailing commas everywhere
- **ESLint:** `no-explicit-any` allowed; `no-floating-promises` and `no-unsafe-argument` are warnings

## REST Conventions

This is a RESTful API. All endpoints must follow standard REST conventions — correct HTTP methods, proper status codes, plural resource nouns, and consistent URL structure. Details are enforced via rules on controller files.
