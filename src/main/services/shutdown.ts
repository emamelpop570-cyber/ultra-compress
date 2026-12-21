/**
 * Application shutdown.
 *
 * Closing the window while work is running used to be handled with a bare 8 second wait
 * and `app.exit()`, which ends the process without asking anyone: an encoder that was
 * still running kept running as an orphan, its temp folder stayed on disk, the reserved
 * output file stayed behind and SQLite was never closed cleanly.
 *
 * This module is the ordered teardown, and it is deliberately Electron-free so it can be
 * unit tested in plain Node:
 *
 *  1. refuse new jobs and stop the queue            (JobManager.beginShutdown)
 *  2. ask running jobs to stop                      (abort -> ffmpeg child killed)
 *  3. wait for each job to reach a terminal state   (child dead, temp gone, claim freed)
 *  4. terminate any child that is still alive       (SIGTERM, grace, then kill the tree)
 *  5. force-clean leftovers: partial outputs, temp  (JobManager.forceCleanup, tempRoot)
 *  6. checkpoint and close SQLite                   (last, after every writer stopped)
 *
 * Every step is wrapped: one failing step is logged and the rest still run, because a
 * half-finished shutdown must never be worse than no shutdown.
 */
import { appendFileSync, mkdirSync, readdirSync, rmSync, statSync } from 'fs';
import { join } from 'path';
import type { ChildTracker } from '../../engine/node';

/** The part of JobManager shutdown needs. Kept structural so tests can fake it. */
export interface ShutdownJobs {
  beginShutdown(): number;
  whenIdle(timeoutMs: number): Promise<boolean>;
  forceCleanup(): { cancelled: number; outputsRemoved: number; reservationsReleased: number };
  pendingCount(): number;
}

export interface ShutdownDeps {
  jobs?: ShutdownJobs | null;
  children?: ChildTracker | null;
  /** Root of the engine's temp work dirs; leftovers are removed. */
  tempRoot?: string;
  /** Flush WAL to the main database file before closing it. */
  checkpoint?: () => void;
  /** Closes SQLite. Called last, and only once. */
  closeDatabase: () => void;
  log?: (message: string) => void;
}

export interface ShutdownOptions {
  /** How long jobs get to reach a terminal state after being cancelled. */
  jobGraceMs?: number;
  /** How long a child gets between SIGTERM and a forced tree kill. */
  childGraceMs?: number;
  /** How long to wait after the forced kill before declaring a survivor. */
  killTimeoutMs?: number;
}

export interface ShutdownReport {
  status: 'complete' | 'recovery-required';
  jobsCancelled: number;
  jobsSettled: boolean;
  processesTerminated: number;
  survivorPids: number[];
  descendantState: 'verified' | 'unverified';
  tempDirsRemoved: number;
  outputsRemoved: number;
  reservationsReleased: number;
  databaseClosed: boolean;
  errors: string[];
  durationMs: number;
}

export const SHUTDOWN_JOB_GRACE_MS = 6000;
export const SHUTDOWN_CHILD_GRACE_MS = 1500;
export const SHUTDOWN_KILL_TIMEOUT_MS = 1500;
/** Hard ceiling for the whole teardown; the window closes even if a step wedges. */
export const SHUTDOWN_FINAL_DEADLINE_MS = 12_000;

export function writeShutdownRecovery(path: string, data: unknown): void {
  mkdirSync(join(path, '..'), { recursive: true });
  appendFileSync(path, `${JSON.stringify({ at: new Date().toISOString(), data })}\n`, { mode: 0o600 });
}

/** Temp work dirs older than this are stale leftovers from a previous, killed run. */
export const STALE_TEMP_MAX_AGE_MS = 60 * 60 * 1000;

/**
 * Remove temp work dirs left behind by a previous run (a crash, a power cut, a killed
 * process). Only called at startup, before any job exists, so nothing live is touched.
 */
export function cleanStaleTempDirs(
  tempRoot: string, maxAgeMs = STALE_TEMP_MAX_AGE_MS, now = Date.now()
): number {
  let removed = 0;
  let entries: string[];
  try {
    entries = readdirSync(tempRoot);
  } catch {
    return 0;
  }
  for (const name of entries) {
    const full = join(tempRoot, name);
    try {
      const st = statSync(full);
      if (!st.isDirectory()) continue;
      if (now - st.mtimeMs < maxAgeMs) continue;
      rmSync(full, { recursive: true, force: true });
      removed++;
    } catch {
      /* a folder that vanished or is locked is not a failure worth stopping for */
    }
  }
  return removed;
}

