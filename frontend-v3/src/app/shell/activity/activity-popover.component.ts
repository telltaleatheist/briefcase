import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { QueueJob } from '../../models/queue-job.model';
import { ActivitySummary, InstallActivity, jobProgress, jobStatus, jobTime } from '../../core/queue-view';
import { jobTrack } from '../../core/track';
import { UiIconComponent, UiTrackComponent } from '../../ui';

/**
 * Activity: what is running right now. Each job with its track, a progress bar
 * and what it is doing ("Transcribing on titan · 42%") with its time left;
 * component installs below them; then how many wait for Start or need you,
 * with Start N. Presentational: everything in, intents out.
 */
@Component({
  selector: 'app-activity-popover',
  standalone: true,
  imports: [UiIconComponent, UiTrackComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { role: 'dialog', 'aria-label': 'Activity' },
  template: `
    <div class="h">
      <b>Activity</b>
      <button type="button" class="lnk" (click)="openQueue.emit()">Open Queue</button>
    </div>
    <div class="body">
      @for (job of running(); track job.id) {
        <div class="r">
          <div class="t" [title]="job.title">{{ job.title }}</div>
          <ui-track [nodes]="track(job)" [wrap]="true" />
          @if (progress(job) !== null) {
            <div class="pbar" role="progressbar" aria-valuemin="0" aria-valuemax="100" [attr.aria-valuenow]="progress(job)"><i [style.width.%]="progress(job)"></i></div>
          }
          <div class="m">
            <span class="st" [title]="status(job)">{{ status(job) }}</span>
            <span class="tc">{{ time(job) ?? '' }}</span>
          </div>
        </div>
      }
      @if (installs().length > 0) {
        <div class="sub">
          <span>Components</span>
          @if (!installing()) {
            <button type="button" class="lnk" (click)="dismissInstalls.emit()">Clear</button>
          }
        </div>
        @for (item of installs(); track item.id) {
          <div class="r inst">
            <div class="m">
              <span class="t" [title]="item.name">{{ item.name }}</span>
              @switch (item.state) {
                @case ('downloading') {
                  <span class="tc">{{ item.progress }}%</span>
                  <button type="button" class="x" [attr.aria-label]="'Cancel ' + item.name" (click)="cancelInstall.emit()">
                    <ui-icon name="close" [size]="11" />
                  </button>
                }
                @case ('queued') { <span class="dim">Queued</span> }
                @case ('done') { <span class="ok">Installed</span> }
                @case ('failed') { <span class="err" [title]="item.error ?? ''">Failed: {{ item.error }}</span> }
              }
            </div>
            @if (item.state === 'downloading') {
              <div class="pbar"><i [style.width.%]="item.progress"></i></div>
            }
          </div>
        }
      }
      @if (running().length === 0 && installs().length === 0) {
        <p class="empty">Nothing is running.</p>
      }
    </div>
    <div class="f">
      <span>{{ summary().footer ?? 'Nothing waiting' }}</span>
      @if (summary().waiting > 0) {
        <button type="button" class="lnk" (click)="start.emit()">Start {{ summary().waiting }}</button>
      }
    </div>
  `,
  styles: [`
    :host {
      display: flex; flex-direction: column; width: 360px; max-height: min(520px, calc(100vh - 80px));
      background: var(--surface-pane); color: var(--ink); font-size: 12.5px; line-height: 1.35;
      border-radius: var(--radius-lg); box-shadow: var(--shadow-menu), 0 0 0 1px var(--hairline-strong); overflow: hidden;
    }
    .h, .f, .sub { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 10px 12px; }
    .h { border-bottom: 1px solid var(--hairline); }
    .h b { font-weight: 600; }
    .body { flex: 1; min-height: 0; overflow-y: auto; }
    .r { display: flex; flex-direction: column; gap: 6px; padding: 10px 12px; border-bottom: 1px solid var(--hairline); }
    .r.inst { gap: 4px; padding: 7px 12px; }
    .t { font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
    .inst .t { flex: 1; font-weight: 400; }
    .pbar { height: 3px; border-radius: 2px; background: var(--hairline-strong); overflow: hidden; }
    .pbar i { display: block; height: 100%; background: var(--accent); transition: width 300ms ease; }
    .m { display: flex; align-items: center; justify-content: space-between; gap: 10px; color: var(--ink-faint); font-size: 11px; }
    .st { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .tc { font-family: var(--font-mono); white-space: nowrap; }
    .sub { padding: 8px 12px 2px; color: var(--ink-faint); font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; }
    .dim { color: var(--ink-faint); }
    .ok { color: var(--status-good); }
    .err { color: var(--status-bad); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 60%; }
    .x { border: 0; background: none; padding: 2px; color: var(--ink-faint); display: inline-grid; place-items: center; border-radius: var(--radius-xs); }
    .x:hover { color: var(--status-bad); background: var(--surface-hover); }
    .empty { margin: 0; padding: 18px 12px; color: var(--ink-faint); text-align: center; }
    .f { border-top: 1px solid var(--hairline); color: var(--ink-faint); font-size: 11.5px; }
    .lnk { border: 0; background: none; padding: 0; font: inherit; font-weight: 600; color: var(--accent-ink); cursor: default; }
    .lnk:hover { text-decoration: underline; }
    .lnk:focus-visible, .x:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  `],
})
export class ActivityPopoverComponent {
  readonly running = input.required<readonly QueueJob[]>();
  readonly installs = input.required<readonly InstallActivity[]>();
  readonly installing = input(false);
  readonly summary = input.required<ActivitySummary>();
  /** The clock for "so far" times. */
  readonly now = input.required<number>();

  readonly start = output<void>();
  readonly openQueue = output<void>();
  readonly cancelInstall = output<void>();
  readonly dismissInstalls = output<void>();

  track(job: QueueJob) { return jobTrack(job); }
  progress(job: QueueJob) { return jobProgress(job); }
  status(job: QueueJob) { return jobStatus(job); }
  time(job: QueueJob) { return jobTime(job, this.now()); }
}
