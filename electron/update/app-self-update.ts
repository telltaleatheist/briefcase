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
 * presses Update and agrees in the app's own confirm dialog (the renderer's).
 */
import { app, ipcMain } from 'electron';
import * as log from 'electron-log';
import { createElectronUpdater, registerUpdaterIpc } from '@owen/app-updater/electron';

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
}
