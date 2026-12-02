/**
 * Picking items must not highlight text, while text stays selectable for
 * copying (an error message, a title). A plain click or drag over text still
 * selects it; the gestures that pick items do not:
 *
 * - shift-, ⌘- or ctrl-click on an item: the browser would otherwise extend a
 *   text selection from the last click to this one, across every row between;
 * - a marquee drag: the browser would otherwise select the text it passes.
 */

/** Any text the page has highlighted, gone. */
export function clearTextSelection(): void {
  window.getSelection()?.removeAllRanges();
}

/** Inputs, text areas and editable text keep their own shift-click and selection. */
function isEditable(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && !!target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]');
}

/**
 * For an item row's mousedown: a modified click picks items, so it neither
 * starts nor extends a text selection, and drops any highlight left over.
 */
export function keepTextOutOfPick(event: MouseEvent): void {
  if (event.button !== 0 || !(event.shiftKey || event.metaKey || event.ctrlKey) || isEditable(event.target)) return;
  event.preventDefault();
  clearTextSelection();
}

/** While a marquee is being dragged, no text on the page can be selected. */
export function setMarqueeTextLock(on: boolean): void {
  document.body.classList.toggle('marquee-selecting', on);
  if (on) clearTextSelection();
}
