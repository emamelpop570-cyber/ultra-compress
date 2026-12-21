import { EventEmitter } from 'events';
import { basename, dirname, extname, resolve } from 'path';
import { existsSync, mkdirSync, statSync, unlinkSync } from 'fs';
import { randomUUID } from 'crypto';
import {
  Job, CompressionSettings, FileCompressionSettings
} from '../../shared/types';
import { compressFile } from './fileCompress';
import { addHistory } from './history';
import { resultToUi, type VideoEngine } from './engine';
import { OutputReservations } from './reservation';

interface RunningJob {
  job: Job;
  abortController?: AbortController;
  /** Set when the user cancelled, so a late success can never overwrite the cancel. */
  cancelRequested: boolean;
  reserved: string;
}

const TERMINAL = new Set<Job['status']>(['completed', 'failed', 'cancelled']);

/**
 * Owns job state, the queue, cancellation and history. Compression itself is the
 * engine's job (video) or fileCompress's (images/archives).
 *
 * Guarantees this class is responsible for:
 *  - one output path per job, claimed atomically before any work starts (see
 *    reservation.ts), so 20 simultaneous jobs with the same file name cannot collide;
 *  - a job always reaches a terminal state, even when the engine throws or is cancelled;
 *  - a cancelled job is never reported as completed, whatever the engine returns;
 *  - the reservation is released on every exit path, and an empty placeholder is deleted.
 */
export class JobManager extends EventEmitter {
  private jobs = new Map<string, RunningJob>();
  private queue: string[] = [];
  private activeCount = 0;
  private maxConcurrent = 2;
  private paused = false;
  /** Set once quit starts: no new job may enter the queue after that. */
  private shuttingDown = false;
  private reservations = new OutputReservations();

  constructor(maxConcurrent = 2, private engine: VideoEngine) {
    super();
    this.maxConcurrent = Math.max(1, Math.min(8, maxConcurrent));
  }

  setMaxConcurrent(n: number) {
    this.maxConcurrent = Math.max(1, Math.min(8, n));
    this.pump();
  }

  /** Pausing stops new jobs starting; running jobs are allowed to finish. */
  pause(): void { this.paused = true; this.emit('state', this.state()); }
  resume(): void { this.paused = false; this.pump(); this.emit('state', this.state()); }
  isPaused(): boolean { return this.paused; }

  state() {
    return { paused: this.paused, active: this.activeCount, queued: this.queue.length, maxConcurrent: this.maxConcurrent };
  }

  listJobs(): Job[] {
    return Array.from(this.jobs.values()).map((r) => r.job);
  }

  getJob(id: string): Job | undefined {
    return this.jobs.get(id)?.job;
  }

  reservedPaths(): string[] { return this.reservations.paths(); }

  /** Jobs that have not reached a terminal state yet. */
  pendingCount(): number {
    let n = 0;
    for (const rj of this.jobs.values()) if (!TERMINAL.has(rj.job.status)) n++;
    return n;
  }

