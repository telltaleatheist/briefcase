/**
 * The timeline toolbar's zoom slider: 0 (the whole video) to ZOOM_SLIDER_MAX (all the way in, a
 * quarter second across), on a log scale so each step zooms by the same factor, as the Cut Room's.
 */
export const ZOOM_SLIDER_MAX = 1000;

/** The zoom level at slider position `pos`, for a timeline that zooms in to `maxZoom`. */
export function zoomLevelAt(pos: number, maxZoom: number): number {
  if (!(maxZoom > 1)) return 1;
  const p = Math.min(1, Math.max(0, pos / ZOOM_SLIDER_MAX));
  return Math.pow(maxZoom, p);
}

/** Where the slider sits for zoom `level` (whole steps). */
export function zoomSliderPos(level: number, maxZoom: number): number {
  if (!(maxZoom > 1) || !(level > 1)) return 0;
  const p = Math.log(level) / Math.log(maxZoom);
  return Math.round(ZOOM_SLIDER_MAX * Math.min(1, Math.max(0, p)));
}

/**
 * The window's offset after zooming to `level` about `anchor` (a video time kept where it is on
 * screen, at `fraction` of the width), clamped so the window stays inside the video.
 */
export function offsetAbout(anchor: number, fraction: number, level: number, duration: number): number {
  const visible = duration / level;
  const maxOffset = Math.max(0, duration - visible);
  return Math.max(0, Math.min(maxOffset, anchor - fraction * visible));
}

/** The − / + buttons' and keys' zoom step. */
export const ZOOM_STEP = 1.25;

/**
 * How much ⌘-scroll zooms per pixel scrolled: the Cut Room's rate, so both timelines zoom alike.
 * A mouse wheel's notch (100 px) is about one button step; a Magic Mouse or trackpad's many small
 * deltas add up smoothly to the same.
 */
export const WHEEL_ZOOM_PER_PX = 0.0015;

/**
 * The zoom factor for one wheel event, as the Cut Room's: in (above 1) for scrolling up, out for
 * down, in proportion to how far it scrolled (`deltaMode` 1 is lines, 2 pages).
 */
export function wheelZoomFactor(deltaY: number, deltaMode = 0): number {
  if (!deltaY) return 1;
  const px = deltaY * (deltaMode === 1 ? 16 : deltaMode === 2 ? 800 : 1);
  return Math.exp(-px * WHEEL_ZOOM_PER_PX);
}

/** Seconds to pan for a wheel event of `deltaPx` on a timeline `widthPx` wide showing `visibleSec`: pixel for pixel, as the Cut Room pans. */
export function wheelPanSeconds(deltaPx: number, visibleSec: number, widthPx: number): number {
  return widthPx > 0 ? deltaPx * (visibleSec / widthPx) : 0;
}
