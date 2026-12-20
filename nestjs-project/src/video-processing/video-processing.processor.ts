import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job, UnrecoverableError } from 'bullmq';
import { InvalidMediaError } from './media.types';
import {
  ProcessVideoJobData,
  VIDEO_PROCESSING_QUEUE,
} from './video-processing.constants';
import {
  ProcessOutcome,
  VideoProcessingService,
} from './video-processing.service';

/** BullMQ consumer — registered only in WorkerModule (video-worker container). */
@Processor(VIDEO_PROCESSING_QUEUE)
export class VideoProcessingProcessor extends WorkerHost {
  private readonly logger = new Logger(VideoProcessingProcessor.name);

  constructor(private readonly processing: VideoProcessingService) {
    super();
  }

  async process(job: Job<ProcessVideoJobData>): Promise<ProcessOutcome> {
    try {
      return await this.processing.process(job.data.videoId);
    } catch (err) {
      // A file FFmpeg cannot decode will not get better on retry.
      if (err instanceof InvalidMediaError) {
        throw new UnrecoverableError(err.message);
      }
      throw err;
    }
  }

  @OnWorkerEvent('failed')
  async onFailed(
    job: Job<ProcessVideoJobData> | undefined,
    error: Error,
  ): Promise<void> {
    if (!job) return;
    const maxAttempts = job.opts.attempts ?? 1;
    const isFinal =
      error instanceof UnrecoverableError ||
      error.name === 'UnrecoverableError' ||
      job.attemptsMade >= maxAttempts;
    this.logger.warn(
      `Job ${job.id} for video ${job.data.videoId} failed (attempt ${job.attemptsMade}/${maxAttempts}${isFinal ? ', final' : ''}): ${error.message}`,
    );
    if (isFinal) {
      await this.processing.markFailed(job.data.videoId, error.message);
    }
  }
}
