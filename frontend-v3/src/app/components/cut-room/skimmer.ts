// Skimming that flows (Owen, 2026-12-13: skimming "skips and jumps around. can we smooth it out to
// work more like fcpx?"). Seeking the video on every pointer move restarts its picture and its sound
// each time, which is what jumped. Instead, while the pointer moves forward at a speed the video can
// play (MIN_RATE..MAX_RATE), the video plays, its rate following the pointer and leaning toward it,
// so picture and sound run on unbroken. Moving back, or too far for playing to reach, it seeks
// (one seek at a time, the latest target each time a seek lands: the caller sees to that). When
// the pointer rests, it stops on the frame under it. Pure: the Cut Room turns each step into the
// video's play, pause, rate and seeks, once per animation frame.

/** The pointer still this long (ms): the sound stops and the frame settles on the pointer. */
export const SKIM_REST_MS = 120;
/** The slowest and fastest the video plays to follow the pointer (Chromium plays sound across this range). */
export const SKIM_MIN_RATE = 0.25;
export const SKIM_MAX_RATE = 4;
/** How hard playing leans toward the pointer: the share of the gap closed per second. */
const CATCH_UP = 3;
/** Pointer speed below this (timeline seconds per second, negative: backward) counts as moving back. */
const BACK_SPEED = -0.1;
/** Playing runs ahead of the pointer by more than this (s): hold (pause) and let the pointer catch up. */
const AHEAD_HOLD = 1 / 30;
/** Moves further apart than this (s, or 0.3 s of the pointer's travel when faster) are a seek, not a play. */
const REACH = 0.4;
/** How much of each new speed reading counts (the rest is the speed so far): steadies uneven move events. */
const SPEED_WEIGHT = 0.5;
/** A gap between moves longer than this (s) starts the speed over. */
const SPEED_RESET = 0.25;

/** The pointer: where it is on the timeline, when it moved there (ms), and how fast it is going. */
export interface SkimMotion {
  target: number;
  at: number;
  /** Timeline seconds per second; negative: moving back. */
  speed: number;
}

/** What the video does this frame. */
export type SkimStep =
  | { kind: 'play'; rate: number }
  | { kind: 'hold' }
  | { kind: 'seek'; time: number }
  | { kind: 'rest'; time: number };

/** The pointer moved to `target` at `now` (ms). */
export function skimMoved(m: SkimMotion | null, target: number, now: number): SkimMotion {
  if (!m) return { target, at: now, speed: 0 };
  const dt = (now - m.at) / 1000;
  if (dt <= 0) return { ...m, target };
  if (dt > SPEED_RESET) return { target, at: now, speed: 0 };
  const reading = (target - m.target) / dt;
  return { target, at: now, speed: m.speed * (1 - SPEED_WEIGHT) + reading * SPEED_WEIGHT };
}

/**
 * What the video does now (`now` ms), with the preview at timeline time `shown` (null: it is not
 * showing the clip under the pointer, e.g. another video's).
 */
export function skimStep(m: SkimMotion, shown: number | null, now: number): SkimStep {
  if (now - m.at > SKIM_REST_MS) return { kind: 'rest', time: m.target };
  if (shown === null || m.speed < BACK_SPEED) return { kind: 'seek', time: m.target };
  const gap = m.target - shown;
  if (Math.abs(gap) > Math.max(REACH, Math.abs(m.speed) * 0.3)) return { kind: 'seek', time: m.target };
  if (gap < -AHEAD_HOLD) return { kind: 'hold' };
  return { kind: 'play', rate: Math.max(SKIM_MIN_RATE, Math.min(SKIM_MAX_RATE, m.speed + gap * CATCH_UP)) };
}
