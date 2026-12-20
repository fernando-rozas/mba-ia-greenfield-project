/** S3 hard limit on the number of parts of a multipart upload. */
export const MAX_MULTIPART_PARTS = 10_000;

export function computePartCount(fileSize: number, partSize: number): number {
  if (!Number.isInteger(fileSize) || fileSize < 1) {
    throw new RangeError('fileSize must be a positive integer');
  }
  const count = Math.ceil(fileSize / partSize);
  if (count > MAX_MULTIPART_PARTS) {
    throw new RangeError(
      `fileSize needs ${count} parts; the maximum is ${MAX_MULTIPART_PARTS}`,
    );
  }
  return count;
}

/** True when part numbers are exactly 1..expected (any order, no duplicates). */
export function isCompletePartSet(
  partNumbers: number[],
  expected: number,
): boolean {
  if (partNumbers.length !== expected) return false;
  const unique = new Set(partNumbers);
  if (unique.size !== expected) return false;
  for (let n = 1; n <= expected; n++) if (!unique.has(n)) return false;
  return true;
}
