import type { SharedBullAsyncConfiguration } from '@nestjs/bullmq';
import type { ConfigType } from '@nestjs/config';
import queueConfig from './queue.config';

/** Redis connection for BullMQ, shared by the API (producer) and the worker (consumer). */
export const bullRootOptions: SharedBullAsyncConfiguration = {
  inject: [queueConfig.KEY],
  useFactory: (cfg: ConfigType<typeof queueConfig>) => ({
    connection: { host: cfg.host, port: cfg.port },
  }),
};
