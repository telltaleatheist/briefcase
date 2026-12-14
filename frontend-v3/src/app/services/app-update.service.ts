/**
 * Briefcase's own update, from the renderer's side: @owen/app-updater's
 * UpdaterClient (the whole flow, shared by every app of Owen's), its state as
 * signals for the title bar's button. Main side:
 * electron/update/app-self-update.ts; releasing: docs/RELEASING.md.
 *
 * Every start checks once and nothing checks on a timer (Owen, 2026-12-07: "it
 * should check every time the app starts ... i dont want to hit the server
 * constantly"). Nothing installs until a person presses Update and agrees.
 *
 * Main window only: the outcome of the last update is read back once, and a
 * popout (Scout) window starting the same check or download would be a second
 * copy. A popout, like a LAN browser, gets no updater and draws no button.
 */
import { Injectable, inject, signal } from '@angular/core';
import { UpdaterClient, type UpdatePhase, type UpdaterState } from '@owen/app-updater/client';
import type { UpdaterApi } from '@owen/app-updater/preload';
import { ConfirmDialogService } from '../ui/confirm/confirm-dialog.service';
import { NotificationService } from './notification.service';

export type AppUpdateCheck = NonNullable<UpdaterState['available']>;

@Injectable({ providedIn: 'root' })
export class AppUpdateService {
  private readonly notifications = inject(NotificationService);
  private readonly dialog = inject(ConfirmDialogService);
  private readonly api: UpdaterApi | undefined = AppUpdateService.mainWindowApi();
  private readonly client = new UpdaterClient(this.api, 'Briefcase');

  /** False in a browser or a popout window: no button there. */
  readonly supported = this.client.state.supported;
  /** The last check's answer, when it found a newer release. */
  readonly available = signal<AppUpdateCheck | null>(null);
  readonly phase = signal<UpdatePhase>('idle');
  /** Download progress, 0-100, or null when the size is unknown. */
  readonly percent = signal<number | null>(null);

  constructor() {
    this.client.subscribe((s) => {
      this.available.set(s.available);
      this.phase.set(s.phase);
      this.percent.set(s.percent);
    });
  }

  private static mainWindowApi(): UpdaterApi | undefined {
    const popout = window.location.pathname.includes('/editor') && window.location.search.includes('popout=true');
    return popout ? undefined : ((window as any).electron?.appUpdater as UpdaterApi | undefined);
  }

  /** At start-up: how the last update went (as a notification), then a check. */
  async start(): Promise<void> {
    const notice = await this.client.start();
    if (notice) {
      const failed = notice.startsWith('The update to');
      if (failed) this.notifications.error('Update', notice, true);
      else this.notifications.success('Update', notice, true);
    }
  }

  /** A check a person asked for. Answers in words for the caller to show. */
  checkNow(): Promise<string> {
    return this.client.checkNow();
  }

  /**
   * The press on "Update X": the notes and what the update will stop, in the
   * app's confirm dialog; then download, close, install, reopen. `busy` names running
   * work the update would stop. Answers an error in words, or null.
   */
  async update(busy: string | null): Promise<string | null> {
    // Check again first: a release out since this copy started is the one asked about and installed
    // (Owen, 2026-12-13: Update installed 2.2.2 when 2.3.0 was already out, then offered 2.3.0).
    await this.client.refresh();
    const a = this.available();
    if (!a?.release || !this.api) return null;
    if (!a.canInstall) {
      const page = a.release.pageUrl ? ` The release page: ${a.release.pageUrl}` : '';
      this.notifications.info(`Briefcase ${a.release.version.text} is available`, `${a.cannotInstallReason ?? 'This copy cannot update itself.'}${page}`, true);
      return null;
    }
    const words = this.client.confirmText();
    if (!words) return null;
    const go = await this.dialog.confirm({
      ...words,
      detail: (busy ? `${busy}; updating closes Briefcase and stops it. ` : '') + words.detail,
      icon: 'download',
      confirmLabel: 'Update now',
      cancelLabel: 'Not now',
      tone: busy ? 'warning' : 'default',
    });
    if (!go) return null;
    const error = await this.client.downloadAndInstall();
    if (error) this.client.reset();
    return error;
  }
}
