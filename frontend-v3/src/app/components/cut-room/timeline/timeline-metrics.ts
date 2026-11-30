// Ported from ContentStudio's editor (components/editor/timeline/timeline-metrics.ts), adapted to
// the Cut Room's single clip lane: one video+audio clip row (the open project) instead of
// per-file tracks.
//
// FCP visual constants (CSS px) — the single home for the Cut Room timeline's vertical layout.
// Read by the renderer, by the shell's hit-testing, and by the shell's template. Never duplicate
// a value here into a component. The clip geometry Scout's timeline shares (label band, inset,
// corner radius, narrowest waveform) lives with the rest of the shared look in fcp-look/fcp-look.ts.

// ── FCP visual constants (CSS px) ───────────────────────────────────────────
export const RULER_H = 26;
export const LANE_PAD_TOP = 8;   // space between the ruler and the clip lane
export const CLIP_TRACK_H = 88;  // the clip lane: label band on top, waveform below

// Zoom (pixels per timeline second) clamp. All the way in, a 30 fps frame is 160 px wide and a
// few frames fill the timeline, so a trim can be put on the frame.
export const ZOOM_MAX = 4800;

// Hit-testing (CSS px).
export const EDGE_GRAB_PX = 6;   // how near a clip's side a press trims it
export const JOIN_W = 14;        // the join control at a seam between two clips
export const JOIN_H = 30;
