import { MarqueeDrag, MarqueeView, clipsInMarquee, marqueeAutoScroll, marqueeBox } from './marquee';

// Three clips end to end: a 0-10, b 10-20, c 20-30 (timeline seconds). The lane is 52..148 px down.
const clips = [
  { id: 'a', start: 0, end: 10 },
  { id: 'b', start: 10, end: 20 },
  { id: 'c', start: 20, end: 30 },
];
const LANE_TOP = 52;
const LANE_BOTTOM = 148;
const view = (scrollOffset: number, pxPerSec: number, viewportWidth = 1000): MarqueeView => ({ scrollOffset, pxPerSec, viewportWidth });
const drag = (anchorTime: number, anchorY: number, x: number, y: number): MarqueeDrag => ({ anchorTime, anchorY, x, y });
const hits = (d: MarqueeDrag, v: MarqueeView) => clipsInMarquee(clips, d, v, LANE_TOP, LANE_BOTTOM);

describe('Cut Room timeline marquee', () => {
  it('selects every clip the rectangle touches, however little of it', () => {
    // 10 px/s from 0: a press at 5 s dragged to x 205 (20.5 s) touches all three.
    expect(hits(drag(5, 30, 205, 100), view(0, 10))).toEqual(['a', 'b', 'c']);
    // To x 150 (15 s): a and b.
    expect(hits(drag(5, 30, 150, 100), view(0, 10))).toEqual(['a', 'b']);
  });

  it('works dragged right to left, and from below the lane up', () => {
    expect(hits(drag(25, 170, 150, 60), view(0, 10))).toEqual(['b', 'c']);
  });

  it('a rectangle meeting a clip only at its edge does not touch it', () => {
    expect(hits(drag(10, 30, 195, 100), view(0, 10))).toEqual(['b']);
  });

  it('touches nothing until it reaches the clip lane', () => {
    expect(hits(drag(0, 20, 300, 45), view(0, 10))).toEqual([]);
    expect(hits(drag(0, 160, 300, 190), view(0, 10))).toEqual([]);
    expect(hits(drag(0, 20, 300, LANE_TOP), view(0, 10))).toEqual(['a', 'b', 'c']);
  });

  it('reads the pointer through the scroll and the zoom', () => {
    // Scrolled to 12 s at 50 px/s: x 450 is 21 s. A press at 13 s dragged there touches b and c.
    expect(hits(drag(13, 30, 450, 100), view(12, 50))).toEqual(['b', 'c']);
    // Zoomed out to 5 px/s from -2 s: x 60 is 10 s exactly, x 61 just past it.
    expect(hits(drag(-2, 30, 60, 100), view(-2, 5))).toEqual(['a']);
    expect(hits(drag(-2, 30, 61, 100), view(-2, 5))).toEqual(['a', 'b']);
  });

  it('keeps its pressed corner on the footage when the view scrolls under it', () => {
    // Pressed at 2 s, then the view scrolled on to 18 s (the corner is off to the left): it still reaches back to a.
    expect(hits(drag(2, 30, 100, 100), view(18, 10))).toEqual(['a', 'b', 'c']);
  });

  it('holds the pointer side to the canvas: past the edge counts as the edge until the view scrolls', () => {
    // 1000 px wide at 50 px/s from 0 shows 0-20 s: a pointer far past the right edge reaches 20 s, not 30.
    expect(hits(drag(1, 30, 5000, 100), view(0, 50))).toEqual(['a', 'b']);
  });

  it('draws the rectangle in canvas px, cut off at the sides', () => {
    expect(marqueeBox(drag(5, 30, 205, 100), view(0, 10))).toEqual({ left: 50, top: 30, width: 155, height: 70 });
    // Dragged up and left of the press.
    expect(marqueeBox(drag(20, 120, 150, 40), view(0, 10))).toEqual({ left: 150, top: 40, width: 50, height: 80 });
    // The pressed corner scrolled out to the left; the pointer past the right edge.
    expect(marqueeBox(drag(2, 30, 1200, 100), view(18, 10))).toEqual({ left: 0, top: 30, width: 1000, height: 70 });
  });

  it('auto-scrolls only while the pointer is past a side, faster the further past, up to a cap', () => {
    const v = view(0, 10);
    expect(marqueeAutoScroll(drag(0, 30, 500, 100), v)).toBe(0);
    expect(marqueeAutoScroll(drag(0, 30, 1000, 100), v)).toBe(0);
    const near = marqueeAutoScroll(drag(0, 30, 1010, 100), v);
    const far = marqueeAutoScroll(drag(0, 30, 1060, 100), v);
    expect(near).toBeGreaterThan(0);
    expect(far).toBeGreaterThan(near);
    expect(marqueeAutoScroll(drag(0, 30, -40, 100), v)).toBeLessThan(0);
    expect(marqueeAutoScroll(drag(0, 30, 9000, 100), v)).toBe(marqueeAutoScroll(drag(0, 30, 8000, 100), v));
  });

  it('scrolls the same pixels whatever the zoom: fewer seconds zoomed in', () => {
    expect(marqueeAutoScroll(drag(0, 30, 1060, 100), view(0, 100))).toBeCloseTo(marqueeAutoScroll(drag(0, 30, 1060, 100), view(0, 10)) / 10, 9);
  });

  it('takes clips of every row it reaches, each by its own row', () => {
    const rows = [
      { id: 'up', start: 0, end: 10, top: 0, bottom: 40 },
      { id: 'story', start: 0, end: 10, top: 52, bottom: 148 },
      { id: 'down', start: 5, end: 25, top: 160, bottom: 200 },
    ];
    expect(clipsInMarquee(rows, drag(1, 20, 80, 100), view(0, 10))).toEqual(['up', 'story']);
    expect(clipsInMarquee(rows, drag(1, 150, 80, 180), view(0, 10))).toEqual(['down']);
    expect(clipsInMarquee(rows, drag(12, 10, 200, 190), view(0, 10))).toEqual(['down']);
  });
});
