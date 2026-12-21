/**
 * INTEGRATION TESTS — REAL FFMPEG, THROUGH THE APP'S ENGINE ADAPTER
 * Run with: ULTRA_INTEGRATION=1 npm test
 *
 * These encode real files with the bundled ffmpeg-static build, going through
 * createEngine() exactly like the main process does, so a green run means the
 * merged path (app settings -> engine plan -> engine argv -> engine orchestration)
 * produces smaller, playable output.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'child_process';
import { mkdtempSync, rmSync, readdirSync, statSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import ffmpegStatic from 'ffmpeg-static';
import ffprobeStatic from 'ffprobe-static';
import { createEngine } from '../src/main/services/engine';
import type { CompressionSettings } from '../src/shared/types';

const INTEGRATION = process.env.ULTRA_INTEGRATION === '1';
const FFMPEG = ffmpegStatic as unknown as string;
const FFPROBE = ffprobeStatic.path;

let dir = '';
let out = '';
const engine = createEngine({ ffmpegPath: () => FFMPEG, ffprobePath: () => FFPROBE });

const base: CompressionSettings = {
  mode: 'balanced', codec: 'h264', resolution: 'original', audioQuality: 'medium',
  fps: 'original', removeAudio: false, qualityBased: true
};

const gen = (name: string, secs = 4, size = '960x540') => {
  const f = join(dir, name);
  execFileSync(FFMPEG, [
    '-v', 'error', '-y',
    '-f', 'lavfi', '-i', `testsrc2=s=${size}:r=30:d=${secs}`,
    '-f', 'lavfi', '-i', `sine=f=440:d=${secs}`,
    '-c:v', 'libx264', '-b:v', '8M', '-pix_fmt', 'yuv420p', '-c:a', 'aac', f
  ]);
  return f;
};
const playable = (f: string) =>
  execFileSync(FFMPEG, ['-v', 'error', '-i', f, '-f', 'null', '-'], { encoding: 'utf8' }) === '';

describe.skipIf(!INTEGRATION)('merged engine — real compression', () => {
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'ucm-'));
    out = join(dir, 'out');
  });
  afterAll(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });

  for (const codec of ['h264', 'h265', 'av1'] as const) {
    it(`${codec} quality mode: smaller, playable, original untouched`, async () => {
      const f = gen(`${codec}.mp4`);
      const before = statSync(f).size;
      const progress: number[] = [];
      const r = await engine.compress(f, out, { ...base, codec }, {
        onProgress: (p) => progress.push(p)
      });
      expect(r.outputBytes).toBeLessThan(r.originalBytes);
      expect(playable(r.outputPath)).toBe(true);
      expect(statSync(f).size).toBe(before);
      expect(progress.length).toBeGreaterThan(0);
      expect(Math.max(...progress)).toBeLessThanOrEqual(100);
      expect((await engine.analyze(r.outputPath)).hasAudio).toBe(true);
    }, 180_000);
  }

  it('h265 + target size: lands at or under the target on real bytes', async () => {
    const f = gen('target.mp4', 6);
    const r = await engine.compress(f, out, {
      ...base, codec: 'h265', qualityBased: false, targetSizeMB: 1
    });
    expect(playable(r.outputPath)).toBe(true);
    expect(r.targetMet).toBe(r.outputBytes <= 1_000_000);
    expect(r.outputBytes).toBeLessThanOrEqual(1_000_000);
  }, 180_000);

  it('target size above the source falls back to quality mode instead of growing the file', async () => {
    const f = gen('big-target.mp4', 3);
    const r = await engine.compress(f, out, {
      ...base, qualityBased: false, targetSizeMB: 100
    });
    expect(r.plan.estimateKind).toBe('rough');
    expect(r.outputBytes).toBeLessThan(r.originalBytes);
  }, 180_000);

  it('remove audio, 360p and 15 fps all land in the output', async () => {
    const f = gen('tweaks.mp4', 3);
    const r = await engine.compress(f, out, {
      ...base, removeAudio: true, resolution: '360p', fps: '15'
    });
    const i = await engine.analyze(r.outputPath);
    expect(i.hasAudio).toBe(false);
    expect(i.height).toBe(360);
    expect(Math.abs(i.fps - 15)).toBeLessThan(0.6);
  }, 180_000);

  it('corrupted input fails with a readable message and leaves nothing behind', async () => {
    const bad = join(dir, 'bad.mp4');
    writeFileSync(bad, Buffer.alloc(5000, 7));
    const before = readdirSync(tmpdir()).filter((x) => x.startsWith('uc-')).length;
    await expect(engine.compress(bad, out, base)).rejects.toThrow(/corrupted/);
    expect(readdirSync(tmpdir()).filter((x) => x.startsWith('uc-')).length).toBe(before);
  }, 60_000);

  it('cancel kills ffmpeg, reports Cancelled and cleans its temp dir', async () => {
    const f = gen('long.mp4', 20, '1280x720');
    const ac = new AbortController();
    // Only temp dirs created by THIS run count: other test files run in parallel and
    // may have their own scratch dirs in /tmp.
    const before = new Set(readdirSync(tmpdir()).filter((x) => x.startsWith('uc-')));
    const p = engine.compress(f, out, { ...base, mode: 'extreme' }, { signal: ac.signal });
    setTimeout(() => ac.abort(), 1200);
    await expect(p).rejects.toThrow(/Cancelled/);
    await new Promise((r) => setTimeout(r, 500));
    const leaked = readdirSync(tmpdir()).filter((x) => x.startsWith('uc-') && !before.has(x));
    expect(leaked).toEqual([]);
  }, 180_000);
});
