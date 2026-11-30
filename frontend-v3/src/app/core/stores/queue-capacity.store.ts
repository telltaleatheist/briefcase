import { HttpClient } from '@angular/common/http';
import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { toObservable } from '@angular/core/rxjs-interop';
import { Subscription, merge, of, timer } from 'rxjs';
import { catchError, switchMap } from 'rxjs/operators';
import { getApiBase } from '../runtime-url';
import { MainPoolStatus, capacityLanes } from '../queue-view';
import { QueueService } from '../../services/queue.service';

const POLL_MS = 3000;

/**
 * How much work can run at once and how much is: this computer's pool from
 * GET /queue/status, and the Crucible lanes QueueService already keeps live.
 * Read only while something shows it (the queue page): every few seconds,
 * and at once when a job starts, changes step or finishes, so the strip never
 * shows a slot taken by a job the page already shows as done. A read that
 * fails leaves this computer's lane out rather than guessing.
 */
@Injectable({ providedIn: 'root' })
export class QueueCapacityStore {
  private readonly http = inject(HttpClient);
  private readonly queue = inject(QueueService);
  private readonly apiBase = getApiBase();

  private readonly mainPool = signal<MainPoolStatus | null>(null);
  private watchers = 0;
  private poll: Subscription | null = null;

  /** Changes when a job starts, moves to another step, or stops. */
  private readonly jobSteps$ = toObservable(
    computed(() =>
      this.queue
        .allJobs()
        .map(j => `${j.id}:${j.state}:${j.tasks.find(t => t.state === 'running')?.type ?? ''}`)
        .join('|'),
    ),
  );

  readonly lanes = computed(() => capacityLanes(this.mainPool(), this.queue.lanes()?.lanes ?? null));

  /** Keep the strip live while the caller is (its DestroyRef ends the watch). */
  watch(destroyRef: DestroyRef): void {
    this.watchers++;
    if (!this.poll) {
      this.poll = merge(timer(0, POLL_MS), this.jobSteps$)
        .pipe(
          switchMap(() =>
            this.http.get<{ success: boolean; status?: { mainPool?: MainPoolStatus } }>(`${this.apiBase}/queue/status`).pipe(
              catchError((error: unknown) => {
                // The strip then leaves this computer's lane out: no number beats a made-up one.
                console.warn('[QueueCapacity] Could not read the queue status:', error);
                return of(null);
              }),
            ),
          ),
        )
        .subscribe(response => this.mainPool.set(response?.status?.mainPool ?? null));
    }
    destroyRef.onDestroy(() => {
      this.watchers--;
      if (this.watchers === 0) {
        this.poll?.unsubscribe();
        this.poll = null;
      }
    });
  }
}
