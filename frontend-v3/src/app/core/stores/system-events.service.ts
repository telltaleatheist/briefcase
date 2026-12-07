import { Injectable, NgZone, inject } from '@angular/core';
import { NotificationService } from '../../services/notification.service';
import { QueueService } from '../../services/queue.service';
import { LibraryService } from '../../services/library.service';

/**
 * Renderer half of the Electron system events (fallback-audit burn list):
 * backend crash and restart, which were previously silent. In a LAN browser
 * these events simply never fire — no Electron gating needed. Briefcase's own
 * update is AppUpdateService's, not this.
 *
 * Instantiated once by the app shell; listeners live for the app's lifetime
 * (window-scoped events for a root service — nothing to tear down).
 */
@Injectable({ providedIn: 'root' })
export class SystemEventsService {
  private notifications = inject(NotificationService);
  private queueService = inject(QueueService);
  private libraryService = inject(LibraryService);
  private zone = inject(NgZone);

  private started = false;

  start(): void {
    if (this.started) {
      return;
    }
    this.started = true;

    window.addEventListener('electron-backend-unexpected-exit', () => {
      this.zone.run(() => {
        this.notifications.error(
          'Backend crashed',
          'The processing engine stopped unexpectedly — restarting it now. In-flight jobs will resume or resubmit from the queue.',
          true
        );
      });
    });

    window.addEventListener('electron-backend-restarted', () => {
      this.zone.run(() => {
        this.notifications.success('Backend restarted', 'Reconnected — refreshing data.', true);
        // Reconcile state that may have drifted while the backend was down.
        void this.queueService.refreshFromBackend();
        this.libraryService.getCurrentLibrary().subscribe();
      });
    });
  }
}
