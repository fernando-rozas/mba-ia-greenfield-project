import 'dotenv/config';
import { setTimeout as sleep } from 'node:timers/promises';
import storageConfig from '../config/storage.config';
import { createS3Client } from './s3-client.factory';
import { StorageService } from './storage.service';

const MAX_ATTEMPTS = 30;
const RETRY_DELAY_MS = 2000;

/**
 * One-shot bucket bootstrap run by the `storage-init` Compose service
 * (phase-03-videos/TD-10): creates the bucket and its CORS rules.
 */
async function main(): Promise<void> {
  const cfg = storageConfig();
  const client = createS3Client(cfg, cfg.endpoint);
  const storage = new StorageService(client, client, cfg);
  const origins = (process.env.STORAGE_CORS_ORIGINS ?? '*').split(',');

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      await storage.ensureBucket(origins);
      console.log(`Bucket "${cfg.bucket}" ready at ${cfg.endpoint}`);
      return;
    } catch (err) {
      console.log(
        `Storage not ready (attempt ${attempt}/${MAX_ATTEMPTS}): ${(err as Error).message}`,
      );
      await sleep(RETRY_DELAY_MS);
    }
  }
  throw new Error('Storage bootstrap failed');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
