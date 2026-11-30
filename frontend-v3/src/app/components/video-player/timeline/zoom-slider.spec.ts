import { ZOOM_SLIDER_MAX, ZOOM_STEP, offsetAbout, wheelPanSeconds, wheelZoomFactor, zoomLevelAt, zoomSliderPos } from './zoom-slider';

describe('Scout zoom slider', () => {
  const max = 960; // a 240 s video, a quarter second across all the way in

  it('runs from the whole video to all the way in', () => {
    expect(zoomLevelAt(0, max)).toBe(1);
    expect(zoomLevelAt(ZOOM_SLIDER_MAX, max)).toBeCloseTo(max, 6);
  });

  it('is logarithmic: halfway is the square root of all the way in', () => {
    expect(zoomLevelAt(ZOOM_SLIDER_MAX / 2, max)).toBeCloseTo(Math.sqrt(max), 6);
  });

  it('puts the slider back where a level came from', () => {
    for (const pos of [0, 137, 500, 999, 1000]) {
      expect(zoomSliderPos(zoomLevelAt(pos, max), max)).toBe(pos);
    }
    expect(zoomSliderPos(1, max)).toBe(0);
    expect(zoomSliderPos(5000, max)).toBe(ZOOM_SLIDER_MAX);
  });

  it('cannot zoom a video too short to zoom', () => {
    expect(zoomLevelAt(700, 1)).toBe(1);
    expect(zoomSliderPos(1, 1)).toBe(0);
  });

  it('keeps the anchor where it is on screen, inside the video', () => {
    // 240 s at 4x: 60 s across; the playhead at 100 s held in the middle.
    expect(offsetAbout(100, 0.5, 4, 240)).toBe(70);
    expect(offsetAbout(5, 0.5, 4, 240)).toBe(0);
    expect(offsetAbout(235, 0.5, 4, 240)).toBe(180);
    expect(offsetAbout(100, 0.5, 1, 240)).toBe(0);
  });
});

describe('wheelZoomFactor', () => {
  it('zooms in for scrolling up and out for down, by the same amount', () => {
    const inn = wheelZoomFactor(-100);
    expect(inn).toBeGreaterThan(1);
    expect(wheelZoomFactor(100)).toBeCloseTo(1 / inn, 10);
  });
  it('a mouse wheel notch is about one button step', () => {
    expect(wheelZoomFactor(-100)).toBeGreaterThan(1.15);
    expect(wheelZoomFactor(-100)).toBeLessThan(ZOOM_STEP + 0.01);
  });
  it('a Magic Mouse swipe of many small deltas zooms smoothly, far less than a step per event', () => {
    const events = Array.from({ length: 40 }, () => -4);
    const total = events.reduce((z, d) => z * wheelZoomFactor(d), 1);
    expect(wheelZoomFactor(-4)).toBeLessThan(1.01);
    expect(total).toBeCloseTo(wheelZoomFactor(-160), 10);
    expect(total).toBeLessThan(2);
  });
  it('is the Cut Room\'s rate, reads lines, and ignores no movement', () => {
    expect(wheelZoomFactor(-200)).toBeCloseTo(Math.exp(200 * 0.0015), 10);
    expect(wheelZoomFactor(-3, 1)).toBeCloseTo(wheelZoomFactor(-48), 10);
    expect(wheelZoomFactor(0)).toBe(1);
  });
});

describe('wheelPanSeconds', () => {
  it('pans pixel for pixel', () => {
    expect(wheelPanSeconds(120, 60, 1200)).toBe(6);
    expect(wheelPanSeconds(-120, 60, 1200)).toBe(-6);
    expect(wheelPanSeconds(10, 60, 0)).toBe(0);
  });
});
