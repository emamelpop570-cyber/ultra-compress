import { ipcMain, dialog, shell, BrowserWindow, clipboard, app } from 'electron';
import { statSync, existsSync, readdirSync, mkdirSync } from 'fs';
import { basename, extname, join, resolve } from 'path';
import { fileURLToPath } from 'url';
import { AppSettings, CompressionSettings, FileCompressionSettings, VideoInfo } from '../shared/types';
import {
  validateCompressionSettings, validateFileCompressionSettings
} from '../shared/validation';
import { JobManager } from './services/jobs';
import type { VideoEngine } from './services/engine';
import {
  listHistory, clearHistory, getDashboardStats, backupHistory, restoreHistory
} from './services/history';
import { loadSettings, saveSettings } from './services/settings';
import { getDefaultOutputDir, getRestrictedRoots } from './services/paths';
import {
  checkOpenablePath, checkOutputDirectory, defaultSystemRoots, type PathPolicy
} from './services/pathPolicy';

/**
 * Only the app's own window and its top frame may call IPC.
 *
 * Checking that a BrowserWindow exists is not enough: a sub-frame, a webview or a
 * replaced webContents could still reach the handlers. This requires the sender to be
 * this window's own webContents, the main frame (not an iframe), and the frame URL to
 * be the app's own page (the dev server URL, or the resolved renderer index.html).
 */
export function isTrustedSender(e: Electron.IpcMainInvokeEvent): boolean {
  const win = BrowserWindow.fromWebContents(e.sender);
  const frameUrl = e.senderFrame?.url ?? '';
  if (!win || win.isDestroyed()) return false;
  if (win.webContents !== e.sender) return false;
  if (!frameUrl) return false;
  if (e.senderFrame !== e.sender.mainFrame) return false;
  try {
    const candidate = new URL(frameUrl);
    const devUrl = process.env.ELECTRON_RENDERER_URL;
    if (devUrl) {
      const expected = new URL(devUrl);
      return candidate.protocol === expected.protocol && candidate.origin === expected.origin;
    }
    const expectedFile = resolve(__dirname, '../renderer/index.html');
    return candidate.protocol === 'file:' && resolve(fileURLToPath(candidate)) === expectedFile;
  } catch {
    return false;
  }
}

/**
 * Settings patches are whitelisted key by key with a type and range check for each,
 * instead of being cast straight into AppSettings.
 */
export function validateSettingsPatch(patch: unknown, policy: PathPolicy): Partial<AppSettings> {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch))
    throw new Error('Invalid settings object');
  const p = patch as Record<string, unknown>;
  const allowed = new Set([
    'outputDirectory', 'defaultMode', 'defaultCodec', 'defaultResolution', 'cpuUsage',
    'maxConcurrentJobs', 'autoOpenOutput'
  ]);
  for (const key of Object.keys(p)) {
    // Prototype keys are refused explicitly: a JSON payload can carry "__proto__" as an
    // own property, and merging that is prototype pollution.
    if (key === '__proto__' || key === 'constructor' || key === 'prototype')
      throw new Error(`Unknown setting: ${key}`);
    if (!allowed.has(key)) throw new Error(`Unknown setting: ${key}`);
  }

  if ('outputDirectory' in p) checkOutputDirectory(p.outputDirectory, policy);
  if ('defaultMode' in p && !['high', 'balanced', 'extreme'].includes(String(p.defaultMode)))
    throw new Error('Invalid default mode');
  if ('defaultCodec' in p && !['h264', 'h265', 'av1'].includes(String(p.defaultCodec)))
    throw new Error('Invalid default codec');
  if ('defaultResolution' in p &&
      !['original', '2160p', '1080p', '720p', '480p', '360p'].includes(String(p.defaultResolution)))
    throw new Error('Invalid default resolution');
  if ('cpuUsage' in p && !['low', 'medium', 'high'].includes(String(p.cpuUsage)))
    throw new Error('Invalid CPU usage');
  if ('maxConcurrentJobs' in p &&
      (!Number.isInteger(p.maxConcurrentJobs) ||
       Number(p.maxConcurrentJobs) < 1 || Number(p.maxConcurrentJobs) > 8))
    throw new Error('maxConcurrentJobs must be an integer from 1 to 8');
  if ('autoOpenOutput' in p && typeof p.autoOpenOutput !== 'boolean')
    throw new Error('autoOpenOutput must be boolean');

  return p as Partial<AppSettings>;
}

