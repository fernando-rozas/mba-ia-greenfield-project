import { QueryFailedError } from 'typeorm';
import {
  ChannelNotFoundException,
  RangeNotSatisfiableException,
  VideoFileTooLargeException,
  VideoNotFoundException,
  VideoUploadAlreadyCompletedException,
  VideoUploadIncompleteException,
} from '../common/exceptions/domain.exception';
import { MultipartUploadRejectedError } from '../storage/storage.exceptions';
import { PROCESS_VIDEO_JOB } from '../video-processing/video-processing.constants';
import { Video } from './entities/video.entity';
import { VideoStatus } from './video-status.enum';
import { VideosService } from './videos.service';

const MIB = 1024 * 1024;
const config = {
  maxUploadBytes: 10 * 1024 * MIB,
  uploadPartSizeBytes: 100 * MIB,
  uploadUrlTtlSeconds: 3600,
  presignedGetTtlSeconds: 600,
};

const slugViolation = () =>
  new QueryFailedError('INSERT', [], {
    code: '23505',
    detail: 'Key (slug)=(abc) already exists.',
  } as unknown as Error);

function buildVideo(overrides: Partial<Video> = {}): Video {
  return {
    id: 'video-id',
    channel_id: 'channel-id',
    slug: 'slugslug123',
    title: 'Title',
    status: VideoStatus.DRAFT,
    original_filename: 'clip.mp4',
    mime_type: 'video/mp4',
    size_bytes: 250 * MIB,
    storage_key: 'videos/video-id/original',
    upload_id: 'upload-1',
    thumbnail_key: null,
    duration_seconds: null,
    width: null,
    height: null,
    metadata: null,
    failure_reason: null,
    processed_at: null,
    created_at: new Date(),
    updated_at: new Date(),
    ...overrides,
  } as Video;
}

