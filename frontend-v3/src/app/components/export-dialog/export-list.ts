import type { ExportSection } from './export-dialog.component';

/**
 * The export dialog's list filters: which rows a search and the category
 * chips leave showing, in the order given (the side panel's order).
 *
 * The search is on what a row says (a marker's text, an analysis section's
 * description), every word typed, in any order, ignoring case. The category
 * chips, when any are on, keep only those categories.
 */
export function shownRows(rows: ExportSection[], search: string, categories: ReadonlySet<string>): ExportSection[] {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  return rows.filter(row => {
    if (categories.size > 0 && !categories.has(row.category)) return false;
    const text = row.description.toLowerCase();
    return words.every(word => text.includes(word));
  });
}
