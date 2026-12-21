/**
 * Target-size math (spec item 5): duration, audio presence, container overhead, encoder
 * limits, and the retry budget. These are the numbers the app promises the user.
 */
import { describe, it, expect } from 'vitest';
import {
  planCompression, targetVerdict, retryKbps, MB, MAX_VIDEO_KBPS, MIN_VIDEO_KBPS,
  MAX_TARGET_ATTEMPTS, CONTAINER_OVERHEAD, type MediaInfo, type CompressOptions
} from '../src/engine/core';

const base: MediaInfo = {
  path: '/v.mp4', sizeBytes: 200e6, durationSec: 600, width: 1920, height: 1080, fps: 30,
  videoCodec: 'h264', videoBitrate: 2_600_000, formatBitrate: 2_700_000,
  audioStreams: 1, audioCodec: 'aac', audioBitrate: 128_000
};
const opts: CompressOptions = {
  mode: 'balanced', codec: 'h264', maxHeight: null, fps: null,
  audioKbps: 128, removeAudio: false, targetMB: 20
};

describe('target-size planning', () => {
  it('fits the whole budget inside the requested size, overhead included', () => {
    const p = planCompression(base, opts);
    const bits = (p.videoKbps! + p.audioKbps) * 1000 * base.durationSec;
    expect(bits).toBeLessThanOrEqual(20 * MB * 8);
    // and the overhead really is reserved: the budget is 3% below the raw target
    expect(bits / (20 * MB * 8)).toBeCloseTo(CONTAINER_OVERHEAD, 2);
  });

  it('does not reserve audio bitrate when the file has no audio', () => {
    const silent: MediaInfo = { ...base, audioStreams: 0, audioBitrate: undefined, audioCodec: undefined };
    const p = planCompression(silent, opts);
    expect(p.audioKbps).toBe(0);
    expect(p.removeAudio).toBe(true);
    const bits = p.videoKbps! * 1000 * base.durationSec;
    expect(bits).toBeLessThanOrEqual(20 * MB * 8);
    // the whole budget goes to video, so the video bitrate is higher than with audio
    expect(p.videoKbps!).toBeGreaterThan(planCompression(base, opts).videoKbps!);
  });

  it('respects an explicit audio removal', () => {
    const p = planCompression(base, { ...opts, removeAudio: true });
    expect(p.audioKbps).toBe(0);
    expect(p.removeAudio).toBe(true);
  });

  it('lowers audio instead of starving video when audio would eat the budget', () => {
    const tiny = planCompression(base, { ...opts, targetMB: 2 });
    expect(tiny.audioKbps).toBeLessThan(128);
    expect(tiny.warnings.some((w) => /Audio bitrate lowered/.test(w))).toBe(true);
  });

  it('never asks an encoder for more than the ceiling', () => {
    const short: MediaInfo = { ...base, durationSec: 1, sizeBytes: 200e6 };
    const p = planCompression(short, { ...opts, targetMB: 50 });
    expect(p.videoKbps!).toBeLessThanOrEqual(MAX_VIDEO_KBPS);
  });

  it('marks an impossible target infeasible instead of pretending', () => {
    const p = planCompression(base, { ...opts, targetMB: 0.5 });
    expect(p.feasible).toBe(false);
    expect(p.videoKbps!).toBeGreaterThanOrEqual(MIN_VIDEO_KBPS);
    expect(p.warnings.length).toBeGreaterThan(0);
  });

  it('falls back to quality mode when the target is not smaller than the source', () => {
    const p = planCompression(base, { ...opts, targetMB: 500 });
    expect(p.crf).not.toBeNull();
    expect(p.estimateKind).toBe('rough');
    expect(p.warnings.some((w) => /not smaller than the source/.test(w))).toBe(true);
  });

  it('uses two passes for bitrate-targeted h264/h265 and skips it for AV1', () => {
    expect(planCompression(base, opts).twoPass).toBe(true);
    expect(planCompression(base, { ...opts, codec: 'h265' }).twoPass).toBe(true);
    expect(planCompression(base, { ...opts, codec: 'av1' }).twoPass).toBe(false);
  });

  it('keeps the retry budget finite and the correction proportional', () => {
    expect(MAX_TARGET_ATTEMPTS).toBe(2);
    const corrected = retryKbps(1000, 12 * MB, 10);
    expect(corrected).toBeLessThan(1000);
    expect(corrected).toBe(Math.floor(1000 * ((10 * MB * 0.98) / (12 * MB))));
    expect(retryKbps(10, 100 * MB, 1)).toBe(MIN_VIDEO_KBPS);
  });

  it('judges the finished file on real bytes, at the boundary', () => {
    expect(targetVerdict(10 * MB, 10).met).toBe(true);
    expect(targetVerdict(10 * MB + 1, 10).met).toBe(false);
    expect(targetVerdict(10 * MB + 1, 10).overBy).toBe(1);
    expect(targetVerdict(5, null).met).toBeNull();
  });
});
