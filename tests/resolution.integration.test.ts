/**
 * INTEGRATION - resolution and scaling, measured on real output with ffprobe
 * (spec item 6: 16:9, 9:16 and 21:9, no upscaling, even dimensions).
 * Run with: ULTRA_INTEGRATION=1 npm test
 */
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'child_process';
import { mkdtempSync, rmSync, statSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import ffmpegStatic from 'ffmpeg-static';
import ffprobeStatic from 'ffprobe-static';
import { createEngine } from '../src/main/services/engine';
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

/** Real dimensions of a produced file, straight from ffprobe. */
function dims(path: string): { width: number; height: number; codec: string } {
  const json = JSON.parse(execFileSync(FFPROBE, [
    '-v', 'error', '-print_format', 'json', '-show_streams', path
  ], { encoding: 'utf8' })) as { streams: any[] };
  const v = json.streams.find((s) => s.codec_type === 'video');
  return { width: v.width, height: v.height, codec: v.codec_name };
}

const gen = (name: string, size: string, secs = 1) => {
  const f = join(dir, name);
  execFileSync(FFMPEG, [
    '-v', 'error', '-y',
    '-f', 'lavfi', '-i', `testsrc2=s=${size}:r=30:d=${secs}`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-b:v', '4M', '-pix_fmt', 'yuv420p', f
  ]);
  return f;
};

describe.skipIf(!INTEGRATION)('resolution and scaling on real output', () => {
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'uctest-res-int-'));
    out = join(dir, 'out');
  });
  afterAll(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });

  const cases: { size: string; name: string; resolution: CompressionSettings['resolution']; expect: [number, number] }[] = [
    { size: '1920x1080', name: 'landscape.mp4', resolution: '720p', expect: [1280, 720] },
    { size: '1920x1080', name: 'landscape.mp4', resolution: '480p', expect: [854, 480] },
    { size: '1080x1920', name: 'portrait.mp4', resolution: '720p', expect: [720, 1280] },
    { size: '1080x1920', name: 'portrait.mp4', resolution: '480p', expect: [480, 854] },
    { size: '2560x1080', name: 'ultrawide.mp4', resolution: '720p', expect: [1706, 720] },
    { size: '640x360', name: 'small.mp4', resolution: '1080p', expect: [640, 360] },
    { size: '3840x2160', name: 'uhd.mp4', resolution: '1080p', expect: [1920, 1080] }
  ];

  for (const c of cases) {
    it(`${c.size} at ${c.resolution} -> ${c.expect[0]}x${c.expect[1]}`, async () => {
      const input = gen(c.name, c.size, c.size === '3840x2160' ? 0.5 : 1);
      const r = await engine.compress(input, out, { ...base, resolution: c.resolution });
      const d = dims(r.outputPath);
      expect([d.width, d.height]).toEqual(c.expect);
      expect(d.width % 2).toBe(0);
      expect(d.height % 2).toBe(0);
      expect(statSync(r.outputPath).size).toBeGreaterThan(0);
    });
  }

  it('2160p keeps a 4K source at 4K and never upscales a 1080p source', async () => {
    const uhd = gen('uhd2.mp4', '3840x2160', 0.5);
    const keep = await engine.compress(uhd, out, { ...base, resolution: '2160p' });
    expect([dims(keep.outputPath).width, dims(keep.outputPath).height]).toEqual([3840, 2160]);

    const hd = gen('hd2.mp4', '1920x1080', 1);
    const noUpscale = await engine.compress(hd, out, { ...base, resolution: '2160p' });
    expect([dims(noUpscale.outputPath).width, dims(noUpscale.outputPath).height]).toEqual([1920, 1080]);
  });

  it('a portrait video keeps its aspect ratio through a two-pass target encode', async () => {
    const portrait = gen('portrait2.mp4', '1080x1920', 2);
    const r = await engine.compress(portrait, out, {
      ...base, resolution: '720p', qualityBased: false, targetSizeMB: 0.4
    });
    const d = dims(r.outputPath);
    expect(d.height).toBeGreaterThan(d.width);              // still portrait
    expect(Math.abs(d.width / d.height - 1080 / 1920)).toBeLessThan(0.02);
    expect(statSync(r.outputPath).size).toBeLessThanOrEqual(0.4 * 1_000_000);
  });
});
