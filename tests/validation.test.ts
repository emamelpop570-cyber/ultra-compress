import { describe, it, expect } from 'vitest';
import {
  validateCompressionSettings, validateFileCompressionSettings, validatePath
} from '../src/shared/validation';

describe('validateCompressionSettings', () => {
  const valid = {
    mode: 'balanced', codec: 'h264', resolution: 'original',
    audioQuality: 'medium', fps: 'original',
    removeAudio: false, qualityBased: true
  };

  it('accepts valid settings', () => {
    expect(validateCompressionSettings(valid).valid).toBe(true);
  });
  it('rejects invalid mode', () => {
    expect(validateCompressionSettings({ ...valid, mode: 'ultra' }).valid).toBe(false);
  });
  it('rejects invalid codec', () => {
    expect(validateCompressionSettings({ ...valid, codec: 'vp9' }).valid).toBe(false);
  });
  it('rejects negative target size', () => {
    expect(validateCompressionSettings({ ...valid, targetSizeMB: -5 }).valid).toBe(false);
  });
  it('rejects non-object', () => {
    expect(validateCompressionSettings(null).valid).toBe(false);
    expect(validateCompressionSettings('string').valid).toBe(false);
  });
  it('accepts valid target size', () => {
    expect(validateCompressionSettings({ ...valid, targetSizeMB: 10 }).valid).toBe(true);
  });
  it('rejects unreasonably large target size', () => {
    expect(validateCompressionSettings({ ...valid, targetSizeMB: 200000 }).valid).toBe(false);
  });
});

describe('validateFileCompressionSettings', () => {
  it('accepts valid image settings', () => {
    expect(validateFileCompressionSettings({
      mode: 'image', imageQuality: 80, imageFormat: 'webp'
    }).valid).toBe(true);
  });
  it('rejects out-of-range imageQuality', () => {
    expect(validateFileCompressionSettings({
      mode: 'image', imageQuality: 150
    }).valid).toBe(false);
  });
  it('rejects invalid archive level', () => {
    expect(validateFileCompressionSettings({
      mode: 'archive', archiveLevel: 20
    }).valid).toBe(false);
  });
});

describe('validatePath', () => {
  it('rejects path traversal', () => {
    expect(validatePath('../etc/passwd', [])).toBe(false);
    expect(validatePath('foo/../bar', [])).toBe(false);
  });
  it('accepts normal paths', () => {
    expect(validatePath('C:/Users/test/video.mp4', [])).toBe(true);
    expect(validatePath('/home/user/file', [])).toBe(true);
  });
});
