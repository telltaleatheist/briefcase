// Snap to words while editing: a dragged edge lands on the nearest word boundary of the video's
// transcript (a start edge on a word's start, an end edge on a word's end) when one is within a
// few pixels at the current zoom. Shared by Scout's timeline (band edges, a drawn highlight, its
// handles) and the Cut Room's trims, with one remembered toggle. Pure, apart from remembering it.

/** A video's words with their times, as GET /database/videos/:id/words gives them: in order. */
export interface WordTimes {
  /** Each word's start and end (seconds), and its text. */
  starts: Float64Array;
  ends: Float64Array;
  texts: string[];
}

/** How close (CSS px at the current zoom) a word boundary must be for an edge to snap to it. */
export const SNAP_THRESHOLD_PX = 8;

/** Which word boundary an edge snaps to: a start edge to word starts, an end edge to word ends. */
export type SnapSide = 'start' | 'end';

export interface SnapResult {
  /** Where the edge goes: the boundary snapped to, or the time given. */
  time: number;
  /** It snapped: draw the snap line there. */
  snapped: boolean;
}

/** `[start, end, text]` rows (the endpoint's form) as WordTimes. */
export function wordTimesOf(rows: ReadonlyArray<readonly [number, number, string]>): WordTimes {
  const starts = new Float64Array(rows.length);
  const ends = new Float64Array(rows.length);
  const texts: string[] = [];
  rows.forEach(([s, e, t], i) => {
    starts[i] = s;
    ends[i] = e;
    texts.push(t);
  });
  return { starts, ends, texts };
}

/** The index of the value in sorted `values` nearest to `t`, or -1 when there are none. */
function nearest(values: Float64Array, t: number): number {
  const n = values.length;
  if (n === 0) return -1;
  let lo = 0;
  let hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (values[mid] < t) lo = mid + 1;
    else hi = mid;
  }
  // lo: the first value at or after t. Compare with the one before.
  if (lo === 0) return 0;
  if (lo === n) return n - 1;
  return t - values[lo - 1] <= values[lo] - t ? lo - 1 : lo;
}

/**
 * Where an edge at `t` goes: onto the nearest word start (a start edge) or word end (an end edge)
 * when it is within `thresholdPx` at `pxPerSec`, else `t` itself. Nothing to snap to (no words,
 * snapping off) is `t`.
 */
export function snapEdge(t: number, side: SnapSide, words: WordTimes | null, pxPerSec: number, thresholdPx = SNAP_THRESHOLD_PX): SnapResult {
  if (!words || !(pxPerSec > 0)) return { time: t, snapped: false };
  const values = side === 'start' ? words.starts : words.ends;
  const i = nearest(values, t);
  if (i < 0) return { time: t, snapped: false };
  const distancePx = Math.abs(values[i] - t) * pxPerSec;
  return distancePx <= thresholdPx ? { time: values[i], snapped: true } : { time: t, snapped: false };
}

/** The key that turns snapping on or off, in Scout and in the Cut Room (Final Cut's). */
export const SNAP_KEY = 'n';

/**
 * Snapping for this drag: the toggle, inverted while ⌥ (Option, Alt) is held, as Final Cut's N is
 * by holding a key while dragging.
 */
export function snapActive(toggleOn: boolean, altKey: boolean): boolean {
  return altKey ? !toggleOn : toggleOn;
}

/** Zoomed in this far (CSS px per second) or more, each word's start is marked on the waveform. */
export const WORD_TICKS_MIN_PX_PER_SEC = 40;
/** ...and from this far, its text too, at its start. */
export const WORD_TEXT_MIN_PX_PER_SEC = 60;

/** The words whose span is in [from, to] (seconds), as index range [first, last), for drawing. */
export function wordsInView(words: WordTimes, from: number, to: number): [number, number] {
  const n = words.starts.length;
  let lo = 0;
  let hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (words.ends[mid] < from) lo = mid + 1;
    else hi = mid;
  }
  let last = lo;
  while (last < n && words.starts[last] <= to) last++;
  return [lo, last];
}

// ── The toggle, remembered like the Cut Room's Play through (localStorage) ──

const SNAP_PREF_KEY = 'briefcase-snap-to-words';

export function loadSnapToWords(): boolean {
  try {
    return localStorage.getItem(SNAP_PREF_KEY) === 'true';
  } catch {
    // Storage unavailable: off, the default.
    return false;
  }
}

export function saveSnapToWords(on: boolean): void {
  try {
    localStorage.setItem(SNAP_PREF_KEY, String(on));
  } catch {
    // Remembering a view preference is best-effort; the toggle still works for this session.
  }
}
