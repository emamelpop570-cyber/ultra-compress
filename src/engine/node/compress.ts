import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import {
  CompressOptions, MediaInfo, MediaProbe, Plan, TranscodeRunner, buildFfmpegArgs,
  planCompression, retryPlan, targetVerdict, MB, MAX_TARGET_ATTEMPTS
} from '../core';
import { CancelledError } from './ffmpeg';

export interface CompressResult {
  outputPath: string; originalBytes: number; outputBytes: number; savedPct: number; seconds: number;
  plan: Plan; targetMet: boolean | null; attempts: number; messages: string[];
}
export interface Deps { probe: MediaProbe; runner: TranscodeRunner; tmpDir?: string; nullSink?: string; threads?: number; }

export interface Dest {
  /**
   * Final output path already reserved by the caller (the job manager reserves it
   * atomically so two jobs can never pick the same name). When absent the engine
   * picks a free name itself, which is only safe for single-shot CLI use.
   */
  outputPath?: string;
}

const exists = (p: string) => fs.access(p).then(() => true, () => false);
const throwIfAborted = (signal?: AbortSignal) => { if (signal?.aborted) throw new CancelledError(); };

export async function compressVideo(d: Deps, input: string, outDir: string, opts: CompressOptions,
  ctl: { onProgress?: (f: number) => void; signal?: AbortSignal; onPlan?: (p: Plan, i: MediaInfo) => void } = {},
  dest: Dest = {}): Promise<CompressResult> {
  const t0 = Date.now();
  const signal = ctl.signal;
  throwIfAborted(signal);

  const info = await d.probe.probe(input, { signal });
  throwIfAborted(signal);
  let plan = planCompression(info, opts);
  ctl.onPlan?.(plan, info);
  const messages = [...plan.warnings];

  await fs.mkdir(outDir, { recursive: true });
  const st = await fs.statfs(outDir);
  const free = st.bavail * st.bsize;
  const need = Math.max(plan.estimatedBytes * 2, 50 * MB);
  if (free < need) throw new Error(`Not enough disk space: need about ${Math.round(need / MB)} MB, ${Math.round(free / MB)} MB free.`);

  const base = path.basename(input, path.extname(input));
  let final = dest.outputPath;
  if (!final) {
    final = path.join(outDir, `${base}_compressed.mp4`);
    for (let n = 2; await exists(final); n++) final = path.join(outDir, `${base}_compressed_${n}.mp4`);
  }
  if (path.resolve(final) === path.resolve(input)) throw new Error('Refusing to overwrite the original file.');

  const work = await fs.mkdtemp(path.join(d.tmpDir ?? os.tmpdir(), 'uc-'));
  const part = path.join(work, 'out.mp4');
  try {
    let attempts = 0, size = 0;
    for (;;) {
      throwIfAborted(signal);
      attempts++;
      const passes: (1 | 2 | undefined)[] = plan.twoPass ? [1, 2] : [undefined];
      for (const [i, pass] of passes.entries()) {
        const args = buildFfmpegArgs(plan, { input, output: part, pass, passLog: path.join(work, 'pass'), threads: d.threads, nullSink: d.nullSink });
        const [lo, hi] = passes.length === 2 ? (i === 0 ? [0, 0.4] : [0.4, 1]) : [0, 1];
        await d.runner.run(args, { durationSec: info.durationSec, signal, onProgress: (f) => ctl.onProgress?.(lo + f * (hi - lo)) });
        throwIfAborted(signal);
      }
      // Verify the file really opens, has the right duration and the planned geometry.
      // Dimensions are compared in DISPLAY space on both sides (parseFfprobe already
      // applied any rotation matrix), so a sideways phone clip cannot pass a check that
      // would have produced a stretched picture.
      const out = await d.probe.probe(part, { signal });
      if (Math.abs(out.durationSec - info.durationSec) > Math.max(1, info.durationSec * 0.02))
        throw new Error('Output verification failed: duration mismatch.');
      if (out.width !== plan.width || out.height !== plan.height)
        throw new Error(`Output verification failed: expected ${plan.width}x${plan.height}, got ${out.width}x${out.height}.`);
      size = (await fs.stat(part)).size;
      const v = targetVerdict(size, opts.targetMB);
      // One corrective retry only, with a clear reason: measured overshoot of a bitrate-targeted encode.
      const kbps = plan.videoKbps;
      const targetMB = opts.targetMB;
      const canRetry = attempts < MAX_TARGET_ATTEMPTS && kbps != null && targetMB != null;
      if (v.met === false && canRetry && v.overBy > 0.02 * targetMB * MB) {
        messages.push(
          `Attempt ${attempts} came out at ${(size / MB).toFixed(2)} MB against a ${targetMB} MB target; `
          + 're-encoding once with corrected video and audio bitrates.'
        );
        plan = retryPlan(plan, size, targetMB);
        continue;
      }
      break;
    }
    throwIfAborted(signal);
    await fs.rename(part, final).catch(async () => { await fs.copyFile(part, final); });
    const v = targetVerdict(size, opts.targetMB);
    if (v.met === false) messages.push(`Target NOT met: output is ${(size / MB).toFixed(2)} MB vs ${opts.targetMB} MB. Try a lower resolution, a stronger codec or a larger target.`);
    if (size >= info.sizeBytes) messages.push('Output is not smaller than the original: the source is already efficiently compressed.');
    return { outputPath: final, originalBytes: info.sizeBytes, outputBytes: size, savedPct: Math.round((1 - size / info.sizeBytes) * 1000) / 10,
      seconds: (Date.now() - t0) / 1000, plan, targetMet: v.met, attempts, messages };
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
}
