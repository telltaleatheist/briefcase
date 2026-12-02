// The timeline's marquee, as in Final Cut: press on empty timeline space and drag, and every clip
// the rectangle touches is selected. Pure: no Angular, no DOM.

/** The part of the view the marquee needs: how the timeline is scrolled and zoomed, and how wide it shows. */
export interface MarqueeView {
  /** Timeline seconds at the canvas's left edge. */
  scrollOffset: number;
  pxPerSec: number;
  /** The canvas's width, CSS px. */
  viewportWidth: number;
}

/** A marquee being dragged. */
export interface MarqueeDrag {
  /**
   * The corner pressed: timeline seconds across (so it stays on the same footage when the view
   * scrolls under it), canvas CSS px down.
   */
  anchorTime: number;
  anchorY: number;
  /** The pointer now, canvas CSS px (it may be past the canvas's edges). */
  x: number;
  y: number;
}

/** The rectangle as drawn: canvas CSS px, cut off at the canvas's sides. */
export interface MarqueeBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** A clip as the marquee sees it: where it sits on the timeline (seconds), and its row (canvas CSS px) when it has its own. */
export interface MarqueeClip {
  id: string;
  start: number;
  end: number;
  top?: number;
  bottom?: number;
}

/** The most the view scrolls in a frame while marqueeing past a side (CSS px). */
const MAX_AUTOSCROLL_PX = 24;

/** The pointer's side of the marquee, held to the canvas: the view scrolls to reach past it. */
function pointerX(drag: MarqueeDrag, view: MarqueeView): number {
  return Math.max(0, Math.min(view.viewportWidth, drag.x));
}

/** The marquee's rectangle on the canvas. */
export function marqueeBox(drag: MarqueeDrag, view: MarqueeView): MarqueeBox {
  const ax = (drag.anchorTime - view.scrollOffset) * view.pxPerSec;
  const px = pointerX(drag, view);
  const left = Math.max(0, Math.min(ax, px));
  const right = Math.min(view.viewportWidth, Math.max(ax, px));
  const top = Math.min(drag.anchorY, drag.y);
  return { left, top, width: Math.max(0, right - left), height: Math.abs(drag.y - drag.anchorY) };
}

/**
 * The clips the marquee touches, in the order given: those whose span overlaps the marquee's
 * across, and whose row (its own `top`..`bottom`, else `laneTop`..`laneBottom`, canvas CSS px) it
 * reaches down or up to, so one marquee can take clips of several lanes. The anchor's side counts
 * where it is on the timeline, even when it has scrolled out of view.
 */
export function clipsInMarquee(
  clips: readonly MarqueeClip[], drag: MarqueeDrag, view: MarqueeView, laneTop = 0, laneBottom = 0,
): string[] {
  const top = Math.min(drag.anchorY, drag.y);
  const bottom = Math.max(drag.anchorY, drag.y);
  const pointerTime = view.scrollOffset + pointerX(drag, view) / view.pxPerSec;
  const t0 = Math.min(drag.anchorTime, pointerTime);
  const t1 = Math.max(drag.anchorTime, pointerTime);
  return clips
    .filter(c => !(bottom < (c.top ?? laneTop) || top > (c.bottom ?? laneBottom)))
    .filter(c => c.end > t0 && c.start < t1)
    .map(c => c.id);
}

/**
 * How far to scroll the view this frame (timeline seconds; negative is left) while the pointer is
 * past a side of the canvas: faster the further past it is, up to a cap.
 */
export function marqueeAutoScroll(drag: MarqueeDrag, view: MarqueeView): number {
  const past = drag.x < 0 ? drag.x : drag.x > view.viewportWidth ? drag.x - view.viewportWidth : 0;
  if (!past) return 0;
  const px = Math.sign(past) * Math.min(MAX_AUTOSCROLL_PX, 2 + Math.abs(past) / 4);
  return px / view.pxPerSec;
}
