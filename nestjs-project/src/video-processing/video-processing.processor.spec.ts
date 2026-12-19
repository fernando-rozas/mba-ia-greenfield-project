import { Job, UnrecoverableError } from 'bullmq';
import { InvalidMediaError } from './media.types';
import { ProcessVideoJobData } from './video-processing.constants';
import { VideoProcessingProcessor } from './video-processing.processor';

function buildJob(
  attemptsMade: number,
  attempts = 3,
): Job<ProcessVideoJobData> {
  return {
    id: 'video-1',
    data: { videoId: 'video-1' },
    attemptsMade,
    opts: { attempts },
  } as Job<ProcessVideoJobData>;
}

describe('VideoProcessingProcessor (unit)', () => {
  let processing: { process: jest.Mock; markFailed: jest.Mock };
  let processor: VideoProcessingProcessor;

  beforeEach(() => {
    processing = {
      process: jest.fn().mockResolvedValue('ready'),
      markFailed: jest.fn().mockResolvedValue(undefined),
    };
    processor = new VideoProcessingProcessor(processing as never);
  });

  it('delegates the job to VideoProcessingService', async () => {
    await expect(processor.process(buildJob(0))).resolves.toBe('ready');
    expect(processing.process).toHaveBeenCalledWith('video-1');
  });

  it('turns InvalidMediaError into a non-retryable UnrecoverableError', async () => {
    processing.process.mockRejectedValue(new InvalidMediaError('no video'));

    await expect(processor.process(buildJob(0))).rejects.toBeInstanceOf(
      UnrecoverableError,
    );
  });

  it('rethrows transient errors so BullMQ retries them', async () => {
    const transient = new Error('storage timeout');
    processing.process.mockRejectedValue(transient);

    await expect(processor.process(buildJob(0))).rejects.toBe(transient);
  });

  it('does not mark the video failed while attempts remain', async () => {
    await processor.onFailed(buildJob(1), new Error('storage timeout'));

    expect(processing.markFailed).not.toHaveBeenCalled();
  });

  it('marks the video failed after the last attempt', async () => {
    await processor.onFailed(buildJob(3), new Error('storage timeout'));

    expect(processing.markFailed).toHaveBeenCalledWith(
      'video-1',
      'storage timeout',
    );
  });

  it('marks the video failed immediately on an unrecoverable error', async () => {
    await processor.onFailed(buildJob(1), new UnrecoverableError('no video'));

    expect(processing.markFailed).toHaveBeenCalledWith('video-1', 'no video');
  });
});
