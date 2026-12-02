import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { QueueJob } from '../../models/queue-job.model';
import { jobProgress, jobStatus, jobTime } from '../../core/queue-view';
import { jobTrack } from '../../core/track';
import { keepTextOutOfPick } from '../../core/pick-text-selection';
import { UiIconComponent } from '../../ui/icon/ui-icon.component';
import { UiTrackComponent } from '../../ui/track/ui-track.component';

/**
 * One job on the queue page: its thumbnail, title, what it is doing (with a
 * progress bar while a step runs), its track, its time, and the ··· menu.
 * Presentational: the job in, a click and the menu's anchor out.
 */
@Component({
  selector: 'app-queue-row',
  standalone: true,
  imports: [UiIconComponent, UiTrackComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'qr',
    role: 'listitem',
    '[class.sel]': 'selected()',
    '(click)': 'picked.emit($event)',
    '(mousedown)': 'keepTextOutOfPick($event)',
  },
  template: `
    <div class="th">
      @if (job().thumbnail) {
        <img [src]="job().thumbnail" alt="" referrerpolicy="no-referrer" />
      } @else {
        <ui-icon name="film" [size]="16" />
      }
    </div>
    <div class="txt">
      <div class="t" [title]="job().title">{{ job().title }}</div>
      <div class="s" [class.act]="progress() !== null" [class.err]="kind() === 'attention'" [title]="status()">{{ status() }}</div>
      @if (progress() !== null) {
        <div class="pbar" role="progressbar" aria-valuemin="0" aria-valuemax="100" [attr.aria-valuenow]="progress()"><i [style.width.%]="progress()"></i></div>
      }
    </div>
    <ui-track class="trk" [nodes]="track()" />
    <span class="eta">{{ time() ?? '' }}</span>
    <div class="acts">
      @if (kind() === 'attention') {
        <button type="button" class="retry" (click)="$event.stopPropagation(); retried.emit()">Retry</button>
      }
      <button
        type="button"
        class="more"
        [attr.aria-label]="'Actions for ' + job().title"
        (click)="$event.stopPropagation(); menu.emit($event)">
        <ui-icon name="more" [size]="14" />
      </button>
    </div>
  `,
  styles: [`
    :host {
      display: grid;
      grid-template-columns: 70px minmax(0, 1fr) auto 120px auto;
      gap: 14px;
      align-items: center;
      padding: 7px 14px;
      border-bottom: 1px solid var(--hairline);
      cursor: default;
    }
    :host(:hover) { background: var(--row-hover); }
    :host(.sel) { background: var(--selection-fill); box-shadow: inset 0 0 0 1px var(--selection-ring); }
    .th {
      width: 70px; height: 40px; border-radius: var(--radius-sm); overflow: hidden;
      background: var(--surface-thumb); display: grid; place-items: center; color: var(--ink-faint);
    }
    .th img { width: 100%; height: 100%; object-fit: cover; }
    .txt { min-width: 0; }
    .t { font-weight: 500; color: var(--ink); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .s { margin-top: 3px; font-size: 11.5px; color: var(--ink-faint); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .s.act { color: var(--accent-ink); }
    .s.err { color: var(--status-bad); }
    .pbar { width: min(260px, 100%); height: 3px; margin-top: 6px; border-radius: 2px; background: var(--hairline-strong); overflow: hidden; }
    .pbar i { display: block; height: 100%; background: var(--accent); transition: width 300ms ease; }
    .eta { text-align: right; font-family: var(--font-mono); font-size: 11px; color: var(--ink-dim); white-space: nowrap; }
    .acts { display: flex; align-items: center; gap: 4px; justify-content: flex-end; }
    .more {
      width: 24px; height: 24px; display: grid; place-items: center; border: 0; border-radius: var(--radius-md);
      background: transparent; color: var(--ink-faint);
    }
    .more:hover { background: var(--surface-hover); color: var(--ink); }
    .retry {
      height: 22px; padding: 0 8px; border: 1px solid var(--hairline-strong); border-radius: var(--radius-md);
      background: var(--surface-pane-2); color: var(--ink); font: inherit; font-size: 11.5px;
    }
    .retry:hover { background: var(--surface-hover); }
    button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
    @media (max-width: 900px) {
      :host { grid-template-columns: 56px minmax(0, 1fr) auto; }
      .th { width: 56px; height: 32px; }
      .trk, .eta { display: none; }
    }
  `],
})
export class QueueRowComponent {
  readonly job = input.required<QueueJob>();
  /** Which group it is in. */
  readonly kind = input.required<'running' | 'waiting' | 'attention' | 'done'>();
  readonly selected = input(false);
  /** The clock, for "so far" times. */
  readonly now = input.required<number>();

  readonly picked = output<MouseEvent>();
  protected readonly keepTextOutOfPick = keepTextOutOfPick;
  readonly menu = output<MouseEvent>();
  readonly retried = output<void>();

  readonly track = computed(() => jobTrack(this.job()));
  readonly status = computed(() => jobStatus(this.job()));
  readonly progress = computed(() => jobProgress(this.job()));
  readonly time = computed(() => jobTime(this.job(), this.now()));
}
