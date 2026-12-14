import { clampZoom, fillZoom, frameBox, keepInFrame } from './framing';

describe('framing', () => {
  it('fits the picture whole at zoom 1, centred, as the export does', () => {
    expect(frameBox(16 / 9, 16 / 9, undefined)).toEqual({ width: 1, height: 1, left: 0, top: 0 });
    // A 16:9 picture in a 9:16 frame: the full width, a strip in the middle.
    const tall = frameBox(16 / 9, 9 / 16, undefined);
    expect(tall.width).toBeCloseTo(1);
    expect(tall.height).toBeCloseTo((9 / 16) / (16 / 9));
    expect(tall.top).toBeCloseTo((1 - tall.height) / 2);
  });

  it('zooms about the centre and moves by shares of the frame (the backend\'s 2x, quarter up: -960, -810 of 1920x1080)', () => {
    const box = frameBox(16 / 9, 16 / 9, { zoom: 2, x: 0, y: -0.25 });
    expect(box.width).toBe(2);
    expect(box.left * 1920).toBeCloseTo(-960);
    expect(box.top * 1080).toBeCloseTo(-810);
  });

  it('fill zoom covers the frame: 16:9 into 9:16 needs about 3.16x', () => {
    expect(fillZoom(16 / 9, 9 / 16)).toBeCloseTo(3.1605, 3);
    expect(fillZoom(16 / 9, 16 / 9)).toBe(1);
    const box = frameBox(16 / 9, 9 / 16, { zoom: fillZoom(16 / 9, 9 / 16), x: 0, y: 0 });
    expect(box.height).toBeCloseTo(1);
    expect(box.width).toBeGreaterThan(1);
  });

  it('holds the zoom to what the export takes and keeps some of the picture in the frame', () => {
    expect(clampZoom(50)).toBe(10);
    expect(clampZoom(0)).toBe(0.1);
    const held = keepInFrame(16 / 9, 16 / 9, { zoom: 1, x: 5, y: -5 });
    expect(held.x).toBeCloseTo(0.9);
    expect(held.y).toBeCloseTo(-0.9);
    expect(keepInFrame(16 / 9, 16 / 9, { zoom: 2.5, x: 0.1, y: -0.2 })).toEqual({ zoom: 2.5, x: 0.1, y: -0.2 });
  });
});
