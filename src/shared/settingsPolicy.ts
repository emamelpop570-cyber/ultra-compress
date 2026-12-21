/**
 * Settings shape and validation, kept out of the Electron main process so it can be
 * unit tested in plain Node (and reused by any other shell later).
 */
import type { AppSettings } from './types';

export const DEFAULT_SETTINGS: AppSettings = {
  outputDirectory: '',
  defaultMode: 'balanced',
  defaultCodec: 'h264',
  defaultResolution: 'original',
  cpuUsage: 'medium',
  maxConcurrentJobs: 2,
  autoOpenOutput: false
};

/**
 * Keep only the keys this version actually has. An older settings.json still carries
 * `hardwareAcceleration` and `theme`, which no longer exist; carrying them around
 * would put values back into the object that nothing reads.
 */
export function sanitizeSettings(raw: unknown): AppSettings {
  const next: AppSettings = { ...DEFAULT_SETTINGS };
  if (!raw || typeof raw !== 'object') return next;
  const obj = raw as Record<string, unknown>;

  if (typeof obj.outputDirectory === 'string') next.outputDirectory = obj.outputDirectory;
  if (['high', 'balanced', 'extreme'].includes(obj.defaultMode as string))
    next.defaultMode = obj.defaultMode as AppSettings['defaultMode'];
  if (['h264', 'h265', 'av1'].includes(obj.defaultCodec as string))
    next.defaultCodec = obj.defaultCodec as AppSettings['defaultCodec'];
  if (['original', '2160p', '1080p', '720p', '480p', '360p'].includes(obj.defaultResolution as string))
    next.defaultResolution = obj.defaultResolution as AppSettings['defaultResolution'];
  if (['low', 'medium', 'high'].includes(obj.cpuUsage as string))
    next.cpuUsage = obj.cpuUsage as AppSettings['cpuUsage'];
  if (typeof obj.maxConcurrentJobs === 'number' && isFinite(obj.maxConcurrentJobs))
    next.maxConcurrentJobs = Math.max(1, Math.min(8, Math.round(obj.maxConcurrentJobs)));
  if (typeof obj.autoOpenOutput === 'boolean') next.autoOpenOutput = obj.autoOpenOutput;

  return next;
}
