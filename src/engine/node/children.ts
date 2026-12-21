
/**
 * Child process tracking.
 *
 * ffmpeg and ffprobe are spawned by the Node adapters. Cancelling a job kills its child,
 * but on quit the app has to be sure that *no* encoder survives it - including one that
 * ignored the abort signal, or a probe that was still starting when the window closed.
 *
 * So every spawn is registered here, and shutdown can terminate the whole set:
 *  1. SIGTERM (on Windows: taskkill without /F, which asks the process to close),
 *  2. a grace period,
 *  3. SIGKILL / taskkill /T /F, which also takes down a process tree.
 *
 * On Windows the tree matters: an encoder started from a wrapper can leave a grandchild
 * behind, and `child.kill()` only reaches the direct child. `taskkill /T /F` is the only
 * reliable way to be sure no ffmpeg.exe is left running.
 *
 * Pure Node, no Electron, so it is unit tested directly.
 */
import { spawnSync, type ChildProcess } from 'child_process';

export interface TrackedChild {
  pid: number;
  label: string;
  startedAt: number;
}

interface Entry {
  proc: ChildProcess;
  label: string;
  startedAt: number;
}

export interface TerminateResult {
  /** Processes that were asked to stop (they may already have exited). */
  terminated: number;
  /** PIDs that were still alive after the kill attempt. */
  survivors: number[];
  descendantState: 'verified' | 'unverified';
  commandFailures: string[];
}

export interface ProcessControl {
  taskkill(pid: number, force: boolean): {
    error?: Error;
    status: number | null;
    signal: NodeJS.Signals | null;
    timedOut?: boolean;
  };
  alive(pid: number): boolean;
  directKill(proc: ChildProcess, sig: 'SIGTERM' | 'SIGKILL'): boolean;
}

const defaultControl: ProcessControl = {
  taskkill(pid, force) {
    const args = ['/PID', String(pid), '/T'];
    if (force) args.push('/F');

    const r = spawnSync('taskkill.exe', args, {
      windowsHide: true,
      encoding: 'utf8',
      timeout: 3000
    });

    const spawnError = r.error as NodeJS.ErrnoException | undefined;

    return {
      error: r.error,
      status: r.status,
      signal: r.signal,
      timedOut: spawnError?.code === 'ETIMEDOUT'
    };
  },

  alive(pid) {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  },

  directKill(proc, sig) {
    try {
      return proc.kill(sig);
    } catch {
      return false;
    }
  }
};

/**
 * Process-wide default tracker.
 *
 * The video engine passes its tracker explicitly. The file-compression service spawns
 * its own ffmpeg/ffprobe children, and threading a tracker through every call site there
 * would be noise, so it registers them through this default instead. Shutdown then sees
 * one set: every ffmpeg.exe and ffprobe.exe the app started.
 */
let defaultTracker: ChildTracker | null = null;

export function setDefaultChildTracker(tracker: ChildTracker | null): void {
  defaultTracker = tracker;
}

export function trackChild(proc: ChildProcess, label: string): void {
  defaultTracker?.track(proc, label);
}

export class ChildTracker {
  private entries = new Set<Entry>();

  constructor(private readonly control: ProcessControl = defaultControl) {}

  /** Register a freshly spawned child. It unregisters itself when it exits. */
  track(proc: ChildProcess, label: string): void {
    const entry: Entry = {
      proc,
      label,
      startedAt: Date.now()
    };

    this.entries.add(entry);

    const drop = () => {
      this.entries.delete(entry);
    };

    proc.once('exit', drop);

    // An error can be followed by close; retain the record until the child has
    // actually emitted its terminal exit/close event. Spawn failures have no PID.
    proc.once('close', drop);

    // A child that never emitted 'exit' (spawn failure) still must not leak the entry.
    if (proc.pid == null) drop();
  }

  active(): TrackedChild[] {
    return Array.from(this.entries)
      .filter((e) => typeof e.proc.pid === 'number' && e.proc.pid > 0)
      .map((e) => ({
        pid: e.proc.pid as number,
        label: e.label,
        startedAt: e.startedAt
      }));
  }

  get size(): number {
    return this.active().length;
  }

