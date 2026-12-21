/**
 * Per-worker test setup. Every test file gets its own SQLite file, so a history test
 * can never touch the developer's real database.
 */
import { tmpdir } from 'os';
import { join } from 'path';

process.env.ULTRA_COMPRESS_DB = join(
  tmpdir(), `ultra-compress-test-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.db`
);
