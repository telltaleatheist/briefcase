import { adjacentStart, fasterSpeed, formatSpeed, slowerSpeed, speedSegments } from './transport';

describe('Scout transport', () => {
  it('shows 1×, 1.5× and 2×, and the current speed among them when it is another', () => {
    expect(speedSegments(1)).toEqual([1, 1.5, 2]);
    expect(speedSegments(2)).toEqual([1, 1.5, 2]);
    expect(speedSegments(0.5)).toEqual([0.5, 1, 1.5, 2]);
    expect(speedSegments(3)).toEqual([1, 1.5, 2, 3]);
  });

  it('writes a speed with a times sign', () => {
    expect(formatSpeed(1)).toBe('1×');
    expect(formatSpeed(1.5)).toBe('1.5×');
    expect(formatSpeed(0.25)).toBe('0.25×');
  });

  it('steps J and L through every speed, stopping at the ends', () => {
    expect(fasterSpeed(1)).toBe(1.5);
    expect(fasterSpeed(4)).toBe(4);
    expect(slowerSpeed(1)).toBe(0.75);
    expect(slowerSpeed(0.25)).toBe(0.25);
  });

  describe('Previous and Next', () => {
    const starts = [62, 10, 35, 150];

    it('Next goes to the next highlight start after the playhead', () => {
      expect(adjacentStart(starts, 0, 1)).toBe(10);
      expect(adjacentStart(starts, 35, 1)).toBe(62);
      expect(adjacentStart(starts, 150, 1)).toBeNull();
    });

    it('Previous goes to the start before, or the one before that just after a start', () => {
      expect(adjacentStart(starts, 100, -1)).toBe(62);
      expect(adjacentStart(starts, 62.2, -1)).toBe(35);
      expect(adjacentStart(starts, 63, -1)).toBe(62);
      expect(adjacentStart(starts, 10, -1)).toBeNull();
    });

    it('has nowhere to go without highlights', () => {
      expect(adjacentStart([], 5, 1)).toBeNull();
      expect(adjacentStart([], 5, -1)).toBeNull();
    });
  });
});
