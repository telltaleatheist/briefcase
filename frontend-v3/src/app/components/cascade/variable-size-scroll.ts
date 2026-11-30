import { Directive, OnChanges, forwardRef, input } from '@angular/core';
import { CdkVirtualScrollViewport, VIRTUAL_SCROLL_STRATEGY, VirtualScrollStrategy } from '@angular/cdk/scrolling';
import { Subject } from 'rxjs';
import { distinctUntilChanged } from 'rxjs/operators';
import { RowOffsets, indexAtOffset, renderRange, rowOffsets, totalHeight } from './row-offsets';

/** A CDK virtual scroll strategy for rows of known, differing heights. */
export class VariableSizeScrollStrategy implements VirtualScrollStrategy {
  private readonly index$ = new Subject<number>();
  readonly scrolledIndexChange = this.index$.pipe(distinctUntilChanged());

  private viewport: CdkVirtualScrollViewport | null = null;
  private rows: RowOffsets = rowOffsets([]);

  constructor(private buffer = 600) {}

  /** The rows' heights changed (new items, a week folded, a different layout). */
  setSizes(sizes: readonly number[], buffer: number): void {
    this.rows = rowOffsets(sizes);
    this.buffer = buffer;
    this.update();
  }

  get offsets(): RowOffsets {
    return this.rows;
  }

  attach(viewport: CdkVirtualScrollViewport): void {
    this.viewport = viewport;
    this.update();
  }

  detach(): void {
    this.viewport = null;
  }

  onContentScrolled(): void {
    this.update();
  }

  onDataLengthChanged(): void {
    this.update();
  }

  onContentRendered(): void {
    /* sizes are known up front */
  }

  onRenderedOffsetChanged(): void {
    /* the offset is ours */
  }

  scrollToIndex(index: number, behavior: ScrollBehavior): void {
    const { offsets } = this.rows;
    const clamped = Math.max(0, Math.min(index, offsets.length - 1));
    this.viewport?.scrollToOffset(offsets[clamped] ?? 0, behavior);
  }

  private update(): void {
    const viewport = this.viewport;
    if (!viewport) return;
    viewport.setTotalContentSize(totalHeight(this.rows));
    const scrollTop = viewport.measureScrollOffset('top');
    const { start, end } = renderRange(this.rows, scrollTop, viewport.getViewportSize(), this.buffer);
    viewport.setRenderedRange({ start, end });
    viewport.setRenderedContentOffset(this.rows.offsets[start] ?? 0);
    this.index$.next(indexAtOffset(this.rows, scrollTop));
  }
}

/**
 * Put on a cdk-virtual-scroll-viewport in place of `itemSize`:
 * `[appRowSizes]="sizes"`, one height per item of the list.
 */
@Directive({
  selector: 'cdk-virtual-scroll-viewport[appRowSizes]',
  standalone: true,
  providers: [
    {
      provide: VIRTUAL_SCROLL_STRATEGY,
      useFactory: (dir: RowSizesDirective) => dir.strategy,
      deps: [forwardRef(() => RowSizesDirective)],
    },
  ],
})
export class RowSizesDirective implements OnChanges {
  readonly appRowSizes = input.required<readonly number[]>();
  readonly bufferPx = input(600);

  readonly strategy = new VariableSizeScrollStrategy();

  ngOnChanges(): void {
    this.strategy.setSizes(this.appRowSizes(), this.bufferPx());
  }
}
