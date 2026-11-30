import { Injectable, inject } from '@angular/core';
import { ErrorSurface } from '../core/error-surface.service';

// Type definitions for the Electron API exposed via preload
interface ElectronAPI {
  selectDirectory: () => Promise<string | null>;
  openDirectoryPicker: () => Promise<{ canceled: boolean; filePaths: string[] }>;
  showOpenDialog: (options: any) => Promise<{ canceled: boolean; filePaths: string[] }>;
  openFile: (filePath: string) => Promise<string>;
  openInBrowser: (filePath: string) => Promise<{ success: boolean; error?: string }>;
  openMultipleFiles: (filePaths: string[]) => Promise<{ success: boolean; error?: string }>;
  showInFolder: (filePath: string) => Promise<void>;
  setCutRoomShowing?: (showing: boolean) => void;
  openExternal: (url: string) => Promise<void>;
  getAppVersion: () => Promise<string>;
  saveConsoleLogs: (filename: string, content: string) => Promise<string>;
  openEditorWindow: (videoData: { videoId: string; videoPath?: string; videoTitle: string; startSeconds?: number }) => Promise<{ success: boolean; error?: string }>;
  captureWebPage: (options: { url: string; savePath: string; timeout?: number }) => Promise<{
    success: boolean;
    filePath?: string;
    method?: string;
    error?: string;
    pageTitle?: string;
  }>;
  fetchFavicon: (domain: string, saveDir: string) => Promise<{ success: boolean; faviconPath?: string; error?: string }>;
}

declare global {
  interface Window {
    electron?: ElectronAPI;
  }
}

@Injectable({
  providedIn: 'root'
})
export class ElectronService {
  private errorSurface = inject(ErrorSurface);

  /**
   * Check if running in Electron environment
   */
  get isElectron(): boolean {
    return !!(window.electron);
  }

  /**
   * Open a directory picker dialog
   * Returns the selected path or null if cancelled
   */
  async selectDirectory(): Promise<string | null> {
    if (!this.isElectron) {
      console.warn('selectDirectory: Not running in Electron');
      return null;
    }

    try {
      return await window.electron!.selectDirectory();
    } catch (error) {
      console.error('Error selecting directory:', error);
      return null;
    }
  }

  /**
   * Open a directory picker with more options
   */
  async openDirectoryPicker(): Promise<string | null> {
    if (!this.isElectron) {
      console.warn('openDirectoryPicker: Not running in Electron');
      return null;
    }

    try {
      const result = await window.electron!.openDirectoryPicker();
      if (result.canceled || result.filePaths.length === 0) {
        return null;
      }
      return result.filePaths[0];
    } catch (error) {
      console.error('Error opening directory picker:', error);
      return null;
    }
  }

  /**
   * Open a file in its default application
   */
  async openFile(filePath: string): Promise<void> {
    if (!this.isElectron) {
      console.warn('openFile: Not running in Electron');
      return;
    }

    try {
      await window.electron!.openFile(filePath);
    } catch (error) {
      this.errorSurface.surfaceError("Couldn't open the file — it may have moved or been deleted", error);
    }
  }

  /**
   * Open a local file in the default web browser.
   * More reliable than openFile for MHTML/HTML files that may not have
   * a default application associated with them.
   */
  async openInBrowser(filePath: string): Promise<{ success: boolean; error?: string }> {
    if (!this.isElectron) {
      console.warn('openInBrowser: Not running in Electron');
      return { success: false, error: 'Not running in Electron' };
    }

    try {
      return await window.electron!.openInBrowser(filePath);
    } catch (error: any) {
      this.errorSurface.surfaceError("Couldn't open the file in a browser", error);
      return { success: false, error: error.message };
    }
  }

  /**
   * Open multiple files in their default application (as tabs if supported)
   * On macOS, files will open as tabs in QuickTime if user has tab preference enabled
   */
  async openMultipleFiles(filePaths: string[]): Promise<void> {
    if (!this.isElectron) {
      console.warn('openMultipleFiles: Not running in Electron');
      return;
    }

    try {
      await window.electron!.openMultipleFiles(filePaths);
    } catch (error) {
      this.errorSurface.surfaceError("Couldn't open the files — they may have moved or been deleted", error);
    }
  }

