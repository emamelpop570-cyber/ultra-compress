import { resolve as pathResolve, sep } from 'path';

export interface ValidationResult {
  valid: boolean;
  errors: string[];
}

export function validateCompressionSettings(s: unknown): ValidationResult {
  const errors: string[] = [];
  if (typeof s !== 'object' || s === null)
    return { valid: false, errors: ['Settings must be an object'] };
  const obj = s as Record<string, unknown>;

  if (!['high', 'balanced', 'extreme'].includes(obj.mode as string))
    errors.push('Invalid compression mode');
  if (!['h264', 'h265', 'av1'].includes(obj.codec as string))
    errors.push('Invalid video codec');
  if (!['original', '2160p', '1080p', '720p', '480p', '360p'].includes(obj.resolution as string))
    errors.push('Invalid resolution');
  if (!['high', 'medium', 'low', 'none'].includes(obj.audioQuality as string))
    errors.push('Invalid audio quality');
  if (!['original', '30', '24', '15'].includes(obj.fps as string))
    errors.push('Invalid FPS mode');

  if (obj.targetSizeMB !== undefined) {
    if (typeof obj.targetSizeMB !== 'number' || !isFinite(obj.targetSizeMB))
      errors.push('Target size must be a finite number');
    else if (obj.targetSizeMB <= 0)
      errors.push('Target size must be positive');
    else if (obj.targetSizeMB > 100_000)
      errors.push('Target size is unreasonably large');
  }

  if (typeof obj.removeAudio !== 'boolean') errors.push('removeAudio must be boolean');
  if (typeof obj.qualityBased !== 'boolean') errors.push('qualityBased must be boolean');

  return { valid: errors.length === 0, errors };
}

export function validateFileCompressionSettings(s: unknown): ValidationResult {
  const errors: string[] = [];
  if (typeof s !== 'object' || s === null)
    return { valid: false, errors: ['Settings must be an object'] };
  const obj = s as Record<string, unknown>;

  if (!['image', 'archive', 'copy'].includes(obj.mode as string))
    errors.push('Invalid file compression mode');

  if (obj.imageQuality !== undefined) {
    if (typeof obj.imageQuality !== 'number' ||
        obj.imageQuality < 1 || obj.imageQuality > 100)
      errors.push('imageQuality must be 1-100');
  }
  if (obj.imageFormat && !['webp', 'avif', 'keep'].includes(obj.imageFormat as string))
    errors.push('Invalid imageFormat');
  if (obj.archiveLevel !== undefined) {
    if (typeof obj.archiveLevel !== 'number' ||
        obj.archiveLevel < 0 || obj.archiveLevel > 9)
      errors.push('archiveLevel must be 0-9');
  }

  return { valid: errors.length === 0, errors };
}

export function isPathWithinRoot(candidate: string, allowedRoots: string[]): boolean {
  const c = pathResolve(candidate);
  for (const root of allowedRoots) {
    const r = pathResolve(root);
    if (c === r || c.startsWith(r + sep)) return true;
  }
  return false;
}

export function validatePath(p: string, allowedRoots: string[]): boolean {
  if (typeof p !== 'string' || p.length === 0) return false;
  if (p.includes('..')) return false;
  if (allowedRoots.length > 0 && !isPathWithinRoot(p, allowedRoots)) return false;
  return true;
}
