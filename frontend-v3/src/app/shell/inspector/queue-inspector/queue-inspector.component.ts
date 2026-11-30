import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { QueueJob, createQueueTask } from '../../../models/queue-job.model';
import { jobStatus, queueRowMenu } from '../../../core/queue-view';
import { jobTrack } from '../../../core/track';
import { PIPELINE_STEPS, PipelineStep, PipelineStepType } from '../../../core/stores/pipeline-presets.service';
import { QueueRunService } from '../../../core/stores/queue-run.service';
import { QueueSelectionStore } from '../../../core/stores/queue-selection.store';
import { WorkspaceActionsService } from '../../../core/stores/workspace-actions.service';
import { NotificationService } from '../../../services/notification.service';
import { QueueService } from '../../../services/queue.service';
import { UiButtonComponent, UiIconComponent, UiTrackComponent } from '../../../ui';
import type { MenuItem } from '../../../ui/menu/menu-entry';
import { ProcessConfigComponent } from '../process-config/process-config.component';

const PIPELINE_TYPES = new Set<string>(PIPELINE_STEPS.map(s => s.type));

/**
 * The inspector for jobs selected on the queue page. Jobs waiting for Start
 * show their track and their recipe to edit, the trim first (two timecodes;
 * the end is an amount off the end): Save changes keeps the edit, Start saves
 * and starts. Any other job shows its track, what it is doing or why it
 * failed, and what can be done with it (Retry, Cancel, Stop Recording, Open in
 * Scout, Show in Library, Remove).
 */
@Component({
  selector: 'app-queue-inspector',
  standalone: true,
  imports: [ProcessConfigComponent, UiButtonComponent, UiIconComponent, UiTrackComponent],
  templateUrl: './queue-inspector.component.html',
  styleUrl: './queue-inspector.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class QueueInspectorComponent {
  private readonly queue = inject(QueueService);
  private readonly run = inject(QueueRunService);
  private readonly selection = inject(QueueSelectionStore);
  private readonly actions = inject(WorkspaceActionsService);
  private readonly notifications = inject(NotificationService);

  /** The selected jobs, live. */
  readonly jobs = computed<QueueJob[]>(() => {
    const ids = this.selection.selectedJobIds();
    return this.queue.allJobs().filter(j => ids.has(j.id));
  });
  readonly single = computed(() => (this.jobs().length === 1 ? this.jobs()[0] : null));
  /** Every selected job waits for Start: their recipe can be edited. */
  readonly editable = computed(() => this.jobs().length > 0 && this.jobs().every(j => j.state === 'pending'));
  private readonly first = computed(() => this.jobs()[0] ?? null, { equal: (a, b) => a?.id === b?.id });

  readonly track = computed(() => {
    const job = this.single();
    return job ? jobTrack(job) : [];
  });
  readonly status = computed(() => {
    const job = this.single();
    return job ? jobStatus(job) : '';
  });
  readonly failed = computed(() => {
    const job = this.single();
    return !!job && (job.state === 'failed' || job.tasks.some(t => t.state === 'failed') || job.trimTask?.state === 'failed');
  });
  /** What can be done with the one selected job that is not waiting. */
  readonly jobActions = computed<MenuItem[]>(() => {
    const job = this.single();
    if (!job || job.state === 'pending') return [];
    return queueRowMenu(job).filter((e): e is MenuItem => e.kind === 'item');
  });

  // ── The recipe of the waiting jobs, seeded from the first ──

  /** The first job's recipe steps (its other tasks, like the download, are kept as they are). */
  readonly initialSteps = computed<PipelineStep[]>(() => {
    const job = this.first();
    if (!job) return [];
    return untracked(() => job.tasks)
      .filter(t => PIPELINE_TYPES.has(t.type))
      .map(t => ({ type: t.type as PipelineStepType, config: { ...t.options } }));
  });
  /** Offer Align Words when a selected job already has it. */
  readonly offerAlignWords = computed(() => this.jobs().some(j => j.tasks.some(t => t.type === 'align-words')));
  readonly trimOn = signal(false);
  readonly trimStart = signal<number | null>(null);
  readonly trimEnd = signal<number | null>(null);

  readonly heading = computed(() => (this.jobs().length === 1 ? 'Recipe for this item' : `Recipe for these ${this.jobs().length}`));

  constructor() {
    // Seed the trim card from the first job when the selection moves (not on
    // every change to that job, so an edit in progress is never overwritten).
    effect(() => {
      const job = this.first();
      untracked(() => {
        const start = job?.trimStartTime ?? null;
        const end = job?.trimEndTime ?? null;
        this.trimStart.set(start);
        this.trimEnd.set(end);
        this.trimOn.set((start ?? 0) > 0 || (end ?? 0) > 0);
      });
    }, { allowSignalWrites: true });
  }

  /** Save the recipe and trim onto every selected waiting job. Returns the jobs saved. */
  save(steps: PipelineStep[], quiet = false): string[] {
    const saved: string[] = [];
    const on = this.trimOn();
    const start = on ? this.trimStart() : null;
    const end = on ? this.trimEnd() : null;
    for (const job of this.jobs()) {
      if (job.state !== 'pending') continue;
      const kept = job.tasks.filter(t => !PIPELINE_TYPES.has(t.type));
      this.queue.updateJobTasks(job.id, [...kept, ...steps.map(s => createQueueTask(s.type, { ...s.config }))]);
      this.queue.updateJobTrim(job.id, start && start > 0 ? start : undefined, end && end > 0 ? end : undefined);
      saved.push(job.id);
    }
    if (!quiet) {
      if (saved.length > 0) {
        this.notifications.success('Saved', `Saved the recipe of ${saved.length} ${saved.length === 1 ? 'item' : 'items'}`);
      } else {
        this.notifications.info('Nothing saved', 'Those items are no longer waiting for Start');
      }
    }
    return saved;
  }

  /** Save, then start them. */
  saveAndStart(steps: PipelineStep[]): void {
    const saved = this.save(steps, true);
    if (saved.length > 0) void this.run.start(saved);
  }

  removeWaiting(): void {
    this.jobs().filter(j => j.state === 'pending').forEach(j => this.queue.removeJob(j.id));
  }

  act(id: string): void {
    const job = this.single();
    if (!job) return;
    switch (id) {
      case 'retry': {
        const fresh = this.queue.requeueJob(job.id);
        if (fresh) this.selection.set([fresh.id]);
        break;
      }
      case 'cancel': this.queue.cancelJobs([job.id]); break;
      case 'stop-recording': this.queue.stopRecording(job.id); break;
      case 'open': if (job.videoId) this.actions.dispatch({ type: 'openEditor', videoId: job.videoId }); break;
      case 'locate': if (job.videoId) this.actions.dispatch({ type: 'locateVideo', videoId: job.videoId }); break;
      case 'remove': this.queue.removeFinishedJobs([job.id]); break;
    }
  }
}
