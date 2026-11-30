import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

/**
 * Count badge primitive (e.g. queue count in the sidebar): `accent` is the
 * orange pill, `neutral` the plain mono count. Dumb: value + tone in. Renders nothing when value is 0/undefined
 * unless `showZero` is set.
 */
@Component({
  selector: 'ui-badge',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (visible()) {
      <span
        class="ui-badge"
        [class.accent]="tone() === 'accent'"
        [class.neutral]="tone() === 'neutral'">{{ value() }}</span>
    }
  `,
  styles: [`
    :host { display: inline-flex; }

    .ui-badge {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 18px;
      padding: 0 6px;
      border-radius: 999px;
      font-family: var(--font-mono);
      font-size: var(--text-xs);
      font-variant-numeric: tabular-nums;
      line-height: 16px;

      &.accent {
        background: var(--accent);
        color: var(--ink-on-accent);
      }

      &.neutral {
        background: transparent;
        color: var(--ink-faint);
        padding: 0;
      }
    }
  `]
})
export class UiBadgeComponent {
  value = input<number | string | null>(null);
  tone = input<'accent' | 'neutral'>('accent');
  showZero = input(false);

  visible = computed(() => {
    const v = this.value();
    if (v === null || v === undefined || v === '') return false;
    if (!this.showZero() && (v === 0 || v === '0')) return false;
    return true;
  });
}
