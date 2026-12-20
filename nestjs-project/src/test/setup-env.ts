/**
 * Jest setup (runs after `dotenv/config`). Tests execute inside the
 * `nestjs-api` container, where the host-facing S3_PUBLIC_ENDPOINT
 * (`http://localhost:8333`) is not the storage service. Presigned URLs
 * must be signed for the Compose service name so the test process can
 * use them (phase-03-videos AMB-3).
 */
process.env.S3_PUBLIC_ENDPOINT =
  process.env.S3_TEST_PUBLIC_ENDPOINT ?? 'http://storage:8333';