  /**
   * Resolves once every job has reached a terminal state, or after `timeoutMs`.
   *
   * Quit needs this: cancelling a job only asks the engine to stop. The ffmpeg child has
   * to die, the temp directory has to be removed and the reservation released before the
   * process goes away, otherwise the user is left with a stray encoder and a temp folder.
   * Returns true when everything settled inside the deadline.
   */
  async whenIdle(timeoutMs = 8000): Promise<boolean> {
    const deadline = Date.now() + Math.max(0, timeoutMs);
    while (this.pendingCount() > 0) {
      if (Date.now() >= deadline) return false;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    return true;
  }

  isShuttingDown(): boolean { return this.shuttingDown; }

  /**
   * First step of quit: refuse new work, stop the queue and ask every running job to
   * stop. Cancelling only *asks*; whenIdle() is what waits for the children to die.
   * Returns how many jobs were still pending.
   */
  beginShutdown(): number {
    this.shuttingDown = true;
    this.paused = true;
    const pending = this.pendingCount();
    this.cancelAll();
    // Queued jobs were finished by cancelAll; nothing may be pumped from here on.
    this.queue = [];
    this.emit('state', this.state());
    return pending;
  }

  /**
   * Last step of quit, after whenIdle() either settled everything or timed out: force
   * every leftover job to a terminal state, delete partial outputs and release every
   * output reservation, so the next launch does not find empty or half-written files.
   */
  forceCleanup(): { cancelled: number; outputsRemoved: number; reservationsReleased: number } {
    let cancelled = 0;
    for (const rj of this.jobs.values()) {
      if (TERMINAL.has(rj.job.status)) continue;
      rj.cancelRequested = true;
      this.finish(rj, 'cancelled', 'Cancelled: the app is closing');
      cancelled++;
    }
    const { released, removed } = this.reservations.releaseAll({ force: true });
    return { cancelled, outputsRemoved: removed, reservationsReleased: released };
  }

  addVideoJob(inputPath: string, outputPath: string, settings: CompressionSettings): Job {
    if (this.shuttingDown) throw new Error('The app is closing; new jobs are not accepted.');
    // The path is claimed now, before the job is queued, so the name is already gone
    // for any other job that wants it.
    const dir = dirname(outputPath);
    const stem = basename(outputPath, extname(outputPath));
    const reserved = this.reservations.reserve(dir, stem, extname(outputPath) || '.mp4');
    return this.enqueue({
      id: randomUUID(), type: 'video', inputPath, outputPath: reserved,
      fileName: basename(inputPath), fileSize: 0, status: 'pending', progress: 0, settings
    }, reserved);
  }

  addFileJob(inputPath: string, outputPath: string, settings: FileCompressionSettings): Job {
    if (this.shuttingDown) throw new Error('The app is closing; new jobs are not accepted.');
    const dir = dirname(outputPath);
    const stem = basename(outputPath, extname(outputPath));
    const reserved = this.reservations.reserve(dir, stem, extname(outputPath) || '.bin');
    return this.enqueue({
      id: randomUUID(), type: 'file', inputPath, outputPath: reserved,
      fileName: basename(inputPath), fileSize: 0, status: 'pending', progress: 0, settings
    }, reserved);
  }

  private enqueue(job: Job, reserved: string): Job {
    this.jobs.set(job.id, { job, cancelRequested: false, reserved });
    this.queue.push(job.id);
    this.emit('update', job);
    this.pump();
    return job;
  }

  cancelJob(id: string): boolean {
    const rj = this.jobs.get(id);
    if (!rj) return false;
    if (TERMINAL.has(rj.job.status)) return false;

    rj.cancelRequested = true;
    if (rj.job.status === 'pending') {
      this.queue = this.queue.filter((q) => q !== id);
      this.finish(rj, 'cancelled', 'Cancelled before it started');
      return true;
    }
    // Running or analyzing: the abort signal kills ffmpeg / the archive stream, and the
    // run loop then reports cancelled. The flag above makes that outcome final.
    rj.abortController?.abort();
    return true;
  }

  cancelAll(): void {
    for (const rj of this.jobs.values()) this.cancelJob(rj.job.id);
  }

  clearCompleted(): void {
    for (const [id, r] of this.jobs) {
      if (TERMINAL.has(r.job.status)) this.jobs.delete(id);
    }
    this.emit('list', this.listJobs());
  }

  /**
   * One place that mutates a job. A terminal job never changes state again, which is
   * what stops a cancelled job turning into a success on a late event.
   */
  private update(job: Job, changes: Partial<Job>): void {
    if (TERMINAL.has(job.status) && changes.status && changes.status !== job.status) return;
    Object.assign(job, changes);
    this.emit('update', job);
  }

  private finish(rj: RunningJob, status: Job['status'], message?: string, extra: Partial<Job> = {}): void {
    const { job } = rj;
    if (TERMINAL.has(job.status)) return;
    // A cancelled or failed job leaves no output behind. The reserved path was created
    // by us (it never existed before), so deleting it can only remove our own file.
    if (status !== 'completed') this.removeOutput(job.outputPath, job.inputPath);
    this.reservations.release(job.outputPath);
    this.update(job, { status, completedAt: Date.now(), message, ...extra });
  }

  private removeOutput(path: string, inputPath?: string): void {
    try {
      if (!path) return;
      if (inputPath && resolve(path) === resolve(inputPath)) return;
      if (existsSync(path)) unlinkSync(path);
    } catch { /* nothing to remove */ }
  }

  private pump() {
    if (this.paused) return;
    while (this.activeCount < this.maxConcurrent && this.queue.length > 0) {
      const id = this.queue.shift()!;
      const rj = this.jobs.get(id);
      if (!rj || rj.job.status !== 'pending') continue;
      this.activeCount++;
      this.runJob(rj).finally(() => {
        this.activeCount--;
        this.pump();
      });
    }
  }

  private async runJob(rj: RunningJob): Promise<void> {
    const { job } = rj;
    const start = Date.now();
    rj.abortController = new AbortController();
    const signal = rj.abortController.signal;
    this.update(job, { status: 'analyzing', startedAt: start });

    try {
      if (rj.cancelRequested) throw new Error('Cancelled');
      const outDir = dirname(job.outputPath);
      if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true });
      job.fileSize = statSync(job.inputPath).size;

      if (job.type === 'video') {
        const settings = job.settings as CompressionSettings;
        // Probe, plan, encode, target-size retry, temp dir and cleanup all happen inside
        // the engine; the job manager tracks state, the reserved path and history.
        const engineResult = await this.engine.compress(job.inputPath, outDir, settings, {
          signal,
          onProgress: (percent) => this.update(job, { progress: percent }),
          onPlan: (plan) => this.update(job, { status: 'running', message: plan.reasoning })
        }, { outputPath: job.outputPath });

        if (rj.cancelRequested || signal.aborted) throw new Error('Cancelled');

        const requestedTargetMB = settings.qualityBased ? null : (settings.targetSizeMB ?? null);
        const result = resultToUi(engineResult, requestedTargetMB);
        const message = result.targetMet === false
          ? `Finished, but the ${requestedTargetMB} MB target was not met`
          : engineResult.messages.length > 0
            ? `Done with ${engineResult.messages.length} warning(s)`
            : 'Compression complete';
        this.reservations.markWritten(job.outputPath);
        this.finish(rj, 'completed', message, { progress: 100, result, outputPath: result.outputPath });
        addHistory({
          jobId: job.id,
          fileName: job.fileName,
          originalSize: result.originalSize,
          compressedSize: result.compressedSize,
          savedPercent: result.savedPercent,
          method: `video:${settings.codec}`,
          settings: JSON.stringify(settings),
          status: 'success',
          outputPath: result.outputPath
        });
      } else {
        this.update(job, { status: 'running', message: 'Compressing file' });
        const result = await compressFile(
          job.inputPath,
          job.outputPath,
          job.settings as FileCompressionSettings,
          (p) => this.update(job, { progress: p }),
          { signal }
        );

        if (rj.cancelRequested || signal.aborted) throw new Error('Cancelled');
        this.reservations.markWritten(job.outputPath);
        this.finish(rj, 'completed', result.keptOriginal
          ? 'No reduction — original kept'
          : result.savedBytes > 0
            ? 'Compression complete'
            : 'Copy complete — no size reduction',
        { progress: 100, result, outputPath: result.outputPath });

        addHistory({
          jobId: job.id,
          fileName: job.fileName,
          originalSize: result.originalSize,
          compressedSize: result.compressedSize,
          savedPercent: result.savedPercent,
          method: `file:${(job.settings as FileCompressionSettings).mode}`,
          settings: JSON.stringify(job.settings),
          status: 'success',
          outputPath: result.outputPath
        });
      }
    } catch (err) {
      const msg = (err as Error).message;
      const cancelled = rj.cancelRequested || signal.aborted || msg === 'Cancelled';
      if (cancelled) {
        this.finish(rj, 'cancelled', 'Cancelled by user');
      } else {
        this.finish(rj, 'failed', msg, { error: msg });
        addHistory({
          jobId: job.id,
          fileName: job.fileName,
          originalSize: job.fileSize,
          compressedSize: 0,
          savedPercent: 0,
          method: job.type === 'video' ? 'video' : 'file',
          settings: JSON.stringify(job.settings),
          status: 'failure',
          error: msg
        });
      }
    } finally {
      // Last line of defence: a job never stays analyzing/running after its work ends.
      if (!TERMINAL.has(job.status)) {
        this.finish(rj, rj.cancelRequested ? 'cancelled' : 'failed', 'Job ended without a result');
      }
    }
  }
}