export async function runShutdown(
  deps: ShutdownDeps, opts: ShutdownOptions = {}
): Promise<ShutdownReport> {
  const jobGraceMs = opts.jobGraceMs ?? SHUTDOWN_JOB_GRACE_MS;
  const childGraceMs = opts.childGraceMs ?? SHUTDOWN_CHILD_GRACE_MS;
  const killTimeoutMs = opts.killTimeoutMs ?? SHUTDOWN_KILL_TIMEOUT_MS;
  const log = deps.log ?? ((message: string) => console.log(`[shutdown] ${message}`));
  const errors: string[] = [];
  const startedAt = Date.now();

  const report: ShutdownReport = {
    status: 'recovery-required',
    jobsCancelled: 0,
    jobsSettled: true,
    processesTerminated: 0,
    survivorPids: [],
    descendantState: 'verified',
    tempDirsRemoved: 0,
    outputsRemoved: 0,
    reservationsReleased: 0,
    databaseClosed: false,
    errors,
    durationMs: 0
  };

  const step = async (name: string, fn: () => void | Promise<void>): Promise<void> => {
    try {
      await fn();
    } catch (err) {
      const message = `${name}: ${(err as Error)?.message ?? String(err)}`;
      errors.push(message);
      log(`FAILED ${message}`);
    }
  };

  // 1 + 2. No new work, and running jobs are asked to stop.
  await step('stop queue', () => {
    if (!deps.jobs) return;
    report.jobsCancelled = deps.jobs.beginShutdown();
    log(`Cancelled ${report.jobsCancelled} pending or running job(s).`);
  });

  // 3. Wait for the jobs to actually settle (child dead, temp dir gone, claim freed).
  await step('wait for jobs', async () => {
    if (!deps.jobs) return;
    report.jobsSettled = await deps.jobs.whenIdle(jobGraceMs);
    if (!report.jobsSettled) {
      log(`Jobs did not settle within ${jobGraceMs} ms; forcing cleanup.`);
    }
  });

  // 4. Any child still alive (an encoder that ignored the abort, a probe mid-spawn) is
  //    terminated here, tree and all. This is the guarantee "no ffmpeg.exe survives".
  await step('terminate children', async () => {
    if (!deps.children) return;
    const result = await deps.children.terminateAll({
      graceMs: childGraceMs,
      killTimeoutMs,
      log: (message) => log(message)
    });
    report.processesTerminated = result.terminated;
    report.survivorPids = result.survivors;
    report.descendantState = result.descendantState;
    log(`${result.terminated} child process(es) terminated; ${result.survivors.length} survivor(s).`);
  });

  // Never unlink outputs/temp or close SQLite while any child/job may still write.
  const safeToClean = report.jobsSettled && report.survivorPids.length === 0
    && report.descendantState === 'verified' && errors.length === 0;

  // 5. Leftover job state, partial outputs and reservations.
  await step('force cleanup', () => {
    if (!safeToClean) { log('Recovery required: unsafe to clean files while work may remain.'); return; }
    if (!deps.jobs) return;
    const cleaned = deps.jobs.forceCleanup();
    report.outputsRemoved = cleaned.outputsRemoved;
    report.reservationsReleased = cleaned.reservationsReleased;
    log(`Forced ${cleaned.cancelled} job(s) to cancelled; removed ${cleaned.outputsRemoved} partial output(s); released ${cleaned.reservationsReleased} reservation(s).`);
  });

  // 5b. Temp work dirs: removed only now, when no child can still be writing into one.
  await step('remove temp dirs', () => {
    if (!safeToClean) return;
    if (!deps.tempRoot) return;
    const removed = cleanStaleTempDirs(deps.tempRoot, 0);
    report.tempDirsRemoved = removed;
    if (removed > 0) log(`Removed ${removed} temp work dir(s).`);
  });

  // 6. Database last: every writer has stopped by now.
  await step('checkpoint database', () => {
    if (!safeToClean) return;
    deps.checkpoint?.();
  });
  await step('close database', () => {
    if (!safeToClean) return;
    deps.closeDatabase();
    report.databaseClosed = true;
  });

  report.durationMs = Date.now() - startedAt;
  const safeToComplete = report.jobsSettled && report.survivorPids.length === 0
    && report.descendantState === 'verified'
    && errors.length === 0 && report.databaseClosed;
  report.status = safeToComplete ? 'complete' : 'recovery-required';
  log(`Shutdown ${report.status} in ${report.durationMs} ms (${errors.length} error(s)).`);
  return report;
}
