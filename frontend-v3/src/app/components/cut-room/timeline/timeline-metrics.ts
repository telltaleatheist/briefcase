// Ported from ContentStudio's editor (components/editor/timeline/timeline-metrics.ts), adapted to
// the Cut Room: the open project's clip row, Final Cut's primary storyline, sitting mid-height in
// the timeline, with its connected clips' lanes stacked above it (+1, +2, ...) and below it (-1,
// -2, ...), each a clip row of the same height with LANE_GAP between. When the lanes don't fit,
// the rows scroll vertically under the ruler (timelineGeometry's scrollY).
//
// FCP visual constants (CSS px) — the single home for the Cut Room timeline's geometry. Read by
// the renderer, by the shell's hit-testing, and by the shell's template; both draw and hit-test
// go through `storylineGeometry` and `joinChipRect`, so they can't disagree. Never duplicate a
// value here into a component. The clip look Scout's timeline shares (inset, corner radius,
// narrowest waveform) lives with the rest of the shared look in fcp-look/fcp-look.ts; the label
// band and the clip height here are the Cut Room's own (Scout keeps its own).

import { JoinKind, JOIN_SECONDS } from '../cut-room-model';
import { CLIP_INSET_Y } from '../../fcp-look/fcp-look';

// ── FCP visual constants (CSS px) ───────────────────────────────────────────
export const RULER_H = 26;
/** The least space between the ruler and the clip row's lane (when the timeline is short). */
export const LANE_PAD_TOP = 8;
/** The least space under the clip row's lane. */
export const LANE_PAD_BOTTOM = 6;
/** A clip's height: Scout's audio waveform track's (its `--scout-waveform-h`, 40px). */
export const CLIP_H = 40;
/** The clip row's lane: the clip, with CLIP_INSET_Y above and below it. */
export const CLIP_TRACK_H = CLIP_H + 2 * CLIP_INSET_Y;
/** The label band along a Cut Room clip's top (shorter than Scout's, for the shorter clip). */
export const CUT_CLIP_LABEL_H = 14;
/** The label's text baseline, below the clip's top. */
export const CUT_CLIP_LABEL_BASELINE = 11;

// Zoom (pixels per timeline second) clamp. All the way in, a 30 fps frame is 160 px wide and a
// few frames fill the timeline, so a trim can be put on the frame.
export const ZOOM_MAX = 4800;

// Hit-testing (CSS px).
export const EDGE_GRAB_PX = 6;   // how near a clip's side a press trims it
export const JOIN_W = 14;        // the narrowest a transition's chip is drawn (and hit)
/** A transition dragged from the browser lands on the nearest seam within this many px of the pointer. */
export const SEAM_DROP_PX = 48;
/** The Blade's line snaps to the playhead within this many px. */
export const BLADE_SNAP_PX = 8;

/** The space between two lanes' rows. */
export const LANE_GAP = 4;
/** From one lane's row to the next. */
export const LANE_PITCH = CLIP_TRACK_H + LANE_GAP;

/** Where the clip row is, top to bottom (canvas CSS px). */
export interface StorylineGeometry {
  /** The lane the row's clips sit in (its background band). */
  laneTop: number;
  laneHeight: number;
  /** The clips' bodies. */
  clipTop: number;
  clipBottom: number;
  clipHeight: number;
  /** The label band along a clip's top, and the waveform under it. */
  labelH: number;
  waveTop: number;
  waveHeight: number;
}

/**
 * The clip row in a canvas `canvasHeight` tall: centred in the space under the ruler, as Final
 * Cut's primary storyline sits mid-timeline, never closer to the ruler than LANE_PAD_TOP.
 */
export function storylineGeometry(canvasHeight: number): StorylineGeometry {
  return timelineGeometry(canvasHeight, { min: 0, max: 0 }).storyline;
}

/** A clip row whose lane starts at `laneTop`. */
function rowAt(laneTop: number): StorylineGeometry {
  const laneHeight = CLIP_TRACK_H;
  const clipTop = laneTop + CLIP_INSET_Y;
  const clipHeight = laneHeight - 2 * CLIP_INSET_Y;
  return {
    laneTop,
    laneHeight,
    clipTop,
    clipBottom: clipTop + clipHeight,
    clipHeight,
    labelH: CUT_CLIP_LABEL_H,
    waveTop: clipTop + CUT_CLIP_LABEL_H,
    waveHeight: clipHeight - CUT_CLIP_LABEL_H,
  };
}

