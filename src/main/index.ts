import { app, BrowserWindow, shell, session } from 'electron';
import { cpus, tmpdir } from 'os';
import { mkdirSync } from 'fs';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { registerIpc } from './ipc';
import { JobManager } from './services/jobs';
import { createEngine } from './services/engine';
import type { ChildTracker } from '../engine/node';
import { getFFmpegPath, getFFprobePath } from './services/paths';
import { loadSettings } from './services/settings';
import { closeHistory } from './services/history';
import {
  cleanStaleTempDirs, runShutdown, SHUTDOWN_FINAL_DEADLINE_MS, writeShutdownRecovery
} from './services/shutdown';
import { threadsForCpuUsage } from '../shared/cpu';
import { CONTENT_SECURITY_POLICY } from '../shared/csp';

let mainWindow: BrowserWindow | null = null;
let jobManager: JobManager | null = null;
let engineChildren: ChildTracker | null = null;

/**
 * Send IPC messages only while the renderer is still alive.
 * During shutdown, job cancellation can emit events after the window has closed.
 */
function sendToRenderer(channel: string, payload: unknown): void {
  const win = mainWindow;

  if (!win || win.isDestroyed() || win.webContents.isDestroyed()) {
    return;
  }

  try {
    win.webContents.send(channel, payload);
  } catch (err) {
    // A renderer can be destroyed between the checks and send().
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
      console.error(`[renderer] Failed to send ${channel}:`, err);
    }
  }
}

/**
 * Every temp work dir the engine creates lives under this one root, so a previous run's
 * leftovers can be found and removed at startup and at shutdown. A random folder in the
 * system temp dir could never be traced back to this app.
 */
function tempRoot(): string {
  const dir = join(tmpdir(), 'ultra-compress');
  try { mkdirSync(dir, { recursive: true }); } catch { /* created lazily by the engine */ }
  return dir;
}

/** The one page this app is allowed to show. */
const INDEX_FILE = join(__dirname, '../renderer/index.html');
const INDEX_URL = pathToFileURL(INDEX_FILE).href;
const DEV_URL = process.env.ELECTRON_RENDERER_URL;

export function isAppUrl(url: string): boolean {
  if (DEV_URL && (url === DEV_URL || url.startsWith(DEV_URL))) return true;
  return url === INDEX_URL || url.startsWith(INDEX_URL + '#');
}

function hardenSession(): void {
  const s = session.defaultSession;
  // The app asks for no camera, microphone, geolocation, notifications or clipboard
  // read; anything that asks is not this app.
  s.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  s.setPermissionCheckHandler(() => false);
  // Belt and braces with the build-time meta tag: the same policy as a response header
  // for every page the app itself loads.
  s.webRequest.onHeadersReceived((details, callback) => {
    if (!isAppUrl(details.url)) return callback({ responseHeaders: details.responseHeaders });
    const headers = { ...(details.responseHeaders ?? {}) };
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === 'content-security-policy') delete headers[key];
    }
    headers['Content-Security-Policy'] = [CONTENT_SECURITY_POLICY];
    callback({ responseHeaders: headers });
  });
  // No remote content is ever loaded, so no remote code can be fetched either.
  s.webRequest.onBeforeRequest((details, callback) => {
    const url = details.url;
    const local = url.startsWith('file:') || url.startsWith('data:') || url.startsWith('devtools:')
      || url.startsWith('blob:') || (DEV_URL ? url.startsWith(DEV_URL) : false);
    if (local) return callback({ cancel: false });
    console.warn('Blocked non-local request:', url);
    return callback({ cancel: true });
  });
}

function createWindow() {
  const isMac = process.platform === 'darwin';
  const win = new BrowserWindow({
    width: 1400, height: 900, minWidth: 1000, minHeight: 650,
    backgroundColor: '#0a0a0f',
    // hiddenInset is a macOS-only option; Windows keeps its normal frame with
    // minimize / maximize / close, so it is only set on macOS.
    ...(isMac ? { titleBarStyle: 'hiddenInset' as const } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
      spellcheck: false
    }
  });
  mainWindow = win;

  // Clear the reference as soon as this window is destroyed.
  win.on('closed', () => {
    if (mainWindow === win) {
      mainWindow = null;
    }
  });

  // Nothing in this app opens a second window or navigates away from its own page.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, url) => {
    if (!isAppUrl(url)) {
      event.preventDefault();
      console.warn('Blocked navigation to', url);
    }
  });
  win.webContents.on('will-redirect', (event, url) => {
    if (!isAppUrl(url)) {
      event.preventDefault();
      console.warn('Blocked redirect to', url);
    }
  });
  // A webview or nested frame is never needed here.
  win.webContents.on('will-attach-webview', (event) => event.preventDefault());

  // Surface renderer errors in the terminal during development runs.
  if (!app.isPackaged) {
    win.webContents.on('console-message', (details) => {
      // Electron 45 reports the severity as a name ('info' | 'warning' | 'error' | 'debug')
      // on the event object; the old positional (level: number) arguments are gone.
      if (details.level === 'warning' || details.level === 'error')
        console.error('[renderer]', details.message);
    });
  }

  if (DEV_URL) {
    win.loadURL(DEV_URL);
  } else {
    win.loadFile(INDEX_FILE);
  }
}

