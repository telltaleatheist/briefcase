import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { CapacityLane } from '../../core/queue-view';

/**
 * The queue page's capacity strip: for this computer and each Crucible lane,
 * how many slots it has and how many are taken, as pips, with why a lane is
 * out when it is. Presentational.
 */
@Component({
  selector: 'app-capacity-strip',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { role: 'list', 'aria-label': 'What can run at once' },
  template: `
    @for (lane of lanes(); track lane.id) {
      <span
        class="lane"
        role="listitem"
        [class.out]="lane.state === 'unreachable' || lane.state === 'unavailable'"
        [title]="lane.what + (lane.detail ? ' · ' + lane.detail : '')">
        <b>{{ lane.label }}</b>
        @switch (lane.state) {
          @case ('unreachable') { <span>not reachable</span> }
          @case ('unavailable') { <span>unavailable</span> }
          @default { <span class="tc">{{ lane.used }} of {{ lane.slots }}</span> }
        }
        <span class="slot" aria-hidden="true">
          @for (pip of pips(lane); track $index) {
            <i [class.on]="pip"></i>
          }
        </span>
        @if (lane.waiting > 0) {
          <span class="wait">{{ lane.waiting }} waiting</span>
        }
      </span>
    }
  `,
  styles: [`
    :host { display: flex; align-items: center; gap: 18px; min-width: 0; overflow: hidden; color: var(--ink-dim); font-size: 11.5px; }
    .lane { display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; }
    .lane b { color: var(--ink); font-weight: 600; }
    .lane.out b, .lane.out span { color: var(--ink-faint); }
    .tc { font-family: var(--font-mono); font-size: 11px; }
    .slot { display: inline-flex; gap: 3px; }
    .slot i { width: 8px; height: 8px; border-radius: 2px; border: 1px solid var(--hairline-strong); }
    .slot i.on { background: var(--accent); border-color: var(--accent); }
    .wait { color: var(--ink-faint); }
  `],
})
export class CapacityStripComponent {
  readonly lanes = input.required<readonly CapacityLane[]>();

  pips(lane: CapacityLane): boolean[] {
    return Array.from({ length: lane.slots }, (_, i) => i < lane.used);
  }
}
