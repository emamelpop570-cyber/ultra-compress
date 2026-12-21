import { app } from 'electron';
import { dirname, join } from 'path';
import { existsSync, mkdirSync } from 'fs';
import ffmpegStatic from 'ffmpeg-static';
import ffprobeStatic from 'ffprobe-static';

export function getFFmpegPath(): string {
  if (app.isPackaged) {
    const p = join(process.resourcesPath, 'ffmpeg.exe');
    if (existsSync(p)) return p;
    throw new Error('Bundled ffmpeg.exe not found in resources');
  }
  if (!ffmpegStatic) throw new Error('ffmpeg-static returned null path');
  return ffmpegStatic;
}

export function getFFprobePath(): string {
  if (app.isPackaged) {
    const p = join(process.resourcesPath, 'ffprobe.exe');
    if (existsSync(p)) return p;
    throw new Error('Bundled ffprobe.exe not found in resources');
  }
  return ffprobeStatic.path;
}

export function getDataDir(): string {
  const dir = app.getPath('userData');
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  return dir;
}

export function getDbPath(): string {
  // ULTRA_COMPRESS_DB lets a test (or a portable build) point the database somewhere
  // else without touching the user's real history file.
  const override = process.env.ULTRA_COMPRESS_DB;
  if (override && override.trim()) return override;
  return join(getDataDir(), 'ultra-compress.db');
}

/**
 * Folders that are never a valid output directory: the app's own installation
 * (so a job cannot write into the app and be launched from there) and its data
 * folder (settings + SQLite live there).
 */
export function getRestrictedRoots(): string[] {
  const roots = new Set<string>();
  try { roots.add(app.getAppPath()); } catch { /* not ready */ }
  try { roots.add(dirname(process.execPath)); } catch { /* not ready */ }
  try { if (process.resourcesPath) roots.add(process.resourcesPath); } catch { /* not ready */ }
  roots.add(getDataDir());
  return Array.from(roots);
}

export function getDefaultOutputDir(): string {
  try {
    const videos = app.getPath('videos');
    return join(videos, 'UltraCompress');
  } catch {
    return join(app.getPath('home'), 'UltraCompress');
  }
}
