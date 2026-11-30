/**
 * Where each row of a virtual list starts when rows differ in height (the
 * Library's thin week headers over 52 px rows). Pure, so the scroll strategy
 * and the cascade's own scroll maths agree.
 */
export interface RowOffsets {
  /** offsets[i] is the top of row i; offsets[length] is the total height. */
  readonly offsets: readonly number[];
}

export function rowOffsets(sizes: readonly number[]): RowOffsets {
  const offsets = new Array<number>(sizes.length + 1);
  offsets[0] = 0;
  for (let i = 0; i < sizes.length; i++) offsets[i + 1] = offsets[i] + Math.max(0, sizes[i]);
  return { offsets };
}

export function totalHeight({ offsets }: RowOffsets): number {
  return offsets[offsets.length - 1];
}

/** The row at a scroll offset (the last row that starts at or above it); 0 for an empty list. */
export function indexAtOffset({ offsets }: RowOffsets, y: number): number {
  const rows = offsets.length - 1;
  if (rows <= 0) return 0;
  let lo = 0;
  let hi = rows - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (offsets[mid] <= y) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** The rows to render for a viewport at `scrollTop`, with `buffer` px drawn above and below. */
export function renderRange(rows: RowOffsets, scrollTop: number, viewportHeight: number, buffer: number): { start: number; end: number } {
  const count = rows.offsets.length - 1;
  if (count <= 0) return { start: 0, end: 0 };
  const start = indexAtOffset(rows, Math.max(0, scrollTop - buffer));
  const end = Math.min(count, indexAtOffset(rows, scrollTop + viewportHeight + buffer) + 1);
  return { start, end };
}
