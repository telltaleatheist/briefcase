// The ticks along a timeline's ruler, shared by Scout's ruler and the Cut Room's: labelled ticks
// at a "nice" spacing far enough apart for their labels, minor ticks between. All the way in they
// are hundredths of a second apart (a frame is 3.3 of them at 30 fps), labelled HH:MM:SS.mm
// (CLAUDE.md's format where milliseconds matter); a second or more apart, HH:MM:SS.

import { formatHms, formatHmsHundredths } from './format';

/** Spacings for labelled ticks (s), and how many parts the minor ticks cut each into. */
const STEPS: ReadonlyArray<readonly [number, number]> = [
  [0.01, 1], [0.02, 2], [0.05, 5], [0.1, 5], [0.2, 2], [0.5, 5],
  [1, 5], [2, 2], [5, 5], [10, 5], [15, 3], [30, 3], [60, 4], [120, 4],
  [300, 5], [600, 5], [900, 3], [1800, 3], [3600, 4], [7200, 4],
];

export interface RulerTick {
  time: number;
  major: boolean;
  /** The time, on a labelled tick. */
  label: string | null;
}

/**
 * The ticks from `start` to `end` (seconds) on a ruler drawn at `pxPerSec`, labelled ones at
 * least `labelPx` apart. Worked out in hundredths of a second, so a tick is never a float's
 * rounding away from where it should be.
 */
export function rulerTicks(start: number, end: number, pxPerSec: number, labelPx = 90): RulerTick[] {
  if (!(end > start) || !(pxPerSec > 0) || !Number.isFinite(start) || !Number.isFinite(end)) return [];
  const [major, parts] = STEPS.find(([s]) => s * pxPerSec >= labelPx) ?? STEPS[STEPS.length - 1];
  const majorCs = Math.round(major * 100);
  const minorCs = majorCs / parts;
  const fine = major < 1;
  const ticks: RulerTick[] = [];
  const k0 = Math.ceil((Math.max(0, start) * 100) / minorCs - 1e-6);
  const k1 = Math.floor((end * 100) / minorCs + 1e-6);
  for (let k = k0; k <= k1; k++) {
    const cs = k * minorCs;
    const isMajor = cs % majorCs === 0;
    ticks.push({
      time: cs / 100,
      major: isMajor,
      label: isMajor ? (fine ? formatHmsHundredths(cs / 100) : formatHms(cs / 100)) : null,
    });
  }
  return ticks;
}
