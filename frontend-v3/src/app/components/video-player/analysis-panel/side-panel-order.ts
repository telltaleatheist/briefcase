/**
 * The order the side panel lists sections and markers in: by start time, and
 * rows that start together keep the order they came in (the library's). The
 * export dialog lists its clips the same way, so a clip is found by eye where
 * it sits in the panel.
 */
export function inSidePanelOrder<T extends { startTime: number }>(sections: readonly T[]): T[] {
  return sections
    .map((section, index) => ({ section, index }))
    .sort((a, b) => a.section.startTime - b.section.startTime || a.index - b.index)
    .map(({ section }) => section);
}
