/**
 * The one bridge between the app and the compression engine.
 *
 * Everything that decides how a video is compressed (plan, bitrates, resolution,
 * ffmpeg argv, target-size handling, temp dir, cancel, cleanup) lives in
 * src/engine/core + src/engine/node. This file only translates the app's UI-facing
 * types to the engine's types and back, so the main process has a single source
 * of truth for video compression.
 *
 * It deliberately imports nothing from 'electron' so it can be unit tested in plain Node.
 */
import {
  planCompression, type CompressOptions, type MediaInfo, type Plan
} from '../../engine/core';
import {
  ChildTracker, NodeProbe, NodeRunner, compressVideo, setDefaultChildTracker,
  type CompressResult
} from '../../engine/node';
import type {
  CompressionPlan, CompressionResult, CompressionSettings, VideoInfo
} from '../../shared/types';
import { AUDIO_BITRATES, RESOLUTION_MAP } from '../../shared/profiles';

/** UI settings -> engine options. */
export function settingsToOptions(s: CompressionSettings): CompressOptions {
  const audioOff = s.removeAudio || s.audioQuality === 'none';
  const target = !s.qualityBased && s.targetSizeMB ? s.targetSizeMB : null;
  return {
    mode: s.mode,
    codec: s.codec,
    maxHeight: RESOLUTION_MAP[s.resolution]?.height ?? null,
    fps: s.fps === 'original' ? null : Number(s.fps),
    audioKbps: audioOff ? 0 : (AUDIO_BITRATES[s.audioQuality] ?? 128),
    removeAudio: audioOff,
    targetMB: target
  };
}

export function mediaInfoToVideoInfo(m: MediaInfo): VideoInfo {
  return {
    path: m.path,
    size: m.sizeBytes,
    duration: m.durationSec,
    width: m.width,
    height: m.height,
    fps: m.fps,
    videoCodec: m.videoCodec,
    videoBitrate: m.videoBitrate / 1000,
    audioCodec: m.audioCodec,
    audioBitrate: m.audioBitrate ? m.audioBitrate / 1000 : undefined,
    hasAudio: m.audioStreams > 0,
    format: (m.path.split('.').pop() ?? 'unknown').toLowerCase()
  };
}

/** UI VideoInfo (from analyze) -> engine MediaInfo, for the plan preview. */
export function videoInfoToMediaInfo(v: VideoInfo): MediaInfo {
  return {
    path: v.path,
    sizeBytes: v.size,
    durationSec: v.duration,
    width: v.width,
    height: v.height,
    fps: v.fps,
    videoCodec: v.videoCodec,
    videoBitrate: v.videoBitrate * 1000,
    formatBitrate: (v.videoBitrate + (v.audioBitrate ?? 0)) * 1000,
    audioCodec: v.audioCodec,
    audioBitrate: v.audioBitrate ? v.audioBitrate * 1000 : undefined,
    audioStreams: v.hasAudio ? 1 : 0
  };
}

/** One-line human summary of the engine's plan, for the UI. */
export function describePlan(p: Plan): string {
  const size = `${p.width}×${p.height} @ ${p.fps.toFixed(0)} fps`;
  if (p.videoKbps != null) {
    return `Target-size plan: ${p.videoKbps} kbps video + ${p.audioKbps} kbps audio, ${size}` +
      `${p.twoPass ? ', two-pass' : ''} (${p.codec}, ${p.mode}).`;
  }
  return `Quality-based plan: CRF ${p.crf} (${p.codec}, ${p.mode}), ${size}.`;
}

export function planToUi(p: Plan): CompressionPlan {
  return {
    videoBitrate: p.videoKbps ?? 0,
    audioBitrate: p.audioKbps,
    width: p.width,
    height: p.height,
    fps: p.fps,
    useTwoPass: p.twoPass,
    // Only a target-size plan has a real size estimate. The engine's quality-mode
    // estimate is a rough guess ("rough" in Plan.estimateKind); showing it would
    // promise a number the encoder does not hit, so the UI shows none (0 = hidden).
    estimatedSizeMB: p.estimateKind === 'target' ? p.estimatedBytes / 1_000_000 : 0,
    achievable: p.feasible,
    warnings: p.warnings,
    reasoning: describePlan(p),
    crf: p.crf ?? undefined
  };
}

/**
 * `requestedTargetMB` is the number the user typed (null for a quality-based run).
 * The engine's own `targetMet` is passed through untouched so the UI can show a
 * missed target instead of a green "Complete".
 */
export function resultToUi(r: CompressResult, requestedTargetMB: number | null = null): CompressionResult {
  return {
    originalSize: r.originalBytes,
    compressedSize: r.outputBytes,
    savedBytes: r.originalBytes - r.outputBytes,
    savedPercent: r.savedPct,
    durationMs: Math.round(r.seconds * 1000),
    outputPath: r.outputPath,
    outputFormat: (r.outputPath.split('.').pop() ?? 'mp4').toLowerCase(),
    requestedTargetMB,
    targetMet: r.targetMet
  };
}

export interface EngineBinaries {
  /** Resolved lazily so a missing bundled binary only fails when a job needs it. */
  ffmpegPath: () => string;
  ffprobePath: () => string;
  tmpDir?: string;
  /**
   * Encoder thread count, read per job so a Settings change applies to the next job.
   * Undefined lets ffmpeg use its own default.
   */
  threads?: () => number | undefined;
}

export interface CompressControl {
  signal?: AbortSignal;
  /** 0..100 */
  onProgress?: (percent: number) => void;
  onPlan?: (plan: CompressionPlan) => void;
}

export interface VideoEngine {
  /**
   * Every ffmpeg / ffprobe child this engine spawned, so quit can guarantee that none
   * outlives the app (see services/shutdown.ts). Optional: test doubles may omit it.
   */
  children?: ChildTracker;
  analyze(path: string): Promise<VideoInfo>;
  plan(info: VideoInfo, settings: CompressionSettings): CompressionPlan;
  compress(
    input: string,
    outputDir: string,
    settings: CompressionSettings,
    ctl?: CompressControl,
    /** A path the caller already reserved; the engine writes exactly there. */
    dest?: { outputPath?: string }
  ): Promise<CompressResult>;
}

export function createEngine(b: EngineBinaries): VideoEngine {
  const nullSink = process.platform === 'win32' ? 'NUL' : '/dev/null';
  // One tracker per engine: probes and encoders register here as they spawn. The same
  // tracker is the process-wide default, so file compression's children land in it too.
  const children = new ChildTracker();
  setDefaultChildTracker(children);
  return {
    children,
    async analyze(path) {
      const probe = new NodeProbe(b.ffprobePath(), children);
      return mediaInfoToVideoInfo(await probe.probe(path));
    },
    plan(info, settings) {
      return planToUi(planCompression(videoInfoToMediaInfo(info), settingsToOptions(settings)));
    },
    compress(input, outputDir, settings, ctl = {}, dest = {}) {
      const probe = new NodeProbe(b.ffprobePath(), children);
      const runner = new NodeRunner(b.ffmpegPath(), children);
      return compressVideo(
        { probe, runner, tmpDir: b.tmpDir, nullSink, threads: b.threads?.() },
        input,
        outputDir,
        settingsToOptions(settings),
        {
          signal: ctl.signal,
          onProgress: (f) => ctl.onProgress?.(Math.round(f * 100)),
          onPlan: (p) => ctl.onPlan?.(planToUi(p))
        },
        dest
      );
    }
  };
}
