/**
 * The highlight categories' colours, as Scout's timeline draws them, so a
 * category reads the same in the inspector's distribution bar.
 */
const CATEGORY_COLORS: Record<string, string> = {
  conspiracy: '#a855f7',
  'false-prophecy': '#8b5cf6',
  misinformation: '#eab308',
  'christian-nationalism': '#ec4899',
  hate: '#dc2626',
  extremism: '#f97316',
  violence: '#ef4444',
  'political-violence': '#b91c1c',
  shocking: '#f59e0b',
};

export function categoryColor(category: string): string {
  return CATEGORY_COLORS[category.toLowerCase()] ?? '#6c757d';
}

/** A section as the highlights summary reads it (GET /database/videos/:id/sections rows). */
export interface HighlightRow {
  category?: string | null;
  verdict?: string | null;
}

export interface HighlightSummary {
  /** Confirmed highlights: an accepted verdict, or a legacy row (null) that reads as one. */
  confirmed: number;
  /** Per category, most first (ties by name). */
  categories: { category: string; label: string; count: number; color: string }[];
}

/** Count a video's confirmed highlights by category. */
export function summarizeHighlights(rows: readonly HighlightRow[]): HighlightSummary {
  const counts = new Map<string, number>();
  for (const row of rows) {
    if ((row.verdict ?? 'flag') !== 'flag') continue;
    const category = (row.category || 'other').toLowerCase();
    counts.set(category, (counts.get(category) ?? 0) + 1);
  }
  const categories = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([category, count]) => ({ category, label: category.replace(/-/g, ' '), count, color: categoryColor(category) }));
  return { confirmed: categories.reduce((n, c) => n + c.count, 0), categories };
}
