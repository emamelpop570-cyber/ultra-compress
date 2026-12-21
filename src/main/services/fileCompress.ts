/**
 * Non-video compression: images (WebP / AVIF / keep-format) and archives (ZIP), plus an
 * explicit copy.
 *
 * Honesty rules enforced here, not only in the UI:
 *  - Only modes that can work are accepted. PDF "optimisation" needed Ghostscript, which
 *    is not bundled, so the mode is gone instead of throwing at runtime.
 *  - Formats that are already compressed internally (docx/xlsx/pptx/zip/pdf/...) are
 *    refused for the archive mode: re-zipping them grows the file.
 *  - A result that is not smaller than its source is thrown away and the original is
 *    kept, reported as `keptOriginal`.
 *  - The produced file is opened with ffprobe before it is accepted: a truncated or
 *    corrupt encode is an error, never a "success".
 *  - Cancel is real: the ffmpeg child is killed, archive streams are destroyed, the copy
 *    stream is aborted, and any partial output is deleted.
 *
 * Encoder options are per format. `-compression_level` is NOT a universal option: the
 * PNG encoder has no such option (it has -pred), the TIFF encoder compresses through
 * -compression_algo, and BMP has no compression at all. Passing one flag to all of them
 * is how the previous version failed on anything that was not a JPEG.
 */
import { spawn, execFile } from 'child_process';
import { trackChild } from '../../engine/node/children';
import { createReadStream, createWriteStream, existsSync, mkdirSync, rmSync, statSync } from 'fs';
import { pipeline } from 'stream/promises';
import { dirname, extname, basename, resolve } from 'path';
import { promisify } from 'util';
import archiver from 'archiver';
import {
  CompressionResult, FileCompressionSettings
} from '../../shared/types';
import {
  IMAGE_EXTENSIONS, extensionOf, isAlreadyCompressed, producedIsNotSmaller
} from '../../shared/filePolicy';
import { getFFmpegPath, getFFprobePath } from './paths';

const execFileAsync = promisify(execFile);

export class FileJobCancelled extends Error {
  constructor() { super('Cancelled'); }
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new FileJobCancelled();
}

/**
 * Runs ffprobe and resolves with its stdout. The child is tracked for shutdown and is
 * killed by the job's signal, so a cancel during verification leaves nothing running.
 */
function runProbe(
  args: string[], options: { maxBuffer: number; signal?: AbortSignal; killSignal: NodeJS.Signals }
): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    if (options.signal?.aborted) return reject(new FileJobCancelled());
    const child = execFile(
      getFFprobePath(),
      args,
      { maxBuffer: options.maxBuffer, signal: options.signal, killSignal: options.killSignal },
      (err, stdout) => {
        if (err) reject(err);
        else resolvePromise(String(stdout));
      }
    );
    trackChild(child, 'ffprobe');
  });
}

/** Runs ffmpeg, killing it on abort so cancel is immediate. */
function runFfmpeg(args: string[], signal?: AbortSignal): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    if (signal?.aborted) return reject(new FileJobCancelled());
    const proc = spawn(getFFmpegPath(), args, { windowsHide: true });
    // Registered so quit can guarantee no encoder outlives the app (children.ts).
    trackChild(proc, 'ffmpeg');
    let err = '';
    let cancelled = false;
    proc.stderr.on('data', (d) => { err += d.toString(); });
    const onAbort = () => { cancelled = true; proc.kill('SIGKILL'); };
    signal?.addEventListener('abort', onAbort, { once: true });
    proc.on('error', (e) => { signal?.removeEventListener('abort', onAbort); reject(e); });
    proc.on('close', (code) => {
      signal?.removeEventListener('abort', onAbort);
      if (cancelled) reject(new FileJobCancelled());
      else if (code !== 0) reject(new Error(`ffmpeg: ${err.slice(-500).trim()}`));
      else resolvePromise();
    });
  });
}

/** Formats the "keep original format" option can actually compress in place. */
export const KEEP_FORMATS = ['.jpg', '.jpeg', '.png', '.webp', '.avif', '.tif', '.tiff'];

