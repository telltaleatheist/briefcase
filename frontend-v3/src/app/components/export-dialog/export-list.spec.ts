import type { ExportSection } from './export-dialog.component';
import { shownRows } from './export-list';

const row = (id: string, category: string, description: string, start = 0): ExportSection => ({
  id, category, description, startSeconds: start, endSeconds: start + 10,
});

const ROWS = [
  row('a', 'marker', 'Pastor says the flood is coming', 10),
  row('b', 'hate', 'Says the protesters are demons', 20),
  row('c', 'marker', 'New marker', 30),
];

describe('shownRows (export dialog list filters)', () => {
  it('shows every row, in the order given, with no search and no chips', () => {
    expect(shownRows(ROWS, '', new Set()).map(r => r.id)).toEqual(['a', 'b', 'c']);
    expect(shownRows(ROWS, '   ', new Set()).map(r => r.id)).toEqual(['a', 'b', 'c']);
  });

  it('matches every word typed, in any order, ignoring case', () => {
    expect(shownRows(ROWS, 'SAYS', new Set()).map(r => r.id)).toEqual(['a', 'b']);
    expect(shownRows(ROWS, 'coming flood', new Set()).map(r => r.id)).toEqual(['a']);
    expect(shownRows(ROWS, 'flood demons', new Set()).map(r => r.id)).toEqual([]);
  });

  it('searches what a row says, not its category', () => {
    expect(shownRows(ROWS, 'hate', new Set()).map(r => r.id)).toEqual([]);
  });

  it('category chips keep only their categories, and combine with the search', () => {
    expect(shownRows(ROWS, '', new Set(['marker'])).map(r => r.id)).toEqual(['a', 'c']);
    expect(shownRows(ROWS, 'says', new Set(['marker'])).map(r => r.id)).toEqual(['a']);
  });
});
