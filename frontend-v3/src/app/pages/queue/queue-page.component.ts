import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, signal } from '@angular/core';
import { takeUntilDestroyed, toObservable } from '@angular/core/rxjs-interop';
import { EMPTY, interval } from 'rxjs';
import { switchMap } from 'rxjs/operators';
import { QueueJob } from '../../models/queue-job.model';
import { queueGroups, queueRowMenu } from '../../core/queue-view';
import { QueueCapacityStore } from '../../core/stores/queue-capacity.store';
import { QueueRunService } from '../../core/stores/queue-run.service';
import { QueueSelectionStore } from '../../core/stores/queue-selection.store';
import { WorkspaceActionsService } from '../../core/stores/workspace-actions.service';
import { ErrorSurface } from '../../core/error-surface.service';
import { QueueService } from '../../services/queue.service';
import { MenuOverlayService, UiButtonComponent, UiIconComponent } from '../../ui';
import { CapacityStripComponent } from './capacity-strip.component';
import { QueueRowComponent } from './queue-row.component';
import { ConfirmDialogService } from '../../ui/confirm/confirm-dialog.service';

/**
 * The queue page: what can run at once (the capacity strip), then the jobs in
 * the groups that say what they need from you: Running, Waiting for Start,
 * Needs attention, Done today. Each row has its track. Selecting rows shows
 * them in the inspector, where a waiting one's recipe and trim are edited.
 *
 * Nothing starts but Start (staging-first). A container over QueueService;
 * opening a video goes out as a workspace action.
 */
@Component({
  selector: 'app-queue-page',
  standalone: true,
  imports: [CapacityStripComponent, QueueRowComponent, UiButtonComponent, UiIconComponent],
  templateUrl: './queue-page.component.html',
  styleUrl: './queue-page.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class QueuePageComponent {
  private readonly confirmDialog = inject(ConfirmDialogService);
  private readonly queue = inject(QueueService);
  private readonly run = inject(QueueRunService);
  readonly selection = inject(QueueSelectionStore);
  readonly capacity = inject(QueueCapacityStore);
  private readonly menus = inject(MenuOverlayService);
  private readonly actions = inject(WorkspaceActionsService);
  private readonly errorSurface = inject(ErrorSurface);

  /** The clock for "so far" times: ticks each second while something runs. */
  readonly now = signal(Date.now());

  readonly groups = computed(() => queueGroups(this.queue.allJobs(), this.now()));
  readonly empty = computed(() => this.queue.allJobs().length === 0);
  /** The rows in the order they are shown, for shift-click ranges. */
  private readonly ordered = computed(() => {
    const g = this.groups();
    return [...g.running, ...g.waiting, ...g.attention, ...g.done];
  });
  private anchorId: string | null = null;

  constructor() {
    const destroyRef = inject(DestroyRef);
    this.capacity.watch(destroyRef);

    const running = computed(() => this.groups().running.length > 0);
    toObservable(running)
      .pipe(
        switchMap(on => (on ? interval(1000) : EMPTY)),
        takeUntilDestroyed(),
      )
      .subscribe(() => this.now.set(Date.now()));

    // A selected job that leaves the queue leaves the selection.
    effect(() => {
      const live = new Set(this.queue.allJobs().map(j => j.id));
      const selected = this.selection.selectedJobIds();
      if ([...selected].some(id => !live.has(id))) {
        this.selection.set([...selected].filter(id => live.has(id)));
      }
    }, { allowSignalWrites: true });

    // Leaving the queue page leaves the inspector to the library.
    destroyRef.onDestroy(() => this.selection.clear());
  }

  isSelected(job: QueueJob): boolean {
    return this.selection.selectedJobIds().has(job.id);
  }

  /** Click selects one; ⌘-click adds or drops one; shift-click selects the run from the last click. */
  pick(job: QueueJob, event: MouseEvent): void {
    const ids = new Set(this.selection.selectedJobIds());
    if (event.shiftKey && this.anchorId) {
      const order = this.ordered().map(j => j.id);
      const [a, b] = [order.indexOf(this.anchorId), order.indexOf(job.id)].sort((x, y) => x - y);
      if (a >= 0) {
        this.selection.set(order.slice(a, b + 1));
        return;
      }
    }
    if (event.metaKey || event.ctrlKey) {
      if (ids.has(job.id)) ids.delete(job.id);
      else ids.add(job.id);
      this.selection.set(ids);
    } else {
      this.selection.set([job.id]);
    }
    this.anchorId = job.id;
  }

  openMenu(job: QueueJob, event: MouseEvent): void {
    this.menus.open({ x: event.clientX, y: event.clientY }, queueRowMenu(job), id => this.onMenu(job, id));
  }

  private onMenu(job: QueueJob, id: string): void {
    switch (id) {
      case 'start': void this.run.start([job.id]); break;
      case 'remove':
        if (job.state === 'pending') this.queue.removeJob(job.id);
        else this.queue.removeFinishedJobs([job.id]);
        break;
      case 'stop-recording': this.queue.stopRecording(job.id); break;
      case 'cancel': this.queue.cancelJobs([job.id]); break;
      case 'retry': this.retry([job]); break;
      case 'open': if (job.videoId) this.actions.dispatch({ type: 'openEditor', videoId: job.videoId }); break;
      case 'locate': if (job.videoId) this.actions.dispatch({ type: 'locateVideo', videoId: job.videoId }); break;
    }
  }

  // ── Group actions ──

  startWaiting(): void {
    void this.run.start(this.groups().waiting.map(j => j.id));
  }

  async removeWaiting(): Promise<void> {
    const waiting = this.groups().waiting;
    const go = await this.confirmDialog.confirm({
      title: 'Remove Waiting Items',
      message: `Remove the ${waiting.length} ${waiting.length === 1 ? 'item' : 'items'} waiting for Start?`,
      icon: 'trash',
      confirmLabel: 'Remove',
      tone: 'danger',
    });
    if (!go) return;
    waiting.forEach(j => this.queue.removeJob(j.id));
  }

  stopRunning(): void {
    this.queue.stopProcessing().subscribe({
      error: (error: unknown) => this.errorSurface.surfaceError("Couldn't stop the running jobs", error),
    });
  }

  /** Put failed jobs back to wait for Start, with the same steps. */
  retry(jobs: readonly QueueJob[]): void {
    const fresh = jobs.map(j => this.queue.requeueJob(j.id)).filter((j): j is QueueJob => !!j);
    if (fresh.length > 0) this.selection.set(fresh.map(j => j.id));
  }

  retryAll(): void {
    this.retry(this.groups().attention);
  }

  clearDone(): void {
    this.queue.removeFinishedJobs(this.groups().done.map(j => j.id));
  }
}
