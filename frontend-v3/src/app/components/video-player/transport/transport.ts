/**
 * Scout's transport strip, as data: the playback speeds, the ones the strip shows as a segmented
 * control, and where Previous and Next go. Pure, so the strip's choices are tested on their own.
 */

/** Every speed Scout plays at (J and L step through these; the View menu lists them all). */
export const PLAYBACK_SPEEDS: readonly number[] = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4];

/** The speeds the transport strip always shows. */
export const SPEED_PRESETS: readonly number[] = [1, 1.5, 2];

/**
 * The speeds the strip's segmented control shows: the presets, and the current speed in its
 * place among them when it is another one (0.5×, 3×), so whatever plays is always the lit one.
 */
export function speedSegments(rate: number): number[] {
  if (SPEED_PRESETS.includes(rate)) return [...SPEED_PRESETS];
  return [...SPEED_PRESETS, rate].sort((a, b) => a - b);
}

/** A speed as the strip writes it: 1×, 1.5×, 0.25×. */
export function formatSpeed(rate: number): string {
  return `${Number(rate.toFixed(2))}×`;
}

/** The next speed up from `rate` (L), or `rate` at the fastest. */
export function fasterSpeed(rate: number): number {
  return PLAYBACK_SPEEDS.find(s => s > rate) ?? PLAYBACK_SPEEDS[PLAYBACK_SPEEDS.length - 1];
}

/** The next speed down from `rate` (J), or `rate` at the slowest. */
export function slowerSpeed(rate: number): number {
  return [...PLAYBACK_SPEEDS].reverse().find(s => s < rate) ?? PLAYBACK_SPEEDS[0];
}

/**
 * Previous pressed this soon after a highlight's start goes to the one before it, as a media
 * player's Previous does, rather than back to the start just played.
 */
export const PREVIOUS_GRACE_SECONDS = 0.5;

/**
 * Where Previous (-1) or Next (1) goes from `time`: the start of the nearest highlight before
 * or after it, among `starts` (in any order). Null when there is none that way.
 */
export function adjacentStart(starts: readonly number[], time: number, direction: -1 | 1): number | null {
  let best: number | null = null;
  for (const start of starts) {
    if (direction === 1 ? start > time + 0.01 : start < time - PREVIOUS_GRACE_SECONDS) {
      if (best === null || (direction === 1 ? start < best : start > best)) best = start;
    }
  }
  return best;
}

/** The aspect ratios the View menu's border frames (the export frame Scout shows over the video). */
export type BorderAspect = '16:9' | '4:3' | '9:16';
export const BORDER_ASPECTS: readonly BorderAspect[] = ['16:9', '4:3', '9:16'];
