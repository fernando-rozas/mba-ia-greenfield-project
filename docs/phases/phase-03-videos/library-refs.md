---
libs:
  bullmq:
    version: "^6.9.0"
    context7_id: "/taskforcesh/bullmq"
    fetched_at: "2026-12-19T16:20:00-03:00"
  "@nestjs/bullmq":
    version: "^11.0.5"
    context7_id: "/nestjs/docs.nestjs.com"
    fetched_at: "2026-12-19T16:20:00-03:00"
  "@aws-sdk/client-s3":
    version: "^3.1194.0"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-12-19T16:20:00-03:00"
  "@aws-sdk/s3-request-presigner":
    version: "^3.1194.0"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-12-19T16:20:00-03:00"
sources_mtime:
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-19T16:32:34-03:00"
---

# phase-03-videos — Library References

Distilled docs for libraries decided in this phase. Pulled via Context7 (HTTP API `context7.com/api/v1`, same index as the MCP server) on 2026-12-19, cross-checked against the npm registry `latest` tags. Re-fetch when the underlying TD changes.

Non-npm runtime dependencies fixed by this phase (no Context7 entry needed): `ffmpeg`/`ffprobe` from the Debian package of the `node:25.6.0-slim` base image (TD-04/TD-05), Compose images `redis:7-alpine` (TD-01) and `chrislusf/seaweedfs` (TD-10, revised 2026-12-19 — MinIO community images discontinued).

Rejected during research: `fluent-ffmpeg@2.1.3` — npm marks it deprecated ("Package no longer supported").

## bullmq + @nestjs/bullmq

**Source:** `/taskforcesh/bullmq` (docs `guide/nestjs/*`, `guide/retrying-failing-jobs.md`, `guide/connections.md`, `guide/migrations/migrate-from-v5-to-v6.md`) and `/nestjs/docs.nestjs.com` (`content/application/queues.md`). Maps to `phase-03-videos/TD-01` and `TD-09`. `@nestjs/bullmq@11.0.5` peers: `bullmq ^3 || ^4 || ^5 || ^6`, `@nestjs/common|core ^10 || ^11` → compatible with the installed NestJS 11. **Pinned to 11.x, not the npm `latest` 12.0.2:** 12.x is published as ESM-only (`"type": "module"`, `export` in `dist/index.js`) and fails to load under this CommonJS project's Jest/ts-node (`SyntaxError: Unexpected token 'export'`, found while implementing SI-03.5). The decorator/module API used here is identical in both lines.

### Root connection (async, from config)

```typescript
BullModule.forRootAsync({
  imports: [ConfigModule],
  inject: [queueConfig.KEY],
  useFactory: (cfg: ConfigType<typeof queueConfig>) => ({
    connection: { host: cfg.host, port: cfg.port }, // Compose service name `redis`
  }),
});
```

`BullModule.registerQueue({ name, prefix?, defaultJobOptions? })` registers a named queue; `prefix` (default `bull`) namespaces all Redis keys — producers and workers must use the same prefix to see each other (used for test isolation, AMB-2).

### Producer

```typescript
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';

constructor(@InjectQueue('video-processing') private readonly queue: Queue) {}

await this.queue.add('process-video', { videoId }, {
  jobId: videoId,                              // dedupe: same id is not enqueued twice
  attempts: 3,                                 // default is 1 (no retry)
  backoff: { type: 'exponential', delay: 5000 },
  removeOnComplete: true,
});
```

Without `attempts` a failed job is not retried; without `backoff` retries happen immediately.

### Consumer (worker process only)

```typescript
import { Processor, WorkerHost, OnWorkerEvent } from '@nestjs/bullmq';
import { Job } from 'bullmq';

@Processor('video-processing')
export class VideoProcessingProcessor extends WorkerHost {
  async process(job: Job<{ videoId: string }>): Promise<void> { /* ... */ }

  @OnWorkerEvent('failed')
  onFailed(job: Job, err: Error) {
    // final failure when job.attemptsMade >= (job.opts.attempts ?? 1)
  }
}
```

Registering a `@Processor` provider in a module starts a BullMQ `Worker` for that queue when the Nest context boots — so the processor is registered **only** in `WorkerModule` (worker container), never in `AppModule` (TD-04 B rejected).

### v6 notes relevant here

- `Queue.resume()` is now async (`await queue.resume()`).
- v6 adds an optional PostgreSQL backend (`runMigrations`) — not used (TD-01 C rejected); the Redis connection shape `{ host, port }` is unchanged.

## @aws-sdk/client-s3 + @aws-sdk/s3-request-presigner

**Source:** `/aws/aws-sdk-js-v3` (`packages/s3-request-presigner/README.md`, `supplemental-docs/CLIENTS.md`). Maps to `TD-02`, `TD-05`, `TD-07`, `TD-08`, `TD-10`.

### Client for MinIO/S3-compatible endpoints

```typescript
new S3Client({
  endpoint: 'http://storage:8333',        // S3_ENDPOINT (internal) or S3_PUBLIC_ENDPOINT (signing client)
  region: 'us-east-1',
  forcePathStyle: true,                 // MinIO serves http://host/bucket/key
  credentials: { accessKeyId, secretAccessKey },
  requestChecksumCalculation: 'WHEN_REQUIRED',
  responseChecksumValidation: 'WHEN_REQUIRED',
});
```

Recent v3 releases compute CRC32 checksums by default (`WHEN_SUPPORTED`); for presigned `UploadPart`/`PutObject` URLs that would add checksum parameters the browser never sends. `WHEN_REQUIRED` keeps presigned part URLs plain. No network call happens at construction or at signing time.

### Presigning (no I/O; default `expiresIn` 900 s)

```typescript
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { UploadPartCommand, GetObjectCommand } from '@aws-sdk/client-s3';

const partUrl = await getSignedUrl(signer, new UploadPartCommand({
  Bucket, Key, UploadId, PartNumber,
}), { expiresIn: 43200 });

const downloadUrl = await getSignedUrl(signer, new GetObjectCommand({
  Bucket, Key,
  ResponseContentDisposition: 'attachment; filename="video.mp4"',
}), { expiresIn: 3600 });
```

The signature covers the host, so the URL must be signed by a client whose `endpoint` is the host the caller will hit (`S3_PUBLIC_ENDPOINT`, TD-10 / AMB-3).

### Multipart lifecycle

`CreateMultipartUploadCommand({ Bucket, Key, ContentType })` → `UploadId`; parts via presigned `UploadPartCommand` (1..10,000, ≥ 5 MiB except last; response header `ETag`); `CompleteMultipartUploadCommand({ Bucket, Key, UploadId, MultipartUpload: { Parts: [{ PartNumber, ETag }] } })` (parts ascending); `AbortMultipartUploadCommand` to discard.

### Range reads (streaming, TD-07)

`GetObjectCommand({ Bucket, Key, Range: 'bytes=0-1023' })` returns `Body` (Node `Readable` / `SdkStreamMixin`), `ContentRange`, `ContentLength`; `HeadObjectCommand` gives the total `ContentLength` used to validate/normalize the requested range and answer `416`.