/** The encoder arguments for one image format at a given quality (1-100). */
export function imageArgsFor(
  inputExt: string, outputExt: string, format: 'webp' | 'avif' | 'keep', quality: number
): string[] {
  const target = format === 'keep' ? inputExt : outputExt;
  const q = Math.max(1, Math.min(100, Math.round(quality)));
  switch (target) {
    case '.webp':
      // libwebp: -quality is 0-100; -compression_level is the effort (0-6), not quality.
      return ['-c:v', 'libwebp', '-quality', String(q), '-compression_level', '4'];
    case '.avif':
      return ['-c:v', 'libaom-av1', '-cpu-used', '6', '-row-mt', '1', '-b:v', '0',
        '-crf', String(Math.round(20 + (100 - q) * 0.35)), '-still-picture', '1'];
    case '.jpg':
    case '.jpeg':
      // mjpeg -q:v: 2 is best, 31 is worst.
      return ['-c:v', 'mjpeg', '-q:v', String(Math.max(2, Math.min(31, Math.round(31 - (q / 100) * 29))))];
    case '.png':
      // The PNG encoder has no compression_level; -pred mixed is its best predictor.
      return ['-c:v', 'png', '-pred', 'mixed'];
    case '.tif':
    case '.tiff':
      return ['-c:v', 'tiff', '-compression_algo', 'deflate'];
    default:
      throw new Error(`Keeping ${inputExt || 'this format'} cannot make the file smaller. Choose WebP or AVIF.`);
  }
}

async function compressImage(
  input: string, output: string, settings: FileCompressionSettings, signal?: AbortSignal
): Promise<void> {
  const quality = Math.max(1, Math.min(100, settings.imageQuality ?? 80));
  const format = settings.imageFormat ?? 'webp';
  const inputExt = extensionOf(input);
  const outputExt = extensionOf(output);
  const args = ['-y', '-v', 'error', '-i', input, ...imageArgsFor(inputExt, outputExt, format, quality)];
  args.push('-frames:v', '1', output);
  await runFfmpeg(args, signal);
}

/**
 * Proves the produced file really opens and carries a picture. Throws otherwise.
 *
 * ffprobe is tried first. The bundled ffprobe is older than the bundled ffmpeg and does
 * not know every container (AVIF in particular is reported as a broken MP4), so a
 * failure there is not proof of a bad file: the file is then decoded with ffmpeg itself,
 * which is the strongest check available. Only if that also fails is the output rejected.
 *
 * Cancellable: both the probe and the decode fallback die with the job's signal, so a
 * cancel during verification does not leave a process running or delay the job.
 */
export async function verifyImageFile(path: string, signal?: AbortSignal): Promise<void> {
  throwIfAborted(signal);
  let probeError = '';
  try {
    const stdout = await runProbe(
      ['-v', 'error', '-print_format', 'json', '-show_streams', path],
      { maxBuffer: 1 << 22, signal, killSignal: 'SIGKILL' }
    );
    const json = JSON.parse(stdout) as { streams?: { codec_type?: string; width?: number; height?: number }[] };
    const v = (json.streams ?? []).find((s) => s.codec_type === 'video');
    if (v && v.width && v.height) return;
    probeError = 'ffprobe found no picture in it';
  } catch (e: any) {
    if (signal?.aborted || e?.name === 'AbortError') throw new FileJobCancelled();
    probeError = String(e?.stderr ?? e?.message ?? e).slice(0, 200);
  }

  throwIfAborted(signal);
  try {
    await runFfmpeg(['-v', 'error', '-i', path, '-frames:v', '1', '-f', 'null', '-'], signal);
    return;
  } catch (e: any) {
    if (e instanceof FileJobCancelled || signal?.aborted) throw new FileJobCancelled();
    throw new Error(
      `The compressed file could not be read back (${probeError}; decode also failed: ${String(e?.message ?? e).slice(0, 160)})`
    );
  }
}

async function makeArchive(
  input: string, output: string, level: number, signal?: AbortSignal
): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    if (signal?.aborted) return reject(new FileJobCancelled());
    const out = createWriteStream(output);
    const archive = archiver('zip', { zlib: { level } });
    let settled = false;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      if (err) reject(err); else resolvePromise();
    };
    const onAbort = () => {
      try { archive.destroy(); } catch { /* already finished */ }
      try { out.destroy(); } catch { /* already closed */ }
      finish(new FileJobCancelled());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    out.on('close', () => finish());
    out.on('error', (e) => finish(e));
    archive.on('error', (e) => finish(e));
    archive.pipe(out);
    archive.file(input, { name: basename(input) });
    archive.finalize().catch((e: Error) => finish(e));
  });
}

