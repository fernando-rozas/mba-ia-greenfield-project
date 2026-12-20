# phase-03-videos — Progress

**Status:** completed
**SIs:** 9/9 completed

### SI-03.1 — Infrastructure: Redis, S3 storage, FFmpeg image, config namespaces
- **Status:** completed
- **Tests:** 13 passing (env.validation.integration-spec — 7 new); existing suites green (202 unit/integration, 52 e2e)
- **Observations:**
  - `.env.example` `MAIL_FROM` quoted (DG-1); `.env` recreated verbatim from it and `docker compose` parses it.
  - `ConfigModule` options and the TypeORM options factory extracted (`config-module.options.ts`, `typeorm-options.factory.ts`) so `WorkerModule` reuses them.
  - Storage engine is SeaweedFS (`storage` service) — MinIO community images are no longer published (TD-10 Revision 2026-12-19).
  - Local-only `compose.override.yaml` (git-excluded) remaps host ports on this machine because other stacks already bind 5432/6379/1025/8025/3000; container networking is unchanged.

### SI-03.2 — Storage module (S3 client, presign, multipart, range reads) + bucket bootstrap
- **Status:** completed
- **Tests:** 7 passing (storage.service.integration-spec 6 against real SeaweedFS S3, storage.module.spec 1)
- **Observations:**
  - `storage-init` created bucket `streamtube` + CORS on `docker compose up`.

### SI-03.3 — Video entity and CreateVideos migration
- **Status:** completed
- **Tests:** 61 passing in the DB suites run (video.entity.integration-spec: 5; migrations.integration-spec: 3 — apply all, revert CreateVideos, revert auth tokens)
- **Observations:**
  - Migration `1797709098784-CreateVideos` generated with the TypeORM CLI.
  - Migrations test now drops enum types before re-running (DG-2); the baseline failure `type "verification_tokens_type_enum" already exists` is gone.
  - `Channel` gained the inverse `@OneToMany` to `Video`, so every test DataSource that lists `Channel` now also lists `Video`.

### SI-03.4 — Upload initiation: draft pre-registration + presigned multipart handshake
- **Status:** completed
- **Tests:** passing: slug.util.spec, upload-plan.util.spec, videos.service.spec (initiate branches), videos.service.integration-spec, videos.e2e-spec POST /videos (5 cases incl. 10 GiB → 103 parts)
- **Observations:** none

### SI-03.5 — Upload completion and processing job producer
- **Status:** completed
- **Tests:** passing: videos.service.spec (complete branches), videos.module.spec, videos.service.integration-spec (job jobId/attempts/backoff on prefix `streamtube-test`), videos.e2e-spec complete-upload (5 cases)
- **Observations:** none

### SI-03.6 — Media probing (ffprobe) and thumbnail extraction (ffmpeg)
- **Status:** completed
- **Tests:** 4 passing (ffmpeg.service.integration-spec, real ffprobe/ffmpeg 5.1 in the image)
- **Observations:** none

### SI-03.7 — Video worker: processor, failure policy, entrypoint and Compose service
- **Status:** completed
- **Tests:** passing: video-processing.service.integration-spec 4, video-processing.processor.spec 6, worker.module.spec 1
- **Observations:**
  - `WorkerModule` registers `Video`, `Channel` and `User` — TypeORM needs the whole relation graph's metadata.

### SI-03.8 — Public reads (details, streaming, download, thumbnail) and owner listing
- **Status:** completed
- **Tests:** passing: range.util.spec, domain-exception.filter.spec (headers), videos.e2e-spec public reads (206/200/416/302/404) + owner listing
- **Observations:**
  - E2E helper clears the throttler storage before each login: the phase-02 auth rate limit (10 req/min) otherwise returns 429 on test setup.

### SI-03.9 — Full-flow E2E, OpenAPI export and AI documentation
- **Status:** completed
- **Tests:** passing: video-processing.e2e-spec 2 (real `video-worker` container: upload → ready with duration/metadata/thumbnail, non-video → failed), openapi-export.integration-spec 11
- **Observations:**
  - DoD on 2026-12-19: `npm test -- --runInBand` 36 suites / 218 tests, `npm run test:e2e` 5 suites / 72 tests, `npx tsc --noEmit` exit 0, `npm run lint` 0 errors (23 warnings).
