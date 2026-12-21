import { CompressOptions, MediaInfo, Plan, Codec, Mode } from './types';

export const CRF: Record<Codec, Record<Mode, number>> = {
  h264: { high: 18, balanced: 23, extreme: 29 },
  h265: { high: 21, balanced: 26, extreme: 32 },
  av1: { high: 25, balanced: 32, extreme: 40 },
};
export const PRESET: Record<Codec, Record<Mode, string>> = {
  h264: { high: 'slow', balanced: 'medium', extreme: 'slow' },
  h265: { high: 'medium', balanced: 'medium', extreme: 'slow' },
  // AV1 value is libaom's -cpu-used. Kept at 6 for every mode: it is the value verified
  // against the bundled ffmpeg (a higher number is faster but visibly worse).
  av1: { high: '6', balanced: '6', extreme: '6' },
};
/** Minimum bits per pixel per frame before quality becomes unacceptable. */
const MIN_BPP: Record<Codec, number> = { h264: 0.05, h265: 0.035, av1: 0.03 };
const MODE_BPP: Record<Mode, number> = { high: 1.4, balanced: 1, extreme: 0.6 };
const SIZE_RATIO: Record<Mode, number> = { high: 0.6, balanced: 0.35, extreme: 0.18 };
const CODEC_RATIO: Record<Codec, number> = { h264: 1, h265: 0.65, av1: 0.55 };
/** Short-side ladder. A "1080p" target means the SHORT side is 1080, for portrait too. */
export const LADDER = [2160, 1440, 1080, 720, 480, 360];
export const CONTAINER_OVERHEAD = 0.97; // 3% reserved for muxing
export const MB = 1_000_000;            // strict decimal MB: never exceeds the user's number in either convention
/** No encoder here is asked for more than this, whatever a tiny target implies. */
export const MAX_VIDEO_KBPS = 60_000;
/** Below this there is no usable video bitrate at all. */
export const MIN_VIDEO_KBPS = 20;
/** One corrective re-encode after a measured overshoot. Never an unbounded loop. */
export const MAX_TARGET_ATTEMPTS = 2;

/** H.264/HEVC/AV1 all need even dimensions; 2 is the floor. */
export const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

export interface Dims { width: number; height: number }

/**
 * Output dimensions for a resolution choice.
 *
 * `maxShort` is applied to the SHORTER side, which is what a user means by 1080p:
 * 1920x1080 stays 1920x1080, 1080x1920 (portrait) stays 1080x1920, and 2560x1080
 * (21:9) stays as it is. Nothing is ever upscaled, both sides are even, and the
 * aspect ratio is preserved because one scale factor is applied to both sides.
 */
export function fitDims(width: number, height: number, maxShort: number | null): Dims {
  const w = Math.max(2, Math.round(width));
  const h = Math.max(2, Math.round(height));
  if (maxShort == null || !(maxShort > 0)) return { width: even(w), height: even(h) };
  const short = Math.min(w, h);
  if (short <= maxShort) return { width: even(w), height: even(h) };
  const scale = maxShort / short;
  return { width: even(w * scale), height: even(h * scale) };
}

const shortSide = (d: Dims) => Math.min(d.width, d.height);

