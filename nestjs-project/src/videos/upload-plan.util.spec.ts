import { computePartCount, isCompletePartSet } from './upload-plan.util';

const MIB = 1024 * 1024;
const GIB = 1024 * MIB;

describe('computePartCount', () => {
  it('splits 10 GiB in 100 MiB parts into 103 parts', () => {
    expect(computePartCount(10 * GIB, 100 * MIB)).toBe(103);
  });

  it('handles exact multiples and tiny files', () => {
    expect(computePartCount(200 * MIB, 100 * MIB)).toBe(2);
    expect(computePartCount(1, 100 * MIB)).toBe(1);
  });

  it('rejects sizes that would need more than 10,000 parts', () => {
    expect(() => computePartCount(10_001 * 5 * MIB, 5 * MIB)).toThrow(
      RangeError,
    );
  });

  it('rejects non-positive sizes', () => {
    expect(() => computePartCount(0, MIB)).toThrow(RangeError);
  });
});

describe('isCompletePartSet', () => {
  it('accepts 1..n in any order', () => {
    expect(isCompletePartSet([3, 1, 2], 3)).toBe(true);
  });

  it('rejects gaps, duplicates and wrong counts', () => {
    expect(isCompletePartSet([1, 3], 2)).toBe(false);
    expect(isCompletePartSet([1, 1], 2)).toBe(false);
    expect(isCompletePartSet([1, 2], 3)).toBe(false);
  });
});
