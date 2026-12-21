/**
 * INTEGRATION - cancellation is real, not a status change (spec item 4).
 * Run with: ULTRA_INTEGRATION=1 npm test
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import ffmpegStatic from 'ffmpeg-static';
import ffprobeStatic from 'ffprobe-static';

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => require('os').tmpdir(), getAppPath: () => require('os').tmpdir() }
}));

import { createEngine } from '../src/main/services/engine';
import { JobManager } from '../src/main/services/jobs';
import { compressFile, FileJobCancelled } from '../src/main/services/fileCompress';
import { CancelledError, NodeProbe, NodeRunner } from '../src/engine/node';
import { buildFfmpegArgs, planCompression } from '../src/engine/core';
import type { CompressionSettings } from '../src/shared/types';

const INTEGRATION = process.env.ULTRA_INTEGRATION === '1';
const FFMPEG = ffmpegStatic as unknown as string;
const FFPROBE = ffprobeStatic.path;
const engine = createEngine({ ffmpegPath: () => FFMPEG, ffprobePath: () => FFPROBE });

const base: CompressionSettings = {
  mode: 'balanced', codec: 'h264', resolution: 'original', audioQuality: 'medium',
  fps: 'original', removeAudio: false, qualityBased: true
};

let dir = '';
let out = '';
const clip = () => {
  const f = join(dir, 'long.mp4');
  execFileSync(FFMPEG, [
    '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30:d=8',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-b:v', '8M', '-pix_fmt', 'yuv420p', f
  ]);
  return f;
};

const ffmpegProcesses = () => {
  try {
    const ps = execFileSync('ps', ['-eo', 'pid,args'], { encoding: 'utf8' });
    return ps.split('\n').filter((l) => l.includes(FFMPEG) && !l.includes('ps -eo'));
  } catch { return []; }
};

describe.skipIf(!INTEGRATION)('cancellation', () => {
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'uctest-cancel-'));
    out = join(dir, 'out');
  });
  afterAll(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });

  it('an already-aborted signal never starts ffprobe or ffmpeg', async () => {
    const input = clip();
    const ac = new AbortController();
    ac.abort();
    await expect(engine.compress(input, out, base, { signal: ac.signal }))
      .rejects.toBeInstanceOf(CancelledError);
    expect(existsSync(out) ? readdirSync(out).length : 0).toBe(0);
  });

  it('the probe itself is cancellable', async () => {
    const probe = new NodeProbe(FFPROBE);
    const ac = new AbortController();
    ac.abort();
    await expect(probe.probe(join(dir, 'whatever.mp4'), { signal: ac.signal }))
      .rejects.toBeInstanceOf(CancelledError);
  });

  it('cancelling during the encode kills ffmpeg and leaves no output', async () => {
    const input = clip();
    const ac = new AbortController();
    const started = Date.now();
    const p = engine.compress(input, out, { ...base, mode: 'high' }, { signal: ac.signal });
    setTimeout(() => ac.abort(), 400);
    await expect(p).rejects.toBeInstanceOf(CancelledError);
    const took = Date.now() - started;
    expect(took).toBeLessThan(6000);              // it stopped, it did not finish the job
    expect(ffmpegProcesses().length).toBe(0);     // and the child process is gone
    const leftovers = existsSync(out) ? readdirSync(out).filter((f) => f.endsWith('.mp4')) : [];
    expect(leftovers).toEqual([]);
  });

  it('a cancelled job through the job manager ends cancelled with no file', async () => {
    const input = clip();
    const jm = new JobManager(1, engine);
    const job = jm.addVideoJob(input, join(out, 'cancel_compressed.mp4'), { ...base, mode: 'high' });
    await new Promise((r) => setTimeout(r, 500));
    jm.cancelJob(job.id);
    const t0 = Date.now();
    while (!['cancelled', 'completed', 'failed'].includes(job.status)) {
      if (Date.now() - t0 > 15000) throw new Error('job did not settle');
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(job.status).toBe('cancelled');
    expect(existsSync(job.outputPath)).toBe(false);
    expect(jm.reservedPaths()).toEqual([]);
  });

  it('cancelling an archive mid-write removes the partial zip', async () => {
    const big = join(dir, 'big.txt');
    writeFileSync(big, 'x'.repeat(20 * 1024 * 1024));
    const target = join(out, 'big_compressed.zip');
    const ac = new AbortController();
    const p = compressFile(big, target, { mode: 'archive', archiveLevel: 9 }, () => {}, { signal: ac.signal });
    setTimeout(() => ac.abort(), 15);
    await expect(p).rejects.toBeInstanceOf(FileJobCancelled);
    expect(existsSync(target)).toBe(false);
  });

  it('a runner with an aborted signal refuses to spawn', async () => {
    const runner = new NodeRunner(FFMPEG);
    const ac = new AbortController();
    ac.abort();
    const plan = planCompression({
      path: '/x.mp4', sizeBytes: 1000, durationSec: 1, width: 320, height: 240, fps: 30,
      videoCodec: 'h264', videoBitrate: 100000, formatBitrate: 100000, audioStreams: 0
    }, {
      mode: 'balanced', codec: 'h264', maxHeight: null, fps: null,
      audioKbps: 0, removeAudio: true, targetMB: null
    });
    const args = buildFfmpegArgs(plan, { input: '/x.mp4', output: join(out, 'x.mp4') });
    await expect(runner.run(args, { durationSec: 1, signal: ac.signal }))
      .rejects.toBeInstanceOf(CancelledError);
  });
});
