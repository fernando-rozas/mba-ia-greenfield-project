import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../../src/app.module';
import { DomainExceptionFilter } from '../../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../../src/common/filters/validation-exception.filter';
import { User } from '../../src/users/entities/user.entity';

/** Boots AppModule with the same global pipes/filters as main.ts. */
export async function createE2eApp(): Promise<INestApplication<App>> {
  const moduleFixture = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();
  const app = moduleFixture.createNestApplication<INestApplication<App>>();
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  app.useGlobalFilters(
    new DomainExceptionFilter(),
    new ValidationExceptionFilter(),
  );
  await app.init();
  return app;
}

/** Registers a user, confirms it directly in the DB and returns an access token. */
export async function registerAndLogin(
  app: INestApplication<App>,
  email: string,
  password = 'password123',
): Promise<string> {
  // Auth routes are rate limited (phase-02-auth/TD-08); e2e setups log in many users.
  app.get<ThrottlerStorageService>(ThrottlerStorage).storage.clear();
  const server = app.getHttpServer();
  await request(server).post('/auth/register').send({ email, password });
  await app
    .get(DataSource)
    .getRepository(User)
    .update({ email }, { is_confirmed: true });
  const res = await request(server)
    .post('/auth/login')
    .send({ email, password });
  return (res.body as { access_token: string }).access_token;
}

export interface UploadSessionBody {
  id: string;
  slug: string;
  status: string;
  url: string;
  upload: {
    uploadId: string;
    partSize: number;
    partCount: number;
    expiresAt: string;
    parts: { partNumber: number; url: string }[];
  };
}

/** Plays the client role of TD-02: PUT each slice to its presigned URL, collect ETags. */
export async function uploadParts(
  session: UploadSessionBody,
  data: Buffer,
): Promise<{ partNumber: number; etag: string }[]> {
  const { partSize, parts } = session.upload;
  const out: { partNumber: number; etag: string }[] = [];
  for (const part of parts) {
    const start = (part.partNumber - 1) * partSize;
    const res = await fetch(part.url, {
      method: 'PUT',
      body: new Uint8Array(data.subarray(start, start + partSize)),
    });
    if (res.status !== 200) {
      throw new Error(`Part ${part.partNumber} upload failed: ${res.status}`);
    }
    out.push({ partNumber: part.partNumber, etag: res.headers.get('etag')! });
  }
  return out;
}

/** Domain error code of an error response (`{ statusCode, error, message }`). */
export function errorCode(res: request.Response): string {
  return (res.body as { error: string }).error;
}