export function planCompression(info: MediaInfo, o: CompressOptions): Plan {
  const warnings: string[] = [];
  const dur = Math.max(info.durationSec, 0.001);
  const sourceFps = info.fps > 0 ? info.fps : 30;
  const fps = o.fps && o.fps < sourceFps ? o.fps : sourceFps;
  const hasAudio = info.audioStreams > 0 && !o.removeAudio;
  const audioKbps = hasAudio ? Math.max(0, Math.round(o.audioKbps)) : 0;
  const base = { codec: o.codec, mode: o.mode, removeAudio: !hasAudio, fps };
  const requested = fitDims(info.width, info.height, o.maxHeight);

  let target = o.targetMB;
  if (target != null && target * MB >= info.sizeBytes) {
    warnings.push('Target is not smaller than the source; using quality-based compression instead.');
    target = null;
  }

  if (target == null) {
    const srcV = (info.videoBitrate || Math.max(0, info.formatBitrate - (info.audioBitrate ?? 0))) / 1000;
    const pix = (requested.width * requested.height) / (info.width * info.height);
    const vk = Math.min(srcV, srcV * SIZE_RATIO[o.mode] * CODEC_RATIO[o.codec] * pix * (fps / sourceFps));
    const est = ((vk + audioKbps) * 1000 * dur) / 8;
    return { ...base, crf: CRF[o.codec][o.mode], videoKbps: null, twoPass: false,
      width: requested.width, height: requested.height,
      audioKbps, estimatedBytes: Math.round(est), estimateKind: 'rough', feasible: true, warnings };
  }

  // Target mode. The budget is what the container will hold AFTER muxing overhead,
  // and audio is only charged when the output really has an audio track.
  const budgetBits = target * MB * 8 * CONTAINER_OVERHEAD;
  const totalKbps = budgetBits / dur / 1000;
  let audio = audioKbps;
  if (audio > 0.25 * totalKbps) {
    audio = Math.max(32, Math.floor(0.15 * totalKbps));
    warnings.push(`Audio bitrate lowered to ${audio} kbps to leave room for video.`);
  }
  let videoKbps = totalKbps - audio;
  if (videoKbps > MAX_VIDEO_KBPS) {
    warnings.push(`Video bitrate capped at ${MAX_VIDEO_KBPS} kbps; the target needs no more than that.`);
    videoKbps = MAX_VIDEO_KBPS;
  }
  if (videoKbps < MIN_VIDEO_KBPS) {
    const dims = fitDims(info.width, info.height, Math.min(360, o.maxHeight ?? 360));
    return { ...base, crf: null, videoKbps: MIN_VIDEO_KBPS, twoPass: true,
      width: dims.width, height: dims.height, audioKbps: audio,
      estimatedBytes: Math.round(target * MB), estimateKind: 'target', feasible: false,
      warnings: [...warnings, `${target} MB over ${Math.round(dur)} s leaves almost no bitrate for video. Remove audio, raise the target or trim the clip.`] };
  }

  const minBpp = MIN_BPP[o.codec] * MODE_BPP[o.mode];
  const at = (short: number) => fitDims(info.width, info.height, Math.min(short, o.maxHeight ?? short));
  const bpp = (short: number) => {
    const d = at(short);
    return (videoKbps * 1000) / (d.width * d.height * fps);
  };
  const start = shortSide(requested);
  const candidates = [start, ...LADDER.filter((l) => l < start)];
  const pick = candidates.find((s) => bpp(s) >= minBpp);
  let feasible = true;
  let chosen = requested;
  if (pick === undefined) {
    feasible = false;
    chosen = at(candidates[candidates.length - 1]);
    warnings.push(`At ${Math.round(videoKbps)} kbps even ${shortSide(chosen)}p falls below acceptable quality for ${o.codec}. Try a larger target, a stronger codec (H.265/AV1), a lower FPS, or removing audio.`);
  } else if (pick < start) {
    chosen = at(pick);
    warnings.push(`Resolution reduced from ${start}p to ${pick}p to keep acceptable quality at ${target} MB.`);
  }
  return { ...base, crf: null, videoKbps: Math.floor(videoKbps), twoPass: o.codec !== 'av1',
    width: chosen.width, height: chosen.height, audioKbps: audio,
    estimatedBytes: Math.round(target * MB), estimateKind: 'target', feasible, warnings };
}

/** Honest verdict on the finished file. Never claims success unless the bytes say so. */
export function targetVerdict(actualBytes: number, targetMB: number | null) {
  if (targetMB == null) return { met: null as boolean | null, overBy: 0 };
  const limit = targetMB * MB;
  return { met: actualBytes <= limit, overBy: Math.max(0, actualBytes - limit) };
}

/** Bitrate correction for the single allowed retry after an overshoot. */
export const retryKbps = (kbps: number, actual: number, targetMB: number) =>
  Math.max(MIN_VIDEO_KBPS, Math.floor(kbps * ((targetMB * MB * 0.98) / actual)));

/**
 * The corrected plan for the one allowed retry after a measured overshoot.
 *
 * Scaling the video bitrate alone is not enough when the audio track is a large part of
 * the overshoot: the retry would still miss. Both streams are scaled by the same factor,
 * with a floor on each so the retry can never produce an unusable encode (and the video
 * floor is what keeps the encoder from being asked for something it cannot do).
 */
export function retryPlan(plan: Plan, actualBytes: number, targetMB: number): Plan {
  // Never above 0.9: a retry that *raises* the bitrate would repeat the overshoot.
  // The floors below are what keep a tiny correction from becoming an unusable encode.
  const ratio = Math.min(0.9, Math.max(0, (targetMB * MB * 0.98) / Math.max(1, actualBytes)));
  return {
    ...plan,
    videoKbps: plan.videoKbps == null ? null : Math.max(MIN_VIDEO_KBPS, Math.floor(plan.videoKbps * ratio)),
    audioKbps: plan.audioKbps > 0 ? Math.max(32, Math.floor(plan.audioKbps * ratio)) : 0,
    estimatedBytes: Math.round(targetMB * MB)
  };
}