/** The lanes drawn: the lowest and highest (the storyline, 0, is always among them). */
export interface LaneRange {
  min: number;
  max: number;
}

/** Every row of the timeline: the storyline's, each lane's, and how far they are scrolled. */
export interface TimelineGeometry {
  /** The storyline's row (lane 0). */
  storyline: StorylineGeometry;
  range: LaneRange;
  /** How far the rows are scrolled up (CSS px), and the most they can be (0: they all fit). */
  scrollY: number;
  maxScrollY: number;
}

/** The lanes holding these, with the storyline (`extra` more each side: the rows a drag can drop on). */
export function laneRange(lanes: Iterable<number>, extra = 0): LaneRange {
  let min = 0, max = 0;
  for (const l of lanes) {
    min = Math.min(min, l);
    max = Math.max(max, l);
  }
  return { min: min - extra, max: max + extra };
}

/**
 * The rows in a canvas `canvasHeight` tall: the storyline centred in the space under the ruler, as
 * Final Cut's sits mid-timeline, moved down or up only as far as its lanes above and below need to
 * fit. When they can't all fit, the top lane starts under the ruler and they scroll (`scrollY`,
 * held to what there is to scroll).
 */
export function timelineGeometry(canvasHeight: number, range: LaneRange, scrollY = 0): TimelineGeometry {
  const min = Math.min(0, range.min), max = Math.max(0, range.max);
  const space = Math.max(0, canvasHeight - RULER_H);
  const content = LANE_PAD_TOP + (max - min + 1) * LANE_PITCH - LANE_GAP + LANE_PAD_BOTTOM;
  const maxScrollY = Math.max(0, content - space);
  let top: number;
  let sy = 0;
  if (maxScrollY > 0) {
    sy = Math.max(0, Math.min(maxScrollY, scrollY));
    top = LANE_PAD_TOP + max * LANE_PITCH - sy;
  } else {
    const centred = Math.round((space - CLIP_TRACK_H) / 2);
    const highest = space - LANE_PAD_BOTTOM - CLIP_TRACK_H + min * LANE_PITCH;
    top = Math.max(LANE_PAD_TOP + max * LANE_PITCH, Math.min(highest, centred));
  }
  return { storyline: rowAt(RULER_H + top), range: { min, max }, scrollY: sy, maxScrollY };
}

/** Lane `lane`'s row (0: the storyline's). */
export function laneGeometry(geo: TimelineGeometry, lane: number): StorylineGeometry {
  return lane ? rowAt(geo.storyline.laneTop - lane * LANE_PITCH) : geo.storyline;
}

/** The drawn lane whose clips canvas y is on, or null (between rows, under the ruler, past the last). */
export function laneAtY(geo: TimelineGeometry, y: number): number | null {
  if (y < RULER_H) return null;
  for (let lane = geo.range.min; lane <= geo.range.max; lane++) {
    if (onClips(laneGeometry(geo, lane), y)) return lane;
  }
  return null;
}

/** The drawn lane nearest canvas y (for a drop: a gap between rows goes to the nearer one). */
export function nearestLane(geo: TimelineGeometry, y: number): number {
  const mid = geo.storyline.clipTop + geo.storyline.clipHeight / 2;
  const lane = Math.round((mid - y) / LANE_PITCH);
  return Math.max(geo.range.min, Math.min(geo.range.max, lane));
}

/** Whether canvas y is on the clip row's clips. */
export function onClips(geo: StorylineGeometry, y: number): boolean {
  return y >= geo.clipTop && y <= geo.clipBottom;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * A transition's chip on the seam at canvas x `seamX`, Final Cut style: over the waveform band of
 * both clips, as wide as the time it takes (a fade to black: JOIN_SECONDS each side; a
 * crossfade: JOIN_SECONDS across the seam) at this zoom, at least JOIN_W, and never more than
 * half of either clip. A plain cut has none (null): it is just where two clips meet.
 */
export function joinChipRect(
  geo: StorylineGeometry, kind: JoinKind, seamX: number, pxPerSec: number, leftW: number, rightW: number,
): Rect | null {
  if (kind === 'cut') return null;
  const span = (kind === 'fade' ? 2 * JOIN_SECONDS : JOIN_SECONDS) * pxPerSec;
  const half = Math.max(JOIN_W / 2, Math.min(span / 2, leftW / 2, rightW / 2));
  const y = geo.waveTop + 2;
  return { x: seamX - half, y, w: 2 * half, h: Math.max(8, geo.clipBottom - 2 - y) };
}
