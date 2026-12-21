// electron/preload.ts
import { contextBridge, ipcRenderer, webUtils } from 'electron';
import * as path from 'path';

// Define types for group info
interface EditorGroupInfo {
  groupNumber: number;
  windowId: string;
  isCurrent: boolean;
}

/** What every app-updater call answers (the library's `Answer`): a value, or an error in words. */
type AppUpdaterAnswer = { ok: true; value: any } | { ok: false; error: string };

// Define types for our exposed API
interface ElectronAPI {
  openDirectoryPicker: () => Promise<{ canceled: boolean; filePaths: string[] }>;
  showOpenDialog: (options: any) => Promise<any>; // Use 'any' for now to avoid type conflicts
  isDirectory: (filePath: string) => Promise<boolean>;
  scanDirectoryForMedia: (directoryPath: string) => Promise<{ files: string[]; errors: { path: string; message: string }[] }>;
  getAppVersion: () => Promise<string>;
  environment: {
    isDevelopment: boolean;
    resourcesPath: string;
    appPath: string;
    getBinaryPath: (binaryName: string) => string;
  };
  openFile: (filePath: string) => Promise<string>;
  openInBrowser: (filePath: string) => Promise<{ success: boolean; error?: string }>;
  openMultipleFiles: (filePaths: string[]) => Promise<{ success: boolean; error?: string }>;
  showInFolder: (filePath: string) => Promise<void>;
  openExternal: (url: string) => Promise<{ success: boolean; error?: string }>;
  copyFilesToClipboard: (filePaths: string[]) => Promise<{ success: boolean; error?: string }>;
  openInQuickTime: (filePath: string) => Promise<{ success: boolean; error?: string }>;
  selectDirectory: () => Promise<string | null>;
  selectVideoFile: () => Promise<{ canceled: boolean; filePaths: string[] }>;
  openFiles: (options: any) => Promise<{ canceled: boolean; filePaths: string[] }>;
  importFiles: (filePaths: string[]) => Promise<any>;
  getFilePathFromFile: (file: File) => string;
  openEditorWindow: (videoData: { videoId: string; videoPath?: string; videoTitle: string; startSeconds?: number }) => Promise<{ success: boolean; error?: string }>;
  /** Briefcase's own update (@owen/app-updater; electron/update/app-self-update.ts). */
  appUpdater: {
    check: () => Promise<AppUpdaterAnswer>;
    download: () => Promise<AppUpdaterAnswer>;
    install: () => Promise<AppUpdaterAnswer>;
    outcome: () => Promise<AppUpdaterAnswer>;
    onProgress: (callback: (p: { got: number; total: number }) => void) => () => void;
  };
  // Settings API
  getSettings: () => Promise<any>;
  updateSettings: (settings: any) => Promise<{ success: boolean; error?: string }>;
  getSetting: (key: string) => Promise<any>;
  setSetting: (key: string, value: any) => Promise<{ success: boolean; error?: string }>;
  clearSettings: () => Promise<{ success: boolean; error?: string }>;
  getSettingsPath: () => Promise<string>;
  // Setup progress listener
  onSetupProgress?: (callback: (event: any, data: any) => void) => void;
  // Console logging
  saveConsoleLogs: (filename: string, content: string) => Promise<void>;
  // Editor group management
  getEditorGroups: () => Promise<{ groups: EditorGroupInfo[]; currentGroupNumber: number | null }>;
  getCurrentGroupNumber: () => Promise<number | null>;
  moveTabToGroup: (tabData: any, targetGroupNumber: number) => Promise<boolean>;
  createGroupWithTab: (tabData: any) => Promise<number>;
  consolidateGroups: () => Promise<{ success: boolean }>;
  navigateToQueue: () => Promise<{ success: boolean }>;
  /** Bring the main window (the Library) to the front, from Scout's own window. */
  showLibrary: () => Promise<{ success: boolean; error?: string }>;
  /** Tell the File menu whether this window shows the Cut Room (its Export… is enabled only then). */
  setCutRoomShowing: (showing: boolean) => void;
  // Web capture
  captureWebPage: (options: { url: string; savePath: string; timeout?: number }) => Promise<{
    success: boolean;
    filePath?: string;
    method?: string;
    error?: string;
    pageTitle?: string;
  }>;
  fetchFavicon: (domain: string, saveDir: string) => Promise<{ success: boolean; faviconPath?: string; error?: string }>;
}

