import { S3Client } from '@aws-sdk/client-s3';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import storageConfig from '../config/storage.config';
import { S3_CLIENT, S3_SIGNING_CLIENT } from './storage.constants';
import { StorageModule } from './storage.module';
import { StorageService } from './storage.service';

describe('StorageModule', () => {
  it('compiles and resolves both S3 clients and the StorageService', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
        StorageModule,
      ],
    }).compile();

    expect(moduleRef.get(StorageService)).toBeInstanceOf(StorageService);
    const internal = moduleRef.get<S3Client>(S3_CLIENT, { strict: false });
    const signing = moduleRef.get<S3Client>(S3_SIGNING_CLIENT, {
      strict: false,
    });
    expect(internal).toBeInstanceOf(S3Client);
    expect(internal).not.toBe(signing);
    await moduleRef.close();
  });
});
