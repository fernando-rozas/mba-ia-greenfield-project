import { INestApplication } from '@nestjs/common';
import { randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource, Repository } from 'typeorm';
import { StorageService } from '../src/storage/storage.service';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { Video } from '../src/videos/entities/video.entity';
import { VideoStatus } from '../src/videos/video-status.enum';
import {
  createE2eApp,
  errorCode,
  registerAndLogin,
  UploadSessionBody,
  uploadParts,
} from './helpers/app';

const GIB = 1024 * 1024 * 1024;

describe('Videos (e2e)', () => {
  let app: INestApplication<App>;
  let videos: Repository<Video>;
  let storage: StorageService;
  let token: string;
  let otherToken: string;
  let counter = 0;

  beforeAll(async () => {
    app = await createE2eApp();
    videos = app.get(DataSource).getRepository(Video);
    storage = app.get(StorageService);
    await storage.ensureBucket(['*']);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await cleanAllTables(app.get(DataSource));
    counter++;
    token = await registerAndLogin(app, `videos_e2e_${counter}@example.com`);
    otherToken = await registerAndLogin(
      app,
      `videos_other_${counter}@example.com`,
    );
  });

  const server = () => app.getHttpServer();

  function initiate(
    body: Record<string, unknown> = {},
    auth = token,
  ): request.Test {
    return request(server())
      .post('/videos')
      .set('Authorization', `Bearer ${auth}`)
      .send({
        title: 'My first video',
        fileName: 'clip.mp4',
        fileSize: 1024,
        mimeType: 'video/mp4',
        ...body,
      });
  }

  /** Stores a ready video directly (no worker) to exercise the read endpoints. */
  async function seedReadyVideo(data: Buffer): Promise<Video> {
    const res = await initiate({ fileSize: data.length });
    const session = res.body as UploadSessionBody;
    const parts = await uploadParts(session, data);
    await request(server())
      .post(`/videos/${session.slug}/upload/complete`)
      .set('Authorization', `Bearer ${token}`)
      .send({ parts })
      .expect(202);
    const thumbnailKey = `thumbnails/${session.id}.jpg`;
    await storage.putObject(thumbnailKey, randomBytes(64), 'image/jpeg');
    await videos.update(
      { id: session.id },
      {
        status: VideoStatus.READY,
        duration_seconds: 3,
        width: 640,
        height: 360,
        thumbnail_key: thumbnailKey,
      },
    );
    return videos.findOneByOrFail({ id: session.id });
  }

  describe('POST /videos', () => {
    it('pre-registers a draft and returns presigned part URLs (10 GiB → 103 parts)', async () => {
      const res = await initiate({ fileSize: 10 * GIB }).expect(201);
      const body = res.body as UploadSessionBody;

      expect(body.status).toBe('draft');
      expect(body.slug).toMatch(/^[A-Za-z0-9_-]{11}$/);
      expect(body.url).toBe(`/videos/${body.slug}`);
      expect(body.upload.partCount).toBe(103);
      expect(body.upload.parts).toHaveLength(103);
      expect(body.upload.parts[0].url).toContain('X-Amz-Signature');

      const row = await videos.findOneByOrFail({ id: body.id });
      expect(row.status).toBe(VideoStatus.DRAFT);
      expect(row.size_bytes).toBe(10 * GIB);
      expect(row.upload_id).toBe(body.upload.uploadId);
    });

    it('rejects a file above 10 GiB with VIDEO_FILE_TOO_LARGE', async () => {
      const res = await initiate({ fileSize: 10 * GIB + 1 }).expect(400);
      expect(errorCode(res)).toBe('VIDEO_FILE_TOO_LARGE');
    });

    it('returns 400 VALIDATION_ERROR for an invalid body', async () => {
      const res = await initiate({ mimeType: 'application/pdf', title: '' });
      expect(res.status).toBe(400);
      expect(errorCode(res)).toBe('VALIDATION_ERROR');
    });

    it('returns 401 without an access token', async () => {
      await request(server()).post('/videos').send({}).expect(401);
    });

    it('generates a distinct slug for every video', async () => {
      const slugs = new Set<string>();
      for (let i = 0; i < 5; i++) {
        slugs.add(((await initiate()).body as UploadSessionBody).slug);
      }
      expect(slugs.size).toBe(5);
    });
  });

  describe('POST /videos/:slug/upload/complete', () => {
    it('completes a real direct-to-storage upload and moves to processing', async () => {
      const data = randomBytes(2048);
      const session = (await initiate({ fileSize: data.length }))
        .body as UploadSessionBody;
      const parts = await uploadParts(session, data);

      const res = await request(server())
        .post(`/videos/${session.slug}/upload/complete`)
        .set('Authorization', `Bearer ${token}`)
        .send({ parts })
        .expect(202);

      expect(res.body).toEqual({
        id: session.id,
        slug: session.slug,
        status: 'processing',
      });
      const row = await videos.findOneByOrFail({ id: session.id });
      expect(row.status).toBe(VideoStatus.PROCESSING);
      expect(row.upload_id).toBeNull();
      expect(await storage.getObjectSize(row.storage_key)).toBe(2048);
    });

    it('returns 409 when the upload was already completed', async () => {
      const data = randomBytes(512);
      const session = (await initiate({ fileSize: data.length }))
        .body as UploadSessionBody;
      const parts = await uploadParts(session, data);
      const complete = () =>
        request(server())
          .post(`/videos/${session.slug}/upload/complete`)
          .set('Authorization', `Bearer ${token}`)
          .send({ parts });

      await complete().expect(202);
      const res = await complete().expect(409);
      expect(errorCode(res)).toBe('VIDEO_UPLOAD_ALREADY_COMPLETED');
    });

    it("returns 404 for another user's video", async () => {
      const session = (await initiate()).body as UploadSessionBody;

      const res = await request(server())
        .post(`/videos/${session.slug}/upload/complete`)
        .set('Authorization', `Bearer ${otherToken}`)
        .send({ parts: [{ partNumber: 1, etag: '"x"' }] })
        .expect(404);
      expect(errorCode(res)).toBe('VIDEO_NOT_FOUND');
    });

    it('returns 400 VIDEO_UPLOAD_INCOMPLETE when parts were never uploaded', async () => {
      const session = (await initiate()).body as UploadSessionBody;

      const res = await request(server())
        .post(`/videos/${session.slug}/upload/complete`)
        .set('Authorization', `Bearer ${token}`)
        .send({ parts: [{ partNumber: 1, etag: '"deadbeef"' }] })
        .expect(400);
      expect(errorCode(res)).toBe('VIDEO_UPLOAD_INCOMPLETE');
    });

    it('returns 400 VALIDATION_ERROR for an empty part list', async () => {
      const session = (await initiate()).body as UploadSessionBody;

      const res = await request(server())
        .post(`/videos/${session.slug}/upload/complete`)
        .set('Authorization', `Bearer ${token}`)
        .send({ parts: [] })
        .expect(400);
      expect(errorCode(res)).toBe('VALIDATION_ERROR');
    });
  });

  describe('public reads', () => {
    it('GET /videos/:slug returns a ready video and 404 for a draft', async () => {
      const ready = await seedReadyVideo(randomBytes(1024));
      const draft = (await initiate()).body as UploadSessionBody;

      const res = await request(server())
        .get(`/videos/${ready.slug}`)
        .expect(200);
      expect(res.body).toMatchObject({
        slug: ready.slug,
        durationSeconds: 3,
        streamUrl: `/videos/${ready.slug}/stream`,
        downloadUrl: `/videos/${ready.slug}/download`,
      });
      await request(server()).get(`/videos/${draft.slug}`).expect(404);
      await request(server())
        .get(`/videos/${randomUUID().slice(0, 11)}`)
        .expect(404);
    });

    it('streams a byte range with 206 Partial Content', async () => {
      const data = randomBytes(4096);
      const video = await seedReadyVideo(data);

      const res = await request(server())
        .get(`/videos/${video.slug}/stream`)
        .set('Range', 'bytes=100-1123')
        .buffer(true)
        .parse((r, cb) => {
          const chunks: Buffer[] = [];
          r.on('data', (c: Buffer) => chunks.push(c));
          r.on('end', () => cb(null, Buffer.concat(chunks)));
        })
        .expect(206);

      expect(res.headers['content-range']).toBe('bytes 100-1123/4096');
      expect(res.headers['accept-ranges']).toBe('bytes');
      expect(res.headers['content-type']).toBe('video/mp4');
      expect((res.body as Buffer).equals(data.subarray(100, 1124))).toBe(true);
    });

    it('streams the full body with 200 when no Range is sent', async () => {
      const data = randomBytes(2048);
      const video = await seedReadyVideo(data);

      const res = await request(server())
        .get(`/videos/${video.slug}/stream`)
        .buffer(true)
        .parse((r, cb) => {
          const chunks: Buffer[] = [];
          r.on('data', (c: Buffer) => chunks.push(c));
          r.on('end', () => cb(null, Buffer.concat(chunks)));
        })
        .expect(200);

      expect(res.headers['content-length']).toBe('2048');
      expect((res.body as Buffer).equals(data)).toBe(true);
    });

    it('answers 416 with Content-Range for an unsatisfiable range', async () => {
      const video = await seedReadyVideo(randomBytes(1000));

      const res = await request(server())
        .get(`/videos/${video.slug}/stream`)
        .set('Range', 'bytes=5000-')
        .expect(416);

      expect(res.headers['content-range']).toBe('bytes */1000');
      expect(errorCode(res)).toBe('RANGE_NOT_SATISFIABLE');
    });

    it('redirects downloads to a presigned attachment URL', async () => {
      const data = randomBytes(1500);
      const video = await seedReadyVideo(data);

      const res = await request(server())
        .get(`/videos/${video.slug}/download`)
        .expect(302);
      const location = res.headers.location;
      expect(decodeURIComponent(location)).toContain(
        'response-content-disposition=attachment; filename="clip.mp4"',
      );

      const file = await fetch(location);
      expect(file.status).toBe(200);
      expect(Buffer.from(await file.arrayBuffer()).equals(data)).toBe(true);
    });

    it('redirects to the thumbnail and 404s stream/download of non-ready videos', async () => {
      const ready = await seedReadyVideo(randomBytes(256));
      const draft = (await initiate()).body as UploadSessionBody;

      await request(server())
        .get(`/videos/${ready.slug}/thumbnail`)
        .expect(302);
      await request(server()).get(`/videos/${draft.slug}/stream`).expect(404);
      await request(server()).get(`/videos/${draft.slug}/download`).expect(404);
    });
  });

  describe('GET /channels/me/videos', () => {
    it("lists the caller's videos in every status, newest first", async () => {
      const first = (await initiate({ title: 'First' }))
        .body as UploadSessionBody;
      const second = (await initiate({ title: 'Second' }))
        .body as UploadSessionBody;
      await initiate({ title: 'Not mine' }, otherToken);

      const res = await request(server())
        .get('/channels/me/videos')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      const list = res.body as { slug: string; status: string }[];
      expect(list.map((v) => v.slug)).toEqual([second.slug, first.slug]);
      expect(list[0]).toMatchObject({
        status: 'draft',
        thumbnailUrl: null,
      });
    });

    it('returns 401 without a token', async () => {
      await request(server()).get('/channels/me/videos').expect(401);
    });
  });
});
