import { contextBridge, ipcRenderer, webUtils } from 'electron';

/**
 * The renderer's whole view of the main process.
 *
 * Drag and drop: `File.path` is deprecated and removed in newer Electron versions, so
 * the path is asked for through `webUtils.getPathForFile`, which is the supported API
 * and works with sandbox + contextIsolation. The old property is kept only as a
 * fallback for older Electron builds.
 */
const api = {
  // --- Dialogs ---
  openFilesDialog: (filters?: any) => ipcRenderer.invoke('dialog:openFiles', filters),
  openFolderDialog: () => ipcRenderer.invoke('dialog:openFolder'),
  saveFileDialog: (defaultPath: string) =>
    ipcRenderer.invoke('dialog:saveFile', defaultPath),

  // --- Analysis ---
  analyzeVideo: (path: string) => ipcRenderer.invoke('video:analyze', path),
  planVideo: (info: any, settings: any) =>
    ipcRenderer.invoke('video:plan', info, settings),

  // --- Jobs ---
  startVideoCompression: (payload: any) =>
    ipcRenderer.invoke('video:start', payload),
  startFileCompression: (payload: any) =>
    ipcRenderer.invoke('file:start', payload),
  listJobs: () => ipcRenderer.invoke('jobs:list'),
  getJob: (id: string) => ipcRenderer.invoke('jobs:get', id),
  getJobsState: () => ipcRenderer.invoke('jobs:state'),
  cancelJob: (id: string) => ipcRenderer.invoke('jobs:cancel', id),
  cancelAllJobs: () => ipcRenderer.invoke('jobs:cancelAll'),
  pauseJobs: () => ipcRenderer.invoke('jobs:pause'),
  resumeJobs: () => ipcRenderer.invoke('jobs:resume'),
  clearCompletedJobs: () => ipcRenderer.invoke('jobs:clearCompleted'),

  // --- History / settings ---
  getHistory: () => ipcRenderer.invoke('history:list'),
  clearHistory: () => ipcRenderer.invoke('history:clear'),
  backupHistory: () => ipcRenderer.invoke('history:backup'),
  restoreHistory: () => ipcRenderer.invoke('history:restore'),
  getDashboardStats: () => ipcRenderer.invoke('dashboard:stats'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (patch: any) => ipcRenderer.invoke('settings:save', patch),
  getDefaultOutputDir: () => ipcRenderer.invoke('settings:defaultOutputDir'),

  // --- Shell ---
  openInFileExplorer: (path: string) =>
    ipcRenderer.invoke('shell:openFolder', path),
  openFileExternally: (path: string) =>
    ipcRenderer.invoke('shell:openFile', path),
  copyPathToClipboard: (path: string) =>
    ipcRenderer.invoke('clipboard:copyPath', path),

  // --- Folder scan ---
  scanFolder: (path: string) => ipcRenderer.invoke('folder:scan', path),

  // --- Drag & drop ---
  getPathForFile: (file: unknown): string => {
    try {
      if (file && typeof file === 'object' && 'path' in (file as any)) {
        const legacy = (file as any).path;
        if (typeof legacy === 'string' && legacy) return legacy;
      }
      return webUtils.getPathForFile(file as File) || '';
    } catch {
      return '';
    }
  },

  // --- Events ---
  onJobUpdate: (cb: (job: any) => void) => {
    const listener = (_e: any, job: any) => cb(job);
    ipcRenderer.on('job:update', listener);
    return () => ipcRenderer.removeListener('job:update', listener);
  },
  onJobsState: (cb: (state: any) => void) => {
    const listener = (_e: any, state: any) => cb(state);
    ipcRenderer.on('jobs:state', listener);
    return () => ipcRenderer.removeListener('jobs:state', listener);
  }
};

contextBridge.exposeInMainWorld('api', api);
export type Api = typeof api;
