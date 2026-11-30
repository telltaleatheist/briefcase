import { ChangeDetectionStrategy, Component, input, model } from '@angular/core';

export interface SegmentOption {
  value: string;
  label: string;
  /** A count shown after the label in mono (e.g. how many items the segment holds). */
  count?: number | null;
}

/**
 * Segmented control: a recessed well of options, the chosen one raised.
 * Dumb: options in, two-way `value` model out. The Library's type filter
 * (All / Videos / Documents / Web Archives) uses it with counts.
 */
@Component({
  selector: 'ui-segmented-control',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="ui-segments" role="tablist">
      @for (option of options(); track option.value) {
        <button
          type="button"
          role="tab"
          class="segment"
          [class.active]="option.value === value()"
          [attr.aria-selected]="option.value === value()"
          (click)="value.set(option.value)">
          {{ option.label }}
          @if (option.count !== undefined && option.count !== null) {
            <span class="count">{{ option.count.toLocaleString() }}</span>
          }
        </button>
      }
    </div>
  `,
  styles: [`
    :host { display: inline-flex; }

    .ui-segments {
      display: inline-flex;
      gap: 2px;
      padding: 2px;
      border-radius: var(--radius-lg);
      border: 1px solid var(--hairline-strong);
      background: var(--surface-window);
    }

    .segment {
      appearance: none;
      border: 0;
      background: transparent;
      cursor: default;
      font-family: inherit;
      font-size: var(--text-md);
      font-weight: 500;
      line-height: 1.35;
      color: var(--ink-dim);
      padding: 3px 10px;
      border-radius: 5px;
      white-space: nowrap;

      &:hover:not(.active) { color: var(--ink); }
      &:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }

      &.active {
        background: var(--surface-raised);
        color: var(--ink);
        box-shadow: var(--shadow-tab);
      }
    }

    .count {
      margin-left: 4px;
      font-family: var(--font-mono);
      font-size: 11px;
      color: var(--ink-faint);
    }
  `]
})
export class UiSegmentedControlComponent {
  readonly options = input.required<SegmentOption[]>();
  readonly value = model<string>('');
}
