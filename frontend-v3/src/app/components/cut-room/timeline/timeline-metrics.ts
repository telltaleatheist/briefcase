// Ported from ContentStudio's editor (components/editor/timeline/timeline-metrics.ts), adapted to
// the Cut Room's single clip lane: one video+audio clip row instead of per-file tracks, and the
// stories ribbon carrying story names.
//
// FCP visual constants (CSS px) — the single home for the timeline's vertical layout and
// clip geometry. Read by the renderer, by the shell's hit-testing, and by the shell's template.
// Never duplicate a value here into a component.

// ── FCP visual constants (CSS px) ───────────────────────────────────────────
export const RULER_H = 26;
export const RIBBON_H = 18;      // stories ribbon band, directly under the ruler (story names)
export const LANE_PAD_TOP = 8;   // space between the ribbon and the clip lane
export const CLIP_TRACK_H = 88;  // the clip lane: label band on top, waveform below
export const CLIP_LABEL_H = 18;  // the label band along a clip's top
export const CLIP_INSET_Y = 4;   // vertical padding of a clip inside its lane
export const CLIP_RADIUS = 4;
export const FILE_GAP_PX = 4;    // empty space between two files (a story's clips touch)

// Zoom (pixels per timeline second) clamp.
export const ZOOM_MAX = 600;

// A clip narrower than this shows no meaningful waveform — draw plain fill and do
// NOT build peaks for it.
export const MIN_WAVEFORM_PX = 6;

// Hit-testing (CSS px).
export const EDGE_GRAB_PX = 6;   // how near a clip's side a press trims it
export const JOIN_W = 14;        // the join control at a seam inside a story
export const JOIN_H = 30;
