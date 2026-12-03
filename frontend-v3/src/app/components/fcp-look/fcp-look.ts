// The Final Cut look the Cut Room's timeline was ported with from ContentStudio, shared with
// Scout's main timeline so the two draw a highlight, a waveform and a name bar the same way.
//
// The palette, the clip geometry both timelines use, and how a highlight's category colour tints
// a clip: its body, its waveform, its border. No Angular, no DOM; canvas drawing is in
// fcp-canvas.ts.

// ── Palette ─────────────────────────────────────────────────────────────────
/** The timeline's background, and the colour a clip's body is darkened toward. */
export const FCP_BG = '#1b1b1e';
/** A lane's background: where there is no clip, the track reads as this. */
export const FCP_LANE_BG = '#202024';
/** A band of labels (the Cut Room's ribbon, Scout's highlight and marker bands). */
export const FCP_BAND_BG = '#161618';
/** A clip's text. */
export const FCP_LABEL = '#f4f4f6';
/** Selection, and the app's accent. */
export const FCP_ORANGE = '#ff6b35';
/** A clip's sound when it is no highlight: Scout's waveform, and the Cut Room's sound-only lanes. A burnt orange, deeper than FCP_ORANGE so a selection's outline still stands out against it. */
export const FCP_AUDIO = '#c8692a';
/** A clip's text font (canvas `font` and CSS `font` alike). */
export const FCP_LABEL_FONT = '11px -apple-system, "Segoe UI", sans-serif';

// ── Clip geometry (CSS px) ──────────────────────────────────────────────────
export const CLIP_LABEL_H = 18;  // the label band along a clip's top
export const CLIP_INSET_Y = 4;   // vertical padding of a clip inside its lane
export const CLIP_RADIUS = 4;
/** The top highlight across a clip's body: this tall at most (half the clip when shorter). */
export const CLIP_SHINE_H = 10;
// A clip narrower than this shows no meaningful waveform — draw plain fill and do
// NOT build peaks for it.
export const MIN_WAVEFORM_PX = 6;

// ── A highlight's colour on a clip ──────────────────────────────────────────
/** The clip's body: its colour darkened toward the background. */
export function clipBody(color: string): string {
  return mixHex(color, FCP_BG, 0.42);
}

/** The clip's waveform: its colour lightened. */
export function clipWave(color: string): string {
  return mixHex(color, '#ffffff', 0.45);
}

/** The clip's 1px border, when it isn't selected (selected is 2px FCP_ORANGE). */
export function clipBorder(color: string): string {
  return mixHex(color, '#000000', 0.2);
}

/** `a` mixed toward `b` by t (0 = a, 1 = b), both #rrggbb. */
export function mixHex(a: string, b: string, t: number): string {
  const pa = parseHex(a), pb = parseHex(b);
  const ch = (i: number) => Math.round(pa[i] + (pb[i] - pa[i]) * t).toString(16).padStart(2, '0');
  return `#${ch(0)}${ch(1)}${ch(2)}`;
}

function parseHex(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return [108, 117, 125]; // Scout's default category gray
  const h = m[1].length === 3 ? m[1].split('').map(c => c + c).join('') : m[1];
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}
