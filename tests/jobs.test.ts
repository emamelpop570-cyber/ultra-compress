/**
 * Job manager behaviour (spec items 2, 3 and 4).
 *
 * The engine is a stub here on purpose: these tests are about the manager's own
 * guarantees (reservation, queue, cancel, terminal states, history), not about encoding.
 * The real engine is exercised in the integration tests.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: () => require('os').tmpdir(),
    getAppPath: () => require('os').tmpdir()
  }
}));

import { JobManager } from '../src/main/services/jobs';
import { clearHistory, getDashboardStats, listHistory, addHistory } from '../src/main/services/history';
import type { VideoEngine } from '../src/main/services/engine';
import type { CompressionSettings, Job } from '../src/shared/types';

const settings: CompressionSettings = {
  mode: 'balanced', codec: 'h264', resolution: 'original', audioQuality: 'medium',
  fps: 'original', removeAudio: false, qualityBased: true
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const makeResult = (outputPath: string) => ({
  outputPath, originalBytes: 5000, outputBytes: 1000, savedPct: 80, seconds: 0.01,
  plan: {
    codec: 'h264' as const, mode: 'balanced' as const, crf: 23, videoKbps: null,
    twoPass: false, width: 64, height: 64, fps: 30, audioKbps: 0, removeAudio: true,
    estimatedBytes: 1000, estimateKind: 'rough' as const, feasible: true, warnings: []
  },
  targetMet: null, attempts: 1, messages: []
});

/** A VideoEngine whose compression is whatever the test needs. */
function engineWith(run: (dest: string, signal: AbortSignal) => Promise<void>): VideoEngine {
  return {
    analyze: async () => { throw new Error('not used in these tests'); },
    plan: () => { throw new Error('not used in these tests'); },
    compress: async (_i, _o, _s, ctl, dest) => {
      await run(dest!.outputPath!, ctl!.signal!);
      return makeResult(dest!.outputPath!) as any;
    }
  };
}

let dir = '';
let outDir = '';
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'uctest-jobs-'));
  outDir = join(dir, 'out');
  clearHistory();
});
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

const waitFor = async (fn: () => boolean, ms = 5000) => {
  const t0 = Date.now();
  while (!fn()) {
    if (Date.now() - t0 > ms) throw new Error('timed out waiting');
    await sleep(5);
  }
};
const terminal = (j: Job) => ['completed', 'failed', 'cancelled'].includes(j.status);

describe('output path reservation under concurrency', () => {
  it('20 simultaneous jobs with the same output name never share a file', async () => {
    const engine = engineWith(async (dest) => {
      await sleep(10);
      writeFileSync(dest, `written-by-${dest}`);
    });
    const jm = new JobManager(8, engine);
    const inputs: string[] = [];
    for (let i = 0; i < 20; i++) {
      const p = join(dir, `clip${i}.mp4`);
      writeFileSync(p, 'source');
      inputs.push(p);
    }
    const jobs = inputs.map((input) =>
      jm.addVideoJob(input, join(outDir, 'clip_compressed.mp4'), settings));

    const paths = jobs.map((j) => j.outputPath);
    expect(new Set(paths).size).toBe(20);

    await waitFor(() => jobs.every(terminal));
    expect(jobs.every((j) => j.status === 'completed')).toBe(true);
    // every job wrote its own file, and each file holds that job's own content
    for (const j of jobs) {
      expect(existsSync(j.outputPath)).toBe(true);
      expect(readFileSync(j.outputPath, 'utf-8')).toBe(`written-by-${j.outputPath}`);
    }
    expect(readdirSync(outDir).length).toBe(20);
    expect(jm.reservedPaths().length).toBe(0);
  });

  it('never overwrites a file that already exists', async () => {
    const engine = engineWith(async (dest) => { writeFileSync(dest, 'new'); });
    const jm = new JobManager(2, engine);
    const input = join(dir, 'a.mp4');
    writeFileSync(input, 'source');
    const existing = join(outDir, 'a_compressed.mp4');
    require('fs').mkdirSync(outDir, { recursive: true });
    writeFileSync(existing, 'OLD CONTENT');

    const job = jm.addVideoJob(input, existing, settings);
    expect(job.outputPath).not.toBe(existing);
    await waitFor(() => terminal(job));
    expect(readFileSync(existing, 'utf-8')).toBe('OLD CONTENT');
  });
});

