import { BullModule, getQueueToken } from '@nestjs/bullmq';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Queue } from 'bullmq';
import { randomBytes } from 'node:crypto';
import { DataSource, Repository } from 'typeorm';
import { Channel } from '../channels/entities/channel.entity';
import {
  ChannelNotFoundException,
  VideoNotFoundException,
} from '../common/exceptions/domain.exception';
import { bullRootOptions } from '../config/bull-root.options';
import { configModuleOptions } from '../config/config-module.options';
import databaseConfig from '../config/database.config';
import { typeOrmOptionsFactory } from '../database/typeorm-options.factory';
import { StorageModule } from '../storage/storage.module';
import { StorageService } from '../storage/storage.service';
import { cleanAllTables } from '../test/create-test-data-source';
import { User } from '../users/entities/user.entity';
import {
  TEST_QUEUE_PREFIX,
  VIDEO_PROCESSING_QUEUE,
} from '../video-processing/video-processing.constants';
import { ChannelsModule } from '../channels/channels.module';
import { Video } from './entities/video.entity';
import { VideoStatus } from './video-status.enum';
import { VideosService } from './videos.service';

describe('VideosService (integration — DB + storage + Redis)', () => {
  let moduleRef: TestingModule;
  let service: VideosService;
  let dataSource: DataSource;
  let videos: Repository<Video>;
  let queue: Queue;
  let storage: StorageService;
  let user: User;
  let counter = 0;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot(configModuleOptions),
        TypeOrmModule.forRootAsync({
          inject: [databaseConfig.KEY],
          useFactory: typeOrmOptionsFactory,
        }),
        TypeOrmModule.forFeature([Video, User]),
        BullModule.forRootAsync(bullRootOptions),
        // Dedicated prefix: the always-on video-worker never sees these jobs (AMB-2).
        BullModule.registerQueue({
          name: VIDEO_PROCESSING_QUEUE,
          prefix: TEST_QUEUE_PREFIX,
        }),
        ChannelsModule,
        StorageModule,
      ],
      providers: [VideosService],
    }).compile();

    service = moduleRef.get(VideosService);
    dataSource = moduleRef.get(DataSource);
    videos = dataSource.getRepository(Video);
    queue = moduleRef.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE));
    storage = moduleRef.get(StorageService);
    await storage.ensureBucket(['*']);
  });

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await moduleRef.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    user = await dataSource.getRepository(User).save({
      email: `videos_svc_${++counter}@example.com`,
      password: 'hashed',
    });
    await dataSource.getRepository(Channel).save({
      name: 'chan',
      nickname: `vsvc${counter}`,
      user_id: user.id,
    });
  });

  async function uploadAndComplete(data: Buffer) {
    const session = await service.initiateUpload(user.id, {
      title: 'Clip',
      fileName: 'clip.mp4',
      fileSize: data.length,
      mimeType: 'video/mp4',
    });
    const res = await fetch(session.upload.parts[0].url, {
      method: 'PUT',
      body: new Uint8Array(data),
    });
    const parts = [{ partNumber: 1, etag: res.headers.get('etag')! }];
    await service.completeUpload(user.id, session.slug, { parts });
    return session;
  }

  it('persists a draft with storage key and open multipart upload', async () => {
    const session = await service.initiateUpload(user.id, {
      title: 'Clip',
      fileName: 'clip.mp4',
      fileSize: 250 * 1024 * 1024,
      mimeType: 'video/mp4',
    });

    const row = await videos.findOneByOrFail({ id: session.id });
    expect(row.status).toBe(VideoStatus.DRAFT);
    expect(row.storage_key).toBe(`videos/${session.id}/original`);
    expect(row.upload_id).toBe(session.upload.uploadId);
    expect(session.upload.parts).toHaveLength(3);
  });

  it('throws CHANNEL_NOT_FOUND for a user without channel', async () => {
    const orphan = await dataSource.getRepository(User).save({
      email: `orphan_${counter}@example.com`,
      password: 'hashed',
    });

    await expect(
      service.initiateUpload(orphan.id, {
        title: 'x',
        fileName: 'x.mp4',
        fileSize: 1,
        mimeType: 'video/mp4',
      }),
    ).rejects.toBeInstanceOf(ChannelNotFoundException);
  });

  it('completes the upload, moves to processing and enqueues one job keyed by video id', async () => {
    const session = await uploadAndComplete(randomBytes(4096));

    const row = await videos.findOneByOrFail({ id: session.id });
    expect(row.status).toBe(VideoStatus.PROCESSING);
    expect(row.upload_id).toBeNull();

    const job = await queue.getJob(session.id);
    expect(job?.data).toEqual({ videoId: session.id });
    expect(job?.opts.attempts).toBe(3);
    expect(job?.opts.backoff).toEqual({ type: 'exponential', delay: 5000 });
  });

  it('hides non-ready videos from public reads but lists them to the owner', async () => {
    const session = await uploadAndComplete(randomBytes(1024));

    await expect(service.getPublicVideo(session.slug)).rejects.toBeInstanceOf(
      VideoNotFoundException,
    );
    const own = await service.listOwnVideos(user.id);
    expect(own).toHaveLength(1);
    expect(own[0]).toMatchObject({
      slug: session.slug,
      status: VideoStatus.PROCESSING,
      thumbnailUrl: null,
    });
  });
});
