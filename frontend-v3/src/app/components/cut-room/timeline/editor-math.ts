// Ported from ContentStudio's editor (components/editor/model/editor-math.ts): the parts the Cut
// Room timeline uses. Pure, no Angular, no component state.

export const EPS = 1e-9;           // seconds; sub-frame slop for interval intersection

/** ⌘-click (⌃-click on Windows/Linux) is the multi-pick modifier, in the story list and on the
 *  timeline ribbon alike. Accepting both keys costs nothing and avoids a platform check. */
export function isMultiPick(ev: MouseEvent): boolean {
  return ev.metaKey || ev.ctrlKey;
}