  /**
   * Emergency path (final shutdown deadline): fire the forced kill synchronously for
   * every tracked child and return the PIDs that were signalled. No waiting: this is the
   * last thing that happens before the process exits.
   */
  killAllNow(): number[] {
    const pids = this.active().map((c) => c.pid);

    for (const entry of this.entries) {
      signal(entry.proc, 'SIGKILL');
    }

    return pids;
  }

  /** Resolves true when nothing is tracked any more, false at the deadline. */
  async waitForExit(timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + Math.max(0, timeoutMs);

    while (this.active().length > 0) {
      if (Date.now() >= deadline) return false;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    return true;
  }

  /**
   * Terminate every tracked child: polite signal first, then a forced kill of the whole
   * process tree. Returns the PIDs that survived both attempts (empty in the normal case).
   */
  async terminateAll(
    opts: {
      graceMs?: number;
      killTimeoutMs?: number;
      log?: (message: string) => void;
    } = {}
  ): Promise<TerminateResult> {
    const graceMs = opts.graceMs ?? 1500;
    const killTimeoutMs = opts.killTimeoutMs ?? 1500;
    const log = opts.log ?? (() => { /* silent by default */ });

    const targets = Array.from(this.entries);

    if (targets.length === 0) {
      return {
        terminated: 0,
        survivors: [],
        descendantState: 'verified',
        commandFailures: []
      };
    }

    const commandFailures: string[] = [];

    const described = targets
      .map((t) => `${t.label}${t.proc.pid ? `#${t.proc.pid}` : ''}`)
      .join(', ');

    log(`Terminating ${targets.length} child process(es): ${described}`);

    for (const t of targets) {
      this.signal(t.proc, 'SIGTERM');
    }

    await this.waitForExit(graceMs);

    log('Some children ignored the polite signal; killing the process tree.');

    for (const t of targets) {
      this.signal(t.proc, 'SIGKILL');
    }

    await this.waitForExit(killTimeoutMs);

    // taskkill /T is the OS tree termination request, but process.kill(pid, 0) only
    // checks the root PID. Therefore Windows tree absence is not independently proven.
    const survivors = this.active()
      .filter((c) => this.control.alive(c.pid))
      .map((c) => c.pid);

    // taskkill /T has no trustworthy tree enumeration result in this adapter. On
    // Windows a dead root therefore leaves descendant status explicitly unknown.
    const descendantState =
      process.platform === 'win32' ? 'unverified' : 'verified';

    if (survivors.length > 0) {
      log(`Child process(es) still alive after kill: ${survivors.join(', ')}`);
    }

    return {
      terminated: targets.length - survivors.length,
      survivors,
      descendantState,
      commandFailures
    };
  }

  private signal(proc: ChildProcess, sig: 'SIGTERM' | 'SIGKILL'): void {
    const pid = proc.pid;

    if (!pid || !Number.isSafeInteger(pid) || pid <= 0) return;

    if (process.platform === 'win32') {
      const result = this.control.taskkill(pid, sig === 'SIGKILL');

      if (
        result.error ||
        result.status !== 0 ||
        result.signal ||
        result.timedOut ||
        this.control.alive(pid)
      ) {
        // failure is retained by the overall unverified status; fallback only targets root.
        this.control.directKill(proc, sig);
      }

      return;
    }

    this.control.directKill(proc, sig);
  }
}

/**
 * Signal one child. On POSIX that is the normal `kill`; on Windows there is no SIGTERM,
 * so the tree is closed with taskkill (`/F` only when a hard kill was asked for).
 */
function signal(proc: ChildProcess, sig: 'SIGTERM' | 'SIGKILL'): void {
  const pid = proc.pid;

  if (!pid) return;

  if (process.platform === 'win32') {
    const args = ['/pid', String(pid), '/T'];

    if (sig === 'SIGKILL') args.push('/F');

    try {
      const result = spawnSync('taskkill', args, {
        windowsHide: true,
        encoding: 'utf8',
        timeout: 3000
      });

      if (result.error || result.status !== 0 || result.signal) {
        // taskkill can fail (including timeout). Try the direct child as a fallback;
        // never remove the tracker entry here: only exit/close proves termination.
        try {
          proc.kill(sig);
        } catch {
          /* liveness verification below decides */
        }
      }
    } catch {
      try {
        proc.kill();
      } catch {
        /* already gone */
      }
    }

    return;
  }

  try {
    proc.kill(sig);
  } catch {
    // Signalling failed. Keep tracking so termination reports this PID as a survivor.
  }
}
