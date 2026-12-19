import { randomBytes, randomUUID } from 'node:crypto';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import storageConfig from '../config/storage.config';
import { videoObjectKey } from './storage.constants';
import { MultipartUploadRejectedError } from './storage.exceptions';
import { StorageModule } from './storage.module';
import { StorageService } from './storage.service';

const MIB = 1024 * 1024;

async function readAll(stream: NodeJS.ReadableStream): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk as Buffer));
  return Buffer.concat(chunks);
}

describe('StorageService (integration — real S3 storage)', () => {
  let moduleRef: TestingModule;
  let storage: StorageService;
  const createdKeys: string[] = [];

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
        StorageModule,
      ],
    }).compile();
    storage = moduleRef.get(StorageService);
    await storage.ensureBucket(['*']);
  });

  afterAll(async () => {
    await Promise.all(createdKeys.map((k) => storage.deleteObject(k)));
    await moduleRef.close();
  });

  it('uploads through presigned part URLs and completes the multipart upload', async () => {
    const key = videoObjectKey(randomUUID());
    createdKeys.push(key);
    const part1 = randomBytes(5 * MIB);
    const part2 = randomBytes(1024);

    const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
    const urls = await storage.presignUploadParts(key, uploadId, 2, 600);
    expect(urls.map((u) => u.partNumber)).toEqual([1, 2]);

    const etags: string[] = [];
    for (const [i, body] of [part1, part2].entries()) {
      const res = await fetch(urls[i].url, {
        method: 'PUT',
        body: new Uint8Array(body),
      });
      expect(res.status).toBe(200);
      etags.push(res.headers.get('etag') as string);
    }

    await storage.completeMultipartUpload(key, uploadId, [
      { partNumber: 2, etag: etags[1] },
      { partNumber: 1, etag: etags[0] },
    ]);

    expect(await storage.getObjectSize(key)).toBe(part1.length + part2.length);
  });

  it('rejects completion with an unknown part ETag', async () => {
    const key = videoObjectKey(randomUUID());
    const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
    const [url] = await storage.presignUploadParts(key, uploadId, 1, 600);
    await fetch(url.url, {
      method: 'PUT',
      body: new Uint8Array(randomBytes(1024)),
    });

    await expect(
      storage.completeMultipartUpload(key, uploadId, [
        { partNumber: 1, etag: '"00000000000000000000000000000000"' },
      ]),
    ).rejects.toBeInstanceOf(MultipartUploadRejectedError);

    await storage.abortMultipartUpload(key, uploadId).catch(() => undefined);
  });

  it('streams an exact byte range of an object', async () => {
    const key = `tests/${randomUUID()}.bin`;
    createdKeys.push(key);
    const data = randomBytes(4096);
    await storage.putObject(key, data, 'application/octet-stream');

    const out = await storage.getObjectStream(key, { start: 100, end: 199 });

    expect(out.contentLength).toBe(100);
    expect(out.contentRange).toBe('bytes 100-199/4096');
    expect((await readAll(out.body)).equals(data.subarray(100, 200))).toBe(
      true,
    );
  });

  it('returns null size for a missing object', async () => {
    expect(await storage.getObjectSize(`tests/${randomUUID()}`)).toBeNull();
  });

  it('presigns a GET that downloads as attachment', async () => {
    const key = `tests/${randomUUID()}.bin`;
    createdKeys.push(key);
    const data = randomBytes(256);
    await storage.putObject(key, data, 'video/mp4');

    const url = await storage.presignGetObject(key, {
      ttlSeconds: 60,
      downloadFileName: 'my "clip".mp4',
    });
    const res = await fetch(url);

    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toBe(
      'attachment; filename="my _clip_.mp4"',
    );
    expect(Buffer.from(await res.arrayBuffer()).equals(data)).toBe(true);
  });

  it('ensureBucket is idempotent', async () => {
    await expect(storage.ensureBucket(['*'])).resolves.toBeUndefined();
  });
});
