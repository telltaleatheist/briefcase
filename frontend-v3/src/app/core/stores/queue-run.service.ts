import { Injectable, inject } from '@angular/core';
import { toObservable } from '@angular/core/rxjs-interop';
import { firstValueFrom } from 'rxjs';
import { filter, take, timeout } from 'rxjs/operators';
import { QueueService } from '../../services/queue.service';
import { NotificationService } from '../../services/notification.service';
import { ErrorSurface } from '../error-surface.service';

/** How long Start waits for staged links to have their titles before giving up on them. */
const TITLE_WAIT_MS = 60_000;

/**
 * Starts staged jobs: the one way anything in the queue runs (staging-first).
 * The queue page's Start, the Activity popover's Start, a row's Start, the Add
 * sheet's Download N and the inspector's Run now all come here with the ids
 * they mean, so a job the user parked is never swept along.
 *
 * A link still looking up its title is waited for (its title names the file);
 * one that never gets one is left staged, saying so.
 */
@Injectable({ providedIn: 'root' })
export class QueueRunService {
  private readonly queue = inject(QueueService);
  private readonly notifications = inject(NotificationService);
  private readonly errorSurface = inject(ErrorSurface);

  private readonly pending$ = toObservable(this.queue.pendingJobs);

  /** Start these staged jobs (every staged job when `jobIds` is omitted). */
  async start(jobIds?: readonly string[]): Promise<void> {
    const staged = this.queue.pendingJobs();
    const ids = (jobIds ? staged.filter(j => jobIds.includes(j.id)) : staged).map(j => j.id);
    if (ids.length === 0) return;

    const unresolved = () => this.queue.pendingJobs().filter(j => ids.includes(j.id) && j.titleResolved === false);
    if (unresolved().length > 0) {
      const n = unresolved().length;
      this.notifications.info('Building titles', `Waiting for ${n} ${n === 1 ? 'title' : 'titles'} before starting…`);
      try {
        // pending$ replays its last value, which can predate the jobs just
        // staged (the Add sheet stages and starts in one go), so each emission
        // is only a cue: the queue as it is now decides.
        await firstValueFrom(
          this.pending$.pipe(
            filter(() => unresolved().length === 0),
            take(1),
            timeout(TITLE_WAIT_MS),
          ),
        );
      } catch {
        const left = unresolved().length;
        this.notifications.error(
          'Titles not found',
          `${left} ${left === 1 ? 'link has' : 'links have'} no title yet, so ${left === 1 ? 'it was' : 'they were'} left waiting for Start. Try Start again.`,
        );
        const ready = ids.filter(id => !unresolved().some(j => j.id === id));
        if (ready.length === 0) return;
        ids.splice(0, ids.length, ...ready);
      }
    }

    try {
      const { jobIdMap, warnings } = await firstValueFrom(this.queue.submitJobs(ids));
      const count = jobIdMap.size;
      if (count > 0) {
        this.notifications.success('Started', `Started ${count} ${count === 1 ? 'item' : 'items'}`);
      }
      for (const warning of warnings) {
        this.notifications.warning('Started without some steps', warning);
      }
    } catch (error) {
      this.errorSurface.surfaceError("Couldn't start the queue", error);
    }
  }
}
