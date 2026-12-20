/** Client for server-side calls, bound to S3_ENDPOINT (Compose service name). */
export const S3_CLIENT = Symbol('S3_CLIENT');
/** Client used only to sign URLs handed to external callers (S3_PUBLIC_ENDPOINT). */
export const S3_SIGNING_CLIENT = Symbol('S3_SIGNING_CLIENT');

export const videoObjectKey = (videoId: string): string =>
  `videos/${videoId}/original`;

export const thumbnailObjectKey = (videoId: string): string =>
  `thumbnails/${videoId}.jpg`;
