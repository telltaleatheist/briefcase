import { keepTextOutOfPick } from '../../../core/pick-text-selection';
import { ChangeDetectionStrategy, Component, ElementRef, effect, input, output, viewChild } from '@angular/core';
import { formatHms } from '../../../core/format';
import { UiIconComponent } from '../../../ui/icon/ui-icon.component';
import { isMultiPick } from '../timeline/editor-math';
import { ProjectExportState } from '../cut-room-model';

/** One row of the Projects list. */
export interface ProjectRow {
  id: string;
  name: string;
  /** Named after its first clip (the user has not named it): shown quieter. */
  auto: boolean;
  clipCount: number;
  /** Seconds the exported file runs. */
  length: number;
  /** Null for an empty project (nothing to export). */
  exportState: ProjectExportState | null;
  /** Its clips' colours, in order (a few), for the mini strip. */
  strip: string[];
  open: boolean;
  picked: boolean;
  /** The Full video project: the whole video, pinned first, never deleted. */
  full: boolean;
}

const STATE_LABEL: Record<ProjectExportState, string> = { new: 'New', exported: 'Exported', changed: 'Changed' };
const STATE_TITLE: Record<ProjectExportState, string> = {
  new: 'Not exported yet',
  exported: 'Exported as it is now',
  changed: 'Changed since it was exported',
};

/**
 * The Cut Room's Projects, on the left where Final Cut keeps them: New Project, then a row per
 * project (a mini strip of its clips, its name, how many clips and how long, and whether it is
 * new, exported or changed since). Click opens one in the timeline; ⌘-click and Shift-click pick
 * several to export; right-click for the rest; double-click renames in place (an empty name hands
 * it back to its first clip). A project not named by hand shows its clip's name quieter. Presentational.
 */
@Component({
  selector: 'app-projects-panel',
  standalone: true,
  imports: [UiIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './projects-panel.component.html',
  styleUrls: ['./projects-panel.component.scss'],
})
export class ProjectsPanelComponent {
  protected readonly keepTextOutOfPick = keepTextOutOfPick;
  readonly rows = input.required<readonly ProjectRow[]>();
  /** The project whose name is being edited in place. */
  readonly renamingId = input<string | null>(null);
  readonly ready = input(false);
  /** The row clips dragged from the timeline would be copied to (lit while they are over it). */
  readonly dropTargetId = input<string | null>(null);

  readonly newProject = output<void>();
  readonly open = output<string>();
  /** ⌘-click (add or take away) or Shift-click (a range) on a row. */
  readonly pick = output<{ id: string; additive: boolean; range: boolean }>();
  readonly rowMenu = output<{ id: string; x: number; y: number }>();
  readonly startRename = output<string>();
  /** The name typed (null: cancelled). */
  readonly rename = output<{ id: string; name: string | null }>();
  readonly exportPicked = output<void>();
  readonly clearPicked = output<void>();

  private readonly nameInput = viewChild<ElementRef<HTMLInputElement>>('nameInput');

  readonly formatHms = formatHms;
  readonly stateLabel = STATE_LABEL;
  readonly stateTitle = STATE_TITLE;

  constructor() {
    // A rename starts with the whole name selected.
    effect(() => {
      const input = this.nameInput()?.nativeElement;
      if (!input) return;
      input.focus();
      input.select();
    });
  }

  pickedCount(): number {
    return this.rows().filter(r => r.picked).length;
  }

  onRowClick(row: ProjectRow, ev: MouseEvent): void {
    if (this.renamingId() === row.id) return;
    if (isMultiPick(ev) || ev.shiftKey) this.pick.emit({ id: row.id, additive: isMultiPick(ev), range: ev.shiftKey });
    else this.open.emit(row.id);
  }

  onRowMenu(row: ProjectRow, ev: MouseEvent): void {
    ev.preventDefault();
    this.rowMenu.emit({ id: row.id, x: ev.clientX, y: ev.clientY });
  }

  onNameKeydown(row: ProjectRow, ev: KeyboardEvent): void {
    ev.stopPropagation();
    if (ev.key === 'Enter') {
      ev.preventDefault();
      this.rename.emit({ id: row.id, name: (ev.target as HTMLInputElement).value });
    } else if (ev.key === 'Escape') {
      ev.preventDefault();
      this.rename.emit({ id: row.id, name: null });
    }
  }

  /** Enter and the blur that follows both land here; the room takes only the first. */
  onNameBlur(row: ProjectRow, ev: FocusEvent): void {
    this.rename.emit({ id: row.id, name: (ev.target as HTMLInputElement).value });
  }
}
