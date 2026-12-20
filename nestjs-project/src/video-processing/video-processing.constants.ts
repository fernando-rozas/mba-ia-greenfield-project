import type { JobsOptions } from 'bullmq';

/** Queue contract shared by the producer (API) and the consumer (video-worker). */
export const VIDEO_PROCESSING_QUEUE = 'video-processing';
export const PROCESS_VIDEO_JOB = 'process-video';

export interface ProcessVideoJobData {
  videoId: string;
}

/** phase-03-videos/TD-09: 3 attempts, exponential backoff from 5 s; jobId = videoId (dedupe). */
export const PROCESS_VIDEO_JOB_OPTIONS: JobsOptions = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 5000 },
  removeOnComplete: true,
  removeOnFail: false,
};

/** BullMQ key prefix used by tests that inspect queue state, invisible to the running worker (AMB-2). */
export const TEST_QUEUE_PREFIX = 'streamtube-test';