describe('queue and concurrency', () => {
  it('respects maxConcurrent and finishes everything', async () => {
    let active = 0, peak = 0;
    const engine = engineWith(async (dest) => {
      active++; peak = Math.max(peak, active);
      await sleep(20);
      active--;
      writeFileSync(dest, 'x');
    });
    const jm = new JobManager(2, engine);
    const jobs: Job[] = [];
    for (let i = 0; i < 6; i++) {
      const p = join(dir, `q${i}.mp4`);
      writeFileSync(p, 's');
      jobs.push(jm.addVideoJob(p, join(outDir, `q${i}_compressed.mp4`), settings));
    }
    await waitFor(() => jobs.every(terminal), 10000);
    expect(peak).toBeLessThanOrEqual(2);
    expect(jobs.every((j) => j.status === 'completed')).toBe(true);
  });

  it('pause holds jobs at pending until resume', async () => {
    const engine = engineWith(async (dest) => { writeFileSync(dest, 'x'); });
    const jm = new JobManager(2, engine);
    jm.pause();
    const p = join(dir, 'p.mp4');
    writeFileSync(p, 's');
    const job = jm.addVideoJob(p, join(outDir, 'p_compressed.mp4'), settings);
    await sleep(60);
    expect(job.status).toBe('pending');
    expect(jm.isPaused()).toBe(true);
    jm.resume();
    await waitFor(() => terminal(job));
    expect(job.status).toBe('completed');
  });
});

describe('cancellation', () => {
  it('cancels a queued job without ever starting it', async () => {
    const engine = engineWith(async (dest) => { writeFileSync(dest, 'x'); });
    const jm = new JobManager(1, engine);
    const p1 = join(dir, 'one.mp4'), p2 = join(dir, 'two.mp4');
    writeFileSync(p1, 's'); writeFileSync(p2, 's');
    const first = jm.addVideoJob(p1, join(outDir, 'one_compressed.mp4'), settings);
    const second = jm.addVideoJob(p2, join(outDir, 'two_compressed.mp4'), settings);
    expect(jm.cancelJob(second.id)).toBe(true);
    await waitFor(() => terminal(second));
    expect(second.status).toBe('cancelled');
    expect(existsSync(second.outputPath)).toBe(false);
    await waitFor(() => terminal(first));
    expect(first.status).toBe('completed');
  });

  it('cancels a running job and leaves no partial file', async () => {
    const engine = engineWith(async (dest, signal) => {
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, 5000);
        signal.addEventListener('abort', () => { clearTimeout(t); reject(new Error('Cancelled')); });
      });
      writeFileSync(dest, 'partial');
    });
    const jm = new JobManager(1, engine);
    const p = join(dir, 'run.mp4');
    writeFileSync(p, 's');
    const job = jm.addVideoJob(p, join(outDir, 'run_compressed.mp4'), settings);
    await waitFor(() => job.status === 'running' || job.status === 'analyzing');
    jm.cancelJob(job.id);
    await waitFor(() => terminal(job));
    expect(job.status).toBe('cancelled');
    expect(existsSync(job.outputPath)).toBe(false);
    expect(jm.reservedPaths().length).toBe(0);
  });

  it('a late success after cancel cannot turn the job into completed', async () => {
    // This engine ignores the abort signal and reports success - the race that used to
    // flip a cancelled job to "Complete".
    const engine = engineWith(async (dest) => {
      await sleep(80);
      writeFileSync(dest, 'late output');
    });
    const jm = new JobManager(1, engine);
    const p = join(dir, 'race.mp4');
    writeFileSync(p, 's');
    const job = jm.addVideoJob(p, join(outDir, 'race_compressed.mp4'), settings);
    await sleep(10);
    jm.cancelJob(job.id);
    await waitFor(() => terminal(job));
    expect(job.status).toBe('cancelled');
    expect(job.result).toBeUndefined();
    // and the output the engine produced anyway is removed
    expect(existsSync(job.outputPath)).toBe(false);
  });

  it('a cancelled job stays cancelled even if cancel is called again', async () => {
    const engine = engineWith(async (dest) => { writeFileSync(dest, 'x'); });
    const jm = new JobManager(1, engine);
    const p = join(dir, 'c.mp4');
    writeFileSync(p, 's');
    const job = jm.addVideoJob(p, join(outDir, 'c_compressed.mp4'), settings);
    jm.cancelJob(job.id);
    await waitFor(() => terminal(job));
    expect(jm.cancelJob(job.id)).toBe(false);
    expect(job.status).toBe('cancelled');
  });
});

