import {
  CLIP_H, CLIP_TRACK_H, JOIN_W, LANE_PAD_BOTTOM, LANE_PAD_TOP, LANE_PITCH, RULER_H, joinChipRect, laneAtY, laneGeometry, laneRange, nearestLane, onClips,
  storylineGeometry, timelineGeometry,
} from './timeline-metrics';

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

  describe('lanes above and below the storyline', () => {
    it('the range holds the storyline and the lanes in use, and a drop row each side while dragging', () => {
      expect(laneRange([])).toEqual({ min: 0, max: 0 });
      expect(laneRange([2, -1, 1])).toEqual({ min: -1, max: 2 });
      expect(laneRange([3], 1)).toEqual({ min: -1, max: 4 });
    });

    it('stacks the lanes a pitch apart, above for positive lanes, below for negative', () => {
      const g = timelineGeometry(600, { min: -2, max: 2 });
      expect(laneGeometry(g, 0)).toEqual(g.storyline);
      expect(laneGeometry(g, 1).laneTop).toBe(g.storyline.laneTop - LANE_PITCH);
      expect(laneGeometry(g, -2).laneTop).toBe(g.storyline.laneTop + 2 * LANE_PITCH);
      expect(laneGeometry(g, 1).clipHeight).toBe(CLIP_H);
    });

    it('keeps the storyline centred while its lanes fit, and moves it only as far as they need', () => {
      const centred = storylineGeometry(400).laneTop;
      expect(timelineGeometry(400, { min: -1, max: 1 }).storyline.laneTop).toBe(centred);
      // Three lanes above and none below in a short timeline: the storyline moves down for them.
      const g = timelineGeometry(260, { min: 0, max: 3 });
      expect(laneGeometry(g, 3).laneTop).toBe(RULER_H + LANE_PAD_TOP);
      expect(g.maxScrollY).toBe(0);
      const h = timelineGeometry(260, { min: -3, max: 0 });
      expect(laneGeometry(h, -3).laneTop + CLIP_TRACK_H).toBe(260 - LANE_PAD_BOTTOM);
    });

    it('scrolls when the lanes do not fit, held to what there is to scroll', () => {
      const g = timelineGeometry(200, { min: -3, max: 3 });
      expect(g.maxScrollY).toBeGreaterThan(0);
      expect(laneGeometry(g, 3).laneTop).toBe(RULER_H + LANE_PAD_TOP);
      const s = timelineGeometry(200, { min: -3, max: 3 }, 1e6);
      expect(s.scrollY).toBe(s.maxScrollY);
      expect(laneGeometry(s, -3).laneTop + CLIP_TRACK_H).toBe(200 - LANE_PAD_BOTTOM);
      expect(timelineGeometry(200, { min: -3, max: 3 }, -5).scrollY).toBe(0);
    });

    it('hit-tests each lane\'s clips where they are drawn, and finds the nearest lane for a drop', () => {
      const g = timelineGeometry(600, { min: -1, max: 2 });
      const two = laneGeometry(g, 2);
      expect(laneAtY(g, two.clipTop + 1)).toBe(2);
      expect(laneAtY(g, g.storyline.clipTop + 1)).toBe(0);
      expect(laneAtY(g, laneGeometry(g, -1).clipBottom)).toBe(-1);
      expect(laneAtY(g, two.clipTop - 1)).toBeNull();
      expect(laneAtY(g, laneGeometry(g, 1).clipBottom + 2)).toBeNull();
      expect(nearestLane(g, laneGeometry(g, 1).clipTop + 3)).toBe(1);
      expect(nearestLane(g, 0)).toBe(2);
      expect(nearestLane(g, 10_000)).toBe(-1);
    });
  });
});
