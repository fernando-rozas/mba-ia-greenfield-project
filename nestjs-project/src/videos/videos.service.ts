import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Queue } from 'bullmq';
import { randomUUID } from 'node:crypto';
import type { Readable } from 'node:stream';
import { DataSource, QueryFailedError, Repository } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import {
  ChannelNotFoundException,
  RangeNotSatisfiableException,
  VideoFileTooLargeException,
  VideoNotFoundException,
  VideoUploadAlreadyCompletedException,
  VideoUploadIncompleteException,
} from '../common/exceptions/domain.exception';
import videosConfig from '../config/videos.config';
import { videoObjectKey } from '../storage/storage.constants';
import { MultipartUploadRejectedError } from '../storage/storage.exceptions';
import { StorageService } from '../storage/storage.service';
import {
  PROCESS_VIDEO_JOB,
  PROCESS_VIDEO_JOB_OPTIONS,
  ProcessVideoJobData,
  VIDEO_PROCESSING_QUEUE,
} from '../video-processing/video-processing.constants';
import { CompleteUploadDto } from './dto/complete-upload.dto';
import { InitiateUploadDto } from './dto/initiate-upload.dto';
import {
  OwnerVideoDto,
  PublicVideoDto,
  UploadCompletedDto,
  UploadInitiatedDto,
} from './dto/video-responses.dto';
import { Video } from './entities/video.entity';
import { parseRange, UNSATISFIABLE } from './range.util';
import { generateVideoSlug } from './slug.util';
import { computePartCount, isCompletePartSet } from './upload-plan.util';
import { VideoStatus } from './video-status.enum';

const PG_UNIQUE_VIOLATION = '23505';
const MAX_SLUG_ATTEMPTS = 3;

function isSlugUniqueViolation(err: unknown): boolean {
  if (!(err instanceof QueryFailedError)) return false;
  const driverError = err.driverError as { code?: string; detail?: string };
  return (
    driverError.code === PG_UNIQUE_VIOLATION &&
    typeof driverError.detail === 'string' &&
    driverError.detail.includes('(slug)')
  );
}

export interface VideoStreamResponse {
  statusCode: 200 | 206;
  headers: Record<string, string>;
  body: Readable;
}

const videoPath = (slug: string) => `/videos/${slug}`;

@Injectable()
export class VideosService {
  constructor(
    @InjectRepository(Video) private readonly videos: Repository<Video>,
    private readonly dataSource: DataSource,
    private readonly channelsService: ChannelsService,
    private readonly storage: StorageService,
    @InjectQueue(VIDEO_PROCESSING_QUEUE)
    private readonly processingQueue: Queue<ProcessVideoJobData>,
    @Inject(videosConfig.KEY)
    private readonly config: ConfigType<typeof videosConfig>,
  ) {}

  /**
   * Pre-registers the video as a draft and opens a presigned S3 multipart
   * upload (phase-03-videos/TD-02): the client sends the bytes straight to
   * storage, never through the API.
   */
  async initiateUpload(
    userId: string,
    dto: InitiateUploadDto,
  ): Promise<UploadInitiatedDto> {
    const channel = await this.channelsService.findByUserId(userId);
    if (!channel) throw new ChannelNotFoundException();
    if (dto.fileSize > this.config.maxUploadBytes) {
      throw new VideoFileTooLargeException(this.config.maxUploadBytes);
    }

    const partSize = this.config.uploadPartSizeBytes;
    const partCount = computePartCount(dto.fileSize, partSize);
    const id = randomUUID();
    const storageKey = videoObjectKey(id);
    const uploadId = await this.storage.createMultipartUpload(
      storageKey,
      dto.mimeType,
    );

    let video: Video;
    try {
      video = await this.insertDraftWithUniqueSlug({
        id,
        channel_id: channel.id,
        title: dto.title,
        original_filename: dto.fileName,
        mime_type: dto.mimeType,
        size_bytes: dto.fileSize,
        storage_key: storageKey,
        upload_id: uploadId,
      });
    } catch (err) {
      await this.storage
        .abortMultipartUpload(storageKey, uploadId)
        .catch(() => undefined);
      throw err;
    }

    const ttl = this.config.uploadUrlTtlSeconds;
    const parts = await this.storage.presignUploadParts(
      storageKey,
      uploadId,
      partCount,
      ttl,
    );

    return {
      id: video.id,
      slug: video.slug,
      title: video.title,
      status: video.status,
      url: videoPath(video.slug),
      upload: {
        uploadId,
        partSize,
        partCount,
        expiresAt: new Date(Date.now() + ttl * 1000).toISOString(),
        parts,
      },
    };
  }

