/**
 * Target-size correction (spec item 5, round-2 rework).
 *
 * One retry is allowed after a measured overshoot. Scaling only the video bitrate can
 * still miss when the audio track is a big part of the file, so the retry scales both
 * streams, keeps floors on each, and can never loop.
 */
import { describe, it, expect } from 'vitest';
import {
  planCompression, retryPlan, retryKbps, MB, MIN_VIDEO_KBPS, MAX_TARGET_ATTEMPTS,
  type MediaInfo, type CompressOptions
} from '../src/engine/core';

const info: MediaInfo = {
  path: '/v.mp4', sizeBytes: 200e6, durationSec: 600, width: 1920, height: 1080, fps: 30,
  videoCodec: 'h264', videoBitrate: 2_600_000, formatBitrate: 2_700_000,
  audioStreams: 1, audioCodec: 'aac', audioBitrate: 192_000
};
const opts: CompressOptions = {
  mode: 'balanced', codec: 'h264', maxHeight: null, fps: null,
  audioKbps: 192, removeAudio: false, targetMB: 20
};

describe('retryPlan', () => {
  it('scales video and audio by the same factor when the file came out too big', () => {
    const plan = planCompression(info, opts);
    const actual = 26 * MB;                       // 30% over a 20 MB target
    const next = retryPlan(plan, actual, 20);
    const ratio = (20 * MB * 0.98) / actual;
    expect(next.videoKbps).toBe(Math.floor(plan.videoKbps! * ratio));
    expect(next.audioKbps).toBe(Math.max(32, Math.floor(plan.audioKbps * ratio)));
    expect(next.videoKbps!).toBeLessThan(plan.videoKbps!);
    expect(next.audioKbps).toBeLessThan(plan.audioKbps);
  });

  it('never drops below the encoder floor or above the ceiling factor', () => {
    const plan = planCompression(info, opts);
    const next = retryPlan(plan, 1000 * MB, 1);   // absurd overshoot: clamped, not zero
    expect(next.videoKbps).toBe(MIN_VIDEO_KBPS);
    expect(next.audioKbps).toBe(32);
  });

  it('keeps audio at zero when there is no audio track', () => {
    const silent = planCompression({ ...info, audioStreams: 0 }, opts);
    expect(silent.audioKbps).toBe(0);
    expect(retryPlan(silent, 30 * MB, 20).audioKbps).toBe(0);
  });

  it('does not touch a quality-based plan', () => {
    const quality = planCompression(info, { ...opts, targetMB: null });
    expect(quality.videoKbps).toBeNull();
    const next = retryPlan(quality, 30 * MB, 20);
    expect(next.videoKbps).toBeNull();
    expect(next.crf).toBe(quality.crf);
  });

  it('agrees with retryKbps on the video stream for a large overshoot', () => {
    const plan = planCompression(info, opts);
    const actual = 100 * MB;
    expect(retryPlan(plan, actual, 20).videoKbps).toBe(retryKbps(plan.videoKbps!, actual, 20));
  });

  it('still allows only one corrective attempt', () => {
    expect(MAX_TARGET_ATTEMPTS).toBe(2);
  });
});
