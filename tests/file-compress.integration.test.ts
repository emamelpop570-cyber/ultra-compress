/**
 * INTEGRATION TESTS — REAL FFMPEG + ARCHIVER, THROUGH THE APP'S FILE PATH
 * Run with: ULTRA_INTEGRATION=1 npm test
 *
 * These cover the promises item 6 makes in the UI: only modes that can work, a result
 * that is never larger than its source, and a cancelled job that leaves no partial file.
 */
import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs';
import { join } from 'path';
import { spawnSync } from 'child_process';

// The file path only needs `app` to resolve the bundled binary.
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => require('os').tmpdir() }
}));

import { getFFmpegPath } from '../src/main/services/paths';
import { compressFile, FileJobCancelled } from '../src/main/services/fileCompress';

const INTEGRATION = process.env.ULTRA_INTEGRATION === '1';
const FIXTURE = join(__dirname, 'fixtures', 'sample.mp4');
const OUT = join(__dirname, 'fixtures', 'file-out');

const ffmpeg = (args: string[]) => {
  const r = spawnSync(getFFmpegPath(), args, { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`ffmpeg failed: ${r.stderr}`);
};

describe.skipIf(!INTEGRATION)('file compression — real encoders', () => {
  const png = join(OUT, 'frame.png');
  const jpg = join(OUT, 'frame.jpg');

  beforeAll(() => {
    if (!existsSync(FIXTURE)) throw new Error(`Fixture missing: ${FIXTURE}`);
    rmSync(OUT, { recursive: true, force: true });
    mkdirSync(OUT, { recursive: true });
    // A real photographic-ish frame from the fixture, as PNG and JPEG.
    ffmpeg(['-y', '-v', 'error', '-i', FIXTURE, '-frames:v', '1', png]);
    ffmpeg(['-y', '-v', 'error', '-i', FIXTURE, '-frames:v', '1', '-q:v', '2', jpg]);
    writeFileSync(join(OUT, 'notes.txt'), 'ULTRA COMPRESS archive test.\n'.repeat(500));
    writeFileSync(join(OUT, 'report.docx'), Buffer.from('PK\x03\x04not-a-real-docx'));
  });

  afterAll(() => { rmSync(OUT, { recursive: true, force: true }); });

  it('compresses a PNG to WebP and reports the real sizes', async () => {
    const out = join(OUT, 'frame.webp');
    const progress: number[] = [];
    const r = await compressFile(png, out, { mode: 'image', imageQuality: 60, imageFormat: 'webp' },
      (p) => progress.push(p));
    expect(existsSync(out)).toBe(true);
    expect(readFileSync(out).subarray(8, 12).toString('ascii')).toBe('WEBP');
    expect(r.compressedSize).toBe(statSync(out).size);
    expect(r.compressedSize).toBeLessThan(r.originalSize);
    expect(r.keptOriginal).toBe(false);
    expect(progress).toContain(100);
  });

  it('keeps the original and writes nothing when the result would be larger', async () => {
    // A WebP at quality 1 is about as small as it gets; re-encoding it at 80 is larger.
    const tiny = join(OUT, 'tiny.webp');
    ffmpeg(['-y', '-v', 'error', '-i', jpg, '-c:v', 'libwebp', '-quality', '1', tiny]);
    const originalSize = statSync(tiny).size;

    const out = join(OUT, 'tiny-again.webp');
    const r = await compressFile(tiny, out, { mode: 'image', imageQuality: 80, imageFormat: 'keep' },
      () => {});

    expect(r.keptOriginal).toBe(true);
    expect(r.savedBytes).toBe(0);
    expect(r.outputPath).toBe(tiny);
    expect(existsSync(out)).toBe(false);
    expect(statSync(tiny).size).toBe(originalSize);
  });

  it('zips a text file and shrinks it', async () => {
    const src = join(OUT, 'notes.txt');
    const out = join(OUT, 'notes.zip');
    const r = await compressFile(src, out, { mode: 'archive', archiveLevel: 9 }, () => {});
    expect(r.compressedSize).toBeLessThan(r.originalSize);
    expect(readFileSync(out).subarray(0, 2).toString('ascii')).toBe('PK');
  });

  it('refuses archive mode for a format that is already compressed', async () => {
    const src = join(OUT, 'report.docx');
    await expect(
      compressFile(src, join(OUT, 'report.zip'), { mode: 'archive' }, () => {})
    ).rejects.toThrow(/already compressed/);
    expect(existsSync(join(OUT, 'report.zip'))).toBe(false);
  });

  it('deletes the partial file when a job is cancelled', async () => {
    // A single-frame AVIF encode can finish in a few milliseconds, so the cancel is
    // aimed at a job that reliably takes longer: archiving a 25 MB text file.
    const big = join(OUT, 'bulk.txt');
    writeFileSync(big, 'ULTRA COMPRESS cancel test.\n'.repeat(900_000));
    const out = join(OUT, 'cancelled.zip');
    const ac = new AbortController();
    const promise = compressFile(big, out, { mode: 'archive', archiveLevel: 9 }, () => {},
      { signal: ac.signal });
    setTimeout(() => ac.abort(), 15);
    await expect(promise).rejects.toBeInstanceOf(FileJobCancelled);
    expect(existsSync(out)).toBe(false);
    rmSync(big, { force: true });
  });

  it('reports Cancelled instead of writing anything when the signal is already aborted', async () => {
    const ac = new AbortController();
    ac.abort();
    const out = join(OUT, 'never.webp');
    await expect(
      compressFile(png, out, { mode: 'image', imageFormat: 'webp' }, () => {}, { signal: ac.signal })
    ).rejects.toThrow(/Cancelled/);
    expect(existsSync(out)).toBe(false);
  });
});
