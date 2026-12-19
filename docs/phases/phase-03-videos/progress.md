# phase-03-videos — Progress

**Status:** in_progress
**SIs:** 3/9 completed

### SI-03.1 — Infrastructure: Redis, S3 storage, FFmpeg image, config namespaces
- **Status:** completed
- **Tests:** 13 passing (env.validation.integration-spec — 7 new); existing suites green (202 unit/integration, 52 e2e)
- **Observations:**
  - `.env.example` `MAIL_FROM` quoted (DG-1); `.env` recreated verbatim from it and `docker compose` parses it.
  - `ConfigModule` options and the TypeORM options factory extracted (`config-module.options.ts`, `typeorm-options.factory.ts`) so `WorkerModule` reuses them.
  - Storage engine is SeaweedFS (`storage` service) — MinIO community images are no longer published (TD-10 Revision 2026-12-19).
  - Local-only `compose.override.yaml` (git-excluded) remaps host ports on this machine because other stacks already bind 5432/6379/1025/8025/3000; container networking is unchanged.

### SI-03.2 — Storage module (S3 client, presign, multipart, range reads) + bucket bootstrap
- **Status:** pending
- **Tests:** storage.module.spec 1 passing; storage.service.integration-spec written, not yet run
- **Observations:**
  - Blocked on the `storage` service: running the `chrislusf/seaweedfs` image needs the user's approval (MinIO community images are discontinued).

### SI-03.3 — Video entity and CreateVideos migration
- **Status:** completed
- **Tests:** 61 passing in the DB suites run (video.entity.integration-spec: 5; migrations.integration-spec: 3 — apply all, revert CreateVideos, revert auth tokens)
- **Observations:**
  - Migration `1797709098784-CreateVideos` generated with the TypeORM CLI.
  - Migrations test now drops enum types before re-running (DG-2); the baseline failure `type "verification_tokens_type_enum" already exists` is gone.
  - `Channel` gained the inverse `@OneToMany` to `Video`, so every test DataSource that lists `Channel` now also lists `Video`.

### SI-03.4 — Upload initiation: draft pre-registration + presigned multipart handshake
- **Status:** pending
- **Tests:** unit passing (slug.util, upload-plan.util, videos.service.spec); videos.service.integration-spec and videos.e2e-spec written, not yet run
- **Observations:**
  - Blocked on the `storage` service: running the `chrislusf/seaweedfs` image needs the user's approval (MinIO community images are discontinued).

### SI-03.5 — Upload completion and processing job producer
- **Status:** pending
- **Tests:** unit passing (videos.service.spec completeUpload branches, videos.module.spec); integration/e2e written, not yet run
- **Observations:**
  - Blocked on the `storage` service: running the `chrislusf/seaweedfs` image needs the user's approval (MinIO community images are discontinued).

### SI-03.6 — Media probing (ffprobe) and thumbnail extraction (ffmpeg)
- **Status:** completed
- **Tests:** 4 passing (ffmpeg.service.integration-spec, real ffprobe/ffmpeg 5.1 in the image)
- **Observations:** none

### SI-03.7 — Video worker: processor, failure policy, entrypoint and Compose service
- **Status:** pending
- **Tests:** unit passing (video-processing.processor.spec 6, worker.module.spec 1); video-processing.service.integration-spec written, not yet run
- **Observations:**
  - Blocked on the `storage` service: running the `chrislusf/seaweedfs` image needs the user's approval (MinIO community images are discontinued).

### SI-03.8 — Public reads (details, streaming, download, thumbnail) and owner listing
- **Status:** pending
- **Tests:** unit passing (range.util.spec, domain-exception.filter.spec header cases, videos.service.spec openStream); e2e written, not yet run
- **Observations:**
  - Blocked on the `storage` service: running the `chrislusf/seaweedfs` image needs the user's approval (MinIO community images are discontinued).

### SI-03.9 — Full-flow E2E, OpenAPI export and AI documentation
- **Status:** pending
- **Tests:** openapi-export.integration-spec 11 passing; video-processing.e2e-spec (real worker) written, not yet run
- **Observations:**
  - Blocked on the `storage` service: running the `chrislusf/seaweedfs` image needs the user's approval (MinIO community images are discontinued).
