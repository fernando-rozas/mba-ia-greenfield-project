import { BullModule, getQueueToken } from '@nestjs/bullmq';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Queue } from 'bullmq';
import { bullRootOptions } from '../config/bull-root.options';
import { configModuleOptions } from '../config/config-module.options';
import databaseConfig from '../config/database.config';
import { typeOrmOptionsFactory } from '../database/typeorm-options.factory';
import { User } from '../users/entities/user.entity';
import { VIDEO_PROCESSING_QUEUE } from '../video-processing/video-processing.constants';
import { VideosModule } from './videos.module';
import { VideosService } from './videos.service';

describe('VideosModule', () => {
  it('compiles with repositories, storage, channels and the processing queue', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot(configModuleOptions),
        TypeOrmModule.forRootAsync({
          inject: [databaseConfig.KEY],
          useFactory: typeOrmOptionsFactory,
        }),
        // In AppModule, User is registered by UsersModule (Channel#user relation).
        TypeOrmModule.forFeature([User]),
        BullModule.forRootAsync(bullRootOptions),
        VideosModule,
      ],
    }).compile();

    expect(moduleRef.get(VideosService)).toBeInstanceOf(VideosService);
    expect(
      moduleRef.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE)),
    ).toBeInstanceOf(Queue);
    await moduleRef.close();
  });
});
