import { rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateSampleVideo } from '../test/media';
import { FfmpegService } from './ffmpeg.service';
import { InvalidMediaError } from './media.types';

const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff]);

/** Reads width/height from the first SOF0/SOF2 marker of a JPEG. */
function jpegSize(buf: Buffer): { width: number; height: number } {
  let i = 2;
  while (i < buf.length) {
    const marker = buf[i + 1];
    const length = buf.readUInt16BE(i + 2);
    if (marker === 0xc0 || marker === 0xc2) {
      return {
        height: buf.readUInt16BE(i + 5),
        width: buf.readUInt16BE(i + 7),
      };
    }
    i += 2 + length;
  }
  throw new Error('No SOF marker');
}

describe('FfmpegService (integration — real ffmpeg)', () => {
  const service = new FfmpegService();
  let samplePath: string;
  const textPath = join(tmpdir(), 'not-a-video.txt');

  beforeAll(() => {
    samplePath = generateSampleVideo(3, '640x360');
    writeFileSync(textPath, 'definitely not a video');
  });

  afterAll(() => {
    rmSync(samplePath, { force: true });
    rmSync(textPath, { force: true });
  });

  it('probes duration, dimensions and codecs', async () => {
    const meta = await service.probe(samplePath);

    expect(meta.durationSeconds).toBeCloseTo(3, 0);
    expect(meta.width).toBe(640);
    expect(meta.height).toBe(360);
    expect(meta.videoCodec).toBe('h264');
    expect(meta.audioCodec).toBe('aac');
    expect(meta.frameRate).toBe(25);
    expect(meta.formatName).toContain('mp4');
  });

  it('extracts a 1280px-wide JPEG thumbnail', async () => {
    const jpeg = await service.extractThumbnail(samplePath, 0.3);

    expect(jpeg.subarray(0, 3).equals(JPEG_MAGIC)).toBe(true);
    expect(jpegSize(jpeg)).toEqual({ width: 1280, height: 720 });
  });

  it('rejects a file without a video stream as InvalidMediaError', async () => {
    await expect(service.probe(textPath)).rejects.toBeInstanceOf(
      InvalidMediaError,
    );
  });

  it('places the thumbnail at 10% of the duration, 0 when unknown', () => {
    expect(service.thumbnailOffset(120)).toBe(12);
    expect(service.thumbnailOffset(null)).toBe(0);
    expect(service.thumbnailOffset(0)).toBe(0);
  });
});
