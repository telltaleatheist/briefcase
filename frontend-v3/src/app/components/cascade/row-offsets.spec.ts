import { indexAtOffset, renderRange, rowOffsets, totalHeight } from './row-offsets';

describe('row offsets', () => {
  const rows = rowOffsets([28, 52, 52, 0, 28, 52]);

  it('places each row under the last and sums the height', () => {
    expect(rows.offsets).toEqual([0, 28, 80, 132, 132, 160, 212]);
    expect(totalHeight(rows)).toBe(212);
  });

  it('finds the row at an offset, skipping a row with no height', () => {
    expect(indexAtOffset(rows, 0)).toBe(0);
    expect(indexAtOffset(rows, 27)).toBe(0);
    expect(indexAtOffset(rows, 28)).toBe(1);
    expect(indexAtOffset(rows, 140)).toBe(4);
    expect(indexAtOffset(rows, 5000)).toBe(5);
    expect(indexAtOffset(rowOffsets([]), 10)).toBe(0);
  });

  it('renders the rows in view plus the buffer', () => {
    expect(renderRange(rows, 80, 60, 0)).toEqual({ start: 2, end: 5 });
    expect(renderRange(rows, 80, 60, 100)).toEqual({ start: 0, end: 6 });
    expect(renderRange(rowOffsets([]), 0, 100, 50)).toEqual({ start: 0, end: 0 });
  });
});
