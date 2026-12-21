/**
 * Output path reservation (spec item 2): two jobs must never be able to pick the same
 * output file, and an existing file must never be silently overwritten.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { OutputReservations } from '../src/main/services/reservation';

let dir = '';
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'uctest-res-')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

describe('OutputReservations', () => {
  it('gives 20 claims of the same name 20 different paths', () => {
    const r = new OutputReservations();
    const paths = Array.from({ length: 20 }, () => r.reserve(dir, 'clip_compressed', '.mp4'));
    expect(new Set(paths).size).toBe(20);
    // each claim created its own file atomically, so no other job can take the name
    expect(paths.every((p) => existsSync(p))).toBe(true);
    expect(readdirSync(dir).length).toBe(20);
  });

  it('never returns a path that already exists on disk', () => {
    const r = new OutputReservations();
    writeFileSync(join(dir, 'a.mp4'), 'already here');
    const claimed = r.reserve(dir, 'a', '.mp4');
    expect(claimed).toBe(resolve(join(dir, 'a_1.mp4')));
    expect(readdirSync(dir).sort()).toEqual(['a.mp4', 'a_1.mp4']);
  });

  it('a second registry cannot claim a file the first one holds', () => {
    const first = new OutputReservations();
    const second = new OutputReservations();
    const a = first.reserve(dir, 'same', '.zip');
    const b = second.reserve(dir, 'same', '.zip');
    expect(a).not.toBe(b);
  });

  it('release deletes a placeholder that never received bytes', () => {
    const r = new OutputReservations();
    const p = r.reserve(dir, 'x', '.mp4');
    expect(existsSync(p)).toBe(true);
    expect(r.release(p)).toBe(true);
    expect(existsSync(p)).toBe(false);
    expect(r.size).toBe(0);
  });

  it('release keeps a real output', () => {
    const r = new OutputReservations();
    const p = r.reserve(dir, 'x', '.mp4');
    writeFileSync(p, 'encoded bytes');
    r.markWritten(p);
    r.release(p);
    expect(existsSync(p)).toBe(true);
  });

  it('a written file is kept even when markWritten was not called (size decides)', () => {
    const r = new OutputReservations();
    const p = r.reserve(dir, 'x', '.mp4');
    writeFileSync(p, 'encoded bytes');
    r.release(p);
    expect(existsSync(p)).toBe(true);
  });

  it('tracks what it holds and forgets released paths', () => {
    const r = new OutputReservations();
    const a = r.reserve(dir, 'one', '.mp4');
    const b = r.reserve(dir, 'two', '.mp4');
    expect(r.isReserved(a)).toBe(true);
    expect(r.paths().sort()).toEqual([a, b].sort());
    r.release(a);
    expect(r.isReserved(a)).toBe(false);
    expect(r.size).toBe(1);
  });

  it('reservePath claims the exact requested name', () => {
    const r = new OutputReservations();
    const wanted = join(dir, 'exact name.mp4');
    expect(r.reservePath(wanted)).toBe(resolve(wanted));
    expect(existsSync(wanted)).toBe(true);
    expect(() => r.reservePath(wanted)).toThrow(/already reserved/);
  });
});
