/**
 * Non-ASCII output names (round-2 hardening).
 *
 * Arabic file names are the normal case for this user, and they are the case a naive
 * output-path scheme breaks: the stem is not ASCII, the folder may not be either, and
 * the "does this name exist" check runs on a byte string that Windows stores as UTF-16.
 * These tests reserve, write and release real files whose names are Arabic, and check
 * that the reservation still refuses to hand the same name to two jobs.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: () => require('os').tmpdir(),
    getAppPath: () => require('os').tmpdir()
  }
}));

import { OutputReservations } from '../src/main/services/reservation';
import { JobManager } from '../src/main/services/jobs';
import { clearHistory } from '../src/main/services/history';
import type { VideoEngine } from '../src/main/services/engine';
import type { FileCompressionSettings } from '../src/shared/types';

let dir = '';
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'uctest-utf8-'));
  clearHistory();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const ARABIC = 'فيديو العائلة';
const FOLDER = 'مجلد الإخراج';

describe('OutputReservations with Arabic names', () => {
  it('claims the exact Arabic name and creates the placeholder', () => {
    const r = new OutputReservations();
    const p = r.reserve(dir, ARABIC, '.mp4');
    expect(p).toBe(join(dir, `${ARABIC}.mp4`));
    expect(existsSync(p)).toBe(true);
    expect(statSync(p).size).toBe(0);
  });

  it('creates an Arabic output folder if it does not exist yet', () => {
    const r = new OutputReservations();
    const nested = join(dir, FOLDER);
    const p = r.reserve(nested, ARABIC, '.webp');
    expect(p).toBe(join(nested, `${ARABIC}.webp`));
    expect(statSync(nested).isDirectory()).toBe(true);
  });

  it('never hands the same Arabic name to two reservations', () => {
    const r = new OutputReservations();
    const paths = Array.from({ length: 20 }, () => r.reserve(dir, ARABIC, '.mp4'));
    expect(new Set(paths).size).toBe(20);
    expect(paths[0]).toBe(join(dir, `${ARABIC}.mp4`));
    expect(paths[1]).toBe(join(dir, `${ARABIC}_1.mp4`));
    expect(paths[19]).toBe(join(dir, `${ARABIC}_19.mp4`));
    expect(readdirSync(dir).length).toBe(20);
  });

  it('steps around an Arabic file that already exists on disk', () => {
    const r = new OutputReservations();
    writeFileSync(join(dir, `${ARABIC}.mp4`), 'user file');
    const p = r.reserve(dir, ARABIC, '.mp4');
    expect(p).toBe(join(dir, `${ARABIC}_1.mp4`));
    expect(statSync(join(dir, `${ARABIC}.mp4`)).size).toBe('user file'.length);
  });

  it('deletes the placeholder on release but keeps a written file', () => {
    const r = new OutputReservations();
    const empty = r.reserve(dir, ARABIC, '.mp4');
    r.release(empty);
    expect(existsSync(empty)).toBe(false);

    const written = r.reserve(dir, 'ملف', '.mp4');
    writeFileSync(written, 'bytes');
    r.markWritten(written);
    r.release(written);
    expect(existsSync(written)).toBe(true);
  });

  it('normalises NFC and NFD spellings of the same name to distinct files, never a collision', () => {
    const r = new OutputReservations();
    const nfc = 'فيديو'.normalize('NFC');
    const nfd = 'فيديو'.normalize('NFD');
    const a = r.reserve(dir, nfc, '.mp4');
    const b = r.reserve(dir, nfd, '.mp4');
    expect(a).not.toBe(b);
    expect(existsSync(a)).toBe(true);
    expect(existsSync(b)).toBe(true);
  });
});

describe('a real file job whose name is Arabic', () => {
  it('copies to an Arabic output name and reports the real bytes', async () => {
    const out = join(dir, FOLDER);
    mkdirSync(out, { recursive: true });
    const input = join(dir, `${ARABIC}.txt`);
    writeFileSync(input, 'محتوى الملف'.repeat(1000));

    const engine: VideoEngine = {
      analyze: async () => { throw new Error('unused'); },
      plan: () => { throw new Error('unused'); },
      compress: async () => { throw new Error('unused'); }
    };
    const jm = new JobManager(2, engine);
    const settings: FileCompressionSettings = { mode: 'copy' };
    const job = jm.addFileJob(input, join(out, `${ARABIC}_compressed.txt`), settings);

    await jm.whenIdle(10000);

    const done = jm.getJob(job.id)!;
    expect(done.status).toBe('completed');
    expect(done.outputPath).toBe(join(out, `${ARABIC}_compressed.txt`));
    expect(existsSync(done.outputPath)).toBe(true);
    expect(statSync(done.outputPath).size).toBe(statSync(input).size);
    expect(done.result?.compressedSize).toBe(statSync(input).size);
    expect(jm.reservedPaths()).toEqual([]);
  });
});