describe('VideosService (unit)', () => {
  let service: VideosService;
  let videos: {
    create: jest.Mock;
    save: jest.Mock;
    findOne: jest.Mock;
    find: jest.Mock;
  };
  let manager: { update: jest.Mock };
  let channels: { findByUserId: jest.Mock };
  let storage: Record<string, jest.Mock>;
  let queue: { add: jest.Mock };

  beforeEach(() => {
    videos = {
      create: jest.fn((v: Partial<Video>) => v),
      save: jest.fn((v: Partial<Video>) => Promise.resolve(buildVideo(v))),
      findOne: jest.fn(),
      find: jest.fn(),
    };
    manager = { update: jest.fn().mockResolvedValue({ affected: 1 }) };
    const dataSource = {
      transaction: jest.fn((cb: (m: typeof manager) => Promise<unknown>) =>
        cb(manager),
      ),
    };
    channels = {
      findByUserId: jest.fn().mockResolvedValue({ id: 'channel-id' }),
    };
    storage = {
      createMultipartUpload: jest.fn().mockResolvedValue('upload-1'),
      abortMultipartUpload: jest.fn().mockResolvedValue(undefined),
      presignUploadParts: jest.fn((_k, _u, n: number) =>
        Promise.resolve(
          Array.from({ length: n }, (_, i) => ({
            partNumber: i + 1,
            url: 'u',
          })),
        ),
      ),
      completeMultipartUpload: jest.fn().mockResolvedValue(undefined),
      getObjectSize: jest.fn().mockResolvedValue(1000),
      getObjectStream: jest.fn().mockResolvedValue({ body: 'BODY' }),
    };
    queue = { add: jest.fn().mockResolvedValue({}) };

    service = new VideosService(
      videos as never,
      dataSource as never,
      channels as never,
      storage as never,
      queue as never,
      config,
    );
  });

  const initiateDto = {
    title: 'Title',
    fileName: 'clip.mp4',
    fileSize: 250 * MIB,
    mimeType: 'video/mp4',
  };

  describe('initiateUpload', () => {
    it('throws CHANNEL_NOT_FOUND when the user has no channel', async () => {
      channels.findByUserId.mockResolvedValue(null);

      await expect(
        service.initiateUpload('user', initiateDto),
      ).rejects.toBeInstanceOf(ChannelNotFoundException);
    });

    it('rejects files above the max size before touching storage', async () => {
      await expect(
        service.initiateUpload('user', {
          ...initiateDto,
          fileSize: config.maxUploadBytes + 1,
        }),
      ).rejects.toBeInstanceOf(VideoFileTooLargeException);
      expect(storage.createMultipartUpload).not.toHaveBeenCalled();
    });

    it('returns a draft session with one presigned URL per part', async () => {
      const out = await service.initiateUpload('user', initiateDto);

      expect(out.status).toBe(VideoStatus.DRAFT);
      expect(out.upload.partCount).toBe(3);
      expect(out.upload.parts).toHaveLength(3);
      expect(out.url).toBe(`/videos/${out.slug}`);
    });

    it('regenerates the slug after a unique violation', async () => {
      videos.save
        .mockRejectedValueOnce(slugViolation())
        .mockImplementationOnce((v: Partial<Video>) =>
          Promise.resolve(buildVideo(v)),
        );

      await service.initiateUpload('user', initiateDto);

      const [first, second] = videos.create.mock.calls.map(
        ([v]: [Partial<Video>]) => v.slug,
      );
      expect(videos.save).toHaveBeenCalledTimes(2);
      expect(first).not.toBe(second);
    });

    it('aborts the multipart upload when slug retries are exhausted', async () => {
      videos.save.mockRejectedValue(slugViolation());

      await expect(
        service.initiateUpload('user', initiateDto),
      ).rejects.toBeInstanceOf(QueryFailedError);
      expect(videos.save).toHaveBeenCalledTimes(3);
      expect(storage.abortMultipartUpload).toHaveBeenCalled();
    });
  });

  describe('completeUpload', () => {
    const parts = [1, 2, 3].map((n) => ({ partNumber: n, etag: `"e${n}"` }));

    it('returns 404 for a video not owned by the caller', async () => {
      videos.findOne.mockResolvedValue(null);

      await expect(
        service.completeUpload('user', 'slug', { parts }),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
    });

    it('rejects a video that is no longer a draft', async () => {
      videos.findOne.mockResolvedValue(
        buildVideo({ status: VideoStatus.PROCESSING, upload_id: null }),
      );

      await expect(
        service.completeUpload('user', 'slug', { parts }),
      ).rejects.toBeInstanceOf(VideoUploadAlreadyCompletedException);
    });

    it('rejects a part set that does not cover 1..partCount', async () => {
      videos.findOne.mockResolvedValue(buildVideo());

      await expect(
        service.completeUpload('user', 'slug', { parts: parts.slice(0, 2) }),
      ).rejects.toBeInstanceOf(VideoUploadIncompleteException);
      expect(storage.completeMultipartUpload).not.toHaveBeenCalled();
    });

    it('maps a storage rejection to VIDEO_UPLOAD_INCOMPLETE', async () => {
      videos.findOne.mockResolvedValue(buildVideo());
      storage.completeMultipartUpload.mockRejectedValue(
        new MultipartUploadRejectedError('InvalidPart'),
      );

      await expect(
        service.completeUpload('user', 'slug', { parts }),
      ).rejects.toBeInstanceOf(VideoUploadIncompleteException);
      expect(queue.add).not.toHaveBeenCalled();
    });

    it('moves to processing and enqueues the job keyed by video id', async () => {
      videos.findOne.mockResolvedValue(buildVideo());

      const out = await service.completeUpload('user', 'slug', { parts });

      expect(out.status).toBe(VideoStatus.PROCESSING);
      expect(manager.update).toHaveBeenCalledWith(
        Video,
        { id: 'video-id', status: VideoStatus.DRAFT },
        { status: VideoStatus.PROCESSING, upload_id: null },
      );
      expect(queue.add).toHaveBeenCalledWith(
        PROCESS_VIDEO_JOB,
        { videoId: 'video-id' },
        expect.objectContaining({ jobId: 'video-id', attempts: 3 }),
      );
    });

    it('does not enqueue when a concurrent call already moved the video', async () => {
      videos.findOne.mockResolvedValue(buildVideo());
      manager.update.mockResolvedValue({ affected: 0 });

      await expect(
        service.completeUpload('user', 'slug', { parts }),
      ).rejects.toBeInstanceOf(VideoUploadAlreadyCompletedException);
      expect(queue.add).not.toHaveBeenCalled();
    });
  });

  describe('openStream', () => {
    beforeEach(() => {
      videos.findOne.mockResolvedValue(
        buildVideo({ status: VideoStatus.READY }),
      );
    });

    it('serves 206 with Content-Range for a byte range', async () => {
      const out = await service.openStream('slug', 'bytes=0-99');

      expect(out.statusCode).toBe(206);
      expect(out.headers['Content-Range']).toBe('bytes 0-99/1000');
      expect(out.headers['Content-Length']).toBe('100');
      expect(storage.getObjectStream).toHaveBeenCalledWith(
        'videos/video-id/original',
        { start: 0, end: 99 },
      );
    });

    it('serves 200 with the full length without a Range header', async () => {
      const out = await service.openStream('slug', undefined);

      expect(out.statusCode).toBe(200);
      expect(out.headers['Content-Length']).toBe('1000');
      expect(out.headers['Accept-Ranges']).toBe('bytes');
    });

    it('throws 416 for a range beyond the object', async () => {
      await expect(
        service.openStream('slug', 'bytes=5000-'),
      ).rejects.toBeInstanceOf(RangeNotSatisfiableException);
    });

    it('returns 404 for videos that are not ready', async () => {
      videos.findOne.mockResolvedValue(null);

      await expect(
        service.openStream('slug', undefined),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
    });
  });
});
