/**
 * INTEGRATION - rotation metadata (round-2 hardening), real ffmpeg.
 *
 * A phone records portrait video as 1920x1080 plus a 90 degree display matrix. Planning
 * from the coded size asked for scale=1280:720, and ffmpeg's autorotate then rotated the
 * upright picture INTO that landscape frame: a stretched, wrong-shaped output. The fix
 * plans on display dimensions, so the output is 720x1280 and the picture is upright.
 *
 * Measured, not assumed: dimensions come from ffprobe, and the picture is compared with
 * ffmpeg's own upright rendering (SSIM) so a wrong rotation direction cannot pass.
 *
 * Run with: ULTRA_INTEGRATION=1 npm test
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { execFileSync, spawnSync } from 'child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync } from 'fs';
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

const settings = (over: Partial<CompressionSettings> = {}): CompressionSettings => ({
  mode: 'balanced', codec: 'h264', resolution: 'original', audioQuality: 'medium',
  fps: 'original', removeAudio: false, qualityBased: true, ...over
});

const ff = (args: string[]) => execFileSync(FFMPEG, ['-v', 'error', '-y', ...args], { encoding: 'utf8' });

interface StreamInfo { width: number; height: number; side: boolean }

function probe(file: string): StreamInfo {
  const out = execFileSync(FFPROBE, [
    '-v', 'error', '-print_format', 'json', '-show_streams', file
  ], { encoding: 'utf8' });
  const v = JSON.parse(out).streams.find((s: any) => s.codec_type === 'video');
  return {
    width: v.width,
    height: v.height,
    side: Array.isArray(v.side_data_list) && v.side_data_list.some((s: any) => s.side_data_type === 'Display Matrix')
  };
}

/** ffmpeg's own upright rendering, used as the reference picture. */
function ssimAgainst(file: string, reference: string): number {
  // ffmpeg prints the SSIM summary on stderr, not stdout.
  const res = spawnSync(FFMPEG, [
    '-v', 'info', '-i', file, '-i', reference,
    '-lavfi', '[0:v][1:v]ssim', '-f', 'null', '-'
  ], { encoding: 'utf8' });
  const text = `${res.stdout ?? ''}\n${res.stderr ?? ''}`;
  const m = /All:([0-9.]+)/.exec(text);
  if (!m) throw new Error(`ssim produced no score (exit ${res.status}): ${text.slice(-300)}`);
  return Number(m[1]);
}

let dir = '';
let out = '';

describe.skipIf(!INTEGRATION)('rotation metadata', () => {
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'uctest-rot-'));
    out = join(dir, 'out');
    mkdirSync(out, { recursive: true });
    // A 2 second 1920x1080 clip, then the same clip tagged as a portrait phone video.
    ff(['-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:duration=2:rate=30',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', join(dir, 'flat.mp4')]);
    ff(['-display_rotation', '90', '-i', join(dir, 'flat.mp4'), '-c', 'copy', join(dir, 'rot90.mp4')]);
    ff(['-display_rotation', '180', '-i', join(dir, 'flat.mp4'), '-c', 'copy', join(dir, 'rot180.mp4')]);
  }, 120000);

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('the fixture really is a sideways source (coded 1920x1080 plus a matrix)', () => {
    const p = probe(join(dir, 'rot90.mp4'));
    expect([p.width, p.height, p.side]).toEqual([1920, 1080, true]);
  });

  it('720p on a portrait source produces 720x1280, not 1280x720', async () => {
    const r = await engine.compress(join(dir, 'rot90.mp4'), out, settings({ resolution: '720p' }));
    const p = probe(r.outputPath);
    expect([p.width, p.height]).toEqual([720, 1280]);
    // The matrix is consumed by the rotation, so the output must not carry it again.
    expect(p.side).toBe(false);
    expect(r.plan.width).toBe(720);
    expect(r.plan.height).toBe(1280);
  }, 120000);

  it('the picture is upright, matching ffmpeg’s own upright rendering', async () => {
    const r = await engine.compress(join(dir, 'rot90.mp4'), out, settings({ resolution: '720p' }));
    const reference = join(dir, 'ref720.mp4');
    // ffmpeg's canonical "what a player shows": autorotate, then scale.
    ff(['-i', join(dir, 'rot90.mp4'), '-vf', 'scale=720:1280', '-c:v', 'libx264',
      '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', reference]);
    const score = ssimAgainst(r.outputPath, reference);
    expect(score).toBeGreaterThan(0.9);
  }, 180000);

  it('original resolution on a sideways source stays portrait', async () => {
    const r = await engine.compress(join(dir, 'rot90.mp4'), out, settings());
    const p = probe(r.outputPath);
    expect([p.width, p.height]).toEqual([1080, 1920]);
    expect(p.side).toBe(false);
  }, 120000);

  it('a 180 degree source keeps its dimensions and loses the matrix', async () => {
    const r = await engine.compress(join(dir, 'rot180.mp4'), out, settings({ resolution: '480p' }));
    const p = probe(r.outputPath);
    expect([p.width, p.height]).toEqual([854, 480]);
    expect(p.side).toBe(false);
  }, 120000);

  it('an Arabic file name survives a real video job end to end', async () => {
    const name = 'فيديو العائلة';
    const input = join(dir, `${name}.mp4`);
    execFileSync(FFMPEG, ['-v', 'error', '-i', join(dir, 'flat.mp4'), '-c', 'copy', input]);
    const jm = new JobManager(1, engine);
    const job = jm.addVideoJob(input, join(out, `${name}_compressed.mp4`), settings({ resolution: '480p' }));
    expect(job.outputPath).toBe(join(out, `${name}_compressed.mp4`));

    expect(await jm.whenIdle(120000)).toBe(true);
    const done = jm.getJob(job.id)!;
    expect(done.status).toBe('completed');
    expect(existsSync(done.outputPath)).toBe(true);
    expect(statSync(done.outputPath).size).toBeGreaterThan(0);
    const p = probe(done.outputPath);
    expect([p.width, p.height]).toEqual([854, 480]);

    // A second job with the same name must take a new name, never the first file.
    const second = jm.addVideoJob(input, join(out, `${name}_compressed.mp4`), settings({ resolution: '360p' }));
    expect(second.outputPath).toBe(join(out, `${name}_compressed_1.mp4`));
    expect(await jm.whenIdle(120000)).toBe(true);
    expect(jm.getJob(second.id)!.status).toBe('completed');
    expect(existsSync(join(out, `${name}_compressed.mp4`))).toBe(true);
    expect(existsSync(join(out, `${name}_compressed_1.mp4`))).toBe(true);
  }, 180000);
});
