/**
 * Rotation metadata (round-2 hardening).
 *
 * A phone records portrait video as a landscape frame plus a display matrix. ffprobe
 * reports the CODED width/height, so planning from those numbers stretches a portrait
 * clip into the landscape frame. These tests pin the rule: dimensions are display
 * dimensions, and the matrix is read from whichever place ffmpeg put it in.
 */
import { describe, it, expect } from 'vitest';
import {
  parseRotation, parseFfprobe, planCompression, buildFfmpegArgs,
  type MediaInfo, type CompressOptions
} from '../src/engine/core';

const stream = (extra: Record<string, unknown> = {}) => ({
  codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080,
  avg_frame_rate: '30/1', r_frame_rate: '30/1', bit_rate: '4000000',
  disposition: { attached_pic: 0 }, ...extra
});

const probeJson = (v: Record<string, unknown>) => ({
  streams: [v, { codec_type: 'audio', codec_name: 'aac', bit_rate: '128000' }],
  format: { duration: '2.0', size: '1000000', bit_rate: '4000000' }
});

describe('parseRotation', () => {
  it('reads the display matrix side data, both signs', () => {
    expect(parseRotation(stream({ side_data_list: [{ side_data_type: 'Display Matrix', rotation: 90 }] }))).toBe(90);
    expect(parseRotation(stream({ side_data_list: [{ side_data_type: 'Display Matrix', rotation: -90 }] }))).toBe(90);
    expect(parseRotation(stream({ side_data_list: [{ side_data_type: 'Display Matrix', rotation: 180 }] }))).toBe(180);
    expect(parseRotation(stream({ side_data_list: [{ side_data_type: 'Display Matrix', rotation: -270 }] }))).toBe(270);
  });

  it('falls back to the legacy rotate tag when there is no side data', () => {
    expect(parseRotation(stream({ tags: { rotate: '90' } }))).toBe(90);
    expect(parseRotation(stream({ tags: { rotate: '270' } }))).toBe(270);
    expect(parseRotation(stream({ tags: { rotate: '0' } }))).toBe(0);
  });

  it('is 0 when there is no rotation and tolerant of junk', () => {
    expect(parseRotation(stream())).toBe(0);
    expect(parseRotation(stream({ side_data_list: [{ side_data_type: 'Display Matrix' }] }))).toBe(0);
    expect(parseRotation(stream({ tags: { rotate: 'sideways' } }))).toBe(0);
    expect(parseRotation({})).toBe(0);
    expect(parseRotation(undefined)).toBe(0);
  });

  it('prefers the side data over a disagreeing legacy tag (ffprobe 4 writes both)', () => {
    // ffprobe 4.0.2 reports side_data rotation 90 next to tags.rotate 270 for the same file.
    const s = stream({
      side_data_list: [{ side_data_type: 'Display Matrix', rotation: 90 }],
      tags: { rotate: '270' }
    });
    expect(parseRotation(s)).toBe(90);
  });
});

describe('parseFfprobe on a sideways source', () => {
  it('reports display dimensions for a 90 degree matrix', () => {
    const info = parseFfprobe('/p.mp4', probeJson(stream({
      side_data_list: [{ side_data_type: 'Display Matrix', rotation: 90 }]
    })));
    expect(info.width).toBe(1080);
    expect(info.height).toBe(1920);
    expect(info.rotation).toBe(90);
  });

  it('reports display dimensions for a 270 degree matrix', () => {
    const info = parseFfprobe('/p.mp4', probeJson(stream({
      side_data_list: [{ side_data_type: 'Display Matrix', rotation: 270 }]
    })));
    expect(info.width).toBe(1080);
    expect(info.height).toBe(1920);
  });

  it('leaves an upright source alone and keeps 180 as-is', () => {
    const plain = parseFfprobe('/v.mp4', probeJson(stream()));
    expect([plain.width, plain.height, plain.rotation]).toEqual([1920, 1080, 0]);

    const flipped = parseFfprobe('/v.mp4', probeJson(stream({
      side_data_list: [{ side_data_type: 'Display Matrix', rotation: 180 }]
    })));
    expect([flipped.width, flipped.height, flipped.rotation]).toEqual([1920, 1080, 180]);
  });
});

describe('planning a sideways source', () => {
  const rotated: MediaInfo = {
    path: '/p.mp4', sizeBytes: 20e6, durationSec: 10, width: 1080, height: 1920, fps: 30,
    videoCodec: 'h264', videoBitrate: 4_000_000, formatBitrate: 4_200_000,
    audioStreams: 1, audioCodec: 'aac', audioBitrate: 128_000, rotation: 90
  };
  const opts: CompressOptions = {
    mode: 'balanced', codec: 'h264', maxHeight: 720, fps: null,
    audioKbps: 128, removeAudio: false, targetMB: null
  };

  it('scales to portrait 720x1280, not to landscape 1280x720', () => {
    const p = planCompression(rotated, opts);
    expect([p.width, p.height]).toEqual([720, 1280]);
    const args = buildFfmpegArgs(p, { input: '/p.mp4', output: '/o.mp4' });
    expect(args[args.indexOf('-vf') + 1]).toBe('scale=720:1280:flags=lanczos');
  });

  it('keeps the display geometry when no resolution is requested', () => {
    const p = planCompression(rotated, { ...opts, maxHeight: null });
    expect([p.width, p.height]).toEqual([1080, 1920]);
  });

  it('does not upscale a small sideways source', () => {
    const small: MediaInfo = { ...rotated, width: 540, height: 960 };
    const p = planCompression(small, { ...opts, maxHeight: 1080 });
    expect([p.width, p.height]).toEqual([540, 960]);
  });
});
