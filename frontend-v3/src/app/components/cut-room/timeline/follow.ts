// The timeline following the playhead while the project plays, as in Final Cut: the view pages
// on as the playhead nears its right edge, until the user scrolls or zooms it themselves (wheel,
// trackpad, scrollbar, zoom, a marquee running past a side). From then on the view stays where
// they put it, however far the playhead runs, until they do something that says "go to the
// playhead": play again, click or scrub in the ruler or the timeline, or press a key that moves
// the playhead. Pure: no Angular, no DOM.

/** What happened to the view or the playhead. */
export type FollowCause =
  /** The user scrolled or zoomed the view themselves. */
  | 'view'
  /** Playback started. */
  | 'play'
  /** The user put the playhead somewhere (a click or scrub, a key that moves it). */
  | 'seek';

/** Whether the view follows the playhead after `cause`. */
export function followsAfter(cause: FollowCause): boolean {
  return cause !== 'view';
}

/** Where the playhead pages to when the view catches it up: this far into the view. */
const PAGE_TO = 0.1;
/** The view pages on when the playhead passes this far across it. */
const PAGE_AT = 0.92;

/**
 * Where the view's left edge goes to keep the playhead in view (timeline seconds), or null to
 * leave it: only while following, and only when the playhead is past PAGE_AT of the view or
 * before its left edge.
 */
export function followScroll(
  following: boolean, playheadTime: number, scrollOffset: number, viewportSec: number,
): number | null {
  if (!following || !(viewportSec > 0)) return null;
  const at = (playheadTime - scrollOffset) / viewportSec;
  if (at <= PAGE_AT && at >= 0) return null;
  return playheadTime - viewportSec * PAGE_TO;
}