// Get resource path information
const isDevelopment = process.env.NODE_ENV !== 'production';
const resourcesPath = process.resourcesPath || '';

// Expose protected methods to the renderer process
contextBridge.exposeInMainWorld('electron', {
  ipcRenderer: {
    invoke: (channel: string, ...args: any[]) => ipcRenderer.invoke(channel, ...args),
  },
  openDirectoryPicker: () => ipcRenderer.invoke('open-directory-picker'),
  showOpenDialog: (options: any) => ipcRenderer.invoke('show-open-dialog', options),
  isDirectory: (filePath: string) => ipcRenderer.invoke('is-directory', filePath),
  scanDirectoryForMedia: (directoryPath: string) => ipcRenderer.invoke('scan-directory-for-media', directoryPath),
  getAppVersion: () => ipcRenderer.invoke('get-app-version'),
  environment: {
    isDevelopment,
    resourcesPath,
    appPath: process.cwd(),
    getBinaryPath: (binaryName: string) => {
      const executable = process.platform === 'win32' ? `${binaryName}.exe` : binaryName;

      if (isDevelopment) {
        // In development, binaries are in the project root's bin directory
        return path.join(process.cwd(), 'bin', executable);
      } else {
        // In production, binaries are in the resources/bin directory
        return path.join(resourcesPath, 'bin', executable);
      }
    },
  },
  // Add all your other IPC handlers here
  openFile: (filePath: string) => ipcRenderer.invoke('open-file', filePath),
  openInBrowser: (filePath: string) => ipcRenderer.invoke('open-in-browser', filePath),
  openMultipleFiles: (filePaths: string[]) => ipcRenderer.invoke('open-files', filePaths),
  showInFolder: (filePath: string) => ipcRenderer.invoke('show-in-folder', filePath),
  openExternal: (url: string) => ipcRenderer.invoke('open-external', url),
  copyFilesToClipboard: (filePaths: string[]) => ipcRenderer.invoke('copy-files-to-clipboard', filePaths),
  openInQuickTime: (filePath: string) => ipcRenderer.invoke('open-in-quicktime', filePath),
  selectDirectory: () => ipcRenderer.invoke('select-directory'),
  selectVideoFile: () => ipcRenderer.invoke('select-video-file'),
  openFiles: (options: any) => ipcRenderer.invoke('dialog:openFiles', options),
  importFiles: (filePaths: string[]) => ipcRenderer.invoke('import-files', filePaths),
  getFilePathFromFile: (file: File) => webUtils.getPathForFile(file),
  openEditorWindow: (videoData: { videoId: string; videoPath?: string; videoTitle: string; startSeconds?: number }) => ipcRenderer.invoke('open-editor-window', videoData),
  // Briefcase's own update. A copy of @owen/app-updater/preload's calls (its
  // CHANNELS), so this preload needs nothing but electron.
  appUpdater: {
    check: () => ipcRenderer.invoke('app-updater:check'),
    download: () => ipcRenderer.invoke('app-updater:download'),
    install: () => ipcRenderer.invoke('app-updater:install'),
    outcome: () => ipcRenderer.invoke('app-updater:outcome'),
    onProgress: (callback: (p: { got: number; total: number }) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, p: { got: number; total: number }) => callback(p);
      ipcRenderer.on('app-updater:progress', listener);
      return () => {
        ipcRenderer.removeListener('app-updater:progress', listener);
      };
    },
  },
  // Settings API
  getSettings: () => ipcRenderer.invoke('get-settings'),
  updateSettings: (settings: any) => ipcRenderer.invoke('update-settings', settings),
  getSetting: (key: string) => ipcRenderer.invoke('get-setting', key),
  setSetting: (key: string, value: any) => ipcRenderer.invoke('set-setting', key, value),
  clearSettings: () => ipcRenderer.invoke('clear-settings'),
  getSettingsPath: () => ipcRenderer.invoke('get-settings-path'),
  // Console logging
  saveConsoleLogs: (filename: string, content: string) => ipcRenderer.invoke('save-console-logs', filename, content),
  // Editor group management
  getEditorGroups: () => ipcRenderer.invoke('get-editor-groups'),
  getCurrentGroupNumber: () => ipcRenderer.invoke('get-current-group-number'),
  moveTabToGroup: (tabData: any, targetGroupNumber: number) => ipcRenderer.invoke('move-tab-to-group', tabData, targetGroupNumber),
  createGroupWithTab: (tabData: any) => ipcRenderer.invoke('create-group-with-tab', tabData),
  consolidateGroups: () => ipcRenderer.invoke('consolidate-groups'),
  navigateToQueue: () => ipcRenderer.invoke('navigate-to-queue'),
  showLibrary: () => ipcRenderer.invoke('show-library'),
  setCutRoomShowing: (showing: boolean) => ipcRenderer.send('cut-room:showing', showing),
  // Web capture
  captureWebPage: (options: { url: string; savePath: string; timeout?: number }) => ipcRenderer.invoke('capture-web-page', options),
  fetchFavicon: (domain: string, saveDir: string) => ipcRenderer.invoke('fetch-favicon', domain, saveDir)
} as ElectronAPI);