app.whenReady().then(() => {
  // One instance only: two copies would fight over the same database and temp root.
  if (!app.requestSingleInstanceLock()) {
    console.warn('Another ULTRA COMPRESS window is already running; closing this one.');
    app.quit();
    return;
  }
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  hardenSession();
  const workRoot = tempRoot();
  const stale = cleanStaleTempDirs(workRoot);
  if (stale > 0) console.log(`Removed ${stale} stale temp folder(s) from a previous run.`);

  const settings = loadSettings();
  const engine = createEngine({
    ffmpegPath: getFFmpegPath,
    ffprobePath: getFFprobePath,
    tmpDir: workRoot,
    // Read per job, so changing CPU Usage applies to the next compression.
    threads: () => threadsForCpuUsage(loadSettings().cpuUsage, cpus().length)
  });
  engineChildren = engine.children ?? null;
  jobManager = new JobManager(settings.maxConcurrentJobs, engine);

  const autoOpened = new Set<string>();
  jobManager.on('update', (job) => {
    sendToRenderer('job:update', job);

    // Do not open folders while the application is shutting down.
    if (
      !shutdownStarted
      && job.status === 'completed'
      && job.result
      && !autoOpened.has(job.id)
    ) {
      autoOpened.add(job.id);
      if (loadSettings().autoOpenOutput && job.result.outputPath) {
        try { shell.showItemInFolder(job.result.outputPath); }
        catch (err) { console.error('autoOpenOutput failed:', err); }
      }
    }
  });
  jobManager.on('state', (state) => {
    sendToRenderer('jobs:state', state);
  });

  registerIpc(jobManager, engine);
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
}).catch((err) => {
  console.error('Startup failed:', err);
  app.exit(1);
});

let shutdownStarted = false;
let shutdownAttemptId = 0;
let emergencyTermination: Promise<unknown> | null = null;
/**
 * Quit sequence.
 *
 * Cancelling is not the same as being finished: an abort only asks the engine to stop.
 * The whole ordered teardown lives in services/shutdown.ts - stop the queue, cancel,
 * wait for every job to reach a terminal state, terminate any ffmpeg/ffprobe that is
 * still alive (process tree included), delete partial outputs and temp dirs, release
 * output reservations, then checkpoint and close SQLite last.
 *
 * `app.exit()` is not the teardown. It exists only as the final deadline below, after
 * the ordered shutdown has had its full time, and it kills the remaining children
 * synchronously before it runs.
 */
app.on('before-quit', (e) => {
  // Second pass: the teardown already ran, so the quit may proceed normally.
  if (shutdownStarted) return;
  shutdownStarted = true;
  const attemptId = ++shutdownAttemptId;
  e.preventDefault();

  const deadline = setTimeout(() => {
    if (attemptId !== shutdownAttemptId || emergencyTermination) return;
    const targets = engineChildren?.active() ?? [];
    writeShutdownRecovery(join(app.getPath('userData'), 'shutdown-recovery.jsonl'), { phase: 'deadline-termination-requested', targets });
    console.error(
      `[shutdown] Final deadline reached (${SHUTDOWN_FINAL_DEADLINE_MS} ms). `
      + `Emergency termination requested for ${targets.length} child process(es); app remains alive until verified.`
    );
    emergencyTermination = engineChildren?.terminateAll({ graceMs: 0, killTimeoutMs: 5000, log: console.error }).then((result) => {
      writeShutdownRecovery(join(app.getPath('userData'), 'shutdown-recovery.jsonl'), { phase: 'deadline-termination-result', ...result });
      console.error('[shutdown] emergency termination result', result);
    }).catch((err) => writeShutdownRecovery(join(app.getPath('userData'), 'shutdown-recovery.jsonl'), { phase: 'deadline-termination-error', error: String(err) })).finally(() => { emergencyTermination = null; }) ?? null;
  }, SHUTDOWN_FINAL_DEADLINE_MS);
  // The timer must not keep the process alive on its own.
  deadline.unref?.();

  void runShutdown({
    jobs: jobManager,
    children: engineChildren,
    tempRoot: tempRoot(),
    closeDatabase: closeHistory,
    log: (message) => console.log(message)
  }).then((report) => {
    if (report.status !== 'complete') {
      console.error('[shutdown] recovery required; application remains open', report);
      shutdownStarted = false;
      return;
    }
    clearTimeout(deadline);
    app.quit();
  }).catch((err) => {
    console.error('[shutdown] failed:', err);
  }).finally(() => {
    clearTimeout(deadline);
    if (attemptId === shutdownAttemptId) shutdownStarted = false;
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