/**
 * A copy that can be cancelled and does not block the main process: chunked streams
 * instead of copyFileSync.
 */
export async function copyWithCancel(
  input: string, output: string, signal?: AbortSignal, onProgress?: (pct: number) => void
): Promise<void> {
  throwIfAborted(signal);
  const total = statSync(input).size || 1;
  let done = 0;
  const reader = createReadStream(input, { highWaterMark: 1 << 20 });
  reader.on('data', (chunk) => {
    done += chunk.length;
    onProgress?.(Math.min(99, Math.round((done / total) * 100)));
  });
  try {
    await pipeline(reader, createWriteStream(output), { signal });
    throwIfAborted(signal);
  } catch (err: any) {
    // A cancelled or failed copy never leaves a partial duplicate behind.
    try { rmSync(output, { force: true }); } catch { /* already gone */ }
    if (signal?.aborted || err?.name === 'AbortError' || err instanceof FileJobCancelled)
      throw new FileJobCancelled();
    throw err;
  }
}

/** Deletes a partial output. Never touches the user's source file. */
function removePartial(output: string, input: string): void {
  try {
    if (resolve(output) === resolve(input)) return;
    if (existsSync(output)) rmSync(output, { force: true });
  } catch { /* nothing else to do */ }
}

export async function compressFile(
  inputPath: string,
  outputPath: string,
  settings: FileCompressionSettings,
  onProgress: (pct: number) => void,
  opts: { signal?: AbortSignal } = {}
): Promise<CompressionResult> {
  const start = Date.now();
  const signal = opts.signal;
  const outDir = dirname(outputPath);
  if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true });
  const ext = extensionOf(inputPath);

  throwIfAborted(signal);
  onProgress(10);

  try {
    if (settings.mode === 'image') {
      if (!IMAGE_EXTENSIONS.includes(ext)) throw new Error(`Not an image file: ${ext || 'no extension'}`);
      const format = settings.imageFormat ?? 'webp';
      if (format === 'keep' && !KEEP_FORMATS.includes(ext))
        throw new Error(
          `Keeping ${ext} cannot make the file smaller (that encoder has no compression). Choose WebP or AVIF.`
        );
      await compressImage(inputPath, outputPath, settings, signal);
      throwIfAborted(signal);
      await verifyImageFile(outputPath, signal);
    } else if (settings.mode === 'archive') {
      if (isAlreadyCompressed(inputPath)) {
        throw new Error(
          `${ext} files are already compressed, so an archive would be bigger. ` +
          `Use 'Copy' instead.`
        );
      }
      await makeArchive(inputPath, outputPath, settings.archiveLevel ?? 9, signal);
    } else {
      await copyWithCancel(inputPath, outputPath, signal, (p) => onProgress(Math.max(10, p)));
    }
    onProgress(100);
  } catch (err) {
    removePartial(outputPath, inputPath);
    throw err;
  }

  const originalSize = statSync(inputPath).size;
  const producedSize = statSync(outputPath).size;
  const base = {
    originalSize,
    durationMs: Date.now() - start
  };

  // Copy is an explicit duplicate; everything else must actually be smaller.
  if (settings.mode !== 'copy' && producedIsNotSmaller(originalSize, producedSize)) {
    removePartial(outputPath, inputPath);
    return {
      ...base,
      compressedSize: originalSize,
      savedBytes: 0,
      savedPercent: 0,
      outputPath: inputPath,
      outputFormat: ext.slice(1) || 'file',
      keptOriginal: true
    };
  }

  const compressedSize = producedSize;
  const savedBytes = originalSize - compressedSize;
  const savedPercent = originalSize > 0 ? (savedBytes / originalSize) * 100 : 0;

  return {
    ...base,
    compressedSize,
    savedBytes,
    savedPercent,
    outputPath,
    outputFormat: extname(outputPath).slice(1) || 'file',
    keptOriginal: false
  };
}
