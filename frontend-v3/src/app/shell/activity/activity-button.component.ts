import { ChangeDetectionStrategy, Component, ElementRef, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed, toObservable } from '@angular/core/rxjs-interop';
import { CdkConnectedOverlay, CdkOverlayOrigin, ConnectedPosition } from '@angular/cdk/overlay';
import { EMPTY, interval } from 'rxjs';
import { switchMap } from 'rxjs/operators';
import { InstallActivity, activitySummary, queueGroups } from '../../core/queue-view';
import { NavigationStore } from '../../core/stores/navigation.store';
import { QueueRunService } from '../../core/stores/queue-run.service';
import { ComponentService } from '../../services/component.service';
import { QueueService } from '../../services/queue.service';
import { SetupDownloadService } from '../../services/setup-download.service';
import { ActivityPopoverComponent } from './activity-popover.component';

/**
 * The toolbar's Activity button: a ring that fills with the progress of what
 * is running and shows how many things are, opening Activity below it. It
 * replaces the old download dock, so component installs are counted and
 * listed here too. Reads QueueService and SetupDownloadService; Start goes
 * through QueueRunService (nothing starts without it).
 */
@Component({
  selector: 'app-activity-button',
  standalone: true,
  imports: [CdkConnectedOverlay, CdkOverlayOrigin, ActivityPopoverComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <button
      type="button"
      class="tb"
      cdkOverlayOrigin
      #origin="cdkOverlayOrigin"
      [class.on]="open()"
      [attr.aria-expanded]="open()"
      aria-haspopup="dialog"
      [title]="title()"
      (click)="open.set(!open())">
      <span class="ring" [class.live]="summary().count > 0" [style.--p]="summary().progress ?? 0">
        <span>{{ summary().count }}</span>
      </span>
      Activity
      @if (summary().attention > 0) {
        <i class="dot" aria-hidden="true"></i>
      }
    </button>
    <ng-template
      cdkConnectedOverlay
      [cdkConnectedOverlayOrigin]="origin"
      [cdkConnectedOverlayOpen]="open()"
      [cdkConnectedOverlayPositions]="positions"
      [cdkConnectedOverlayViewportMargin]="8"
      [cdkConnectedOverlayPush]="true"
      (overlayOutsideClick)="onOutsideClick($event)"
      (overlayKeydown)="onKeydown($event)"
      (detach)="open.set(false)">
      <app-activity-popover
        [running]="groups().running"
        [installs]="installs()"
        [installing]="downloads.running()"
        [summary]="summary()"
        [now]="now()"
        (start)="startWaiting()"
        (openQueue)="openQueue()"
        (cancelInstall)="downloads.cancelCurrent()"
        (dismissInstalls)="downloads.dismiss()" />
    </ng-template>
  `,
  styles: [`
    :host { display: contents; }
    .tb {
      height: var(--control-height); display: inline-flex; align-items: center; gap: 7px; padding: 0 9px 0 5px;
      border: 1px solid transparent; border-radius: var(--radius-md); background: transparent;
      color: var(--ink-dim); font: inherit; font-weight: 500; white-space: nowrap; cursor: default; position: relative;
      -webkit-app-region: no-drag;
    }
    .tb:hover, .tb.on { background: var(--surface-hover); color: var(--ink); }
    .tb:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
    .ring {
      --p: 0;
      width: 22px; height: 22px; border-radius: 50%; display: grid; place-items: center;
      background: conic-gradient(var(--accent) calc(var(--p) * 1%), var(--hairline-strong) 0);
    }
    .ring:not(.live) { background: var(--hairline-strong); }
    .ring span {
      width: 16px; height: 16px; border-radius: 50%; display: grid; place-items: center;
      background: var(--surface-pane-2); font-family: var(--font-mono); font-size: 9.5px; font-weight: 600; color: var(--ink);
    }
    .dot { position: absolute; top: 5px; left: 21px; width: 6px; height: 6px; border-radius: 50%; background: var(--status-bad); }
  `],
})
export class ActivityButtonComponent {
  private readonly queue = inject(QueueService);
  private readonly run = inject(QueueRunService);
  private readonly nav = inject(NavigationStore);
  private readonly components = inject(ComponentService);
  private readonly host = inject(ElementRef<HTMLElement>);
  readonly downloads = inject(SetupDownloadService);

  readonly open = signal(false);
  /** The clock for "so far" times: ticks each second while Activity is open. */
  readonly now = signal(Date.now());

  readonly positions: ConnectedPosition[] = [
    { originX: 'end', originY: 'bottom', overlayX: 'end', overlayY: 'top', offsetY: 6 },
    { originX: 'start', originY: 'bottom', overlayX: 'start', overlayY: 'top', offsetY: 6 },
  ];

  readonly groups = computed(() => queueGroups(this.queue.allJobs(), this.now()));

  readonly installs = computed<InstallActivity[]>(() => {
    if (!this.downloads.visible()) return [];
    const names = new Map(this.components.components().map(c => [c.id, c.name]));
    const failed = this.downloads.failed();
    return this.downloads.order().map(id => {
      const status = this.downloads.statusOf(id);
      return {
        id,
        name: names.get(id) ?? id,
        state: status === 'idle' ? 'queued' : status,
        progress: this.downloads.pctOf(id),
        error: failed[id] ?? null,
      };
    });
  });

  readonly summary = computed(() => activitySummary(this.groups(), this.installs()));

  readonly title = computed(() => {
    const s = this.summary();
    const running = s.count === 0 ? 'Nothing running' : `${s.count} running`;
    return s.footer ? `${running} · ${s.footer}` : running;
  });

  constructor() {
    toObservable(this.open)
      .pipe(
        switchMap(on => (on ? interval(1000) : EMPTY)),
        takeUntilDestroyed(),
      )
      .subscribe(() => this.now.set(Date.now()));
  }

  onOutsideClick(event: MouseEvent): void {
    // A click on the button itself toggles; anything else outside closes.
    if (this.host.nativeElement.contains(event.target as Node)) return;
    this.open.set(false);
  }

  onKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') this.open.set(false);
  }

  startWaiting(): void {
    void this.run.start(this.groups().waiting.map(j => j.id));
  }

  openQueue(): void {
    this.open.set(false);
    this.nav.goTo('queue');
  }
}
