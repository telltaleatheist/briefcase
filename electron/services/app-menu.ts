// Briefcase/electron/services/app-menu.ts
import { BrowserWindow, Menu, MenuItemConstructorOptions, app, ipcMain, WebContents } from 'electron';
import * as log from 'electron-log';

/** The File menu's Export… item, enabled only while the focused window shows the Cut Room. */
const EXPORT_ITEM_ID = 'cut-room-export';

/**
 * The application menu: the platform's standard menus (as Electron's default menu has them),
 * with a File menu whose Export… (⌘E) exports the Cut Room's open or picked projects. The item
 * is enabled only while the focused window is showing the Cut Room: each window's renderer says
 * so over 'cut-room:showing', and choosing it sends 'menu-export' to that window.
 *
 * While the Cut Room has the keyboard, its own ⌘E handler takes the key first (a key the page
 * handles never reaches the menu), so the accelerator and the page never both export.
 */
export class AppMenu {
  /** The windows (by webContents id) whose Cut Room is showing. */
  private readonly showing = new Set<number>();

  install(): void {
    const isMac = process.platform === 'darwin';
    const template: MenuItemConstructorOptions[] = [
      ...(isMac ? [{ role: 'appMenu' as const }] : []),
      {
        label: 'File',
        submenu: [
          {
            id: EXPORT_ITEM_ID,
            label: 'Export…',
            accelerator: 'CmdOrCtrl+E',
            enabled: false,
            click: () => this.exportFromFocused(),
          },
          { type: 'separator' },
          isMac ? { role: 'close' } : { role: 'quit' },
        ],
      },
      { role: 'editMenu' },
      { role: 'viewMenu' },
      { role: 'windowMenu' },
    ];
    Menu.setApplicationMenu(Menu.buildFromTemplate(template));

    ipcMain.on('cut-room:showing', (event, on: unknown) => this.setShowing(event.sender, on === true));
    app.on('browser-window-focus', () => this.refresh());
    app.on('browser-window-blur', () => this.refresh());
  }

  private setShowing(sender: WebContents, on: boolean): void {
    const id = sender.id;
    if (on) {
      if (!this.showing.has(id)) sender.once('destroyed', () => {
        this.showing.delete(id);
        this.refresh();
      });
      this.showing.add(id);
    } else {
      this.showing.delete(id);
    }
    this.refresh();
  }

  /** Enable Export… while the focused window's Cut Room is showing. */
  private refresh(): void {
    const item = Menu.getApplicationMenu()?.getMenuItemById(EXPORT_ITEM_ID);
    if (!item) return;
    const focused = BrowserWindow.getFocusedWindow();
    item.enabled = !!focused && !focused.isDestroyed() && this.showing.has(focused.webContents.id);
  }

  private exportFromFocused(): void {
    const focused = BrowserWindow.getFocusedWindow();
    if (!focused || focused.isDestroyed() || !this.showing.has(focused.webContents.id)) {
      log.warn('File > Export chosen with no Cut Room showing in the focused window');
      return;
    }
    focused.webContents.send('menu-export');
  }
}
