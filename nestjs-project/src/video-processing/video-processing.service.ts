import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import videosConfig from '../config/videos.config';
import { thumbnailObjectKey } from '../storage/storage.constants';
import { StorageService } from '../storage/storage.service';
import { Video } from '../videos/entities/video.entity';
import { VideoStatus } from '../videos/video-status.enum';
import { FfmpegService } from './ffmpeg.service';

const MAX_FAILURE_REASON_CHARS = 500;

export type ProcessOutcome = 'ready' | 'skipped';

/**
 * Worker-side business logic (phase-03-videos/TD-05, TD-09): extracts
 * metadata and a thumbnail and finalizes the video status.
 */
@Injectable()
export class VideoProcessingService {
  private readonly logger = new Logger(VideoProcessingService.name);

  constructor(
    @InjectRepository(Video) private readonly videos: Repository<Video>,
    private readonly storage: StorageService,
    private readonly ffmpeg: FfmpegService,
    @Inject(videosConfig.KEY)
    private readonly config: ConfigType<typeof videosConfig>,
  ) {}

  /**
   * Idempotent under at-least-once delivery: only a video still in
   * `processing` is touched; anything else is a no-op.
   */
  async process(videoId: string): Promise<ProcessOutcome> {
    const video = await this.videos.findOneBy({ id: videoId });
    if (!video || video.status !== VideoStatus.PROCESSING) {
      this.logger.warn(
        `Skipping video ${videoId}: status is ${video?.status ?? 'missing'}`,
      );
      return 'skipped';
    }

    // FFmpeg reads the object over HTTP Range requests on the internal
    // endpoint, so even a 10GB file is never downloaded in full.
    const source = await this.storage.presignGetObject(video.storage_key, {
      ttlSeconds: this.config.presignedGetTtlSeconds,
      internal: true,
    });
    const media = await this.ffmpeg.probe(source);
    const thumbnail = await this.ffmpeg.extractThumbnail(
      source,
      this.ffmpeg.thumbnailOffset(media.durationSeconds),
    );
    const thumbnailKey = thumbnailObjectKey(video.id);
    await this.storage.putObject(thumbnailKey, thumbnail, 'image/jpeg');

    await this.videos.update(
      { id: video.id, status: VideoStatus.PROCESSING },
      {
        status: VideoStatus.READY,
        duration_seconds: media.durationSeconds,
        width: media.width,
        height: media.height,
        metadata: {
          formatName: media.formatName,
          bitRate: media.bitRate,
          videoCodec: media.videoCodec,
          audioCodec: media.audioCodec,
          frameRate: media.frameRate,
        },
        thumbnail_key: thumbnailKey,
        processed_at: new Date(),
      },
    );
    return 'ready';
  }

  /** Terminal failure: only a `processing` video can move to `failed`. */
  async markFailed(videoId: string, reason: string): Promise<void> {
    await this.videos.update(
      { id: videoId, status: VideoStatus.PROCESSING },
      {
        status: VideoStatus.FAILED,
        failure_reason: reason.slice(0, MAX_FAILURE_REASON_CHARS),
      },
    );
  }
}
