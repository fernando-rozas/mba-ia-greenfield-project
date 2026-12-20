import { randomUUID } from 'node:crypto';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../../auth/entities/refresh-token.entity';
import { VerificationToken } from '../../auth/entities/verification-token.entity';
import { Channel } from '../../channels/entities/channel.entity';
import {
  cleanAllTables,
  createTestDataSource,
} from '../../test/create-test-data-source';
import { User } from '../../users/entities/user.entity';
import { VideoStatus } from '../video-status.enum';
import { Video } from './video.entity';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('Video entity (integration)', () => {
  let dataSource: DataSource;
  let videos: Repository<Video>;
  let channel: Channel;
  let counter = 0;

  beforeAll(async () => {
    dataSource = createTestDataSource(ALL_ENTITIES);
    await dataSource.initialize();
    videos = dataSource.getRepository(Video);
  });

  afterAll(async () => {
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    const user = await dataSource.getRepository(User).save({
      email: `video_entity_${++counter}@example.com`,
      password: 'hashed',
    });
    channel = await dataSource.getRepository(Channel).save({
      name: 'chan',
      nickname: `vchan${counter}`,
      user_id: user.id,
    });
  });

  function buildVideo(overrides: Partial<Video> = {}): Partial<Video> {
    const id = randomUUID();
    return {
      id,
      channel_id: channel.id,
      slug: randomUUID().slice(0, 11),
      title: 'My video',
      original_filename: 'clip.mp4',
      mime_type: 'video/mp4',
      size_bytes: 10 * 1024 * 1024 * 1024,
      storage_key: `videos/${id}/original`,
      ...overrides,
    };
  }

  it('defaults status to draft and nullable processing fields to null', async () => {
    const saved = await videos.save(videos.create(buildVideo()));
    const found = await videos.findOneByOrFail({ id: saved.id });

    expect(found.status).toBe(VideoStatus.DRAFT);
    expect(found.duration_seconds).toBeNull();
    expect(found.thumbnail_key).toBeNull();
    expect(found.failure_reason).toBeNull();
  });

  it('round-trips bigint size and numeric duration as numbers', async () => {
    const saved = await videos.save(
      videos.create(buildVideo({ duration_seconds: 3.04 })),
    );
    const found = await videos.findOneByOrFail({ id: saved.id });

    expect(found.size_bytes).toBe(10737418240);
    expect(found.duration_seconds).toBe(3.04);
  });

  it('enforces a unique slug', async () => {
    await videos.save(videos.create(buildVideo({ slug: 'dupSlug0001' })));

    await expect(
      videos.save(videos.create(buildVideo({ slug: 'dupSlug0001' }))),
    ).rejects.toThrow();
  });

  it('rejects a slug longer than 11 characters', async () => {
    await expect(
      videos.save(videos.create(buildVideo({ slug: 'x'.repeat(12) }))),
    ).rejects.toThrow();
  });

  it('cascades the delete of the owner channel to its videos', async () => {
    const saved = await videos.save(videos.create(buildVideo()));

    await dataSource.getRepository(Channel).delete({ id: channel.id });

    expect(await videos.findOneBy({ id: saved.id })).toBeNull();
  });
});
