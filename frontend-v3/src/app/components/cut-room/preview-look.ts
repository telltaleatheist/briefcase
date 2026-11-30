// How the Cut Room's preview looks and sounds at a point of the timeline: the joins inside a story
// as an overlay over the one video element. Pure. Not frame-exact: a fade to black is the overlay
// going black and the sound fading; a crossfade, which needs both clips on screen at once, is
// shown as a short dip instead.

import { JOIN_SECONDS, TimelineLayout } from './cut-room-model';

export interface PreviewLook {
  /** Opacity of the black overlay, 0..1. */
  black: number;
  /** The sound's level, 0..1, times the player volume. */
  gain: number;
}

/** How deep a crossfade's stand-in dip goes. */
const CROSSFADE_DIP = 0.35;

/** The look at timeline time `t`, from the joins on either side of the clip under it. */
export function previewLookAt(layout: TimelineLayout, t: number): PreviewLook {
  const i = layout.clips.findIndex(p => t < p.end);
  const p = layout.clips[i < 0 ? layout.clips.length - 1 : i];
  if (!p) return { black: 0, gain: 1 };
  const next = layout.clips[(i < 0 ? layout.clips.length - 1 : i) + 1];
  const intoNext = next && next.pieceIndex === p.pieceIndex ? next.joinBefore : null;
  const local = t - p.start;
  const remaining = p.end - t;

  let black = 0;
  let dip = 0;
  if (p.joinBefore === 'fade' && local < JOIN_SECONDS) black = Math.max(black, 1 - local / JOIN_SECONDS);
  if (intoNext === 'fade' && remaining < JOIN_SECONDS) black = Math.max(black, 1 - remaining / JOIN_SECONDS);
  const half = JOIN_SECONDS / 2;
  if (p.joinBefore === 'crossfade' && local < half) dip = Math.max(dip, CROSSFADE_DIP * (1 - local / half));
  if (intoNext === 'crossfade' && remaining < half) dip = Math.max(dip, CROSSFADE_DIP * (1 - remaining / half));
  const clamp = (v: number) => Math.max(0, Math.min(1, v));
  return { black: clamp(Math.max(black, dip)), gain: clamp(1 - black - dip / 2) };
}
