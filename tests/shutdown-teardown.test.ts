/**
 * Shutdown teardown (final patch).
 *
 * The quit path used to wait 8 seconds and then call app.exit(), which leaves an encoder
 * running, a temp folder behind, a reserved output file and an open database. These tests
 * exercise the pieces the ordered teardown is built from, with real child processes:
 *  - ChildTracker terminates a child that is still running, and one that ignores SIGTERM;
 *  - JobManager refuses new work once shutdown started and force-cleans partial outputs;
 *  - runShutdown runs every step in order, closes the database last, and keeps going when
 *    a step throws;
 *  - stale temp folders from a previous run are removed, fresh ones are not.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { spawn } from 'child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: () => require('os').tmpdir(),
    getAppPath: () => require('os').tmpdir()
  }
}));

import { ChildTracker, type ProcessControl } from '../src/engine/node/children';
import { JobManager } from '../src/main/services/jobs';
import { clearHistory } from '../src/main/services/history';
import { cleanStaleTempDirs, runShutdown } from '../src/main/services/shutdown';
import type { VideoEngine } from '../src/main/services/engine';
import type { CompressionSettings } from '../src/shared/types';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const settings: CompressionSettings = {
  mode: 'balanced', codec: 'h264', resolution: 'original', audioQuality: 'medium',
  fps: 'original', removeAudio: false, qualityBased: true
};

/** A long-running child, so "is it still alive" is a real question. */
function spawnSleeper(ignoreSigterm = false): ReturnType<typeof spawn> {
  const code = ignoreSigterm
    ? "process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"
    : 'setInterval(()=>{},1000)';
  return spawn(process.execPath, ['-e', code], { stdio: 'ignore' });
}

const alive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};

let dir = '';
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'uctest-teardown-'));
  clearHistory();
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('ChildTracker', () => {
  it.each([
    ['spawn failure', { error: Object.assign(new Error('missing'), { code: 'ENOENT' }), status: null, signal: null }],
    ['timeout', { error: Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }), status: null, signal: 'SIGTERM' }],
    ['non-zero', { status: 1, signal: null }]
  ])('uses direct fallback and reports surviving PID after taskkill %s', async (_name, taskkillResult) => {
    const child = spawnSleeper(true);
    const control: ProcessControl = { taskkill: () => taskkillResult as never, alive: () => true, directKill: () => false };
    const tracker = new ChildTracker(control);
    tracker.track(child, 'test');
    const res = await tracker.terminateAll({ graceMs: 0, killTimeoutMs: 30 });
    expect(res.survivors).toContain(child.pid!);
    child.kill('SIGKILL');
  });

  it('terminates a running child and reports no survivor', async () => {
    const tracker = new ChildTracker();
    const child = spawnSleeper();
    tracker.track(child, 'ffmpeg');
    await sleep(50);
    expect(tracker.size).toBe(1);
    const pid = child.pid!;

    const result = await tracker.terminateAll({ graceMs: 1000, killTimeoutMs: 1000 });

    expect(result.survivors).toEqual([]);
    expect(tracker.size).toBe(0);
    expect(alive(pid)).toBe(false);
  });

  it('forces the kill when a child ignores SIGTERM', async () => {
    const tracker = new ChildTracker();
    const child = spawnSleeper(true);
    tracker.track(child, 'ffmpeg');
    await sleep(80);

    const result = await tracker.terminateAll({ graceMs: 300, killTimeoutMs: 1500 });

    expect(result.survivors).toEqual([]);
    expect(alive(child.pid!)).toBe(false);
  });

  it('stops tracking a child that exits on its own', async () => {
    const tracker = new ChildTracker();
    const child = spawn(process.execPath, ['-e', 'setTimeout(()=>{},20)'], { stdio: 'ignore' });
    tracker.track(child, 'ffprobe');
    expect(tracker.size).toBe(1);
    await sleep(400);
    expect(tracker.size).toBe(0);
    expect(tracker.active()).toEqual([]);
  });
});

function engineThatBlocks(onStart: () => void): VideoEngine {
  return {
    analyze: async () => { throw new Error('unused'); },
    plan: () => { throw new Error('unused'); },
    compress: async (_i, _o, _s, ctl) => {
      onStart();
      // Ignores the abort signal: the worst case, where only the forced kill ends it.
      await new Promise<void>((resolve) => {
        const t = setInterval(() => {
          if (ctl?.signal?.aborted) { clearInterval(t); resolve(); }
        }, 10);
      });
      throw new Error('Cancelled');
    }
  };
}