/**
 * The analysed-file description the renderer may send back for a plan preview. It is
 * renderer data, so every field is checked instead of trusted.
 */
export function validateVideoInfo(info: unknown): VideoInfo {
  if (!info || typeof info !== 'object' || Array.isArray(info))
    throw new Error('Invalid video info');
  const i = info as Record<string, unknown>;
  const num = (v: unknown, name: string, min: number, max: number) => {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max)
      throw new Error(`Invalid ${name}`);
    return v;
  };
  if (typeof i.path !== 'string' || !i.path.trim() || i.path.length > 4096)
    throw new Error('Invalid video path');
  if (typeof i.videoCodec !== 'string' || typeof i.format !== 'string')
    throw new Error('Invalid video metadata');
  if (typeof i.hasAudio !== 'boolean') throw new Error('Invalid hasAudio');
  return {
    path: i.path,
    size: num(i.size, 'size', 0, Number.MAX_SAFE_INTEGER),
    duration: num(i.duration, 'duration', 0, 60 * 60 * 24),
    width: num(i.width, 'width', 1, 20000),
    height: num(i.height, 'height', 1, 20000),
    fps: num(i.fps, 'fps', 0, 1000),
    videoCodec: i.videoCodec,
    videoBitrate: num(i.videoBitrate, 'video bitrate', 0, 10_000_000),
    audioCodec: typeof i.audioCodec === 'string' ? i.audioCodec : undefined,
    audioBitrate: i.audioBitrate == null ? undefined : num(i.audioBitrate, 'audio bitrate', 0, 100_000),
    hasAudio: i.hasAudio,
    format: i.format
  };
}

function assertFile(path: unknown): string {
  if (typeof path !== 'string' || !path.trim())
    throw new Error('File path must be a non-empty string');
  if (path.length > 4096) throw new Error('File path is too long');
  if (!existsSync(path)) throw new Error('File does not exist');
  if (!statSync(path).isFile()) throw new Error('Path is not a regular file');
  return path;
}

/**
 * What the main process knows about its own files: the configured output folder, every
 * path the job manager is tracking, and every output recorded in history. Built fresh
 * per call so a job that just finished is immediately openable.
 */
export function buildPathPolicy(jobManager: JobManager): PathPolicy {
  const settings = loadSettings();
  const known = new Set<string>();

  for (const job of jobManager.listJobs()) {
    if (job.inputPath) known.add(job.inputPath);
    if (job.outputPath) known.add(job.outputPath);
    if (job.result?.outputPath) known.add(job.result.outputPath);
  }
  try {
    for (const entry of listHistory(500)) {
      if (entry.outputPath) known.add(entry.outputPath);
    }
  } catch {
    /* history is best effort; jobs above already cover this session */
  }

  const policy: PathPolicy = {
    outputDirectory: '',
    knownFiles: Array.from(known),
    restrictedRoots: getRestrictedRoots(),
    systemRoots: defaultSystemRoots()
  };

  // The output folder is an allowlist root, so it is only trusted once it has been
  // validated: a stored value pointing at a system folder must not turn this into a
  // launcher for everything inside it.
  try {
    policy.outputDirectory = checkOutputDirectory(settings.outputDirectory, policy);
  } catch {
    policy.outputDirectory = '';
  }

  return policy;
}

/** Directory walk limits: a folder scan must not be able to hang the main process. */
export const SCAN_MAX_FILES = 20_000;
export const SCAN_MAX_DEPTH = 24;

export interface ScannedFile { path: string; size: number; ext: string }

/**
 * Recursive file listing for batch mode. Symlinks are not followed (a link could point
 * at the whole filesystem, or loop forever), depth and file count are bounded, and an
 * unreadable folder is skipped instead of thrown.
 */
export function scanFolder(
  folderPath: string,
  limits: { maxFiles?: number; maxDepth?: number } = {}
): ScannedFile[] {
  const maxFiles = limits.maxFiles ?? SCAN_MAX_FILES;
  const maxDepth = limits.maxDepth ?? SCAN_MAX_DEPTH;
  const files: ScannedFile[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > maxDepth || files.length >= maxFiles) return;
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); }
    catch { return; }
    for (const entry of entries) {
      if (files.length >= maxFiles) return;
      const full = join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) walk(full, depth + 1);
      else if (entry.isFile()) {
        try {
          files.push({ path: full, size: statSync(full).size, ext: extname(full).toLowerCase() });
        } catch { /* file vanished mid-scan */ }
      }
    }
  };
  walk(folderPath, 0);
  return files;
}

