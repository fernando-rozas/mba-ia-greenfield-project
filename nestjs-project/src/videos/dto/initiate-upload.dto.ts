import {
  IsInt,
  IsString,
  Matches,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export class InitiateUploadDto {
  /** Video title shown to viewers. */
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  title: string;

  /** Original file name, used as the download file name. */
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  fileName: string;

  /** File size in bytes (max VIDEO_MAX_UPLOAD_BYTES, 10 GiB by default). */
  @IsInt()
  @Min(1)
  fileSize: number;

  /** Video MIME type, e.g. video/mp4. */
  @IsString()
  @MaxLength(100)
  @Matches(/^video\/[\w.+-]+$/, { message: 'mimeType must be a video/* type' })
  mimeType: string;
}
