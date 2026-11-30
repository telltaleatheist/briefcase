// The Cut Room's Highlights list, as data: its own video's highlights, then each imported video's,
// each row with where it is used; the category chips with their counts; the search and chips
// applied. Pure.

import { CutRoomState, SourcedHighlight, usageLabel } from '../cut-room-model';

/** A highlight as listed: from its video, coloured, with where it is used. */
export interface HighlightRow {
  /** Unique across videos: `${videoId}:${id}`. */
  key: string;
  highlight: SourcedHighlight;
  color: string;
  /** "in Cold open", "in 3 projects", or null. */
  usage: string | null;
}

/** One video's highlights: the Cut Room's own first, then each imported one. */
export interface HighlightGroup {
  videoId: string;
  title: string;
  /** The Cut Room's own video (it can't be removed). */
  own: boolean;
  status: 'ready' | 'loading' | 'error';
  /** Why it couldn't be read. */
  message?: string;
  rows: HighlightRow[];
}

export interface CategoryChip {
  category: string;
  color: string;
  count: number;
}

export function highlightKey(videoId: string, id: string): string {
  return `${videoId}:${id}`;
}

/** A row for each highlight, with its colour and where the Cut Room uses it. */
export function rowsOf(
  state: CutRoomState,
  videoId: string,
  highlights: ReadonlyArray<{ id: string; startTime: number; endTime: number; description: string; category: string }>,
  colorOf: (h: { id: string; category: string }) => string,
): HighlightRow[] {
  return highlights.map(h => ({
    key: highlightKey(videoId, h.id),
    highlight: { id: h.id, videoId, startTime: h.startTime, endTime: h.endTime, description: h.description, category: h.category },
    color: colorOf(h),
    usage: usageLabel(state, videoId, h.id),
  }));
}

/** The categories across every group, with how many highlights each has, by name. */
export function categoryChips(groups: readonly HighlightGroup[]): CategoryChip[] {
  const by = new Map<string, CategoryChip>();
  for (const g of groups) {
    for (const r of g.rows) {
      const c = r.highlight.category;
      const chip = by.get(c) ?? { category: c, color: r.color, count: 0 };
      chip.count++;
      by.set(c, chip);
    }
  }
  return [...by.values()].sort((a, b) => a.category.localeCompare(b.category));
}

/**
 * The rows a group shows: every word of the search in its text (any order, any case), and its
 * category not hidden by a chip.
 */
export function shownRows(rows: readonly HighlightRow[], search: string, hidden: ReadonlySet<string>): HighlightRow[] {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  return rows.filter(r => {
    if (hidden.has(r.highlight.category)) return false;
    const text = r.highlight.description.toLowerCase();
    return words.every(w => text.includes(w));
  });
}

/** The groups as shown: each one's rows narrowed by the search and the chips. */
export function shownGroups(groups: readonly HighlightGroup[], search: string, hidden: ReadonlySet<string>): HighlightGroup[] {
  return groups.map(g => ({ ...g, rows: shownRows(g.rows, search, hidden) }));
}

/**
 * Click, ⌘-click and Shift-click on a list of keys: the selection after it, and the anchor a later
 * Shift-click ranges from.
 */
export function pickKeys(
  order: readonly string[],
  selected: ReadonlySet<string>,
  anchor: string | null,
  key: string,
  how: { additive: boolean; range: boolean },
): { selected: Set<string>; anchor: string | null } {
  if (how.range && anchor && order.includes(anchor) && order.includes(key)) {
    const [a, b] = [order.indexOf(anchor), order.indexOf(key)].sort((x, y) => x - y);
    return { selected: new Set([...(how.additive ? selected : []), ...order.slice(a, b + 1)]), anchor };
  }
  if (how.additive) {
    const next = new Set(selected);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return { selected: next, anchor: key };
  }
  return { selected: new Set([key]), anchor: key };
}
