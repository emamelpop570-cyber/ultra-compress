/**
 * The engine's own unit tests, running inside the app.
 * These are the tests that shipped with packages/core, unchanged in intent,
 * plus guards for the merge itself (core purity, AV1 encoder, app<->engine mapping).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import {
  planCompression, buildFfmpegArgs, ProgressParser, parseFfprobe,
  validateCompressRequest, JobQueue, targetVerdict,
  type MediaInfo, type CompressOptions
} from '../src/engine/core';
import {
  settingsToOptions, planToUi, resultToUi, mediaInfoToVideoInfo, videoInfoToMediaInfo
} from '../src/main/services/engine';
import type { CompressionSettings, VideoInfo } from '../src/shared/types';

const info: MediaInfo = {
  path: '/a.mp4', sizeBytes: 200e6, durationSec: 600, width: 1920, height: 1080, fps: 30,
  videoCodec: 'h264', videoBitrate: 2.6e6, formatBitrate: 2.7e6,
  audioStreams: 1, audioCodec: 'aac', audioBitrate: 128000
};
const opts: CompressOptions = {
  mode: 'balanced', codec: 'h265', maxHeight: null, fps: null,
  audioKbps: 128, removeAudio: false, targetMB: null
};

describe('engine core — planning', () => {
  it('target-size plan fits the budget and drops resolution when bitrate is too low', () => {
    const p = planCompression(info, { ...opts, targetMB: 10 });
    expect(p.estimateKind).toBe('target');
    expect(p.height).toBeLessThan(1080);
    const bits = ((p.videoKbps! + p.audioKbps) * 1000 * 600) / 8;
    expect(bits).toBeLessThanOrEqual(10e6);
    expect(p.warnings.some((w) => /Audio bitrate lowered|Resolution reduced/.test(w))).toBe(true);
  });

  it('impossible target is reported infeasible, not hidden', () => {
    const p = planCompression(info, { ...opts, targetMB: 1 });
    expect(p.feasible).toBe(false);
    expect(p.warnings.length).toBeGreaterThan(0);
  });

  it('target larger than source falls back to quality mode', () => {
    const p = planCompression(info, { ...opts, targetMB: 500 });
    expect(p.estimateKind).toBe('rough');
    expect(p.crf).not.toBeNull();
  });

  it('quality mode uses the codec/mode CRF table', () => {
    expect(planCompression(info, { ...opts, codec: 'h264', mode: 'high' }).crf).toBe(18);
    expect(planCompression(info, { ...opts, codec: 'av1', mode: 'balanced' }).crf).toBe(32);
  });
});

describe('engine core — ffmpeg argv', () => {
  it('is an argv array with two-pass flags, scale and no shell strings', () => {
    const p = planCompression(info, { ...opts, codec: 'h264', targetMB: 20 });
    const a = buildFfmpegArgs(p, { input: '/in put.mp4', output: '/o.mp4', pass: 1, passLog: '/t/p' });
    expect(a).toContain('/in put.mp4');
    expect(a.slice(a.indexOf('-pass'), a.indexOf('-pass') + 2)).toEqual(['-pass', '1']);
    expect(a).toContain('-an');
    expect(a).toContain('null');
    expect(buildFfmpegArgs(p, { input: 'i', output: 'o', pass: 2, passLog: 'p' })).toContain('+faststart');
  });

  it('AV1 uses libaom-av1 with -cpu-used/-row-mt/-b:v 0 and never -preset', () => {
    for (const mode of ['high', 'balanced', 'extreme'] as const) {
      const p = planCompression(info, { ...opts, codec: 'av1', mode });
      const a = buildFfmpegArgs(p, { input: 'i', output: 'o' });
      expect(a[a.indexOf('-c:v') + 1]).toBe('libaom-av1');
      expect(a).not.toContain('-preset');
      expect(a).not.toContain('libsvtav1');
      expect(a[a.indexOf('-cpu-used') + 1]).toBe('6');
      expect(a[a.indexOf('-row-mt') + 1]).toBe('1');
      expect(a.slice(a.indexOf('-b:v'), a.indexOf('-b:v') + 2)).toEqual(['-b:v', '0']);
    }
  });

  it('h265 keeps -preset and the hvc1 tag; two-pass uses x265-params', () => {
    const q = planCompression(info, { ...opts, codec: 'h265' });
    const a = buildFfmpegArgs(q, { input: 'i', output: 'o' });
    expect(a).toContain('-preset');
    expect(a).toContain('hvc1');
    const t = planCompression(info, { ...opts, codec: 'h265', targetMB: 20 });
    const b = buildFfmpegArgs(t, { input: 'i', output: 'o', pass: 1, passLog: '/t/p' });
    expect(b.some((x) => x.startsWith('pass=1:stats='))).toBe(true);
  });

  it('a target-size plan for AV1 skips two-pass', () => {
    const p = planCompression(info, { ...opts, codec: 'av1', targetMB: 20 });
    expect(p.twoPass).toBe(false);
  });
});

describe('engine core — parsing and validation', () => {
  it('progress parser handles split chunks', () => {
    const pp = new ProgressParser();
    const ev = [
      ...pp.feed('out_time_us=2500'),
      ...pp.feed('000\nspeed=2x\nprogress=continue\nout_time_us=5000000\nprogress=end\n')
    ];
    expect(ev.length).toBe(2);
    expect(ev[0].outTimeSec).toBe(2.5);
    expect(ev[1].done).toBe(true);
  });

  it('ffprobe parser rejects files without video and reads fractional fps', () => {
    expect(() => parseFfprobe('/x', { streams: [{ codec_type: 'audio' }], format: { duration: '3' } }))
      .toThrow(/No video stream/);
    const m = parseFfprobe('/x', {
      streams: [{ codec_type: 'video', width: 10, height: 10, avg_frame_rate: '30000/1001', codec_name: 'h264' }],
      format: { duration: '3', size: '9' }
    });
    expect(Math.abs(m.fps - 29.97)).toBeLessThan(0.01);
  });

  it('IPC validation blocks traversal, NUL, bad extension and bad enums', () => {
    const good = { input: '/v/a.mp4', outputDir: '/o', options: { ...opts, audioKbps: 128 } };
    expect(validateCompressRequest(good)).toBeTruthy();
    const bad = [
      { ...good, input: '/v/../etc/a.mp4' },
      { ...good, input: 'rel/a.mp4' },
      { ...good, input: '/v/a.exe' },
      { ...good, input: '/v/a\0.mp4' },
      { ...good, options: { ...good.options, codec: 'x264; rm -rf /' } },
      { ...good, options: { ...good.options, targetMB: -1 } },
      null
    ];
    for (const b of bad) expect(() => validateCompressRequest(b as any)).toThrow();
  });

  it('verdict never claims success when over target', () => {
    expect(targetVerdict(10.5e6, 10).met).toBe(false);
    expect(targetVerdict(9.9e6, 10).met).toBe(true);
    expect(targetVerdict(9.9e6, null).met).toBeNull();
  });
});

describe('engine core — job queue', () => {
  it('respects concurrency, cancels queued and running jobs', async () => {
    const ev: string[] = [];
    const q = new JobQueue(2, (e) => ev.push(`${e.id}:${e.state}`));
    let active = 0, peak = 0;
    const work = (ms: number) => async (c: any) => {
      active++; peak = Math.max(peak, active);
      try {
        await new Promise<void>((r, j) => {
          const t = setTimeout(r, ms);
          c.signal.addEventListener('abort', () => { clearTimeout(t); j(new Error('x')); });
        });
      } finally { active--; }
      return 1;
    };
    const r = [q.add('a', work(60)), q.add('b', work(60)), q.add('c', work(60)), q.add('d', work(5000))];
    q.cancel('c');
    await new Promise((res) => setTimeout(res, 20));
    q.cancel('b');
    const res = await Promise.all(r.slice(0, 3));
    expect(res.map((x) => x.state)).toEqual(['done', 'cancelled', 'cancelled']);
    expect(peak).toBeLessThanOrEqual(2);
    q.cancel('d');
    expect((await r[3]).state).toBe('cancelled');
  });
});

describe('engine core — purity (the phone build reuses this untouched)', () => {
  it('imports no Node or Electron modules', () => {
    const dir = join(__dirname, '..', 'src', 'engine', 'core');
    for (const f of readdirSync(dir).filter((f) => f.endsWith('.ts'))) {
      const src = readFileSync(join(dir, f), 'utf-8');
      const imports = [...src.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1]);
      for (const i of imports) {
        expect(i.startsWith('.'), `${f} imports ${i}`).toBe(true);
      }
      expect(/\brequire\s*\(/.test(src), `${f} uses require`).toBe(false);
      expect(/\b(process|Buffer)\s*\./.test(src), `${f} uses a Node global`).toBe(false);
    }
  });
});

describe('app <-> engine mapping', () => {
  const uiSettings: CompressionSettings = {
    mode: 'balanced', codec: 'h264', resolution: 'original', audioQuality: 'medium',
    fps: 'original', removeAudio: false, qualityBased: true
  };

  it('maps UI settings to engine options', () => {
    expect(settingsToOptions(uiSettings)).toEqual({
      mode: 'balanced', codec: 'h264', maxHeight: null, fps: null,
      audioKbps: 128, removeAudio: false, targetMB: null
    });
    expect(settingsToOptions({ ...uiSettings, resolution: '720p', fps: '24' }))
      .toMatchObject({ maxHeight: 720, fps: 24 });
    expect(settingsToOptions({ ...uiSettings, qualityBased: false, targetSizeMB: 12 }))
      .toMatchObject({ targetMB: 12 });
    // "no audio" must become removeAudio, or the encoder would be asked for a 0 kbps track
    expect(settingsToOptions({ ...uiSettings, audioQuality: 'none' }))
      .toMatchObject({ removeAudio: true, audioKbps: 0 });
  });

  it('round-trips VideoInfo <-> MediaInfo in the same units', () => {
    const v: VideoInfo = {
      path: '/v/a.mp4', size: 1000, duration: 10, width: 1280, height: 720, fps: 30,
      videoCodec: 'h264', videoBitrate: 2500, audioCodec: 'aac', audioBitrate: 128,
      hasAudio: true, format: 'mp4'
    };
    const m = videoInfoToMediaInfo(v);
    expect(m.videoBitrate).toBe(2_500_000);
    expect(m.audioBitrate).toBe(128_000);
    expect(mediaInfoToVideoInfo(m)).toMatchObject({
      size: 1000, duration: 10, videoBitrate: 2500, audioBitrate: 128, hasAudio: true
    });
  });

  it('turns an engine plan into the UI plan shape', () => {
    const quality = planToUi(planCompression(info, { ...opts, codec: 'h264' }));
    expect(quality.crf).toBe(23);
    expect(quality.useTwoPass).toBe(false);
    expect(quality.achievable).toBe(true);
    expect(quality.reasoning).toContain('CRF 23');
    // a quality plan has no reliable size estimate, so the UI shows none
    expect(quality.estimatedSizeMB).toBe(0);

    const target = planToUi(planCompression(info, { ...opts, codec: 'h264', targetMB: 10 }));
    expect(target.videoBitrate).toBeGreaterThan(0);
    expect(target.useTwoPass).toBe(true);
    expect(target.estimatedSizeMB).toBeCloseTo(10, 5);
  });

  it('turns an engine result into the UI result shape', () => {
    const r = resultToUi({
      outputPath: '/o/a_compressed.mp4', originalBytes: 2_000_000, outputBytes: 1_000_000,
      savedPct: 50, seconds: 1.5, plan: planCompression(info, opts),
      targetMet: null, attempts: 1, messages: []
    });
    expect(r).toMatchObject({
      originalSize: 2_000_000, compressedSize: 1_000_000, savedBytes: 1_000_000,
      savedPercent: 50, durationMs: 1500, outputFormat: 'mp4'
    });
  });
});
