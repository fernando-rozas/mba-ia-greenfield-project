import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { bullRootOptions } from '../config/bull-root.options';
import { configModuleOptions } from '../config/config-module.options';
import databaseConfig from '../config/database.config';
import { typeOrmOptionsFactory } from '../database/typeorm-options.factory';
import { Channel } from '../channels/entities/channel.entity';
import { StorageModule } from '../storage/storage.module';
import { User } from '../users/entities/user.entity';
import { Video } from '../videos/entities/video.entity';
import { FfmpegService } from './ffmpeg.service';
import { VIDEO_PROCESSING_QUEUE } from './video-processing.constants';
import { VideoProcessingProcessor } from './video-processing.processor';
import { VideoProcessingService } from './video-processing.service';

/**
 * Root module of the video-worker process (phase-03-videos/TD-04): no HTTP
 * server, only the queue consumer and what it needs.
 */
@Module({
  imports: [
    ConfigModule.forRoot(configModuleOptions),
    TypeOrmModule.forRootAsync({
      imports: [ConfigModule],
      inject: [databaseConfig.KEY],
      useFactory: typeOrmOptionsFactory,
    }),
    // Video → Channel → User: the relation graph must be registered for TypeORM metadata.
    TypeOrmModule.forFeature([Video, Channel, User]),
    BullModule.forRootAsync(bullRootOptions),
    BullModule.registerQueue({ name: VIDEO_PROCESSING_QUEUE }),
    StorageModule,
  ],
  providers: [FfmpegService, VideoProcessingService, VideoProcessingProcessor],
})
export class WorkerModule {}
