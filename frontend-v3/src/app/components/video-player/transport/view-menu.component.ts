import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { UiSegmentedControlComponent, SegmentOption } from '../../../ui';
import { BORDER_ASPECTS, BorderAspect, PLAYBACK_SPEEDS, formatSpeed } from './transport';

/**
 * Scout's View menu, under the sliders button at the transport's left: the video's scale, the
 * export border and its aspect, and every playback speed (the strip shows only 1×, 1.5× and 2×).
 * Presentational: the settings in, each change out.
 */
@Component({
  selector: 'app-view-menu',
  standalone: true,
  imports: [UiSegmentedControlComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { role: 'dialog', 'aria-label': 'View' },
  template: `
    <div class="row">
      <label class="name" for="scout-scale">Scale</label>
      <input
        id="scout-scale"
        type="range"
        class="slider"
        min="1"
        max="10"
        step="0.1"
        [value]="scale()"
        [style.--range-pct]="(((scale() - 1) / 9) * 100) + '%'"
        (input)="scaleChange.emit(+$any($event.target).value)"
        title="Zoom into the picture (the border stays where the export frame is)" />
      <span class="value">{{ scale().toFixed(1) }}×</span>
    </div>

    <div class="row">
      <label class="name check">
        <input type="checkbox" [checked]="border()" (change)="borderToggle.emit()" />
        Border
      </label>
      <ui-segmented-control
        class="aspect"
        [class.off]="!border()"
        [options]="aspectOptions"
        [value]="aspect()"
        (valueChange)="aspectChange.emit($any($event))"
        [attr.title]="border() ? 'The export frame\\'s aspect' : 'Turn the border on to frame an aspect'" />
    </div>

    <div class="divider"></div>

    <div class="row speeds">
      <span class="name">Speed</span>
      <div class="speed-list" role="group" aria-label="Playback speed">
        @for (speed of speeds; track speed) {
          <button type="button" class="speed" [class.on]="speed === rate()" [attr.aria-pressed]="speed === rate()"
                  (click)="rateChange.emit(speed)">{{ label(speed) }}</button>
        }
      </div>
    </div>
    <p class="hint">J and L step the speed down and up.</p>
  `,
  styleUrls: ['./view-menu.component.scss'],
})
export class ViewMenuComponent {
  readonly scale = input(1);
  readonly border = input(false);
  readonly aspect = input<BorderAspect>('16:9');
  readonly rate = input(1);

  readonly scaleChange = output<number>();
  readonly borderToggle = output<void>();
  readonly aspectChange = output<BorderAspect>();
  readonly rateChange = output<number>();

  protected readonly speeds = PLAYBACK_SPEEDS;
  protected readonly aspectOptions: SegmentOption[] = BORDER_ASPECTS.map(a => ({ value: a, label: a }));
  protected readonly label = formatSpeed;
}
