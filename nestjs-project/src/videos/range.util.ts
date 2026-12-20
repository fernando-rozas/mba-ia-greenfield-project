export interface ResolvedRange {
  start: number;
  end: number;
}

export const UNSATISFIABLE = 'unsatisfiable' as const;

/**
 * Resolves a single `Range: bytes=...` header against an object size
 * (RFC 9110 §14). Returns null when the header must be ignored (absent,
 * malformed, non-bytes unit or multiple ranges → serve the full body).
 */
export function parseRange(
  header: string | undefined,
  size: number,
): ResolvedRange | null | typeof UNSATISFIABLE {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return null;
  const [, rawStart, rawEnd] = match;
  if (rawStart === '' && rawEnd === '') return null;

  if (rawStart === '') {
    const suffix = Number(rawEnd);
    if (suffix === 0 || size === 0) return UNSATISFIABLE;
    return { start: Math.max(size - suffix, 0), end: size - 1 };
  }

  const start = Number(rawStart);
  const end = rawEnd === '' ? size - 1 : Math.min(Number(rawEnd), size - 1);
  if (rawEnd !== '' && Number(rawEnd) < start) return null;
  if (start >= size) return UNSATISFIABLE;
  return { start, end };
}
