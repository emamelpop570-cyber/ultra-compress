/**
 * Compression history (SQLite, WAL, one row per finished job).
 *
 * Rules this file owns:
 *  - a job writes at most one history row: `job_id` is UNIQUE, so a duplicated event
 *    (or a retried write) cannot double-count a file;
 *  - the dashboard counts only SUCCESSFUL jobs and only the bytes they really saved;
 *  - a write failure is logged and swallowed so a full disk cannot take the app down;
 *  - backup copies the database with SQLite's own backup API (a consistent snapshot,
 *    not a file copy of a live WAL database);
 *  - restore validates the candidate file completely before touching the live one, and
 *    replaces it by rename, so a failed restore leaves the existing database intact.
 */
import Database from 'better-sqlite3';
import { copyFileSync, existsSync, renameSync, rmSync, statSync } from 'fs';
import { dirname, join } from 'path';
import { HistoryEntry, DashboardStats } from '../../shared/types';
import { getDbPath } from './paths';

let db: Database.Database | null = null;
let currentDbPath: string | null = null;

export interface HistoryInput extends Omit<HistoryEntry, 'id' | 'date'> {
  /** The job that produced this row; makes the row idempotent. */
  jobId?: string;
}

function migrate(d: Database.Database): void {
  const cols = d.prepare('PRAGMA table_info(history)').all() as { name: string }[];
  if (!cols.some((c) => c.name === 'job_id')) {
    d.exec('ALTER TABLE history ADD COLUMN job_id TEXT');
  }
  // Partial index: old rows without a job id are left alone, new rows are unique.
  d.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_history_job ON history(job_id) WHERE job_id IS NOT NULL');
}

function getDb(): Database.Database {
  if (db) return db;
  currentDbPath = getDbPath();
  db = new Database(currentDbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('busy_timeout = 5000');
  db.exec(`
    CREATE TABLE IF NOT EXISTS history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      fileName TEXT NOT NULL,
      originalSize INTEGER NOT NULL,
      compressedSize INTEGER NOT NULL,
      savedPercent REAL NOT NULL,
      method TEXT NOT NULL,
      settings TEXT NOT NULL,
      date INTEGER NOT NULL,
      status TEXT NOT NULL,
      error TEXT,
      outputPath TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_history_date ON history(date DESC);
  `);
  migrate(db);
  return db;
}

export function addHistory(entry: HistoryInput): void {
  try {
    getDb().prepare(`
      INSERT OR IGNORE INTO history (fileName, originalSize, compressedSize, savedPercent,
        method, settings, date, status, error, outputPath, job_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      entry.fileName, entry.originalSize, entry.compressedSize,
      entry.savedPercent, entry.method, entry.settings,
      Date.now(), entry.status, entry.error ?? null, entry.outputPath ?? null,
      entry.jobId ?? null
    );
  } catch (err) {
    console.error('History write failed:', err);
  }
}

export function listHistory(limit = 200): HistoryEntry[] {
  const rows = getDb()
    .prepare('SELECT * FROM history ORDER BY date DESC LIMIT ?')
    .all(limit) as any[];
  return rows.map((r) => ({
    id: r.id, fileName: r.fileName,
    originalSize: r.originalSize, compressedSize: r.compressedSize,
    savedPercent: r.savedPercent, method: r.method, settings: r.settings,
    date: r.date, status: r.status,
    error: r.error ?? undefined, outputPath: r.outputPath ?? undefined
  }));
}

export function clearHistory(): void {
  getDb().exec('DELETE FROM history');
}

export function getDashboardStats(): DashboardStats {
  // Only successful jobs count: a failed or cancelled job compressed nothing.
  const row = getDb().prepare(`
    SELECT
      COALESCE(SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END), 0) AS totalFiles,
      COALESCE(SUM(CASE WHEN status = 'success' THEN MAX(originalSize - compressedSize, 0) ELSE 0 END), 0) AS saved
    FROM history
  `).get() as { totalFiles: number; saved: number };

  return {
    totalFilesCompressed: row.totalFiles,
    totalSpaceSaved: row.saved,
    recentFiles: listHistory(10)
  };
}

/** Consistent snapshot of the live database to `destPath`. */
export async function backupHistory(destPath: string): Promise<{ path: string; bytes: number }> {
  const d = getDb();
  await d.backup(destPath);
  return { path: destPath, bytes: statSync(destPath).size };
}

export interface RestoreCheck { ok: boolean; rows: number; error?: string }

/** Opens a candidate database read-only and proves it is a usable history file. */
export function inspectHistoryFile(path: string): RestoreCheck {
  if (!existsSync(path)) return { ok: false, rows: 0, error: 'That file does not exist.' };
  let probe: Database.Database | null = null;
  try {
    probe = new Database(path, { readonly: true, fileMustExist: true });
    const integrity = probe.pragma('integrity_check') as { integrity_check: string }[];
    if (!integrity.every((r) => r.integrity_check === 'ok'))
      return { ok: false, rows: 0, error: 'That database is damaged (integrity check failed).' };
    const tables = probe
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'history'")
      .all() as { name: string }[];
    if (tables.length === 0)
      return { ok: false, rows: 0, error: 'That file is a database, but it has no compression history in it.' };
    const cols = probe.prepare('PRAGMA table_info(history)').all() as { name: string }[];
    for (const required of ['fileName', 'originalSize', 'compressedSize', 'status']) {
      if (!cols.some((c) => c.name === required))
        return { ok: false, rows: 0, error: `That history is missing the "${required}" column.` };
    }
    const rows = (probe.prepare('SELECT COUNT(*) AS n FROM history').get() as { n: number }).n;
    return { ok: true, rows };
  } catch (err) {
    return { ok: false, rows: 0, error: `Not a usable history file: ${(err as Error).message}` };
  } finally {
    try { probe?.close(); } catch { /* already closed */ }
  }
}

/**
 * Replace the live database with `candidatePath`. The live file is only touched after
 * the candidate has been validated and copied next to it; the swap is a rename, so a
 * failure at any point leaves the previous database in place.
 */
export function restoreHistory(candidatePath: string): RestoreCheck {
  const check = inspectHistoryFile(candidatePath);
  if (!check.ok) return check;

  const target = currentDbPath ?? getDbPath();
  const staged = join(dirname(target), `.restore-${Date.now()}.db`);
  try {
    // 1. stage a validated copy beside the live file
    copyFileSync(candidatePath, staged);
    const stagedCheck = inspectHistoryFile(staged);
    if (!stagedCheck.ok) { rmSync(staged, { force: true }); return stagedCheck; }

    // 2. close the live database (WAL checkpointed by close)
    try { db?.close(); } catch { /* ignore */ }
    db = null;

    // 3. remove the old sidecar files, then swap
    for (const suffix of ['-wal', '-shm']) rmSync(target + suffix, { force: true });
    renameSync(staged, target);

    // 4. reopen and migrate
    getDb();
    return { ok: true, rows: listHistory(1_000_000).length };
  } catch (err) {
    try { rmSync(staged, { force: true }); } catch { /* ignore */ }
    // Put the app back into a working state whatever happened.
    try { db = null; getDb(); } catch { /* reported below */ }
    return { ok: false, rows: 0, error: `Restore failed: ${(err as Error).message}` };
  }
}

/** Called on quit: checkpoint the WAL so the file on disk is complete. */
export function closeHistory(): void {
  try { db?.pragma('wal_checkpoint(TRUNCATE)'); } catch { /* ignore */ }
  try { db?.close(); } catch { /* ignore */ }
  db = null;
}