export function registerIpc(jobManager: JobManager, engine: VideoEngine) {
  const wrapped = <T extends any[], R>(
    fn: (e: Electron.IpcMainInvokeEvent, ...args: T) => Promise<R> | R
  ) => async (e: Electron.IpcMainInvokeEvent, ...args: T): Promise<R> => {
    if (!isTrustedSender(e)) throw new Error('Untrusted IPC sender');
    return fn(e, ...args);
  };

  /** Validated output folder, created if missing. */
  const resolveOutputDir = (outputDirectory: unknown): string => {
    const dir = checkOutputDirectory(outputDirectory, buildPathPolicy(jobManager));
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    if (!statSync(dir).isDirectory()) throw new Error('Output path is not a directory');
    return dir;
  };

  ipcMain.handle('dialog:openFiles', wrapped(async (_e, filters?: any) => {
    const res = await dialog.showOpenDialog({
      properties: ['openFile', 'multiSelections'],
      filters: Array.isArray(filters) ? filters.slice(0, 8) : undefined
    });
    return res.canceled ? [] : res.filePaths;
  }));

  ipcMain.handle('dialog:openFolder', wrapped(async () => {
    const res = await dialog.showOpenDialog({ properties: ['openDirectory'] });
    return res.canceled ? null : res.filePaths[0];
  }));

  ipcMain.handle('dialog:saveFile', wrapped(async (_e, defaultPath: string) => {
    if (typeof defaultPath !== 'string') throw new Error('Invalid defaultPath');
    const res = await dialog.showSaveDialog({ defaultPath });
    return res.canceled ? null : res.filePath;
  }));

  ipcMain.handle('video:analyze', wrapped(async (_e, filePath: unknown) => {
    const path = assertFile(filePath);
    return engine.analyze(path);
  }));

  ipcMain.handle('video:plan', wrapped(async (_e, info: unknown, settings: unknown) => {
    const v = validateCompressionSettings(settings);
    if (!v.valid) throw new Error('Invalid settings: ' + v.errors.join(', '));
    return engine.plan(validateVideoInfo(info), settings as CompressionSettings);
  }));

  ipcMain.handle('video:start', wrapped(async (_e, payload: {
    inputPath: string; settings: unknown; outputDirectory: string;
  }) => {
    const { inputPath, settings, outputDirectory } = payload ?? ({} as any);
    assertFile(inputPath);
    const v = validateCompressionSettings(settings);
    if (!v.valid) throw new Error('Invalid settings: ' + v.errors.join(', '));
    const outDir = resolveOutputDir(outputDirectory);

    const s = settings as CompressionSettings;
    const name = basename(inputPath, extname(inputPath));
    const outputPath = join(outDir, `${name}_compressed.mp4`);
    return jobManager.addVideoJob(inputPath, outputPath, s);
  }));

  ipcMain.handle('file:start', wrapped(async (_e, payload: {
    inputPath: string; settings: unknown; outputDirectory: string;
  }) => {
    const { inputPath, settings, outputDirectory } = payload ?? ({} as any);
    assertFile(inputPath);
    const v = validateFileCompressionSettings(settings);
    if (!v.valid) throw new Error('Invalid settings: ' + v.errors.join(', '));
    const outDir = resolveOutputDir(outputDirectory);

    const s = settings as FileCompressionSettings;
    const name = basename(inputPath, extname(inputPath));
    let ext = extname(inputPath);
    if (s.mode === 'image' && s.imageFormat === 'webp') ext = '.webp';
    if (s.mode === 'image' && s.imageFormat === 'avif') ext = '.avif';
    if (s.mode === 'archive') ext = '.zip';

    const outputPath = join(outDir, `${name}_compressed${ext}`);
    return jobManager.addFileJob(inputPath, outputPath, s);
  }));

  /**
   * Job state. The renderer asks for this after starting a job (and on mount) instead of
   * relying only on push events, so a job that finishes before the listener is attached
   * still shows its real state.
   */
  ipcMain.handle('jobs:list', wrapped(() => jobManager.listJobs()));
  ipcMain.handle('jobs:get', wrapped((_e, id: unknown) => {
    if (typeof id !== 'string') throw new Error('Invalid job id');
    return jobManager.getJob(id) ?? null;
  }));
  ipcMain.handle('jobs:state', wrapped(() => jobManager.state()));
  ipcMain.handle('jobs:cancel', wrapped((_e, id: unknown) => {
    if (typeof id !== 'string') throw new Error('Invalid job id');
    return jobManager.cancelJob(id);
  }));
  ipcMain.handle('jobs:cancelAll', wrapped(() => {
    jobManager.cancelAll();
    return jobManager.listJobs();
  }));
  ipcMain.handle('jobs:pause', wrapped(() => {
    jobManager.pause();
    return jobManager.state();
  }));
  ipcMain.handle('jobs:resume', wrapped(() => {
    jobManager.resume();
    return jobManager.state();
  }));
  ipcMain.handle('jobs:clearCompleted', wrapped(() => jobManager.clearCompleted()));

  ipcMain.handle('history:list', wrapped(() => listHistory()));
  ipcMain.handle('history:clear', wrapped(() => clearHistory()));
  ipcMain.handle('dashboard:stats', wrapped(() => getDashboardStats()));

  /** Consistent snapshot of the history database to a file the user picks. */
  ipcMain.handle('history:backup', wrapped(async () => {
    const stamp = new Date().toISOString().slice(0, 10);
    const res = await dialog.showSaveDialog({
      title: 'Save a backup of the compression history',
      defaultPath: join(app.getPath('documents'), `ultra-compress-history-${stamp}.db`),
      filters: [{ name: 'SQLite database', extensions: ['db'] }]
    });
    if (res.canceled || !res.filePath) return { ok: false as const, canceled: true as const };
    const saved = await backupHistory(res.filePath);
    return { ok: true as const, canceled: false as const, path: saved.path, bytes: saved.bytes };
  }));

  /** Restore history from a file, after proving the file is a usable database. */
  ipcMain.handle('history:restore', wrapped(async () => {
    const res = await dialog.showOpenDialog({
      title: 'Restore compression history from a backup',
      properties: ['openFile'],
      filters: [{ name: 'SQLite database', extensions: ['db'] }]
    });
    if (res.canceled || res.filePaths.length === 0)
      return { ok: false as const, canceled: true as const };
    const result = restoreHistory(res.filePaths[0]);
    return { ...result, canceled: false as const };
  }));

  ipcMain.handle('settings:get', wrapped(() => loadSettings()));
  ipcMain.handle('settings:save', wrapped((_e, patch: unknown) => {
    const clean = validateSettingsPatch(patch, buildPathPolicy(jobManager));
    const saved = saveSettings(clean);
    // Concurrency is applied live instead of only on the next launch.
    jobManager.setMaxConcurrent(saved.maxConcurrentJobs);
    return saved;
  }));
  ipcMain.handle('settings:defaultOutputDir', wrapped(() => getDefaultOutputDir()));

  /**
   * Opens a folder (or reveals a file) in the OS file manager. Only paths this app
   * produced are accepted: anything else could be an executable the renderer chose.
   */
  ipcMain.handle('shell:openFolder', wrapped(async (_e, path: unknown) => {
    const target = checkOpenablePath(path, buildPathPolicy(jobManager));
    if (!existsSync(target)) throw new Error('That path no longer exists');
    if (statSync(target).isDirectory()) {
      const err = await shell.openPath(target);
      if (err) throw new Error(err);
      return '';
    }
    shell.showItemInFolder(target);
    return '';
  }));

  ipcMain.handle('shell:openFile', wrapped(async (_e, path: unknown) => {
    const target = checkOpenablePath(path, buildPathPolicy(jobManager));
    if (!existsSync(target)) throw new Error('That file no longer exists');
    if (!statSync(target).isFile()) throw new Error('Not a file');
    const err = await shell.openPath(target);
    if (err) throw new Error(err);
    return '';
  }));

  ipcMain.handle('clipboard:copyPath', wrapped((_e, path: unknown) => {
    if (typeof path !== 'string') throw new Error('Invalid path');
    clipboard.writeText(path);
    return true;
  }));

  /**
   * Folder scan for batch mode. Symlinks are not followed (a link could point at the
   * whole filesystem, or loop), depth and file count are bounded.
   */
  ipcMain.handle('folder:scan', wrapped((_e, folderPath: unknown) => {
    if (typeof folderPath !== 'string' || !existsSync(folderPath))
      throw new Error('Invalid folder path');
    if (!statSync(folderPath).isDirectory())
      throw new Error('Not a directory');
    return scanFolder(folderPath);
  }));
}
