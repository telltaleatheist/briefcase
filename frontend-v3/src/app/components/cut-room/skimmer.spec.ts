import { SKIM_MAX_RATE, SKIM_MIN_RATE, SKIM_REST_MS, skimMoved, skimStep } from './skimmer';

describe('Cut Room skimmer', () => {
  /** The pointer moving steadily: `speed` timeline seconds per second, one move every 16 ms. */
  const moving = (from: number, speed: number, moves = 6) => {
    let m = skimMoved(null, from, 0);
    for (let i = 1; i <= moves; i++) m = skimMoved(m, from + speed * i * 0.016, i * 16);
    return m;
  };

  it('reads the pointer speed, and starts it over after a pause', () => {
    expect(moving(10, 1).speed).toBeCloseTo(1, 1);
    expect(skimMoved(moving(10, 1), 12, 96 + 400).speed).toBe(0);
  });

  it('moving forward, the video plays at the pointer speed, leaning toward the pointer', () => {
    const m = moving(10, 1);
    const at = m.at;
    expect(skimStep(m, m.target, at)).toEqual({ kind: 'play', rate: jasmine.any(Number) as unknown as number });
    const level = skimStep(m, m.target, at) as { rate: number };
    const behind = skimStep(m, m.target - 0.2, at) as { rate: number };
    expect(level.rate).toBeCloseTo(m.speed, 5);
    expect(behind.rate).toBeGreaterThan(level.rate);
  });

  it('the rate stays where the video plays sound', () => {
    expect((skimStep(moving(10, 0.05), 10.004, 96) as { rate: number }).rate).toBe(SKIM_MIN_RATE);
    const fast = moving(10, 3.9);
    expect((skimStep(fast, fast.target - 0.3, fast.at) as { rate: number }).rate).toBe(SKIM_MAX_RATE);
  });

  it('a little ahead of the pointer, the video holds for it', () => {
    const m = moving(10, 1);
    expect(skimStep(m, m.target + 0.1, m.at)).toEqual({ kind: 'hold' });
  });

  it('moving back, too far to play to, or on another video: one seek to the pointer', () => {
    const back = moving(10, -1);
    expect(skimStep(back, back.target + 0.02, back.at)).toEqual({ kind: 'seek', time: back.target });
    const m = moving(10, 1);
    expect(skimStep(m, m.target - 5, m.at)).toEqual({ kind: 'seek', time: m.target });
    expect(skimStep(m, null, m.at)).toEqual({ kind: 'seek', time: m.target });
  });

  it('the pointer at rest: the frame settles under it', () => {
    const m = moving(10, 1);
    expect(skimStep(m, m.target + 0.03, m.at + SKIM_REST_MS + 1)).toEqual({ kind: 'rest', time: m.target });
  });
});
