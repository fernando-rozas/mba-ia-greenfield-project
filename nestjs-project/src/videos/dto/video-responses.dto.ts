import { ApiProperty } from '@nestjs/swagger';
import { VideoStatus } from '../video-status.enum';

const SLUG_EXAMPLE = 'dQw4w9WgXcQ';

export class PresignedPartDto {
  @ApiProperty({ example: 1, description: '1-based part number' })
  partNumber: number;

  @ApiProperty({
    description:
      'Presigned storage URL — PUT the part bytes here and keep the ETag response header',
  })
  url: string;
}

export class UploadSessionDto {
  @ApiProperty({ description: 'S3 multipart upload id' })
  uploadId: string;

  @ApiProperty({
    example: 104857600,
    description: 'Bytes per part (last part may be smaller)',
  })
  partSize: number;

  @ApiProperty({ example: 103 })
  partCount: number;

  @ApiProperty({
    format: 'date-time',
    description: 'When the part URLs expire',
  })
  expiresAt: string;

  @ApiProperty({ type: [PresignedPartDto] })
  parts: PresignedPartDto[];
}

export class UploadInitiatedDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({
    example: SLUG_EXAMPLE,
    description: 'Unique public identifier of the video',
  })
  slug: string;

  @ApiProperty()
  title: string;

  @ApiProperty({ enum: VideoStatus, example: VideoStatus.DRAFT })
  status: VideoStatus;

  @ApiProperty({
    example: `/videos/${SLUG_EXAMPLE}`,
    description: 'Unique public path of the video',
  })
  url: string;

  @ApiProperty({ type: UploadSessionDto })
  upload: UploadSessionDto;
}

export class UploadCompletedDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ example: SLUG_EXAMPLE })
  slug: string;

  @ApiProperty({ enum: VideoStatus, example: VideoStatus.PROCESSING })
  status: VideoStatus;
}

export class VideoMetadataDto {
  @ApiProperty({
    type: String,
    nullable: true,
    example: 'mov,mp4,m4a,3gp,3g2,mj2',
  })
  formatName: string | null;

  @ApiProperty({ type: Number, nullable: true, example: 2500000 })
  bitRate: number | null;

  @ApiProperty({ type: String, nullable: true, example: 'h264' })
  videoCodec: string | null;

  @ApiProperty({ type: String, nullable: true, example: 'aac' })
  audioCodec: string | null;

  @ApiProperty({ type: Number, nullable: true, example: 25 })
  frameRate: number | null;
}

export class OwnerVideoDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ example: SLUG_EXAMPLE })
  slug: string;

  @ApiProperty()
  title: string;

  @ApiProperty({ enum: VideoStatus })
  status: VideoStatus;

  @ApiProperty({ example: 10737418240 })
  sizeBytes: number;

  @ApiProperty({ example: 'video/mp4' })
  mimeType: string;

  @ApiProperty({ type: Number, nullable: true, example: 63.5 })
  durationSeconds: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 1920 })
  width: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 1080 })
  height: number | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: `/videos/${SLUG_EXAMPLE}/thumbnail`,
  })
  thumbnailUrl: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Set when status is failed',
  })
  failureReason: string | null;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt: Date;

  @ApiProperty({ example: `/videos/${SLUG_EXAMPLE}` })
  url: string;
}

export class PublicVideoDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ example: SLUG_EXAMPLE })
  slug: string;

  @ApiProperty()
  title: string;

  @ApiProperty({ type: Number, nullable: true, example: 63.5 })
  durationSeconds: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 1920 })
  width: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 1080 })
  height: number | null;

  @ApiProperty({ example: 'video/mp4' })
  mimeType: string;

  @ApiProperty({ example: 10737418240 })
  sizeBytes: number;

  @ApiProperty({ type: VideoMetadataDto, nullable: true })
  metadata: VideoMetadataDto | null;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt: Date;

  @ApiProperty({ example: `/videos/${SLUG_EXAMPLE}/stream` })
  streamUrl: string;

  @ApiProperty({ example: `/videos/${SLUG_EXAMPLE}/download` })
  downloadUrl: string;

  @ApiProperty({ example: `/videos/${SLUG_EXAMPLE}/thumbnail` })
  thumbnailUrl: string;
}
