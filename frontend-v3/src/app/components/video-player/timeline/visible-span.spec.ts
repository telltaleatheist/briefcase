import { visibleSpan } from './visible-span';

describe('visibleSpan', () => {
  const DURATION = 1000;

  it('places a span by its video time at full zoom', () => {
    expect(visibleSpan(100, 300, DURATION, { level: 1, offset: 0 })).toEqual({ left: 10, width: 20, clippedLeft: false, clippedRight: false });
  });

  it('stays put in video time as the view scrolls: the part off the left is cut, not slid along', () => {
    // 4x zoom shows 250 s. Scrolled to 200 s, a 100-300 s highlight keeps only its 200-300 s part.
    const span = visibleSpan(100, 300, DURATION, { level: 4, offset: 200 })!;
    expect(span.left).toBe(0);
    expect(span.width).toBeCloseTo(40); // 100 s of 250 s, not the whole 200 s
    expect(span.clippedLeft).toBeTrue();
    expect(span.clippedRight).toBeFalse();

    // Its end (300 s) is where the ruler says 300 s is, at either scroll position.
    const before = visibleSpan(100, 300, DURATION, { level: 4, offset: 150 })!;
    expect(before.left + before.width).toBeCloseTo(((300 - 150) / 250) * 100);
    expect(span.left + span.width).toBeCloseTo(((300 - 200) / 250) * 100);
  });

  it('cuts the part past the right edge', () => {
    const span = visibleSpan(900, 1000, DURATION, { level: 4, offset: 700 })!;
    expect(span.left).toBeCloseTo(80);
    expect(span.width).toBeCloseTo(20);
    expect(span.clippedRight).toBeTrue();
  });

  it('is null when the span is wholly out of view, or there is no window', () => {
    expect(visibleSpan(100, 300, DURATION, { level: 4, offset: 500 })).toBeNull();
    expect(visibleSpan(800, 900, DURATION, { level: 4, offset: 0 })).toBeNull();
    expect(visibleSpan(1, 2, 0, { level: 1, offset: 0 })).toBeNull();
  });
});