  /**
   * Closes the multipart upload and, atomically with the draft → processing
   * transition, enqueues the processing job (phase-03-videos/TD-03).
   */
  async completeUpload(
    userId: string,
    slug: string,
    dto: CompleteUploadDto,
  ): Promise<UploadCompletedDto> {
    const video = await this.findOwnedBySlug(userId, slug);
    if (video.status !== VideoStatus.DRAFT || !video.upload_id) {
      throw new VideoUploadAlreadyCompletedException();
    }

    const expectedParts = computePartCount(
      video.size_bytes,
      this.config.uploadPartSizeBytes,
    );
    if (
      !isCompletePartSet(
        dto.parts.map((p) => p.partNumber),
        expectedParts,
      )
    ) {
      throw new VideoUploadIncompleteException(
        `expected parts 1..${expectedParts}`,
      );
    }

    try {
      await this.storage.completeMultipartUpload(
        video.storage_key,
        video.upload_id,
        dto.parts,
      );
    } catch (err) {
      if (err instanceof MultipartUploadRejectedError) {
        throw new VideoUploadIncompleteException(err.reason);
      }
      throw err;
    }

    await this.dataSource.transaction(async (manager) => {
      const result = await manager.update(
        Video,
        { id: video.id, status: VideoStatus.DRAFT },
        { status: VideoStatus.PROCESSING, upload_id: null },
      );
      if (result.affected !== 1) {
        throw new VideoUploadAlreadyCompletedException();
      }
      // Enqueued before COMMIT: if the commit fails the worker finds the
      // video still in draft and the job is a no-op (TD-09 idempotency).
      await this.processingQueue.add(
        PROCESS_VIDEO_JOB,
        { videoId: video.id },
        { ...PROCESS_VIDEO_JOB_OPTIONS, jobId: video.id },
      );
    });

    return { id: video.id, slug: video.slug, status: VideoStatus.PROCESSING };
  }

  async listOwnVideos(userId: string): Promise<OwnerVideoDto[]> {
    const channel = await this.channelsService.findByUserId(userId);
    if (!channel) throw new ChannelNotFoundException();

    const videos = await this.videos.find({
      where: { channel_id: channel.id },
      order: { created_at: 'DESC' },
    });
    return videos.map((v) => ({
      id: v.id,
      slug: v.slug,
      title: v.title,
      status: v.status,
      sizeBytes: v.size_bytes,
      mimeType: v.mime_type,
      durationSeconds: v.duration_seconds,
      width: v.width,
      height: v.height,
      thumbnailUrl:
        v.status === VideoStatus.READY && v.thumbnail_key
          ? `${videoPath(v.slug)}/thumbnail`
          : null,
      failureReason: v.failure_reason,
      createdAt: v.created_at,
      url: videoPath(v.slug),
    }));
  }

  async getPublicVideo(slug: string): Promise<PublicVideoDto> {
    const v = await this.findReadyBySlug(slug);
    return {
      id: v.id,
      slug: v.slug,
      title: v.title,
      durationSeconds: v.duration_seconds,
      width: v.width,
      height: v.height,
      mimeType: v.mime_type,
      sizeBytes: v.size_bytes,
      metadata: v.metadata,
      createdAt: v.created_at,
      streamUrl: `${videoPath(v.slug)}/stream`,
      downloadUrl: `${videoPath(v.slug)}/download`,
      thumbnailUrl: `${videoPath(v.slug)}/thumbnail`,
    };
  }

  /** Byte-range streaming proxied from storage (phase-03-videos/TD-07). */
  async openStream(
    slug: string,
    rangeHeader: string | undefined,
  ): Promise<VideoStreamResponse> {
    const video = await this.findReadyBySlug(slug);
    const size = await this.storage.getObjectSize(video.storage_key);
    if (size === null) throw new VideoNotFoundException();

    const baseHeaders = {
      'Accept-Ranges': 'bytes',
      'Content-Type': video.mime_type,
    };
    const range = parseRange(rangeHeader, size);
    if (range === UNSATISFIABLE) throw new RangeNotSatisfiableException(size);

    if (range === null) {
      const object = await this.storage.getObjectStream(video.storage_key);
      return {
        statusCode: 200,
        headers: { ...baseHeaders, 'Content-Length': String(size) },
        body: object.body,
      };
    }

    const object = await this.storage.getObjectStream(video.storage_key, range);
    return {
      statusCode: 206,
      headers: {
        ...baseHeaders,
        'Content-Length': String(range.end - range.start + 1),
        'Content-Range': `bytes ${range.start}-${range.end}/${size}`,
      },
      body: object.body,
    };
  }

  /** Presigned attachment URL — storage serves the whole file (phase-03-videos/TD-08). */
  async getDownloadUrl(slug: string): Promise<string> {
    const video = await this.findReadyBySlug(slug);
    return this.storage.presignGetObject(video.storage_key, {
      ttlSeconds: this.config.presignedGetTtlSeconds,
      downloadFileName: video.original_filename,
    });
  }

  async getThumbnailUrl(slug: string): Promise<string> {
    const video = await this.findReadyBySlug(slug);
    if (!video.thumbnail_key) throw new VideoNotFoundException();
    return this.storage.presignGetObject(video.thumbnail_key, {
      ttlSeconds: this.config.presignedGetTtlSeconds,
    });
  }

  private async findReadyBySlug(slug: string): Promise<Video> {
    const video = await this.videos.findOne({
      where: { slug, status: VideoStatus.READY },
    });
    if (!video) throw new VideoNotFoundException();
    return video;
  }

  /** Non-owners get the same 404 as a missing video — drafts never leak. */
  private async findOwnedBySlug(userId: string, slug: string): Promise<Video> {
    const video = await this.videos.findOne({
      where: { slug, channel: { user_id: userId } },
      relations: { channel: true },
    });
    if (!video) throw new VideoNotFoundException();
    return video;
  }

  private async insertDraftWithUniqueSlug(
    fields: Omit<Partial<Video>, 'slug' | 'status'>,
  ): Promise<Video> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.videos.save(
          this.videos.create({
            ...fields,
            slug: generateVideoSlug(),
            status: VideoStatus.DRAFT,
          }),
        );
      } catch (err) {
        if (isSlugUniqueViolation(err) && attempt < MAX_SLUG_ATTEMPTS) continue;
        throw err;
      }
    }
  }
}