  /**
   * Show a file in Finder/Explorer
   */
  async showInFolder(filePath: string): Promise<void> {
    if (!this.isElectron) {
      console.warn('showInFolder: Not running in Electron');
      return;
    }

    try {
      await window.electron!.showInFolder(filePath);
    } catch (error) {
      this.errorSurface.surfaceError("Couldn't show the file in Finder — it may have moved", error);
    }
  }

  /**
   * Tell the File menu whether this window is showing the Cut Room: its Export… (⌘E) is enabled
   * only then. Nothing outside Electron.
   */
  setCutRoomShowing(showing: boolean): void {
    window.electron?.setCutRoomShowing?.(showing);
  }

  /** File ▸ Export… was chosen while this window shows the Cut Room. Returns the stop. */
  onCutRoomExport(handler: () => void): () => void {
    const listener = () => handler();
    window.addEventListener('electron-cut-room-export', listener);
    return () => window.removeEventListener('electron-cut-room-export', listener);
  }

  /**
   * Get the app version
   */
  async getAppVersion(): Promise<string> {
    if (!this.isElectron) {
      return 'dev';
    }

    try {
      return await window.electron!.getAppVersion();
    } catch (error) {
      console.error('Error getting app version:', error);
      return 'unknown';
    }
  }

  /**
   * Save console logs to the logs directory
   * Returns the path where logs were saved
   */
  async saveConsoleLogs(filename: string, content: string): Promise<string | null> {
    if (!this.isElectron) {
      console.warn('saveConsoleLogs: Not running in Electron');
      return null;
    }

    try {
      return await window.electron!.saveConsoleLogs(filename, content);
    } catch (error) {
      console.error('Error saving console logs:', error);
      return null;
    }
  }

  /**
   * Open external URL in default browser
   */
  async openExternal(url: string): Promise<void> {
    if (!this.isElectron) {
      // Fallback for non-Electron: open in new tab
      window.open(url, '_blank');
      return;
    }

    try {
      await window.electron!.openExternal(url);
    } catch (error) {
      console.error('Error opening external URL:', error);
      // Fallback to window.open
      window.open(url, '_blank');
    }
  }

  /**
   * Capture a web page as MHTML
   */
  async captureWebPage(options: { url: string; savePath: string; timeout?: number }): Promise<{
    success: boolean;
    filePath?: string;
    method?: string;
    error?: string;
    pageTitle?: string;
  }> {
    if (!this.isElectron) {
      console.warn('captureWebPage: Not running in Electron');
      return { success: false, error: 'Not running in Electron' };
    }

    try {
      return await window.electron!.captureWebPage(options);
    } catch (error) {
      console.error('Error capturing web page:', error);
      return { success: false, error: (error as Error).message };
    }
  }

  /**
   * Fetch and cache a favicon for a domain
   */
  async fetchFavicon(domain: string, saveDir: string): Promise<{ success: boolean; faviconPath?: string; error?: string }> {
    if (!this.isElectron) {
      console.warn('fetchFavicon: Not running in Electron');
      return { success: false, error: 'Not running in Electron' };
    }

    try {
      return await window.electron!.fetchFavicon(domain, saveDir);
    } catch (error) {
      console.error('Error fetching favicon:', error);
      return { success: false, error: (error as Error).message };
    }
  }

  /**
   * Open video editor in a new window
   */
  async openEditorWindow(videoData: { videoId: string; videoPath?: string; videoTitle: string; startSeconds?: number }): Promise<boolean> {
    if (!this.isElectron) {
      console.warn('openEditorWindow: Not running in Electron');
      return false;
    }

    try {
      const result = await window.electron!.openEditorWindow(videoData);
      return result.success;
    } catch (error) {
      console.error('Error opening editor window:', error);
      return false;
    }
  }
}
