/**
 * Tests for the settings that used to be decorative: CPU usage -> encoder threads,
 * the file-compression mode policy, and the "never bigger than the source" rule.
 */
import { describe, it, expect } from 'vitest';
import { threadsForCpuUsage } from '../src/shared/cpu';
import {
  modesForFile, defaultModeForFile, extensionOf, isAlreadyCompressed, isImageFile,
  producedIsNotSmaller
} from '../src/shared/filePolicy';
import { sanitizeSettings } from '../src/shared/settingsPolicy';

describe('threadsForCpuUsage', () => {
  it('maps low / medium / high to a share of the cores', () => {
    expect(threadsForCpuUsage('low', 8)).toBe(2);
    expect(threadsForCpuUsage('medium', 8)).toBe(4);
    expect(threadsForCpuUsage('high', 8)).toBe(8);
  });

  it('never returns less than one thread', () => {
    for (const usage of ['low', 'medium', 'high'] as const) {
      expect(threadsForCpuUsage(usage, 1)).toBe(1);
      expect(threadsForCpuUsage(usage, 2)).toBeGreaterThanOrEqual(1);
      expect(threadsForCpuUsage(usage, 0)).toBe(1);
    }
  });

  it('never asks for more threads than cores', () => {
    for (const cores of [2, 4, 6, 12, 32]) {
      for (const usage of ['low', 'medium', 'high'] as const) {
        const n = threadsForCpuUsage(usage, cores);
        expect(n).toBeGreaterThanOrEqual(1);
        expect(n).toBeLessThanOrEqual(cores);
      }
    }
  });
});

describe('extensionOf', () => {
  it('reads both separator styles and lowercases', () => {
    expect(extensionOf('C:\\Users\\a\\Clip.MP4')).toBe('.mp4');
    expect(extensionOf('/home/a/clip.JPEG')).toBe('.jpeg');
    expect(extensionOf('/home/a/no-extension')).toBe('');
    expect(extensionOf('.hidden')).toBe('');
  });
});

describe('modesForFile', () => {
  it('offers image compression for images, plus copy', () => {
    expect(modesForFile('/a/photo.png')).toEqual(['image', 'copy']);
    expect(isImageFile('/a/photo.TIFF')).toBe(true);
  });

  it('does not offer archive mode for already-compressed formats', () => {
    for (const f of ['/a/report.docx', '/a/book.xlsx', '/a/slides.pptx', '/a/scan.pdf',
      '/a/archive.zip', '/a/movie.mp4']) {
      expect(modesForFile(f), f).toEqual(['copy']);
      expect(isAlreadyCompressed(f), f).toBe(true);
    }
  });

  it('still offers image re-encoding for a JPEG, which can shrink as WebP', () => {
    expect(modesForFile('/a/photo.jpg')).toEqual(['image', 'copy']);
    expect(isAlreadyCompressed('/a/photo.jpg')).toBe(true);
  });

  it('offers archive mode for formats that can actually shrink', () => {
    expect(modesForFile('/a/notes.txt')).toEqual(['archive', 'copy']);
    expect(modesForFile('/a/data.csv')).toEqual(['archive', 'copy']);
  });

  it('defaults to the first offered mode', () => {
    expect(defaultModeForFile('/a/photo.png')).toBe('image');
    expect(defaultModeForFile('/a/report.docx')).toBe('copy');
    expect(defaultModeForFile('/a/notes.txt')).toBe('archive');
  });
});

describe('producedIsNotSmaller', () => {
  it('keeps the original when the result is equal or larger', () => {
    expect(producedIsNotSmaller(1000, 1000)).toBe(true);
    expect(producedIsNotSmaller(1000, 1001)).toBe(true);
    expect(producedIsNotSmaller(1000, 999)).toBe(false);
  });
});

describe('sanitizeSettings', () => {
  it('drops the removed keys an older settings.json still carries', () => {
    const s = sanitizeSettings({
      outputDirectory: '/tmp/out', defaultMode: 'extreme', hardwareAcceleration: true,
      theme: 'light', cpuUsage: 'high', autoOpenOutput: true, maxConcurrentJobs: 3
    });
    expect(s).toMatchObject({
      outputDirectory: '/tmp/out', defaultMode: 'extreme', cpuUsage: 'high',
      autoOpenOutput: true, maxConcurrentJobs: 3
    });
    expect('hardwareAcceleration' in s).toBe(false);
    expect('theme' in s).toBe(false);
  });

  it('replaces invalid values with defaults and clamps concurrency', () => {
    const s = sanitizeSettings({
      defaultMode: 'ultra', defaultCodec: 'vp9', cpuUsage: 'turbo',
      maxConcurrentJobs: 99, autoOpenOutput: 'yes'
    });
    expect(s.defaultMode).toBe('balanced');
    expect(s.defaultCodec).toBe('h264');
    expect(s.cpuUsage).toBe('medium');
    expect(s.maxConcurrentJobs).toBe(8);
    expect(s.autoOpenOutput).toBe(false);
  });

  it('survives a non-object', () => {
    expect(sanitizeSettings(null).cpuUsage).toBe('medium');
    expect(sanitizeSettings('nope').maxConcurrentJobs).toBe(2);
  });
});
