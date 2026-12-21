/**
 * History and dashboard (spec item 9), plus backup/restore.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { existsSync, mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { vi } from 'vitest';

// history.ts reaches the data folder through paths.ts, which asks Electron where it is.
vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: () => require('os').tmpdir(),
    getAppPath: () => require('os').tmpdir()
  }
}));

import {
  addHistory, listHistory, clearHistory, getDashboardStats, backupHistory,
  restoreHistory, inspectHistoryFile, closeHistory
} from '../src/main/services/history';

const row = (over: Partial<Parameters<typeof addHistory>[0]> = {}) => ({
  fileName: 'clip.mp4', originalSize: 1000, compressedSize: 400, savedPercent: 60,
  method: 'video:h264', settings: '{}', status: 'success' as const, ...over
});

beforeEach(() => { clearHistory(); });

describe('dashboard stats', () => {
  it('counts successful jobs only', () => {
    addHistory(row());
    addHistory(row({ status: 'failure', compressedSize: 0, savedPercent: 0 }));
    const s = getDashboardStats();
    expect(s.totalFilesCompressed).toBe(1);
    expect(s.totalSpaceSaved).toBe(600);
  });

  it('never reports negative savings', () => {
    addHistory(row({ originalSize: 100, compressedSize: 500, savedPercent: -400 }));
    expect(getDashboardStats().totalSpaceSaved).toBe(0);
  });

  it('is zero on an empty database', () => {
    const s = getDashboardStats();
    expect(s.totalFilesCompressed).toBe(0);
    expect(s.totalSpaceSaved).toBe(0);
    expect(s.recentFiles).toEqual([]);
  });
});

describe('no duplicate records', () => {
  it('writes one row per job id', () => {
    addHistory(row({ jobId: 'job-1' }));
    addHistory(row({ jobId: 'job-1' }));
    addHistory(row({ jobId: 'job-1' }));
    expect(listHistory().length).toBe(1);
  });

  it('still records jobs that carry no id (older callers)', () => {
    addHistory(row());
    addHistory(row());
    expect(listHistory().length).toBe(2);
  });
});

describe('backup and restore', () => {
  const dir = mkdtempSync(join(tmpdir(), 'uctest-hist-'));

  it('backs up to a valid database file', async () => {
    addHistory(row({ jobId: 'a' }));
    addHistory(row({ jobId: 'b', status: 'failure' }));
    const target = join(dir, 'backup.db');
    const saved = await backupHistory(target);
    expect(existsSync(target)).toBe(true);
    expect(saved.bytes).toBeGreaterThan(0);
    const check = inspectHistoryFile(target);
    expect(check.ok).toBe(true);
    expect(check.rows).toBe(2);
  });

  it('restores a backup over newer data', async () => {
    addHistory(row({ jobId: 'a' }));
    const target = join(dir, 'snapshot.db');
    await backupHistory(target);
    addHistory(row({ jobId: 'b' }));
    addHistory(row({ jobId: 'c' }));
    expect(listHistory().length).toBe(3);

    const result = restoreHistory(target);
    expect(result.ok).toBe(true);
    expect(result.rows).toBe(1);
    expect(listHistory().length).toBe(1);
    // and the database still works after the swap
    addHistory(row({ jobId: 'd' }));
    expect(listHistory().length).toBe(2);
  });

  it('refuses a file that is not a database and leaves the history intact', () => {
    addHistory(row({ jobId: 'keep' }));
    const junk = join(dir, 'notes.db');
    writeFileSync(junk, 'this is not a database');
    const result = restoreHistory(junk);
    expect(result.ok).toBe(false);
    expect(result.error).toBeTruthy();
    expect(listHistory().length).toBe(1);
  });

  it('refuses a database that has no history table', () => {
    const other = join(dir, 'other.db');
    const Database = require('better-sqlite3');
    const d = new Database(other);
    d.exec('CREATE TABLE unrelated (x INTEGER)');
    d.close();
    const check = inspectHistoryFile(other);
    expect(check.ok).toBe(false);
    expect(check.error).toMatch(/no compression history/);
  });

  it('refuses a missing file', () => {
    expect(inspectHistoryFile(join(dir, 'nope.db')).ok).toBe(false);
  });
});

describe('shutdown and reopen', () => {
  it('survives a close/reopen cycle without losing rows', () => {
    addHistory(row({ jobId: 'persist' }));
    closeHistory();
    expect(listHistory().length).toBe(1);
    addHistory(row({ jobId: 'after' }));
    expect(listHistory().length).toBe(2);
  });
});
