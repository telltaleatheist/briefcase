/**
 * Briefcase's update button in the title bar's top right, the family's button
 * (the MW3 launcher's, BookForge's). It is always there (Owen, 2026-12-07: "the
 * update button should be there permanently, and if theres no update, it can
 * say check for updates"): "Check for updates" checks now, and once a newer
 * Briefcase is found it becomes "Update <version>" and pulses.
 *
 * The pulse is the launcher's `update_pulse`: a 2 s cosine between #b07414 and
 * #ffb84d on the background and border, still on hover. ease-in-out over half
 * a cycle is that cosine closely enough to see no difference.
 *
 * Pressing it asks first (the release notes, and what the update will stop if
 * the queue is running), then downloads with its percentage in the button,
 * then closes Briefcase, which the helper reopens on the new version.
 */
import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { queueGroups } from '../../core/queue-view';
import { AppUpdateService } from '../../services/app-update.service';
import { NotificationService } from '../../services/notification.service';
import { QueueService } from '../../services/queue.service';

@Component({
  selector: 'app-update-chip',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (updates.available(); as a) {
      <button
        type="button"
        class="update"
        [class.pulse]="updates.phase() === 'idle'"
        [disabled]="updates.phase() !== 'idle'"
        [attr.aria-label]="'Update Briefcase to ' + a.release!.version.text"
        title="See what's new, then update (Briefcase closes for about a minute)"
        (click)="press()">
        @switch (updates.phase()) {
          @case ('downloading') {
            Downloading{{ updates.percent() !== null ? ' ' + updates.percent() + '%' : '…' }}
          }
          @case ('installing') { Restarting… }
          @default { Update {{ a.release!.version.text }} }
        }
      </button>
    } @else if (updates.supported) {
      <button
        type="button"
        class="update quiet"
        [disabled]="updates.phase() !== 'idle'"
        title="Look for a newer Briefcase"
        (click)="checkNow()">
        {{ updates.phase() === 'checking' ? 'Checking…' : 'Check for updates' }}
      </button>
    }
  `,
  styles: [`
    :host {
      display: inline-flex;
      -webkit-app-region: no-drag;
    }

    .update {
      height: 26px;
      padding: 0 12px;
      border: 1px solid #b07414;
      border-radius: 13px;
      background: #b07414;
      color: #14100a;
      font: inherit;
      font-size: 12px;
      font-weight: 600;
      white-space: nowrap;
      cursor: default;
      -webkit-app-region: no-drag;
      font-variant-numeric: tabular-nums;
    }

    .update.quiet {
      background: transparent;
      border-color: var(--hairline-strong);
      color: var(--ink-dim);
      font-weight: 500;
    }

    .update.quiet:hover:not(:disabled) {
      border-color: #b07414;
      color: var(--ink);
    }

    .update.quiet:disabled {
      background: transparent;
      border-color: var(--hairline-strong);
      color: var(--ink-dim);
    }

    .update.pulse {
      animation: app-update-pulse 2s ease-in-out infinite;
    }

    .update.pulse:hover {
      animation: none;
      background: #ffb84d;
      border-color: #ffb84d;
    }

    .update:disabled:not(.quiet) {
      background: var(--surface-pane-2);
      border-color: #b07414;
      color: var(--ink);
    }

    @keyframes app-update-pulse {
      0%, 100% { background: #b07414; border-color: #b07414; }
      50% { background: #ffb84d; border-color: #ffb84d; }
    }

    @media (prefers-reduced-motion: reduce) {
      .update.pulse { animation: none; background: #ffb84d; border-color: #ffb84d; }
    }
  `],
})
export class AppUpdateChipComponent {
  readonly updates = inject(AppUpdateService);
  private readonly notifications = inject(NotificationService);
  private readonly queue = inject(QueueService);

  /** What is running that an update would stop, in words, or null. */
  private readonly busy = computed(() => {
    const n = queueGroups(this.queue.allJobs(), Date.now()).running.length;
    return n === 0 ? null : `The queue is running (${n} ${n === 1 ? 'job' : 'jobs'})`;
  });

  /** "Check for updates": a newer release turns this into the Update button; otherwise a toast says why not. */
  async checkNow(): Promise<void> {
    const said = await this.updates.checkNow();
    if (!this.updates.available()) this.notifications.toastOnly('info', 'Updates', said);
  }

  async press(): Promise<void> {
    const error = await this.updates.update(this.busy());
    if (error) this.notifications.error('The update did not start', error, true);
  }
}
