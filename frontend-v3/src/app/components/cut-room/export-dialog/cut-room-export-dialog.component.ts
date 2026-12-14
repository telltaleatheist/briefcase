import { AfterViewInit, ChangeDetectionStrategy, Component, ElementRef, Injectable, computed, inject, input, output, signal } from '@angular/core';
import { Overlay } from '@angular/cdk/overlay';
import { ComponentPortal } from '@angular/cdk/portal';
import { merge } from 'rxjs';
import { filter } from 'rxjs/operators';
import { formatHms } from '../../../core/format';
import { UiIconComponent } from '../../../ui/icon/ui-icon.component';
import type { ProjectExportState } from '../cut-room-model';

/** One project about to be exported, as the window lists it. */
export interface ExportRow {
  id: string;
  name: string;
  state: ProjectExportState;
  /** How long it plays (seconds). */
  length: number;
  /** The Full video project, untrimmed: its export can replace the video file itself. */
  canReplaceSource?: boolean;
}

/**
 * Characters a file name can't hold. The backend drops them from the file's name; here they only
 * count toward whether two names would make the same file. A project keeps its name as typed.
 */
const NOT_IN_FILE_NAMES = /[<>:"/\\|?*]/g;

/** What the window answers: the names to export as, by project id, and whether earlier exports are replaced. */
export interface ExportAnswer {
  names: Record<string, string>;
  /** True: each earlier export goes to the Trash. False: it stays, and the new one is a separate copy. */
  replace: boolean;
  /** Only when a row can: its export replaces the video file itself (asked again before it is queued). */
  replaceSource?: boolean;
}

/**
 * The Cut Room's Export window (Owen, 2026-12-11: "i expected an export window to appear with the
 * option to change filenames ... a dialogue that confirms thats what the user wants to do"). Each
 * project to export, with the name its file takes (editable: it renames the project) and whether
 * exporting replaces an earlier export. Nothing is queued until Export is pressed here, so a
 * second press of Export lands on this window, not in the queue.
 *
 * Dumb: rows in, `answered` out (the names, by project id, or null for cancel). The service below
 * opens it and owns the overlay, the backdrop and Escape.
 */
@Component({
  selector: 'app-cut-room-export-dialog',
  standalone: true,
  imports: [UiIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <form class="confirm-modal" role="dialog" aria-modal="true" aria-labelledby="cut-export-title" (submit)="submit($event)">
      <div class="confirm-modal-header">
        <ui-icon class="confirm-modal-icon" name="download" [size]="18" />
        <h3 id="cut-export-title" class="confirm-modal-title">{{ rows().length === 1 ? 'Export project' : 'Export ' + rows().length + ' projects' }}</h3>
      </div>
      <p class="confirm-modal-detail">Each project becomes one file, named after it, in this week's clips folder, added to the library under this video.</p>
      <ul class="rows" tabindex="-1">
        @for (row of rows(); track row.id; let i = $index) {
          <li class="row">
            <div class="line">
              <label class="name">
                <span class="sr-only">File name for {{ row.name }}</span>
                <input type="text" [value]="names()[row.id] ?? row.name" (input)="setName(row.id, $any($event.target).value)"
                       spellcheck="false" autocomplete="off" [attr.data-first]="i === 0 ? '' : null" />
                <span class="ext">.mp4</span>
              </label>
              <span class="length">{{ formatHms(row.length) }}</span>
            </div>
            @if (row.canReplaceSource && replaceSource()) {
              <p class="state">Replaces the original video file: the name is kept from the original</p>
            } @else if (note(row.state)) {
              <p class="state" [class.copy]="!replace()">{{ note(row.state) }}</p>
            }
          </li>
        }
      </ul>
      @if (anyEarlier()) {
        <button type="button" class="choice" role="checkbox" [class.on]="replace()" [attr.aria-checked]="replace()"
                (click)="replace.set(!replace())">
          <span class="box">@if (replace()) {<ui-icon name="check" [size]="12" />}</span>
          <span class="choice-text">
            <span class="choice-title">Replace earlier exports</span>
            <span class="choice-sub">{{ replace() ? 'The earlier file goes to the Trash, and the new one takes its place.' : 'The earlier file stays, and the new one is saved beside it as a copy.' }}</span>
          </span>
        </button>
      }
      @if (anyReplaceable()) {
        <!-- Owen, 2026-12-13: overwriting the video "with a checkbox and a second extra 'are you sure' dialog". -->
        <button type="button" class="choice danger" role="checkbox" [class.on]="replaceSource()" [attr.aria-checked]="replaceSource()"
                (click)="replaceSource.set(!replaceSource())">
          <span class="box">@if (replaceSource()) {<ui-icon name="check" [size]="12" />}</span>
          <span class="choice-text">
            <span class="choice-title">Replace the original video</span>
            <span class="choice-sub">{{ replaceSource()
              ? 'The new file takes the video\'s place and keeps its transcript, analysis and highlights. The original goes to the Trash.'
              : 'Off: the full video is saved as a new file, and the original stays as it is.' }}</span>
          </span>
        </button>
      }
      @if (problem(); as p) {
        <p class="problem">{{ p }}</p>
      }
      <div class="confirm-modal-actions">
        <button type="button" class="confirm-cancel-btn" (click)="answered.emit(null)">Cancel</button>
        <button type="submit" class="confirm-submit-btn" [disabled]="!!problem()">{{ rows().length === 1 ? 'Export' : 'Export ' + rows().length }}</button>
      </div>
    </form>
  `,
  styleUrls: ['../../../ui/confirm/ui-confirm-dialog.component.scss', './cut-room-export-dialog.component.scss'],
})
export class CutRoomExportDialogComponent implements AfterViewInit {
  readonly rows = input.required<readonly ExportRow[]>();
  /** The names and the replace choice, or null: cancelled. */
  readonly answered = output<ExportAnswer | null>();

  readonly formatHms = formatHms;
  readonly names = signal<Partial<Record<string, string>>>({});
  /** Exporting again replaces the earlier export (on), or keeps it and saves a copy (off). */
  readonly replace = signal(true);
  /** The Full video's export replaces the video file itself (off unless ticked). */
  readonly replaceSource = signal(false);
  /** Whether one of these can replace the video file (the Full video project, untrimmed). */
  readonly anyReplaceable = computed(() => this.rows().some(r => r.canReplaceSource));
  /** Whether any of these was exported before (only then is there anything to replace). */
  readonly anyEarlier = computed(() => this.rows().some(r => r.state !== 'new'));
  private readonly host = inject(ElementRef<HTMLElement>);

  /** Why Export can't go ahead as typed, or null. */
  readonly problem = computed(() => {
    const names = this.rows().map(r => tidy(this.names()[r.id] ?? r.name));
    if (names.some(n => !n.replace(NOT_IN_FILE_NAMES, '').trim())) return 'Every file needs a name.';
    const seen = new Set<string>();
    for (const n of names) {
      const key = n.replace(NOT_IN_FILE_NAMES, '').replace(/\s+/g, ' ').trim().toLowerCase();
      if (seen.has(key)) return `Two files would both be called "${n}": give one another name.`;
      seen.add(key);
    }
    return null;
  });

  /** A note under a project exported before (a new one needs none), saying what exporting does to that file. */
  note(state: ProjectExportState): string | null {
    if (state === 'new') return null;
    const before = state === 'changed' ? 'Changed since its last export' : 'Exported already, unchanged';
    return `${before}: ${this.replace() ? 'this replaces that file' : 'this saves a new copy'}`;
  }

  setName(id: string, value: string): void {
    this.names.update(n => ({ ...n, [id]: value }));
  }

  submit(event: Event): void {
    event.preventDefault();
    if (this.problem()) return;
    const names: Record<string, string> = {};
    for (const r of this.rows()) names[r.id] = tidy(this.names()[r.id] ?? r.name);
    this.answered.emit({ names, replace: this.replace(), ...(this.anyReplaceable() ? { replaceSource: this.replaceSource() } : {}) });
  }

  /** The first name is focused and selected, ready to retype; Enter exports, Escape cancels. */
  ngAfterViewInit(): void {
    const first = this.host.nativeElement.querySelector('input[data-first]') as HTMLInputElement | null;
    first?.focus();
    first?.select();
  }
}

/** A name as typed, with its spaces tidied (the project's name is this, quotes and all). */
function tidy(name: string): string {
  return name.replace(/\s+/g, ' ').trim();
}

/** Opens the Export window over the blurred app, as ConfirmDialogService opens a question. */
@Injectable({ providedIn: 'root' })
export class CutRoomExportDialog {
  private readonly overlay = inject(Overlay);

  /** The names and the replace choice, or null when cancelled (Cancel, Escape, the backdrop). */
  open(rows: readonly ExportRow[]): Promise<ExportAnswer | null> {
    const ref = this.overlay.create({
      positionStrategy: this.overlay.position().global().centerHorizontally().centerVertically(),
      scrollStrategy: this.overlay.scrollStrategies.block(),
      hasBackdrop: true,
      backdropClass: 'ui-dialog-backdrop',
      panelClass: 'ui-dialog-overlay',
    });
    const dialog = ref.attach(new ComponentPortal(CutRoomExportDialogComponent));
    dialog.setInput('rows', rows);
    return new Promise((resolve) => {
      let done = false;
      const finish = (answer: ExportAnswer | null) => {
        if (done) return;
        done = true;
        sub.unsubscribe();
        ref.dispose();
        resolve(answer);
      };
      const sub = merge(
        ref.backdropClick(),
        ref.keydownEvents().pipe(filter((e) => e.key === 'Escape')),
        ref.detachments(),
      ).subscribe(() => finish(null));
      sub.add(dialog.instance.answered.subscribe((answer) => finish(answer)));
    });
  }
}
