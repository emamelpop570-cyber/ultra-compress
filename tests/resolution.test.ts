/**
 * Resolution and scaling (spec item 6): 2160p/1080p/720p/480p must work for landscape,
 * portrait and ultrawide, never upscale, and always produce even dimensions.
 */
import { describe, it, expect } from 'vitest';
import { fitDims, planCompression, LADDER, type MediaInfo, type CompressOptions } from '../src/engine/core';

const video = (width: number, height: number): MediaInfo => ({
  path: '/v.mp4', sizeBytes: 100e6, durationSec: 30, width, height, fps: 30,
  videoCodec: 'h264', videoBitrate: 4_000_000, formatBitrate: 4_200_000,
  audioStreams: 1, audioCodec: 'aac', audioBitrate: 128_000
});
const opts: CompressOptions = {
  mode: 'balanced', codec: 'h264', maxHeight: null, fps: null,
  audioKbps: 128, removeAudio: false, targetMB: null
};

describe('fitDims', () => {
  it('keeps 16:9 geometry at every step of the ladder', () => {
    expect(fitDims(3840, 2160, 2160)).toEqual({ width: 3840, height: 2160 });
    expect(fitDims(3840, 2160, 1080)).toEqual({ width: 1920, height: 1080 });
    expect(fitDims(3840, 2160, 720)).toEqual({ width: 1280, height: 720 });
    expect(fitDims(3840, 2160, 480)).toEqual({ width: 854, height: 480 });
  });

  it('handles portrait 9:16 by the short side', () => {
    expect(fitDims(1080, 1920, 1080)).toEqual({ width: 1080, height: 1920 });
    expect(fitDims(1080, 1920, 720)).toEqual({ width: 720, height: 1280 });
    expect(fitDims(1080, 1920, 480)).toEqual({ width: 480, height: 854 });
  });

  it('handles ultrawide 21:9 without distorting it', () => {
    const d = fitDims(2560, 1080, 720);
    expect(d.height).toBe(720);
    expect(d.width % 2).toBe(0);
    expect(Math.abs(d.width / d.height - 2560 / 1080)).toBeLessThan(0.01);
  });

  it('never upscales a smaller video', () => {
    expect(fitDims(640, 360, 1080)).toEqual({ width: 640, height: 360 });
    expect(fitDims(320, 240, 2160)).toEqual({ width: 320, height: 240 });
  });

  it('always produces even dimensions for the codecs', () => {
    for (const [w, h, t] of [[641, 481, null], [1921, 1081, 1080], [853, 479, 480], [99, 41, 36]] as const) {
      const d = fitDims(w, h, t as number | null);
      expect(d.width % 2, `${w}x${h}@${t}`).toBe(0);
      expect(d.height % 2, `${w}x${h}@${t}`).toBe(0);
      expect(d.width).toBeGreaterThanOrEqual(2);
      expect(d.height).toBeGreaterThanOrEqual(2);
    }
  });

  it('keeps the original geometry when no target is set', () => {
    expect(fitDims(1920, 1080, null)).toEqual({ width: 1920, height: 1080 });
  });
});

describe('plan dimensions', () => {
  const cases: [number, number, number, [number, number]][] = [
    [3840, 2160, 2160, [3840, 2160]],
    [3840, 2160, 1080, [1920, 1080]],
    [1920, 1080, 720, [1280, 720]],
    [1920, 1080, 480, [854, 480]],
    [1080, 1920, 720, [720, 1280]],
    [2560, 1080, 480, [1138, 480]]
  ];
  for (const [w, h, target, [ew, eh]] of cases) {
    it(`${w}x${h} at ${target}p -> ${ew}x${eh}`, () => {
      const p = planCompression(video(w, h), { ...opts, maxHeight: target });
      expect([p.width, p.height]).toEqual([ew, eh]);
    });
  }

  it('the target-size ladder only ever steps down from the requested size', () => {
    const p = planCompression(video(1920, 1080), { ...opts, maxHeight: 1080, targetMB: 4 });
    expect(Math.min(p.width, p.height)).toBeLessThanOrEqual(1080);
    expect(LADDER).toContain(Math.min(p.width, p.height));
  });
});
