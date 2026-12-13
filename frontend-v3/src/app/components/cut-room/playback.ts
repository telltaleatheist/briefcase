// What the Cut Room's preview plays: from the playhead to the end of the clip under it, or with
// Play through on, on through the joins, clip after clip, to the end of the open project. (Each
// clip is its own piece of the layout.) Pure, apart from remembering the toggle.

import { TimelineLayout } from './cut-room-model';

/** A playhead this close to the end of what would play (seconds) counts as at its end. */
const AT_END_SECONDS = 0.05;

/** The index of the layout's clip under timeline time `t` (the last one at the very end), or -1 when empty. */
export function clipIndexAt(layout: TimelineLayout, t: number): number {
  if (!layout.clips.length) return -1;
  const i = layout.clips.findIndex(p => t < p.end);
  return i < 0 ? layout.clips.length - 1 : i;
}

/**
 * Where playback goes when clip `i` reaches its out point: with Play through on, the next clip of
 * the project (the join between them plays); otherwise the next clip of the same piece, which in a
 * project is none. -1: stop there.
 */
export function nextClipIndex(layout: TimelineLayout, i: number, playThrough: boolean): number {
  const here = layout.clips[i];
  const next = layout.clips[i + 1];
  if (!here || !next) return -1;
  return playThrough || next.pieceIndex === here.pieceIndex ? i + 1 : -1;
}

/**
 * Where Play starts (timeline seconds): at the playhead, unless it is at the end of what would
 * play (the clip under it, or with Play through on, the project), then from the start of that.
 */
export function playStartTime(layout: TimelineLayout, t: number, playThrough: boolean): number {
  if (playThrough) return t >= layout.duration - AT_END_SECONDS ? 0 : t;
  const clip = layout.clips[clipIndexAt(layout, t)];
  if (!clip) return t;
  const piece = layout.pieces[clip.pieceIndex];
  return t >= piece.end - AT_END_SECONDS ? piece.start : t;
}

/**
 * Where the moment at `t` in one cut of the project is in another: the same clip's same source
 * second (a trim changes where everything after it sits). Playback held on the old cut through a
 * trim goes on from here when the trim ends (Owen, 2026-12-13: "it just keeps playing where it was
 * while i adjust it and the cursor jumps to the new spot"). `cut`: that moment was trimmed away, and
 * `time` is the nearest of what is left of its clip (its start, or its end). Null: the clip is gone.
 */
export function carryPlayhead(from: TimelineLayout, to: TimelineLayout, t: number): { time: number; index: number; cut: boolean } | null {
  const p = from.clips[clipIndexAt(from, t)];
  if (!p) return null;
  const source = p.clip.in + (Math.max(p.start, Math.min(p.end, t)) - p.start);
  const index = to.clips.findIndex(c => c.clip.id === p.clip.id);
  const q = to.clips[index];
  if (!q) return null;
  if (source < q.clip.in) return { time: q.start, index, cut: true };
  if (source > q.clip.out) return { time: q.end, index, cut: true };
  return { time: q.start + (source - q.clip.in), index, cut: false };
}

// ── The toggle, remembered like the app's other view preferences (localStorage) ──

const PLAY_THROUGH_KEY = 'briefcase-cut-room-play-through';

export function loadPlayThrough(): boolean {
  try {
    return localStorage.getItem(PLAY_THROUGH_KEY) === 'true';
  } catch {
    // Storage unavailable: off, as the Cut Room plays without it.
    return false;
  }
}

/**
 * Skimming (S, as in Final Cut): the preview follows the pointer across the timeline. On unless
 * turned off, remembered like Play through.
 */
const SKIMMING_KEY = 'briefcase-cut-room-skimming';

export function loadSkimming(): boolean {
  try {
    return localStorage.getItem(SKIMMING_KEY) !== 'false';
  } catch {
    return true;
  }
}

export function saveSkimming(on: boolean): void {
  try {
    localStorage.setItem(SKIMMING_KEY, String(on));
  } catch {
    // Best-effort, as for Play through.
  }
}

export function savePlayThrough(on: boolean): void {
  try {
    localStorage.setItem(PLAY_THROUGH_KEY, String(on));
  } catch {
    // Remembering a view preference is best-effort; the toggle still works for this session.
  }
}
