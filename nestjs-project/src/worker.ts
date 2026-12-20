import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { WorkerModule } from './video-processing/worker.module';

/** Entrypoint of the `video-worker` Compose service (`npm run start:worker`). */
async function bootstrap(): Promise<void> {
  const app = await NestFactory.createApplicationContext(WorkerModule);
  app.enableShutdownHooks();
  Logger.log('Video worker consuming the video-processing queue', 'Worker');
}
void bootstrap();