// Expose setup progress listener to window.electronAPI
contextBridge.exposeInMainWorld('electronAPI', {
  onSetupProgress: (callback: (event: any, data: any) => void) => {
    ipcRenderer.on('setup-progress', callback);
  }
});

// Backend crashed mid-session / recovered after the automatic restart
ipcRenderer.on('backend-unexpected-exit', () => {
  window.dispatchEvent(new CustomEvent('electron-backend-unexpected-exit'));
});

ipcRenderer.on('backend-restarted', () => {
  window.dispatchEvent(new CustomEvent('electron-backend-restarted'));
});

// Listen for add-editor-tab events from main process (when opening videos in existing editor).
// Opening several videos with no editor open creates the window for the first and sends the
// rest at once, while the page is still loading: they wait here until the editor says it is
// listening ('electron-editor-tabs-listening'), instead of being dispatched to nobody.
type EditorTabData = { videoId: string; videoPath?: string; videoTitle: string; startSeconds?: number };
let editorTabsListening = false;
const pendingEditorTabs: EditorTabData[] = [];
const dispatchEditorTab = (videoData: EditorTabData) =>
  window.dispatchEvent(new CustomEvent('electron-add-editor-tab', { detail: videoData }));
ipcRenderer.on('add-editor-tab', (_, videoData: EditorTabData) => {
  if (editorTabsListening) dispatchEditorTab(videoData);
  else pendingEditorTabs.push(videoData);
});
window.addEventListener('electron-editor-tabs-listening', () => {
  editorTabsListening = true;
  for (const videoData of pendingEditorTabs.splice(0)) dispatchEditorTab(videoData);
});

// Listen for receive-tab events (when a tab is moved from another window)
ipcRenderer.on('receive-tab', (_, tabData: any) => {
  window.dispatchEvent(new CustomEvent('electron-receive-tab', { detail: tabData }));
});

// Listen for request-all-tabs events (for consolidation - other windows request our tabs)
ipcRenderer.on('request-all-tabs', (_, targetGroupNumber: number) => {
  window.dispatchEvent(new CustomEvent('electron-request-all-tabs', { detail: { targetGroupNumber } }));
});

// Listen for restore-tab-state events (when a new window is created with existing tab data)
ipcRenderer.on('restore-tab-state', (_, tabData: any) => {
  window.dispatchEvent(new CustomEvent('electron-restore-tab-state', { detail: tabData }));
});

// File > Export… chosen while this window shows the Cut Room
ipcRenderer.on('menu-export', () => {
  window.dispatchEvent(new CustomEvent('electron-cut-room-export'));
});

// Listen for navigate-to-queue events (from popout editor → main window)
ipcRenderer.on('navigate-to-queue', () => {
  window.dispatchEvent(new CustomEvent('electron-navigate-to-queue'));
});

// Listen for quit-confirmation events (Chrome-style "press again to quit")
ipcRenderer.on('quit-confirm-show', (_, label: string) => {
  window.dispatchEvent(new CustomEvent('electron-quit-confirm-show', { detail: { label } }));
});

ipcRenderer.on('quit-confirm-hide', () => {
  window.dispatchEvent(new CustomEvent('electron-quit-confirm-hide'));
});

// For TypeScript - declare the API on the window object
declare global {
  interface Window {
    electron: ElectronAPI;
  }
}
