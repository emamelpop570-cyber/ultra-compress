/**
 * INTEGRATION - real encoders for every image format the UI offers (spec item 7).
 * Run with: ULTRA_INTEGRATION=1 npm test
 */
import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'fs';
import { join } from 'path';
import { spawnSync } from 'child_process';

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => require('os').tmpdir(), getAppPath: () => require('os').tmpdir() }
}));

import { getFFmpegPath } from '../src/main/services/paths';
import {
  compressFile, copyWithCancel, verifyImageFile, FileJobCancelled, imageArgsFor, KEEP_FORMATS
} from '../src/main/services/fileCompress';

const INTEGRATION = process.env.ULTRA_INTEGRATION === '1';
const FIXTURE = join(__dirname, 'fixtures', 'sample.mp4');
const OUT = join(__dirname, 'fixtures', 'formats-out');

const ffmpeg = (args: string[]) => {
  const r = spawnSync(getFFmpegPath(), args, { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`ffmpeg failed: ${r.stderr}`);
};

describe('image encoder arguments', () => {
  it('uses the option each encoder actually has', () => {
    expect(imageArgsFor('.png', '.webp', 'webp', 60)).toEqual(
      ['-c:v', 'libwebp', '-quality', '60', '-compression_level', '4']);
    expect(imageArgsFor('.png', '.avif', 'avif', 60)).toContain('libaom-av1');
    expect(imageArgsFor('.png', '.png', 'keep', 60)).toEqual(['-c:v', 'png', '-pred', 'mixed']);
    expect(imageArgsFor('.tif', '.tif', 'keep', 60)).toEqual(['-c:v', 'tiff', '-compression_algo', 'deflate']);
    expect(imageArgsFor('.jpg', '.jpg', 'keep', 100)[3]).toBe('2');
    expect(imageArgsFor('.jpg', '.jpg', 'keep', 1)[3]).toBe('31');
    // a format with no compression at all is refused instead of silently re-encoded
    expect(() => imageArgsFor('.bmp', '.bmp', 'keep', 80)).toThrow(/cannot make the file smaller/);
    expect(KEEP_FORMATS).not.toContain('.bmp');
  });
});

describe.skipIf(!INTEGRATION)('file compression with real encoders', () => {
  const png = join(OUT, 'frame.png');
  const jpg = join(OUT, 'frame.jpg');

  beforeAll(() => {
    if (!existsSync(FIXTURE)) throw new Error(`Fixture missing: ${FIXTURE}`);
    rmSync(OUT, { recursive: true, force: true });
    mkdirSync(OUT, { recursive: true });
    ffmpeg(['-y', '-v', 'error', '-i', FIXTURE, '-frames:v', '1', png]);
    ffmpeg(['-y', '-v', 'error', '-i', FIXTURE, '-frames:v', '1', '-q:v', '2', jpg]);
    writeFileSync(join(OUT, 'notes.txt'), 'ULTRA COMPRESS archive test.\n'.repeat(2000));
    writeFileSync(join(OUT, 'report.docx'), Buffer.from('PK\x03\x04not-a-real-docx'));
    ffmpeg(['-y', '-v', 'error', '-i', png, '-c:v', 'tiff', '-compression_algo', 'packbits', join(OUT, 'scan.tiff')]);
    ffmpeg(['-y', '-v', 'error', '-i', png, '-c:v', 'bmp', join(OUT, 'raw.bmp')]);
  });
  afterAll(() => { rmSync(OUT, { recursive: true, force: true }); });

  it('PNG -> WebP: smaller, readable, original untouched', async () => {
    const out = join(OUT, 'a.webp');
    const r = await compressFile(png, out, { mode: 'image', imageQuality: 60, imageFormat: 'webp' }, () => {});
    expect(r.compressedSize).toBeLessThan(r.originalSize);
    expect(r.keptOriginal).toBe(false);
    expect(existsSync(png)).toBe(true);
    await verifyImageFile(out);
  });

  it('PNG -> AVIF: smaller, readable', async () => {
    const out = join(OUT, 'a.avif');
    const r = await compressFile(png, out, { mode: 'image', imageQuality: 55, imageFormat: 'avif' }, () => {});
    expect(r.compressedSize).toBeLessThan(r.originalSize);
    await verifyImageFile(out);
  });

  it('PNG keep: compresses in place without changing the format', async () => {
    const out = join(OUT, 'b.png');
    const r = await compressFile(png, out, { mode: 'image', imageQuality: 80, imageFormat: 'keep' }, () => {});
    expect(r.compressedSize).toBeLessThanOrEqual(r.originalSize);
    await verifyImageFile(out);
  });

  it('JPEG keep: smaller, readable', async () => {
    const out = join(OUT, 'b.jpg');
    const r = await compressFile(jpg, out, { mode: 'image', imageQuality: 70, imageFormat: 'keep' }, () => {});
    expect(r.compressedSize).toBeLessThan(r.originalSize);
    await verifyImageFile(out);
  });

  it('TIFF keep: tells the truth when it cannot shrink the file', async () => {
    const input = join(OUT, 'scan.tiff');
    const out = join(OUT, 'scan_compressed.tiff');
    const r = await compressFile(input, out, { mode: 'image', imageQuality: 80, imageFormat: 'keep' }, () => {});
    if (r.keptOriginal) {
      expect(r.compressedSize).toBe(statSync(input).size);
      expect(existsSync(out)).toBe(false); // nothing left behind
      expect(r.outputPath).toBe(input);
    } else {
      expect(r.compressedSize).toBeLessThan(r.originalSize);
      await verifyImageFile(out);
    }
  });

  it('BMP keep is refused with a clear message and leaves nothing behind', async () => {
    const out = join(OUT, 'raw_compressed.bmp');
    await expect(
      compressFile(join(OUT, 'raw.bmp'), out, { mode: 'image', imageQuality: 80, imageFormat: 'keep' }, () => {})
    ).rejects.toThrow(/cannot make the file smaller/);
    expect(existsSync(out)).toBe(false);
  });

  it('a text file really gets smaller inside a ZIP', async () => {
    const out = join(OUT, 'notes_compressed.zip');
    const r = await compressFile(join(OUT, 'notes.txt'), out, { mode: 'archive', archiveLevel: 9 }, () => {});
    expect(r.compressedSize).toBeLessThan(r.originalSize);
    const list = spawnSync('unzip', ['-l', out], { encoding: 'utf8' });
    if (list.status === 0) expect(list.stdout).toContain('notes.txt');
  });

  it('an already-compressed file is refused for the archive mode', async () => {
    const out = join(OUT, 'report_compressed.zip');
    await expect(
      compressFile(join(OUT, 'report.docx'), out, { mode: 'archive', archiveLevel: 9 }, () => {})
    ).rejects.toThrow(/already compressed/);
    expect(existsSync(out)).toBe(false);
  });

  it('copy produces an exact duplicate', async () => {
    const out = join(OUT, 'notes_copy.txt');
    const r = await compressFile(join(OUT, 'notes.txt'), out, { mode: 'copy' }, () => {});
    expect(r.keptOriginal).toBe(false);
    expect(statSync(out).size).toBe(statSync(join(OUT, 'notes.txt')).size);
  });

  it('a corrupt image output is rejected, not reported as success', async () => {
    const bad = join(OUT, 'not-an-image.webp');
    writeFileSync(bad, 'definitely not a webp');
    await expect(verifyImageFile(bad)).rejects.toThrow(/could not be read back|not a readable image/);
  });

  it('cancelling a copy stops it and removes the partial file', async () => {
    const big = join(OUT, 'big.bin');
    writeFileSync(big, Buffer.alloc(60 * 1024 * 1024, 7));
    const out = join(OUT, 'big_copy.bin');
    const ac = new AbortController();
    const p = copyWithCancel(big, out, ac.signal);
    setTimeout(() => ac.abort(), 10);
    await expect(p).rejects.toBeInstanceOf(FileJobCancelled);
    expect(existsSync(out)).toBe(false);
    rmSync(big, { force: true });
  });

  it('cancelling before the copy starts does nothing at all', async () => {
    const ac = new AbortController();
    ac.abort();
    await expect(copyWithCancel(png, join(OUT, 'never.png'), ac.signal))
      .rejects.toBeInstanceOf(FileJobCancelled);
    expect(existsSync(join(OUT, 'never.png'))).toBe(false);
  });
});
