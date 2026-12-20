import type { VideoMetadata } from '../videos/entities/video.entity';

export interface MediaMetadata extends VideoMetadata {
  durationSeconds: number | null;
  width: number;
  height: number;
}

/** The input is not a decodable video (no video stream, unreadable container). Not retryable. */
export class InvalidMediaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidMediaError';
  }
}
