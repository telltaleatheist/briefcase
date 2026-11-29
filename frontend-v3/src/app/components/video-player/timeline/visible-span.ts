import { ZoomState } from '../../../models/video-editor.model';

/** Where a span of video time is drawn on the track, in percent of the track's width. */
export interface VisibleSpan {
  left: number;
  width: number;
  /** The span starts before the visible window: the drawn left edge isn't its real start. */
  clippedLeft: boolean;
  /** The span ends after the visible window: the drawn right edge isn't its real end. */
  clippedRight: boolean;
}

/**
 * Place a span of video time (seconds) on the track for the current zoom and
 * scroll. Only the part inside the visible window is drawn, so the span stays
 * anchored to its video time as the view moves: scroll past its start and its
 * left edge leaves the track rather than sliding along with it. Null when no
 * part of it is in view, or the window is degenerate.
 */
export function visibleSpan(start: number, end: number, duration: number, zoom: ZoomState): VisibleSpan | null {
  if (!(duration > 0)) return null;
  const visibleDuration = duration / zoom.level;
  if (!Number.isFinite(visibleDuration) || visibleDuration <= 0) return null;
  const visibleStart = zoom.offset;
  const visibleEnd = visibleStart + visibleDuration;
  if (end < visibleStart || start > visibleEnd) return null;

  const from = Math.max(start, visibleStart);
  const to = Math.min(end, visibleEnd);
  return {
    left: ((from - visibleStart) / visibleDuration) * 100,
    width: ((to - from) / visibleDuration) * 100,
    clippedLeft: start < visibleStart,
    clippedRight: end > visibleEnd,
  };
}
