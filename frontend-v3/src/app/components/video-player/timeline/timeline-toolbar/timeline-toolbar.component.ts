import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { UiIconComponent } from '../../../../ui';
import { formatHmsHundredths } from '../../../../core/format';
import { ZOOM_SLIDER_MAX } from '../zoom-slider';

export type TimelineTool = 'cursor' | 'highlight';

/**
 * The row over Scout's timeline: the select and range tools, Snap to words, the selection's
 * length (HH:MM:SS.mm) while there is one, Export, and zoom (−, a slider, +, Fit), as in the
 * Cut Room. Presentational: the state in, each intent out.
 */
@Component({
  selector: 'app-timeline-toolbar',
  standalone: true,
  imports: [UiIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './timeline-toolbar.component.html',
  styleUrls: ['./timeline-toolbar.component.scss'],
})
export class TimelineToolbarComponent {
  readonly tool = input<TimelineTool>('cursor');
  readonly snapOn = input(false);
  /** Why Snap to words can't be used for this video, or null when it can. */
  readonly snapUnavailable = input<string | null>(null);
  /** How long the range selection is (seconds), or null when there is none. */
  readonly selectionLength = input<number | null>(null);
  /** The zoom slider's position (0: the whole video, ZOOM_SLIDER_MAX: all the way in). */
  readonly zoomPosition = input(0);

  readonly toolChange = output<TimelineTool>();
  readonly snapToggle = output<void>();
  readonly exportClick = output<void>();
  readonly zoomIn = output<void>();
  readonly zoomOut = output<void>();
  readonly zoomTo = output<number>();
  readonly fit = output<void>();

  protected readonly zoomMax = ZOOM_SLIDER_MAX;
  protected readonly snapActive = computed(() => this.snapOn() && !this.snapUnavailable());
  protected readonly selection = computed(() => {
    const length = this.selectionLength();
    return length === null ? null : formatHmsHundredths(length);
  });
  protected readonly snapTitle = computed(() =>
    this.snapUnavailable() ??
    (this.snapOn()
      ? 'Snap to words is on: dragged edges land on the nearest word (N). Hold ⌥ while dragging to place one freely.'
      : 'Snap to words is off (N). Hold ⌥ while dragging to snap one edge to the nearest word.'),
  );
}
