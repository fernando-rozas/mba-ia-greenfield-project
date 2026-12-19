import { Injectable } from '@nestjs/common';
import { spawn } from 'node:child_process';
import { InvalidMediaError, MediaMetadata } from './media.types';

const THUMBNAIL_WIDTH = 1280;
const THUMBNAIL_POSITION_RATIO = 0.1;
const MAX_STDERR_CHARS = 2000;

interface ProbeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  avg_frame_rate?: string;
}

interface ProbeOutput {
  streams?: ProbeStream[];
  format?: { format_name?: string; duration?: string; bit_rate?: string };
}

interface ProcessResult {
  code: number | null;
  stdout: Buffer;
  stderr: string;
}

function run(cmd: string, args: string[]): Promise<ProcessResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const out: Buffer[] = [];
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < MAX_STDERR_CHARS) stderr += chunk.toString();
    });
    child.on('error', reject);
    child.on('close', (code) =>
      resolve({ code, stdout: Buffer.concat(out), stderr: stderr.trim() }),
    );
  });
}

function toNumber(value: string | undefined): number | null {
  if (value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function parseFrameRate(rate: string | undefined): number | null {
  if (!rate) return null;
  const [num, den] = rate.split('/').map(Number);
  if (!den || !Number.isFinite(num)) return null;
  return Math.round((num / den) * 1000) / 1000;
}

/**
 * Thin wrapper over the ffprobe/ffmpeg binaries (phase-03-videos/TD-05).
 * `input` may be a local path or an HTTP(S) URL — FFmpeg seeks remote
 * objects with Range requests, so large files are never fully downloaded.
 */
@Injectable()
export class FfmpegService {
  async probe(input: string): Promise<MediaMetadata> {
    const result = await run('ffprobe', [
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      input,
    ]);
    if (result.code !== 0) {
      throw new InvalidMediaError(
        `ffprobe failed (exit ${result.code}): ${result.stderr || 'unknown error'}`,
      );
    }

    const parsed = JSON.parse(result.stdout.toString() || '{}') as ProbeOutput;
    const streams = parsed.streams ?? [];
    const video = streams.find((s) => s.codec_type === 'video');
    if (!video?.width || !video.height) {
      throw new InvalidMediaError('No video stream found in the uploaded file');
    }
    const audio = streams.find((s) => s.codec_type === 'audio');

    return {
      durationSeconds: toNumber(parsed.format?.duration),
      width: video.width,
      height: video.height,
      formatName: parsed.format?.format_name ?? null,
      bitRate: toNumber(parsed.format?.bit_rate),
      videoCodec: video.codec_name ?? null,
      audioCodec: audio?.codec_name ?? null,
      frameRate: parseFrameRate(video.avg_frame_rate),
    };
  }

  /** Position of the thumbnail frame: 10% of the duration, 0 when unknown. */
  thumbnailOffset(durationSeconds: number | null): number {
    if (!durationSeconds || durationSeconds <= 0) return 0;
    return Math.round(durationSeconds * THUMBNAIL_POSITION_RATIO * 1000) / 1000;
  }

  async extractThumbnail(input: string, atSeconds: number): Promise<Buffer> {
    const result = await run('ffmpeg', [
      '-v',
      'error',
      '-ss',
      String(atSeconds),
      '-i',
      input,
      '-frames:v',
      '1',
      '-vf',
      `scale=${THUMBNAIL_WIDTH}:-2`,
      '-f',
      'image2',
      '-c:v',
      'mjpeg',
      'pipe:1',
    ]);
    if (result.code !== 0 || result.stdout.length === 0) {
      throw new InvalidMediaError(
        `ffmpeg could not extract a thumbnail (exit ${result.code}): ${result.stderr || 'empty output'}`,
      );
    }
    return result.stdout;
  }
}
