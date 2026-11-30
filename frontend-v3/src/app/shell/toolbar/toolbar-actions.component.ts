import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { UiIconComponent } from '../../ui';

/**
 * The workspace's contextual titlebar actions (projected into the toolbar):
 * Add (the one primary button; opens the Add sheet, as ⌘N does) and the selection
 * actions, which read "Process 5" and "Open 5 in Scout" when several are
 * selected and enable only with a selection.
 *
 * Process reveals the inspector's Process section for the selection. Dumb:
 * state in via inputs, intents out via outputs; the shell dispatches them.
 */
@Component({
  selector: 'app-toolbar-actions',
  standalone: true,
  imports: [UiIconComponent],
  templateUrl: './toolbar-actions.component.html',
  styleUrls: ['./toolbar-actions.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ToolbarActionsComponent {
  readonly hasSelection = input(false);
  readonly selectionCount = input(0);

  /** Open the Add sheet. */
  readonly add = output<void>();
  readonly openEditor = output<void>();
  /** Reveal (and highlight) the inspector's Process config for the selection. */
  readonly revealProcess = output<void>();

  readonly processLabel = computed(() => (this.selectionCount() > 1 ? `Process ${this.selectionCount()}` : 'Process'));
  readonly scoutLabel = computed(() =>
    this.selectionCount() > 1 ? `Open ${this.selectionCount()} in Scout` : 'Open in Scout'
  );
}
