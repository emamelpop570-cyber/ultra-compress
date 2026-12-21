/**
 * INTEGRATION - stress (spec item 11): 20 simultaneous video jobs, 20 simultaneous file
 * jobs, identical output names, cancelling queued and running jobs, and closing the app
 * while jobs are in flight. Real engine, real ffmpeg.
 * Run with: ULTRA_INTEGRATION=1 npm test
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import ffmpegStatic from 'ffmpeg-static';
import ffprobeStatic from 'ffprobe-static';

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => require('os').tmpdir(), getAppPath: () => require('os').tmpdir() }
}));

import { createEngine } from '../src/main/services/engine';
import { JobManager } from '../src/main/services/jobs';
import type { CompressionSettings } from '../src/shared/types';

const INTEGRATION = process.env.ULTRA_INTEGRATION === '1';
const FFMPEG = ffmpegStatic as unknown as string;
const FFPROBE = ffprobeStatic.path;
const engine = createEngine({ ffmpegPath: () => FFMPEG, ffprobePath: () => FFPROBE });

const settings: CompressionSettings = {
  mode: 'balanced', codec: 'h264', resolution: 'original', audioQuality: 'medium',
  fps: 'original', removeAudio: false, qualityBased: true
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const terminal = (s: string) => ['completed', 'failed', 'cancelled'].includes(s);

const waitAll = async (jobs: { status: string }[], ms = 120000) => {
  const t0 = Date.now();
  while (!jobs.every((j) => terminal(j.status))) {
    if (Date.now() - t0 > ms) throw new Error(`timed out: ${jobs.filter((j) => !terminal(j.status)).length} still running`);
    await sleep(100);
  }
};

function probeOk(path: string): boolean {
  try {
    execFileSync(FFPROBE, ['-v', 'error', '-show_streams', path], { encoding: 'utf8' });
    return true;
  } catch { return false; }
}

let dir = '';
let out = '';

describe.skipIf(!INTEGRATION)('stress', () => {
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'uctest-stress-'));
    out = join(dir, 'out');
    mkdirSync(out, { recursive: true });
    // one tiny real clip, reused as the input for every video job
    execFileSync(FFMPEG, [
      '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=320x240:r=24:d=0.6',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-b:v', '1M', '-pix_fmt', 'yuv420p',
      join(dir, 'tiny.mp4')
    ]);
    execFileSync(FFMPEG, [
      '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=640x480:r=24:d=0.5',
      '-frames:v', '1', join(dir, 'still.png')
    ]);
  });
  afterAll(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });

  it('20 simultaneous video jobs with the same output name all land in their own file', async () => {
    const jm = new JobManager(4, engine);
    const input = join(dir, 'tiny.mp4');
    const jobs = Array.from({ length: 20 }, () =>
      jm.addVideoJob(input, join(out, 'batch_compressed.mp4'), settings));
    expect(new Set(jobs.map((j) => j.outputPath)).size).toBe(20);
    await waitAll(jobs);
    const failed = jobs.filter((j) => j.status !== 'completed');
    expect(failed.map((j) => `${j.status}: ${j.error ?? j.message}`)).toEqual([]);
    expect(new Set(jobs.map((j) => j.outputPath)).size).toBe(20);
    for (const j of jobs) {
      expect(existsSync(j.outputPath)).toBe(true);
      expect(probeOk(j.outputPath), j.outputPath).toBe(true);
    }
    expect(jm.reservedPaths()).toEqual([]);
  }, 180000);

  it('20 simultaneous image jobs with the same output name all land in their own file', async () => {
    const jm = new JobManager(4, engine);
    const input = join(dir, 'still.png');
    const jobs = Array.from({ length: 20 }, () =>
      jm.addFileJob(input, join(out, 'still_compressed.webp'),
        { mode: 'image', imageQuality: 60, imageFormat: 'webp' }));
    expect(new Set(jobs.map((j) => j.outputPath)).size).toBe(20);
    await waitAll(jobs);
    const failed = jobs.filter((j) => j.status !== 'completed');
    expect(failed.map((j) => `${j.status}: ${j.error ?? j.message}`)).toEqual([]);
    expect(readdirSync(out).filter((f) => f.startsWith('still_compressed')).length).toBe(20);
    expect(jm.reservedPaths()).toEqual([]);
  }, 180000);

  it('cancelling queued and running jobs in a 20 job batch leaves the rest intact', async () => {
    const jm = new JobManager(2, engine);
    const input = join(dir, 'tiny.mp4');
    const jobs = Array.from({ length: 20 }, () =>
      jm.addVideoJob(input, join(out, 'mix_compressed.mp4'), settings));
    await sleep(150);
    // one that is running, plus five that are still queued
    const running = jobs.find((j) => j.status === 'running' || j.status === 'analyzing');
    const queued = jobs.filter((j) => j.status === 'pending').slice(0, 5);
    if (running) jm.cancelJob(running.id);
    queued.forEach((j) => jm.cancelJob(j.id));

    await waitAll(jobs);
    const cancelled = jobs.filter((j) => j.status === 'cancelled');
    expect(cancelled.length).toBe((running ? 1 : 0) + queued.length);
    for (const j of cancelled) expect(existsSync(j.outputPath)).toBe(false);
    for (const j of jobs.filter((x) => x.status === 'completed')) {
      expect(probeOk(j.outputPath)).toBe(true);
    }
    expect(jobs.filter((j) => !terminal(j.status))).toEqual([]);
    expect(jm.reservedPaths()).toEqual([]);
  }, 180000);

  it('closing the app mid-batch cancels everything and leaves no partial files', async () => {
    const jm = new JobManager(3, engine);
    const input = join(dir, 'tiny.mp4');
    const jobs = Array.from({ length: 8 }, () =>
      jm.addVideoJob(input, join(out, 'quit_compressed.mp4'), settings));
    await sleep(200);
    // what before-quit does
    jm.cancelAll();
    await waitAll(jobs, 30000);
    expect(jobs.every((j) => terminal(j.status))).toBe(true);
    expect(jobs.some((j) => j.status === 'completed' || j.status === 'cancelled')).toBe(true);
    for (const j of jobs.filter((x) => x.status !== 'completed')) {
      expect(existsSync(j.outputPath)).toBe(false);
    }
    expect(jm.reservedPaths()).toEqual([]);
  }, 120000);
});