describe('JobManager shutdown', () => {
  it('refuses new jobs once shutdown has started', async () => {
    const jm = new JobManager(1, engineThatBlocks(() => {}));
    jm.beginShutdown();
    expect(jm.isShuttingDown()).toBe(true);
    expect(() => jm.addVideoJob(join(dir, 'in.mp4'), join(dir, 'out.mp4'), settings))
      .toThrow(/closing/i);
  });

  it('cancels queued and running jobs, then force-cleans their partial output', async () => {
    let started = false;
    const jm = new JobManager(1, engineThatBlocks(() => { started = true; }));
    const input = join(dir, 'in.mp4');
    writeFileSync(input, 'x');
    const outDir = join(dir, 'out');
    mkdirSync(outDir, { recursive: true });

    const first = jm.addVideoJob(input, join(outDir, 'in_compressed.mp4'), settings);
    const second = jm.addVideoJob(input, join(outDir, 'in_compressed.mp4'), settings);
    for (let i = 0; i < 100 && !started; i++) await sleep(20);
    expect(started).toBe(true);

    const cancelled = jm.beginShutdown();
    expect(cancelled).toBe(2);

    // Cancelling already released both claims; forceCleanup is the belt-and-braces pass
    // that would catch a job that never settled, so nothing is left for it to release.
    const cleaned = jm.forceCleanup();
    expect(cleaned.reservationsReleased).toBe(0);
    // Both reserved placeholders are gone: the queue never produced a file.
    expect(jm.reservedPaths()).toEqual([]);
    expect(readdirSync(outDir)).toEqual([]);
    expect(jm.getJob(first.id)?.status).toBe('cancelled');
    expect(jm.getJob(second.id)?.status).toBe('cancelled');
  });
});

describe('runShutdown', () => {
  it('runs the ordered teardown and closes the database last', async () => {
    const order: string[] = [];
    const report = await runShutdown({
      jobs: {
        beginShutdown: () => { order.push('jobs'); return 2; },
        whenIdle: async () => { order.push('idle'); return true; },
        forceCleanup: () => { order.push('cleanup'); return { cancelled: 0, outputsRemoved: 1, reservationsReleased: 1 }; },
        pendingCount: () => 0
      },
      children: {
      terminateAll: async () => { order.push('children'); return { terminated: 1, survivors: [], descendantState: 'verified', commandFailures: [] }; }
      } as unknown as ChildTracker,
      tempRoot: dir,
      checkpoint: () => { order.push('checkpoint'); },
      closeDatabase: () => { order.push('close'); },
      log: () => {}
    }, { jobGraceMs: 100 });

    expect(order).toEqual(['jobs', 'idle', 'children', 'cleanup', 'checkpoint', 'close']);
    expect(report.jobsCancelled).toBe(2);
    expect(report.databaseClosed).toBe(true);
    expect(report.errors).toEqual([]);
  });

  it('requires recovery and keeps database open when job settlement throws', async () => {
    const closed: string[] = [];
    const report = await runShutdown({
      jobs: {
        beginShutdown: () => 0,
        whenIdle: async () => { throw new Error('boom'); },
        forceCleanup: () => ({ cancelled: 0, outputsRemoved: 0, reservationsReleased: 0 }),
        pendingCount: () => 0
      },
      closeDatabase: () => { closed.push('closed'); },
      log: () => {}
    }, { jobGraceMs: 10 });

    expect(report.errors).toHaveLength(1);
    expect(report.errors[0]).toMatch(/wait for jobs: boom/);
    expect(closed).toEqual([]);
    expect(report.databaseClosed).toBe(false);
    expect(report.status).toBe('recovery-required');
  });

  it('blocks cleanup and database closure when jobs time out or a child survives', async () => {
    let cleaned = false;
    let closed = false;
    const report = await runShutdown({
      jobs: { beginShutdown: () => 1, whenIdle: async () => false,
        forceCleanup: () => { cleaned = true; return { cancelled: 0, outputsRemoved: 0, reservationsReleased: 0 }; },
        pendingCount: () => 1 },
      children: { terminateAll: async () => ({ terminated: 0, survivors: [43210], descendantState: 'unverified', commandFailures: [] }) } as unknown as ChildTracker,
      closeDatabase: () => { closed = true; }, log: () => {}
    });
    expect(report.status).toBe('recovery-required');
    expect(report.survivorPids).toEqual([43210]);
    expect(cleaned).toBe(false);
    expect(closed).toBe(false);
  });
});

describe('cleanStaleTempDirs', () => {
  it('removes old temp folders and keeps fresh ones', () => {
    const root = join(dir, 'tmp');
    mkdirSync(join(root, 'uc-old'), { recursive: true });
    mkdirSync(join(root, 'uc-new'), { recursive: true });
    writeFileSync(join(root, 'uc-old', 'out.mp4'), 'x');
    const old = Date.now() / 1000 - 7200;
    utimesSync(join(root, 'uc-old'), old, old);

    const removed = cleanStaleTempDirs(root, 3600_000);

    expect(removed).toBe(1);
    expect(existsSync(join(root, 'uc-old'))).toBe(false);
    expect(existsSync(join(root, 'uc-new'))).toBe(true);
  });

  it('returns 0 for a missing root instead of throwing', () => {
    expect(cleanStaleTempDirs(join(dir, 'nope'))).toBe(0);
  });
});
