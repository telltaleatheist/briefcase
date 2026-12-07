/**
 * Briefcase updating itself: @owen/app-updater, shared with every Electron app
 * of Owen's (github.com/telltaleatheist/app-updater, README there). This file
 * is only the wiring.
 *
 * Where releases live is in `app-updater.json` (shipped in resources/, at the
 * project root in a dev run): the catalog addresses. The catalog,
 * https://owenmorgan.com/apps/catalog.json, gives Briefcase's release repo
 * (telltaleatheist/briefcase itself, which is public) and the file names
 * `scripts/publish-update.js` uploads. docs/RELEASING.md has the whole flow.
 *
 * The renderer draws it: the title bar's update button
 * (frontend-v3/src/app/shell/toolbar/app-update-chip.component.ts). Every start
 * checks once, nothing checks on a timer, and nothing installs until a person
 * presses Update and agrees to the dialog this file shows.
 */
import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import * as log from 'electron-log';
import { createElectronUpdater, registerUpdaterIpc } from '@owen/app-updater/electron';

/** The words of the "Update now?" dialog, from UpdaterClient.confirmText() plus what is running. */
export interface UpdateConfirmWords {
  title: string;
  message: string;
  detail: string;
  /** True when work is running that the update will stop: a warning, not a question. */
  warn: boolean;
}

/**
 * `quit` must close Briefcase for real: app.quit() alone meets the
 * "press ⌘Q again" toast and the tray, and the installer cannot replace files
 * while the backend child runs. main.ts passes its gracefulExit.
 */
export function registerAppSelfUpdate(quit: () => void): void {
  const made = createElectronUpdater(app, {
    log: (line) => log.info(`[app-update] ${line}`),
    overrides: { quit },
  });
  made.then(
    ({ updater, problems }) => {
      for (const p of problems) log.warn(`[app-update] settings: ${p}`);
      log.info(`[app-update] ready: version ${updater.current.text}, target ${updater.target.kind}, app ${updater.settings.app}`);
    },
    (err: unknown) => log.error(`[app-update] not available: ${err instanceof Error ? err.message : String(err)}`),
  );
  registerUpdaterIpc(ipcMain, made.then((m) => m.updater));

  // Asked before anything downloads: the release notes, and that Briefcase closes for about a minute.
  ipcMain.handle('app-updater:confirm', async (event, words: UpdateConfirmWords) => {
    const win = BrowserWindow.fromWebContents(event.sender) ?? undefined;
    const options: Electron.MessageBoxOptions = {
      type: words.warn ? 'warning' : 'question',
      title: words.title,
      message: words.message,
      detail: words.detail,
      buttons: ['Update now', 'Not now'],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    };
    const { response } = win ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options);
    return response === 0;
  });
}