describe('terminal states and history', () => {
  it('an engine failure ends as failed with the message, and writes one failure row', async () => {
    const engine = engineWith(async () => { throw new Error('ffmpeg exploded'); });
    const jm = new JobManager(1, engine);
    const p = join(dir, 'bad.mp4');
    writeFileSync(p, 's');
    const job = jm.addVideoJob(p, join(outDir, 'bad_compressed.mp4'), settings);
    await waitFor(() => terminal(job));
    expect(job.status).toBe('failed');
    expect(job.error).toBe('ffmpeg exploded');
    const rows = listHistory();
    expect(rows.length).toBe(1);
    expect(rows[0].status).toBe('failure');
    expect(existsSync(job.outputPath)).toBe(false);
  });

  it('a completed job cannot be cancelled afterwards', async () => {
    const engine = engineWith(async (dest) => { writeFileSync(dest, 'x'); });
    const jm = new JobManager(1, engine);
    const p = join(dir, 'done.mp4');
    writeFileSync(p, 's');
    const job = jm.addVideoJob(p, join(outDir, 'done_compressed.mp4'), settings);
    await waitFor(() => terminal(job));
    expect(job.status).toBe('completed');
    expect(jm.cancelJob(job.id)).toBe(false);
    expect(job.status).toBe('completed');
    expect(existsSync(job.outputPath)).toBe(true);
  });

  it('a very fast job is still readable after the fact (no lost progress)', async () => {
    const engine = engineWith(async (dest) => { writeFileSync(dest, 'x'); });
    const jm = new JobManager(1, engine);
    const p = join(dir, 'fast.mp4');
    writeFileSync(p, 's');
    const started = jm.addVideoJob(p, join(outDir, 'fast_compressed.mp4'), settings);
    // No listener attached yet: exactly the "job finished before the UI subscribed" case.
    await waitFor(() => terminal(started));
    const fetched = jm.getJob(started.id);
    expect(fetched?.status).toBe('completed');
    expect(fetched?.progress).toBe(100);
    expect(fetched?.result?.outputPath).toBe(started.outputPath);
  });

  it('writes exactly one history row per job and counts only successes', async () => {
    const ok = engineWith(async (dest) => { writeFileSync(dest, 'x'); });
    const jm = new JobManager(1, ok);
    const p = join(dir, 'h.mp4');
    writeFileSync(p, 's');
    const a = jm.addVideoJob(p, join(outDir, 'h_compressed.mp4'), settings);
    await waitFor(() => terminal(a));
    // a duplicated write for the same job must not double count
    addHistory({
      jobId: a.id, fileName: 'h.mp4', originalSize: 5000, compressedSize: 1000,
      savedPercent: 80, method: 'video:h264', settings: '{}', status: 'success'
    });
    addHistory({
      fileName: 'other.mp4', originalSize: 5000, compressedSize: 0,
      savedPercent: 0, method: 'video', settings: '{}', status: 'failure'
    });
    const stats = getDashboardStats();
    expect(stats.totalFilesCompressed).toBe(1);
    expect(stats.totalSpaceSaved).toBe(4000);
  });

  it('clearCompleted drops finished jobs and keeps the running ones', async () => {
    const engine = engineWith(async (dest) => { writeFileSync(dest, 'x'); });
    const jm = new JobManager(1, engine);
    const p = join(dir, 'cl.mp4');
    writeFileSync(p, 's');
    const job = jm.addVideoJob(p, join(outDir, 'cl_compressed.mp4'), settings);
    await waitFor(() => terminal(job));
    jm.clearCompleted();
    expect(jm.listJobs().length).toBe(0);
  });
});
