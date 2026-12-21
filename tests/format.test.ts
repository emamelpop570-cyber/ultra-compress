import { describe, it, expect } from 'vitest';
import { formatBytes, formatDuration } from '../src/shared/format';

describe('formatBytes', () => {
  it('formats sizes', () => {
    expect(formatBytes(500)).toBe('500 B');
    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.00 MB');
    expect(formatBytes(2 * 1024 ** 3)).toBe('2.00 GB');
  });
});

describe('formatDuration', () => {
  it('formats durations', () => {
    expect(formatDuration(500)).toBe('500ms');
    expect(formatDuration(5000)).toBe('5s');
    expect(formatDuration(125000)).toBe('2m 5s');
    expect(formatDuration(3700000)).toBe('1h 1m');
  });
});
