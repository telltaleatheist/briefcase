// Ported from ContentStudio's editor (components/editor/model/editor-format.ts): the ruler's tick
// spacing, kept as it was. Ruler labels follow Briefcase's rule instead (HH:MM:SS, always with
// hours: CLAUDE.md), where ContentStudio drops the hours under an hour.

import { formatHms } from '../../../core/format';

/** Pick a "nice" tick interval so labels sit ~80 px apart at the given zoom. */
export function chooseTickStep(pxPerSec: number): number {
  const targetPx = 80;
  const steps = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];
  for (const s of steps) {
    if (s * pxPerSec >= targetPx) return s;
  }
  return steps[steps.length - 1];
}

export function formatRulerLabel(t: number): string {
  return formatHms(Math.round(t));
}
