import { VIDEO_EXT } from '../engine/core';

/** UI-facing constants. Compression math, CRF tables and presets live in src/engine/core. */

export const AUDIO_BITRATES: Record<string, number> = {
  high: 192,
  medium: 128,
  low: 96,
  none: 0
};

export const RESOLUTION_MAP: Record<string, { width: number; height: number } | null> = {
  '2160p': { width: 3840, height: 2160 },
  '1080p': { width: 1920, height: 1080 },
  '720p':  { width: 1280, height: 720 },
  '480p':  { width: 854,  height: 480 },
  '360p':  { width: 640,  height: 360 },
  'original': null
};

/** Derived from the engine so the app and the engine accept the same containers. */
export const VIDEO_EXTENSIONS = VIDEO_EXT.map((e) => `.${e}`);

export const IMAGE_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp', '.bmp', '.tiff'];

export const ARCHIVE_EXTENSIONS = ['.zip', '.7z', '.rar', '.tar', '.gz'];

export const SUPPORTED_VIDEO_CODECS = [
  { value: 'h264', label: 'H.264 (Max compatibility)' },
  { value: 'h265', label: 'H.265 / HEVC (Better compression)' },
  { value: 'av1', label: 'AV1 (Best compression, slower)' }
] as const;
