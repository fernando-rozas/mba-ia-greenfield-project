import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { VideoStatus } from '../video-status.enum';

export class PresignedPartDto {
  partNumber: number;
  /** Presigned URL — PUT the part bytes here and keep the ETag response header. */
  url: string;
}

export class UploadSessionDto {
  uploadId: string;
  partSize: number;
  partCount: number;
  expiresAt: string;
  parts: PresignedPartDto[];
}

export class UploadInitiatedDto {
  id: string;
  slug: string;
  title: string;
  @ApiProperty({ enum: VideoStatus, example: VideoStatus.DRAFT })
  status: VideoStatus;
  /** Unique public path of the video. */
  url: string;
  upload: UploadSessionDto;
}

export class UploadCompletedDto {
  id: string;
  slug: string;
  @ApiProperty({ enum: VideoStatus, example: VideoStatus.PROCESSING })
  status: VideoStatus;
}

export class VideoMetadataDto {
  formatName: string | null;
  bitRate: number | null;
  videoCodec: string | null;
  audioCodec: string | null;
  frameRate: number | null;
}

export class OwnerVideoDto {
  id: string;
  slug: string;
  title: string;
  @ApiProperty({ enum: VideoStatus })
  status: VideoStatus;
  sizeBytes: number;
  mimeType: string;
  @ApiPropertyOptional({ type: Number, nullable: true })
  durationSeconds: number | null;
  @ApiPropertyOptional({ type: Number, nullable: true })
  width: number | null;
  @ApiPropertyOptional({ type: Number, nullable: true })
  height: number | null;
  @ApiPropertyOptional({ type: String, nullable: true })
  thumbnailUrl: string | null;
  @ApiPropertyOptional({ type: String, nullable: true })
  failureReason: string | null;
  createdAt: Date;
  url: string;
}

export class PublicVideoDto {
  id: string;
  slug: string;
  title: string;
  @ApiProperty({ type: Number, nullable: true })
  durationSeconds: number | null;
  @ApiProperty({ type: Number, nullable: true })
  width: number | null;
  @ApiProperty({ type: Number, nullable: true })
  height: number | null;
  mimeType: string;
  sizeBytes: number;
  @ApiProperty({ type: VideoMetadataDto, nullable: true })
  metadata: VideoMetadataDto | null;
  createdAt: Date;
  streamUrl: string;
  downloadUrl: string;
  thumbnailUrl: string;
}
