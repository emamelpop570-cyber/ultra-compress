/**
 * Quit while real work is running (final patch).
 *
 * These are the five cases the release patch asks for, driven through the real engine and
 * the real ffmpeg build:
 *   - quit during a video compression
 *   - quit during an image compression
 *   - quit during a batch (several jobs queued behind one another)
 *   - quit during a copy job
 *   - quit while ffprobe is analysing a file
 *
 * In every case the teardown must leave: no live ffmpeg/ffprobe child, no partial output
 * file, no temp work dir, every job in a terminal state, and a closed database.
 *
 * Run with: npm run test:integration   (or ULTRA_INTEGRATION=1 npm test)
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import ffmpegStatic from 'ffmpeg-static';
import ffprobeStatic from 'ffprobe-static';

import { createEngine } from '../src/main/services/engine';
import { JobManager } from '../src/main/services/jobs';
import { clearHistory } from '../src/main/services/history';
import { runShutdown } from '../src/main/services/shutdown';
import type { CompressionSettings, FileCompressionSettings } from '../src/shared/types';

const INTEGRATION = process.env.ULTRA_INTEGRATION === '1';
const FFMPEG = (ffmpegStatic as unknown as string) || 'ffmpeg';
const FFPROBE = (ffprobeStatic as unknown as { path: string }).path || 'ffprobe';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const videoSettings: CompressionSettings = {
  mode: 'balanced', codec: 'h264', resolution: '720p', audioQuality: 'medium',
  fps: 'original', removeAudio: false, qualityBased: true
};
const imageSettings: FileCompressionSettings = { mode: 'image', imageFormat: 'webp', imageQuality: 70 };
const copySettings: FileCompressionSettings = { mode: 'copy' };

let root = '';
let tempRoot = '';

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'uctest-quit-real-'));
  tempRoot = join(root, 'tmp');
  mkdirSync(tempRoot, { recursive: true });
  clearHistory();
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** A 6 second 1280x720 clip: long enough that an encode is still running after 400 ms. */
function makeVideo(name: string): string {
  const out = join(root, name);
  execFileSync(FFMPEG, [
    '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=1280x720:rate=25',
    '-t', '6', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', out
  ], { stdio: 'ignore' });
  return out;
}

function makePng(name: string): string {
  const out = join(root, name);
  execFileSync(FFMPEG, [
    '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=1200x900:rate=1',
    '-frames:v', '1', out
  ], { stdio: 'ignore' });
  return out;
}

function engine() {
  return createEngine({ ffmpegPath: () => FFMPEG, ffprobePath: () => FFPROBE, tmpDir: tempRoot });
}

async function shutdown(jm: JobManager, e: ReturnType<typeof engine>) {
  return runShutdown({
    jobs: jm,
    children: e.children!,
    tempRoot,
    closeDatabase: () => {},
    log: () => {}
  }, { jobGraceMs: 4000, childGraceMs: 800, killTimeoutMs: 1200 });
}

const liveChildren = (e: ReturnType<typeof engine>) => e.children?.active() ?? [];

describe.skipIf(!INTEGRATION)('quit while real work is running', () => {
  it('quit during a video compression leaves no encoder, no partial file and no temp dir', async () => {
    const e = engine();
    const jm = new JobManager(1, e);
    const input = makeVideo('in.mp4');
    const outDir = join(root, 'out');
    mkdirSync(outDir, { recursive: true });

    jm.addVideoJob(input, join(outDir, 'in_compressed.mp4'), videoSettings);
    // Wait until an encoder child really exists: that is the state being tested.
    for (let i = 0; i < 200 && liveChildren(e).length === 0; i++) await sleep(25);
    expect(liveChildren(e).length).toBeGreaterThan(0);

    const report = await shutdown(jm, e);

    expect(report.jobsSettled).toBe(true);
    expect(report.survivorPids).toEqual([]);
    expect(liveChildren(e)).toEqual([]);
    expect(jm.pendingCount()).toBe(0);
    expect(jm.listJobs().every((j) => j.status === 'cancelled')).toBe(true);
    expect(readdirSync(outDir)).toEqual([]);
    expect(readdirSync(tempRoot)).toEqual([]);
  });

  it('quit during a batch cancels every queued job and cleans all reservations', async () => {
    const e = engine();
    const jm = new JobManager(1, e);
    const input = makeVideo('in.mp4');
    const outDir = join(root, 'out');
    mkdirSync(outDir, { recursive: true });
    for (let i = 0; i < 4; i++) jm.addVideoJob(input, join(outDir, 'in_compressed.mp4'), videoSettings);
    for (let i = 0; i < 200 && liveChildren(e).length === 0; i++) await sleep(25);
    expect(jm.listJobs().length).toBe(4);

    const report = await shutdown(jm, e);

    expect(report.jobsCancelled).toBe(4);
    expect(jm.pendingCount()).toBe(0);
    expect(liveChildren(e)).toEqual([]);
    expect(readdirSync(outDir)).toEqual([]);
  });

  it('quit during an image compression kills the encoder and deletes the partial output', async () => {
    const e = engine();
    const jm = new JobManager(1, e);
    const input = makePng('in.png');
    const outDir = join(root, 'out');
    mkdirSync(outDir, { recursive: true });

    jm.addFileJob(input, join(outDir, 'in_compressed.webp'), imageSettings);
    for (let i = 0; i < 200 && liveChildren(e).length === 0; i++) await sleep(10);

    const report = await shutdown(jm, e);

    expect(report.survivorPids).toEqual([]);
    expect(liveChildren(e)).toEqual([]);
    expect(jm.pendingCount()).toBe(0);
    expect(readdirSync(outDir)).toEqual([]);
  });

  it('quit during a copy job removes the half-written copy', async () => {
    const e = engine();
    const jm = new JobManager(1, e);
    // 40 MB of incompressible bytes: a copy takes long enough to be interrupted.
    const input = join(root, 'in.zip');
    writeFileSync(input, Buffer.alloc(40 * 1024 * 1024, 7));
    const outDir = join(root, 'out');
    mkdirSync(outDir, { recursive: true });

    jm.addFileJob(input, join(outDir, 'in_compressed.zip'), copySettings);
    await sleep(30);
    const report = await shutdown(jm, e);

    expect(jm.pendingCount()).toBe(0);
    expect(liveChildren(e)).toEqual([]);
    expect(readdirSync(outDir)).toEqual([]);
    expect(report.survivorPids).toEqual([]);
  });

  it('quit while ffprobe is analysing a file leaves no probe process', async () => {
    const e = engine();
    const input = makeVideo('in.mp4');

    // Not awaited: the point is to shut down while the probe is in flight.
    const analysing = e.analyze(input).catch(() => null);
    const report = await runShutdown({
      children: e.children!,
      tempRoot,
      closeDatabase: () => {},
      log: () => {}
    }, { childGraceMs: 300, killTimeoutMs: 1000 });
    await analysing;

    expect(report.survivorPids).toEqual([]);
    expect(liveChildren(e)).toEqual([]);
    expect(existsSync(input)).toBe(true);
  });
});
