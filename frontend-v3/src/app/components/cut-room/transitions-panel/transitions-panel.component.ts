import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { JOIN_LABEL, TRANSITION_KINDS } from '../cut-room-model';

export type TransitionKind = (typeof TRANSITION_KINDS)[number];

/**
 * The Cut Room's Transitions browser, Final Cut style: a tile for each transition, dragged onto a
 * seam of the timeline to put it there (a seam with one already gets the new one). Every join is
 * a plain cut until one is put there. Presentational: the press goes out, the room runs the drag.
 */
@Component({
  selector: 'app-transitions-panel',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './transitions-panel.component.html',
  styleUrls: ['./transitions-panel.component.scss'],
})
export class TransitionsPanelComponent {
  readonly ready = input(false);
  /** The tile being dragged out (drawn lifted). */
  readonly dragging = input<TransitionKind | null>(null);

  /** A press on a tile that may become a drag onto the timeline. */
  readonly tilePress = output<{ kind: TransitionKind; event: PointerEvent }>();

  readonly kinds = TRANSITION_KINDS;
  readonly label = JOIN_LABEL;
  readonly hint: Record<TransitionKind, string> = {
    fade: 'The clip before fades to black, the clip after fades up from it',
    crossfade: 'The two clips blend into each other (the project gets 0.5s shorter)',
  };

  onPointerDown(kind: TransitionKind, ev: PointerEvent): void {
    if (ev.button !== 0 || !this.ready()) return;
    ev.preventDefault();
    this.tilePress.emit({ kind, event: ev });
  }
}
