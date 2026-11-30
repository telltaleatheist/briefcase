import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { ICONS, IconName } from './icons';

/**
 * A line icon from the app's set (icons.ts): 16 px by default, `size` 14 for
 * the small icons inside buttons. Draws in currentColor, so its colour is the
 * text colour of wherever it sits. Decorative: the control it is in carries
 * the label (aria-label or text).
 */
@Component({
  selector: 'ui-icon',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[style.width.px]': 'size()',
    '[style.height.px]': 'size()',
  },
  template: `
    <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      @for (path of paths(); track $index) {
        <svg:path [attr.d]="path.d" [class.fill]="path.fill === true" />
      }
    </svg>
  `,
  styles: [`
    :host { display: inline-flex; flex: none; }
    svg {
      width: 100%;
      height: 100%;
      fill: none;
      stroke: currentColor;
      stroke-width: var(--icon-stroke, 1.5);
      stroke-linecap: round;
      stroke-linejoin: round;
    }
    path.fill { fill: currentColor; stroke: none; }
  `],
})
export class UiIconComponent {
  readonly name = input.required<IconName>();
  readonly size = input(16);

  protected readonly paths = computed(() => ICONS[this.name()]);
}
