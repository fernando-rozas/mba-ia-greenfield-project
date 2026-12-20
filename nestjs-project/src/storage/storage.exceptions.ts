/** Raised when CompleteMultipartUpload is rejected because of the provided parts. */
export class MultipartUploadRejectedError extends Error {
  constructor(public readonly reason: string) {
    super(`Multipart upload rejected by storage: ${reason}`);
    this.name = 'MultipartUploadRejectedError';
  }
}
