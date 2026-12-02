// Ported from ContentStudio's editor (components/editor/timeline/timeline-metrics.ts), adapted to
// the Cut Room: the open project as one clip row, Final Cut's primary storyline, sitting
// mid-height in the timeline with room above and below it (where connected clips will go).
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
  const below = Math.max(0, canvasHeight - RULER_H);
  const laneHeight = CLIP_TRACK_H;
  const laneTop = RULER_H + Math.max(LANE_PAD_TOP, Math.round((below - laneHeight) / 2));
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
