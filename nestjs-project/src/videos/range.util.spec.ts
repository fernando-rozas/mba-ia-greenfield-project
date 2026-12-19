import { parseRange, UNSATISFIABLE } from './range.util';

describe('parseRange', () => {
  const size = 1000;

  it('resolves a closed range', () => {
    expect(parseRange('bytes=0-99', size)).toEqual({ start: 0, end: 99 });
  });

  it('resolves an open-ended range to the last byte', () => {
    expect(parseRange('bytes=900-', size)).toEqual({ start: 900, end: 999 });
  });

  it('resolves a suffix range', () => {
    expect(parseRange('bytes=-100', size)).toEqual({ start: 900, end: 999 });
    expect(parseRange('bytes=-5000', size)).toEqual({ start: 0, end: 999 });
  });

  it('clamps an end beyond the object', () => {
    expect(parseRange('bytes=500-5000', size)).toEqual({
      start: 500,
      end: 999,
    });
  });

  it('ignores absent, malformed, inverted and multi-range headers', () => {
    expect(parseRange(undefined, size)).toBeNull();
    expect(parseRange('items=0-1', size)).toBeNull();
    expect(parseRange('bytes=abc', size)).toBeNull();
    expect(parseRange('bytes=50-10', size)).toBeNull();
    expect(parseRange('bytes=0-1,5-9', size)).toBeNull();
  });

  it('flags a start beyond the object as unsatisfiable', () => {
    expect(parseRange('bytes=1000-', size)).toBe(UNSATISFIABLE);
    expect(parseRange('bytes=-0', size)).toBe(UNSATISFIABLE);
  });
});
