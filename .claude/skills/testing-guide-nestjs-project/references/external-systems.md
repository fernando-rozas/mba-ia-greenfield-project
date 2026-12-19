> Part of the `testing-guide-nestjs-project` skill (see `../SKILL.md`).

# External System Strategies

How each external system is handled in tests. These strategies were confirmed with the team.

---

## PostgreSQL — Real (Docker)

**Strategy:** Real database via the Docker `db` service (already in `compose.yaml`).

**Connection config for tests:**
```typescript
{
  type: 'postgres',
  host: process.env.DB_HOST ?? 'localhost',
  port: Number(process.env.DB_PORT ?? 5432),
  username: process.env.DB_USERNAME ?? 'streamtube',
  password: process.env.DB_PASSWORD ?? 'streamtube',
  database: process.env.DB_DATABASE ?? 'streamtube',
  synchronize: true, // auto-create tables in test setup
}
```

**Test isolation:**
- Use `dataSource.query('DELETE FROM "table_name"')` to clean tables between tests
- Do NOT use `repository.delete({})` — throws `Empty criteria(s) are not allowed`
- Alternative: `repository.clear()` (truncates the table)
- For complex foreign key chains, delete in reverse dependency order or use `TRUNCATE ... CASCADE`
- Use `beforeEach` for cleanup to ensure each test starts with a clean state

**Entity setup:**
- Use `synchronize: true` in test DataSource to auto-create tables from entities
- For integration tests, import only the entities needed by the test — not all entities
- For E2E tests, import `AppModule` which includes all entities via their domain modules

---

## Object Storage — Real S3-compatible storage (Docker)

**Strategy:** Real S3-compatible storage via the `storage` Compose service (SeaweedFS S3 gateway; bucket created by the one-shot `storage-init` service). S3 in production, same API (`phase-03-videos/TD-10`). Do not mock `S3Client` and do not use a filesystem adapter — the presign/multipart/range contracts only fail for real against a real S3 API.

**Connection config for tests:** the `storage` config factory reads `S3_*` from `.env`. Server-side calls use `S3_ENDPOINT=http://storage:8333`. Presigned URLs are signed for `S3_PUBLIC_ENDPOINT`; because tests run inside `nestjs-api`, Jest's `setupFiles` forces `S3_PUBLIC_ENDPOINT=http://storage:8333` so the test process can `fetch()` the URLs it receives.

**Test isolation:**
- Use keys derived from fresh UUIDs (`videos/<uuid>/original`) so suites never collide.
- Delete objects created by the test in `afterAll` (`DeleteObjectCommand`); abort multipart uploads that were not completed.
- Generate small sample media on the fly with `ffmpeg -f lavfi -i testsrc=...` instead of committing binaries.

---

## Message Queue — BullMQ on Redis (Docker)

**Strategy:** Real Redis via the `redis` Compose service (`phase-03-videos/TD-01`).

**Test isolation:** the `video-worker` container is always running and consumes the default-prefix queue. Tests that assert queue state (job enqueued, job options) must register the queue with the dedicated prefix `streamtube-test`, which the worker never reads, and `obliterate({ force: true })` it in `afterAll`. Only the e2e upload → processing flow deliberately uses the default prefix so the real worker processes the job (poll the DB for the final status with a bounded timeout).

```typescript
BullModule.registerQueue({ name: VIDEO_PROCESSING_QUEUE, prefix: 'streamtube-test' }),
// ...
const queue = moduleRef.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE));
const job = await queue.getJob(videoId);
expect(job?.opts.attempts).toBe(3);
```

**Worker logic:** test the processor's service (`VideoProcessingService`) directly in an integration spec with real DB + MinIO + ffmpeg, calling `process(videoId)`; the BullMQ wiring of the worker module is covered by a module compilation test.

---

## Email — Mailpit (Real SMTP Capture)

**Strategy:** Mailpit — a local SMTP server that captures all emails for inspection via its API. No emails are actually delivered.

**Setup:**
- Add Mailpit to `compose.yaml`:
```yaml
mailpit:
  image: axllent/mailpit
  ports:
    - "1025:1025"   # SMTP
    - "8025:8025"   # Web UI / API
```

**NestJS configuration:**
```typescript
// In mail module or config
{
  transport: {
    host: process.env.SMTP_HOST ?? 'localhost',
    port: Number(process.env.SMTP_PORT ?? 1025),
  },
}
```

**Integration test:**
```typescript
describe('MailService (integration)', () => {
  beforeEach(async () => {
    // Clear all captured emails via Mailpit API
    await fetch('http://localhost:8025/api/v1/messages', { method: 'DELETE' });
  });

  it('should send confirmation email', async () => {
    await mailService.sendConfirmation('user@test.com', 'token-123');

    // Query Mailpit API for captured emails
    const response = await fetch('http://localhost:8025/api/v1/messages');
    const data = await response.json();

    expect(data.messages).toHaveLength(1);
    expect(data.messages[0].To[0].Address).toBe('user@test.com');
    expect(data.messages[0].Subject).toContain('confirm');
  });
});
```

**Key points:**
- Mailpit captures ALL emails — no mocking, no side effects
- Use Mailpit's REST API (`http://localhost:8025/api/v1/messages`) to inspect sent emails
- Clear captured emails in `beforeEach` to ensure test isolation
- Web UI at `http://localhost:8025` for manual debugging
- Tests the full SMTP transport path — if the SMTP config is wrong, the test fails
