import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';
import { AddDownloadsPayload } from '../../core/stores/workspace-actions.service';
import { UiIconComponent } from '../../ui';
import { AddPopoverComponent } from './add-popover/add-popover.component';

/**
 * The workspace's contextual titlebar actions (projected into the toolbar):
 * Add (the one primary button; opens the Add modal) and the selection
 * actions, which read "Process 5" and "Open 5 in Scout" when several are
 * selected and enable only with a selection.
 *
 * Process reveals the inspector's Process section for the selection. Dumb:
 * state in via inputs, intents out via outputs; the shell dispatches them.
 */
@Component({
  selector: 'app-toolbar-actions',
  standalone: true,
  imports: [AddPopoverComponent, UiIconComponent],
  templateUrl: './toolbar-actions.component.html',
  styleUrls: ['./toolbar-actions.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '(document:keydown.escape)': 'onEscapeKey()',
  },
})
export class ToolbarActionsComponent {
  readonly hasSelection = input(false);
  readonly selectionCount = input(0);

  readonly submitAdd = output<AddDownloadsPayload>();
  readonly importFiles = output<void>();
  readonly openAdvanced = output<void>();
  readonly openEditor = output<void>();
  /** Reveal (and highlight) the inspector's Process config for the selection. */
  readonly revealProcess = output<void>();

  readonly addOpen = signal(false);

  readonly processLabel = computed(() => (this.selectionCount() > 1 ? `Process ${this.selectionCount()}` : 'Process'));
  readonly scoutLabel = computed(() =>
    this.selectionCount() > 1 ? `Open ${this.selectionCount()} in Scout` : 'Open in Scout'
  );

  toggleAdd(): void {
    this.addOpen.update(open => !open);
  }

  closeAdd(): void {
    this.addOpen.set(false);
  }

  // Close only on a click of the backdrop itself, not clicks inside the modal.
  onAddBackdropClick(event: MouseEvent): void {
    if ((event.target as HTMLElement).classList.contains('add-modal-backdrop')) {
      this.closeAdd();
    }
  }

  onEscapeKey(): void {
    if (this.addOpen()) {
      this.closeAdd();
    }
  }

  onSubmitAdd(payload: AddDownloadsPayload): void {
    this.closeAdd();
    this.submitAdd.emit(payload);
  }

  onImportFiles(): void {
    this.closeAdd();
    this.importFiles.emit();
  }

  onOpenAdvanced(): void {
    this.closeAdd();
    this.openAdvanced.emit();
  }
}
