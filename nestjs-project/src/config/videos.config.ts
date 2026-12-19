import { registerAs } from '@nestjs/config';

const GIB = 1024 * 1024 * 1024;
const MIB = 1024 * 1024;

export default registerAs('videos', () => ({
  maxUploadBytes: Number(process.env.VIDEO_MAX_UPLOAD_BYTES ?? 10 * GIB),
  uploadPartSizeBytes: Number(
    process.env.VIDEO_UPLOAD_PART_SIZE_BYTES ?? 100 * MIB,
  ),
  uploadUrlTtlSeconds: Number(
    process.env.VIDEO_UPLOAD_URL_TTL_SECONDS ?? 12 * 60 * 60,
  ),
  presignedGetTtlSeconds: Number(
    process.env.VIDEO_PRESIGNED_GET_TTL_SECONDS ?? 60 * 60,
  ),
}));
