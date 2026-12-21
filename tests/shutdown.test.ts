/**
 * Graceful shutdown (round-2 hardening).
 *
 * Closing the app cancels the queue, but cancelling only asks the engine to stop. Quit
 * has to wait for every job to reach a terminal state - ffmpeg child dead, temp folder
 * gone, output reservation released - or the user is left with a stray encoder and an
 * empty file. `whenIdle` is that wait, with a ceiling so a wedged encode cannot trap the
 * user in an app that will not close.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'fs';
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
import { clearHistory } from '../src/main/services/history';
import type { VideoEngine } from '../src/main/services/engine';
import type { CompressionSettings } from '../src/shared/types';

const settings: CompressionSettings = {
  mode: 'balanced', codec: 'h264', resolution: 'original', audioQuality: 'medium',
  fps: 'original', removeAudio: false, qualityBased: true
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const result = (outputPath: string) => ({
  outputPath, originalBytes: 1000, outputBytes: 500, savedPct: 50, seconds: 0.01,
  plan: {
    codec: 'h264' as const, mode: 'balanced' as const, crf: 23, videoKbps: null,
    twoPass: false, width: 64, height: 64, fps: 30, audioKbps: 0, removeAudio: true,
    estimatedBytes: 500, estimateKind: 'rough' as const, feasible: true, warnings: []
  },
  targetMet: null, attempts: 1, messages: []
});

/** An engine that writes real bytes, then honours (or ignores) the abort signal. */
function engine(run: (out: string, signal: AbortSignal) => Promise<void>): VideoEngine {
  return {
    analyze: async () => { throw new Error('unused'); },
    plan: () => { throw new Error('unused'); },
    compress: async (_i, _o, _s, ctl, dest) => {
      await run(dest!.outputPath!, ctl!.signal!);
      return result(dest!.outputPath!) as never;
    }
  };
}

let dir = '';
let out = '';
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'uctest-quit-'));
  out = join(dir, 'out');
  clearHistory();
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const input = () => {
  const p = join(dir, 'in.mp4');
  writeFileSync(p, 'x');
  return p;
};

describe('JobManager.whenIdle', () => {
  it('returns immediately when nothing is running', async () => {
    const jm = new JobManager(2, engine(async () => {}));
    expect(jm.pendingCount()).toBe(0);
    await expect(jm.whenIdle(1000)).resolves.toBe(true);
  });

  it('waits for a cancelled job to really finish, then reports idle', async () => {
    let aborted = false;
    const jm = new JobManager(2, engine(async (o, signal) => {
      // A job that takes a moment to notice the abort and clean up, like a real encoder.
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, 120);
        signal.addEventListener('abort', () => {
          aborted = true;
          clearTimeout(t);
          setTimeout(resolve, 60);
        }, { once: true });
      });
      if (signal.aborted) throw new Error('Cancelled');
      writeFileSync(o, 'data');
    }));

    const job = jm.addVideoJob(input(), join(out, 'in_compressed.mp4'), settings);
    await sleep(20);
    expect(jm.pendingCount()).toBe(1);

    jm.cancelAll();
    const settled = await jm.whenIdle(5000);

    expect(settled).toBe(true);
    expect(aborted).toBe(true);
    expect(jm.getJob(job.id)?.status).toBe('cancelled');
    expect(jm.pendingCount()).toBe(0);
    // The reservation is released and no empty placeholder is left behind.
    expect(jm.reservedPaths()).toEqual([]);
    const left = existsSync(out) ? readdirSync(out) : [];
    expect(left).toEqual([]);
  });

  it('cancels queued jobs synchronously, so only the running one has to settle', async () => {
    // The gate is what makes this deterministic: the running job cannot finish until the
    // test opens it, so the queue cannot drain underneath a wall-clock assumption (an
    // earlier version of this test slept 30 ms and occasionally saw a finished job on a
    // loaded machine).
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const jm = new JobManager(1, engine(async (o) => {
      await gate;
      writeFileSync(o, 'data');
    }));
    const jobs = Array.from({ length: 6 }, () =>
      jm.addVideoJob(input(), join(out, 'in_compressed.mp4'), settings));
    await sleep(50);
    expect(jm.pendingCount()).toBe(6);

    jm.cancelAll();
    const statuses = jobs.map((j) => jm.getJob(j.id)!.status);
    expect(statuses.filter((s) => s === 'cancelled').length).toBe(5);
    expect(statuses.filter((s) => s === 'analyzing' || s === 'running').length).toBe(1);

    release();
    expect(await jm.whenIdle(5000)).toBe(true);
    // The one job that was mid-work resolves after the cancel; it must still end cancelled.
    expect(jobs.every((j) => jm.getJob(j.id)!.status === 'cancelled')).toBe(true);
    expect(jm.reservedPaths()).toEqual([]);
    const left = existsSync(out) ? readdirSync(out) : [];
    expect(left).toEqual([]);
  });

  it('gives up at the deadline instead of hanging forever on a wedged encoder', async () => {
    const jm = new JobManager(1, engine(async () => {
      // Ignores the signal on purpose: the worst case the ceiling exists for.
      await sleep(5000);
    }));
    jm.addVideoJob(input(), join(out, 'in_compressed.mp4'), settings);
    await sleep(20);

    const t0 = Date.now();
    const settled = await jm.whenIdle(200);
    const elapsed = Date.now() - t0;

    expect(settled).toBe(false);
    expect(elapsed).toBeGreaterThanOrEqual(190);
    expect(elapsed).toBeLessThan(5000);
    expect(jm.pendingCount()).toBe(1);
  });
});
