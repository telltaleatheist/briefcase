import { categoryColor, summarizeHighlights } from './highlight-categories';

describe('summarizeHighlights', () => {
  it('counts confirmed highlights by category, most first, and leaves rejections out', () => {
    const summary = summarizeHighlights([
      { category: 'conspiracy', verdict: 'flag' },
      { category: 'conspiracy', verdict: null },
      { category: 'false-prophecy', verdict: 'flag' },
      { category: 'hate', verdict: 'skip' },
      { category: 'hate', verdict: 'candidate' },
    ]);
    expect(summary.confirmed).toBe(3);
    expect(summary.categories.map(c => [c.label, c.count])).toEqual([['conspiracy', 2], ['false prophecy', 1]]);
    expect(summary.categories[0].color).toBe(categoryColor('conspiracy'));
  });

  it('gives an unknown category the neutral colour', () => {
    expect(categoryColor('marker')).toBe('#6c757d');
  });
});
