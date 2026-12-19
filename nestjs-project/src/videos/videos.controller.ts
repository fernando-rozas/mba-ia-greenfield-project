import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Redirect,
  Res,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiOperation,
  ApiProduces,
  ApiResponse,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { Response } from 'express';
import { pipeline } from 'node:stream/promises';
import type { JwtPayload } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Public } from '../auth/decorators/public.decorator';
import { ApiErrorEnvelope } from '../common/openapi/api-error-envelope.dto';
import { CompleteUploadDto } from './dto/complete-upload.dto';
import { InitiateUploadDto } from './dto/initiate-upload.dto';
import {
  PublicVideoDto,
  UploadCompletedDto,
  UploadInitiatedDto,
} from './dto/video-responses.dto';
import { VideosService } from './videos.service';

const errorSchema = { $ref: getSchemaPath(ApiErrorEnvelope) };

// Rate limiting (phase-02-auth/TD-08) targets auth abuse; players issue many Range requests.
@SkipThrottle()
@ApiTags('videos')
@Controller('videos')
export class VideosController {
  constructor(private readonly videosService: VideosService) {}

  @Post()
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Start a video upload',
    description:
      'Pre-registers the video as a draft in the caller channel and returns presigned S3 multipart part URLs. The client PUTs each part directly to storage (the API never receives the file) and then calls the completion endpoint.',
  })
  @ApiResponse({ status: 201, type: UploadInitiatedDto })
  @ApiResponse({
    status: 400,
    description: 'Validation failed or VIDEO_FILE_TOO_LARGE',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 404,
    description: 'CHANNEL_NOT_FOUND',
    schema: errorSchema,
  })
  initiateUpload(
    @CurrentUser() user: JwtPayload,
    @Body() dto: InitiateUploadDto,
  ): Promise<UploadInitiatedDto> {
    return this.videosService.initiateUpload(user.sub, dto);
  }

  @Post(':slug/upload/complete')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Complete a video upload',
    description:
      'Completes the multipart upload with the part ETags, moves the video to processing and enqueues the processing job (duration, metadata, thumbnail).',
  })
  @ApiResponse({ status: 202, type: UploadCompletedDto })
  @ApiResponse({
    status: 400,
    description: 'Validation failed or VIDEO_UPLOAD_INCOMPLETE',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 404,
    description: 'VIDEO_NOT_FOUND (absent or not owned by the caller)',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 409,
    description: 'VIDEO_UPLOAD_ALREADY_COMPLETED',
    schema: errorSchema,
  })
  completeUpload(
    @CurrentUser() user: JwtPayload,
    @Param('slug') slug: string,
    @Body() dto: CompleteUploadDto,
  ): Promise<UploadCompletedDto> {
    return this.videosService.completeUpload(user.sub, slug, dto);
  }

  @Public()
  @Get(':slug')
  @ApiOperation({
    summary: 'Get a video by its unique URL slug',
    description:
      'Returns a ready video. Drafts, processing and failed videos are not public.',
  })
  @ApiResponse({ status: 200, type: PublicVideoDto })
  @ApiResponse({
    status: 404,
    description: 'VIDEO_NOT_FOUND',
    schema: errorSchema,
  })
  getVideo(@Param('slug') slug: string): Promise<PublicVideoDto> {
    return this.videosService.getPublicVideo(slug);
  }

  @Public()
  @Get(':slug/stream')
  @ApiOperation({
    summary: 'Stream a video',
    description:
      'Serves the video with HTTP Range support (206 Partial Content) so players start and seek without downloading the whole file.',
  })
  @ApiHeader({ name: 'Range', required: false, example: 'bytes=0-1048575' })
  @ApiProduces('video/*')
  @ApiResponse({ status: 200, description: 'Full video body' })
  @ApiResponse({ status: 206, description: 'Requested byte range' })
  @ApiResponse({
    status: 404,
    description: 'VIDEO_NOT_FOUND',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 416,
    description: 'RANGE_NOT_SATISFIABLE (Content-Range: bytes */size)',
    schema: errorSchema,
  })
  async stream(
    @Param('slug') slug: string,
    @Headers('range') range: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    const out = await this.videosService.openStream(slug, range);
    res.status(out.statusCode).set(out.headers);
    // A viewer seeking or closing the player aborts the response mid-stream;
    // that is not an application error — just release the storage stream.
    await pipeline(out.body, res).catch(() => out.body.destroy());
  }

  @Public()
  @Get(':slug/download')
  @Redirect(undefined, HttpStatus.FOUND)
  @ApiOperation({
    summary: 'Download a video',
    description:
      'Redirects to a short-lived presigned storage URL that downloads the original file as an attachment.',
  })
  @ApiResponse({ status: 302, description: 'Location: presigned download URL' })
  @ApiResponse({
    status: 404,
    description: 'VIDEO_NOT_FOUND',
    schema: errorSchema,
  })
  async download(@Param('slug') slug: string): Promise<{ url: string }> {
    return { url: await this.videosService.getDownloadUrl(slug) };
  }

  @Public()
  @Get(':slug/thumbnail')
  @Redirect(undefined, HttpStatus.FOUND)
  @ApiOperation({
    summary: 'Get the video thumbnail',
    description:
      'Redirects to a short-lived presigned URL of the generated JPEG thumbnail.',
  })
  @ApiResponse({
    status: 302,
    description: 'Location: presigned thumbnail URL',
  })
  @ApiResponse({
    status: 404,
    description: 'VIDEO_NOT_FOUND',
    schema: errorSchema,
  })
  async thumbnail(@Param('slug') slug: string): Promise<{ url: string }> {
    return { url: await this.videosService.getThumbnailUrl(slug) };
  }
}
