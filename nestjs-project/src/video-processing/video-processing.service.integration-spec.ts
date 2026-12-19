import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { DataSource, Repository } from 'typeorm';
import { Channel } from '../channels/entities/channel.entity';
import { configModuleOptions } from '../config/config-module.options';
import databaseConfig from '../config/database.config';
import { typeOrmOptionsFactory } from '../database/typeorm-options.factory';
import {
  thumbnailObjectKey,
  videoObjectKey,
} from '../storage/storage.constants';
import { StorageModule } from '../storage/storage.module';
import { StorageService } from '../storage/storage.service';
import { cleanAllTables } from '../test/create-test-data-source';
import { generateSampleVideo } from '../test/media';
import { User } from '../users/entities/user.entity';
import { Video } from '../videos/entities/video.entity';
import { VideoStatus } from '../videos/video-status.enum';
import { FfmpegService } from './ffmpeg.service';
import { InvalidMediaError } from './media.types';
import { VideoProcessingService } from './video-processing.service';

describe('VideoProcessingService (integration — DB + storage + ffmpeg)', () => {
  let moduleRef: TestingModule;
  let service: VideoProcessingService;
  let dataSource: DataSource;
  let videos: Repository<Video>;
  let storage: StorageService;
  let channel: Channel;
  let samplePath: string;
  let counter = 0;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot(configModuleOptions),
        TypeOrmModule.forRootAsync({
          inject: [databaseConfig.KEY],
          useFactory: typeOrmOptionsFactory,
        }),
        TypeOrmModule.forFeature([Video, Channel, User]),
        StorageModule,
      ],
      providers: [FfmpegService, VideoProcessingService],
    }).compile();
    service = moduleRef.get(VideoProcessingService);
    dataSource = moduleRef.get(DataSource);
    videos = dataSource.getRepository(Video);
    storage = moduleRef.get(StorageService);
    await storage.ensureBucket(['*']);
    samplePath = generateSampleVideo(3, '640x360');
  });

  afterAll(async () => {
    rmSync(samplePath, { force: true });
    await moduleRef.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    const user = await dataSource.getRepository(User).save({
      email: `processing_${++counter}@example.com`,
      password: 'hashed',
    });
    channel = await dataSource.getRepository(Channel).save({
      name: 'chan',
      nickname: `proc${counter}`,
      user_id: user.id,
    });
  });

  async function seedProcessingVideo(
    content: Buffer,
    status = VideoStatus.PROCESSING,
  ): Promise<Video> {
    const id = randomUUID();
    await storage.putObject(videoObjectKey(id), content, 'video/mp4');
    return videos.save(
      videos.create({
        id,
        channel_id: channel.id,
        slug: id.slice(0, 11),
        title: 'Sample',
        status,
        original_filename: 'sample.mp4',
        mime_type: 'video/mp4',
        size_bytes: content.length,
        storage_key: videoObjectKey(id),
      }),
    );
  }

  it('extracts metadata, stores the thumbnail and marks the video ready', async () => {
    const video = await seedProcessingVideo(readFileSync(samplePath));

    await expect(service.process(video.id)).resolves.toBe('ready');

    const done = await videos.findOneByOrFail({ id: video.id });
    expect(done.status).toBe(VideoStatus.READY);
    expect(done.duration_seconds).toBeCloseTo(3, 0);
    expect(done.width).toBe(640);
    expect(done.height).toBe(360);
    expect(done.metadata).toMatchObject({
      videoCodec: 'h264',
      audioCodec: 'aac',
    });
    expect(done.thumbnail_key).toBe(thumbnailObjectKey(video.id));
    expect(done.processed_at).toBeInstanceOf(Date);
    expect(
      await storage.getObjectSize(thumbnailObjectKey(video.id)),
    ).toBeGreaterThan(0);
  });

  it('is a no-op for a video that is not processing (at-least-once delivery)', async () => {
    const video = await seedProcessingVideo(
      readFileSync(samplePath),
      VideoStatus.READY,
    );

    await expect(service.process(video.id)).resolves.toBe('skipped');
    await expect(service.process(randomUUID())).resolves.toBe('skipped');
  });

  it('raises InvalidMediaError for a non-video object and markFailed persists the reason', async () => {
    const video = await seedProcessingVideo(Buffer.from('not a video'));

    await expect(service.process(video.id)).rejects.toBeInstanceOf(
      InvalidMediaError,
    );
    await service.markFailed(video.id, 'x'.repeat(800));

    const failed = await videos.findOneByOrFail({ id: video.id });
    expect(failed.status).toBe(VideoStatus.FAILED);
    expect(failed.failure_reason).toHaveLength(500);
  });

  it('markFailed never overrides a ready video', async () => {
    const video = await seedProcessingVideo(
      readFileSync(samplePath),
      VideoStatus.READY,
    );

    await service.markFailed(video.id, 'late failure');

    expect((await videos.findOneByOrFail({ id: video.id })).status).toBe(
      VideoStatus.READY,
    );
  });
});
