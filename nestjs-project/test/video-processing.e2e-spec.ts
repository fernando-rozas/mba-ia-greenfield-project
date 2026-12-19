import { INestApplication } from '@nestjs/common';
import { readFileSync, rmSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource, Repository } from 'typeorm';
import { StorageService } from '../src/storage/storage.service';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { generateSampleVideo } from '../src/test/media';
import { Video } from '../src/videos/entities/video.entity';
import { VideoStatus } from '../src/videos/video-status.enum';
import {
  createE2eApp,
  registerAndLogin,
  UploadSessionBody,
  uploadParts,
} from './helpers/app';

const PROCESSING_TIMEOUT_MS = 60_000;

/**
 * Full Phase 03 flow against the real Compose stack: the job is consumed by
 * the running `video-worker` container, not by this test process.
 */
describe('Video upload → processing → streaming (e2e, real worker)', () => {
  let app: INestApplication<App>;
  let videos: Repository<Video>;
  let samplePath: string;

  beforeAll(async () => {
    app = await createE2eApp();
    videos = app.get(DataSource).getRepository(Video);
    await app.get(StorageService).ensureBucket(['*']);
    await cleanAllTables(app.get(DataSource));
    samplePath = generateSampleVideo(4, '640x360');
  });

  afterAll(async () => {
    rmSync(samplePath, { force: true });
    await app.close();
  });

  async function waitForTerminalStatus(id: string): Promise<Video> {
    const deadline = Date.now() + PROCESSING_TIMEOUT_MS;
    while (Date.now() < deadline) {
      const video = await videos.findOneByOrFail({ id });
      if (
        video.status === VideoStatus.READY ||
        video.status === VideoStatus.FAILED
      ) {
        return video;
      }
      await sleep(500);
    }
    throw new Error(`Video ${id} did not finish processing in time`);
  }

  it('processes an uploaded video into ready with metadata and thumbnail', async () => {
    const token = await registerAndLogin(app, 'flow_e2e@example.com');
    const data = readFileSync(samplePath);
    const server = app.getHttpServer();

    const session = (
      await request(server)
        .post('/videos')
        .set('Authorization', `Bearer ${token}`)
        .send({
          title: 'Sample',
          fileName: 'sample.mp4',
          fileSize: data.length,
          mimeType: 'video/mp4',
        })
        .expect(201)
    ).body as UploadSessionBody;
    expect(session.status).toBe('draft');

    const parts = await uploadParts(session, data);
    await request(server)
      .post(`/videos/${session.slug}/upload/complete`)
      .set('Authorization', `Bearer ${token}`)
      .send({ parts })
      .expect(202);

    const video = await waitForTerminalStatus(session.id);

    expect(video.status).toBe(VideoStatus.READY);
    expect(video.duration_seconds).toBeCloseTo(4, 0);
    expect(video.width).toBe(640);
    expect(video.height).toBe(360);
    expect(video.metadata?.videoCodec).toBe('h264');
    expect(video.thumbnail_key).toBe(`thumbnails/${video.id}.jpg`);
    expect(video.processed_at).toBeInstanceOf(Date);

    const range = await request(server)
      .get(`/videos/${session.slug}/stream`)
      .set('Range', 'bytes=0-1023')
      .expect(206);
    expect(range.headers['content-range']).toBe(`bytes 0-1023/${data.length}`);

    const thumb = await request(server)
      .get(`/videos/${session.slug}/thumbnail`)
      .expect(302);
    const jpeg = Buffer.from(
      await (await fetch(thumb.headers.location)).arrayBuffer(),
    );
    expect(jpeg.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))).toBe(
      true,
    );
  });

  it('marks a non-video upload as failed without retries', async () => {
    const token = await registerAndLogin(app, 'flow_fail_e2e@example.com');
    const data = Buffer.from('this is not a video file at all');
    const server = app.getHttpServer();

    const session = (
      await request(server)
        .post('/videos')
        .set('Authorization', `Bearer ${token}`)
        .send({
          title: 'Broken',
          fileName: 'broken.mp4',
          fileSize: data.length,
          mimeType: 'video/mp4',
        })
        .expect(201)
    ).body as UploadSessionBody;
    const parts = await uploadParts(session, data);
    await request(server)
      .post(`/videos/${session.slug}/upload/complete`)
      .set('Authorization', `Bearer ${token}`)
      .send({ parts })
      .expect(202);

    const video = await waitForTerminalStatus(session.id);

    expect(video.status).toBe(VideoStatus.FAILED);
    expect(video.failure_reason).toBeTruthy();
    await request(server).get(`/videos/${session.slug}`).expect(404);
  });
});
