import { formatHms, formatSpanLength } from './format';

describe('formatHms', () => {
  it('always shows hours, minutes and seconds with leading zeros', () => {
    expect(formatHms(0)).toBe('00:00:00');
    expect(formatHms(332.45)).toBe('00:05:32');
    expect(formatHms(3725)).toBe('01:02:05');
    expect(formatHms(36000 + 59)).toBe('10:00:59');
  });

  it('reads negative and non-finite as zero', () => {
    expect(formatHms(-3)).toBe('00:00:00');
    expect(formatHms(NaN)).toBe('00:00:00');
    expect(formatHms(Infinity)).toBe('00:00:00');
  });
});

describe('formatSpanLength', () => {
  it('is the length of the range as printed', () => {
    expect(formatSpanLength(176, 299)).toBe('00:02:03');
    // 176.7 s - 299.2 s prints as 00:02:56 - 00:04:59, so its length reads 00:02:03 too.
    expect(formatSpanLength(176.7, 299.2)).toBe('00:02:03');
    expect(formatSpanLength(0, 3725)).toBe('01:02:05');
  });

  it('is zero for a point and never negative', () => {
    expect(formatSpanLength(42, 42)).toBe('00:00:00');
    expect(formatSpanLength(50, 40)).toBe('00:00:00');
  });
});
