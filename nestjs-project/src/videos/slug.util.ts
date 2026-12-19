import { randomBytes } from 'node:crypto';

export const VIDEO_SLUG_LENGTH = 11;

/** 64 random bits as base64url → 11 URL-safe chars (phase-03-videos/TD-06). */
export function generateVideoSlug(): string {
  return randomBytes(8).toString('base64url');
}
