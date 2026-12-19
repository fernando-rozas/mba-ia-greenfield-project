import { Controller, Get } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { JwtPayload } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ApiErrorEnvelope } from '../common/openapi/api-error-envelope.dto';
import { OwnerVideoDto } from './dto/video-responses.dto';
import { VideosService } from './videos.service';

@SkipThrottle()
@ApiTags('channels')
@Controller('channels/me/videos')
export class ChannelVideosController {
  constructor(private readonly videosService: VideosService) {}

  @Get()
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: "List the caller channel's videos",
    description:
      'Returns every video of the authenticated user channel in any status (draft, processing, ready, failed), newest first.',
  })
  @ApiResponse({ status: 200, type: [OwnerVideoDto] })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'CHANNEL_NOT_FOUND',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  list(@CurrentUser() user: JwtPayload): Promise<OwnerVideoDto[]> {
    return this.videosService.listOwnVideos(user.sub);
  }
}
