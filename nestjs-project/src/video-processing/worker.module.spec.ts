import { getQueueToken } from '@nestjs/bullmq';
import { Test } from '@nestjs/testing';
import { Queue } from 'bullmq';
import { VIDEO_PROCESSING_QUEUE } from './video-processing.constants';
import { VideoProcessingProcessor } from './video-processing.processor';
import { VideoProcessingService } from './video-processing.service';
import { WorkerModule } from './worker.module';

describe('WorkerModule', () => {
  it('compiles with the processor, its services and the queue', async () => {
    // compile() does not run onModuleInit, so no BullMQ Worker starts consuming here.
    const moduleRef = await Test.createTestingModule({
      imports: [WorkerModule],
    }).compile();

    expect(moduleRef.get(VideoProcessingProcessor)).toBeDefined();
    expect(moduleRef.get(VideoProcessingService)).toBeDefined();
    expect(
      moduleRef.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE)),
    ).toBeInstanceOf(Queue);
    await moduleRef.close();
  });
});
