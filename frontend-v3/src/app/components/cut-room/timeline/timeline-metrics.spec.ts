import { CLIP_H, CLIP_TRACK_H, JOIN_W, LANE_PAD_TOP, RULER_H, joinChipRect, onClips, storylineGeometry } from './timeline-metrics';

describe('the Cut Room timeline geometry', () => {
  it('centres the clip row under the ruler', () => {
    const g = storylineGeometry(400);
    const above = g.laneTop - RULER_H;
    const below = 400 - (g.laneTop + g.laneHeight);
    expect(Math.abs(above - below)).toBeLessThanOrEqual(1);
    expect(g.laneHeight).toBe(CLIP_TRACK_H);
    expect(g.clipHeight).toBe(CLIP_H);
    expect(g.waveTop).toBe(g.clipTop + g.labelH);
    expect(g.clipBottom - g.waveTop).toBe(g.waveHeight);
  });

  it('keeps it off the ruler when the timeline is short', () => {
    expect(storylineGeometry(40).laneTop).toBe(RULER_H + LANE_PAD_TOP);
    expect(storylineGeometry(0).laneTop).toBe(RULER_H + LANE_PAD_TOP);
  });

  it('hit-tests clips where they are drawn', () => {
    const g = storylineGeometry(300);
    expect(onClips(g, g.clipTop)).toBeTrue();
    expect(onClips(g, g.clipBottom)).toBeTrue();
    expect(onClips(g, g.clipTop - 1)).toBeFalse();
    expect(onClips(g, g.clipBottom + 1)).toBeFalse();
  });

  it('a cut has no chip; a transition\'s spans its time, held between JOIN_W and half of either clip', () => {
    const g = storylineGeometry(300);
    expect(joinChipRect(g, 'cut', 100, 50, 500, 500)).toBeNull();
    expect(joinChipRect(g, 'fade', 100, 50, 500, 500)!.w).toBe(50);       // 2 x 0.5 s at 50 px/s
    expect(joinChipRect(g, 'crossfade', 100, 50, 500, 500)!.w).toBe(25);  // 0.5 s
    expect(joinChipRect(g, 'fade', 100, 1, 500, 500)!.w).toBe(JOIN_W);
    expect(joinChipRect(g, 'fade', 100, 500, 40, 500)!.w).toBe(40);
    const r = joinChipRect(g, 'fade', 100, 50, 500, 500)!;
    expect(r.x + r.w / 2).toBe(100);
    expect(r.y).toBeGreaterThanOrEqual(g.waveTop);
    expect(r.y + r.h).toBeLessThanOrEqual(g.clipBottom);
  });
});
