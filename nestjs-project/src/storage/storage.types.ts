import type { Readable } from 'node:stream';

export interface PresignedPart {
  partNumber: number;
  url: string;
}

export interface CompletedPart {
  partNumber: number;
  etag: string;
}

export interface ByteRange {
  start: number;
  end: number;
}

export interface ObjectStream {
  body: Readable;
  contentLength: number;
  contentRange?: string;
}

export interface PresignGetOptions {
  ttlSeconds: number;
  /** Forces `Content-Disposition: attachment` with this file name. */
  downloadFileName?: string;
  /** Sign against the internal endpoint (for in-network consumers such as FFmpeg in the worker). */
  internal?: boolean;
}
