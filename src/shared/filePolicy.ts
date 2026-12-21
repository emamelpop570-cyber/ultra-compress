/**
 * Which file-compression modes a given file can actually use, and the honesty rule
 * that no output may be larger than its source.
 *
 * Both the File Compressor screen and the main process import this file, so the UI
 * cannot offer a mode the main process refuses, and the main process cannot accept
 * a mode the UI hid.
 *
 * Pure: no Node, no DOM. The extension helpers exist because `path.extname` is a
 * Node module and this file is bundled into the renderer.
 */
import type { FileCompressionSettings } from './types';

export type FileMode = FileCompressionSettings['mode'];

export const IMAGE_EXTENSIONS = [
  '.jpg', '.jpeg', '.png', '.webp', '.bmp', '.tiff', '.tif'
];

/**
 * Formats that are already compressed internally. Archiving or re-encoding them
 * cannot make them smaller, so the app does not pretend it can: they only get the
 * explicit "copy" action. PDFs are here because their content streams are already
 * deflate-compressed.
 */
export const ALREADY_COMPRESSED_EXTENSIONS = [
  '.zip', '.7z', '.rar', '.gz', '.bz2', '.xz', '.tar',
  '.jpg', '.jpeg', '.png', '.webp', '.avif', '.heic',
  '.mp4', '.mkv', '.mov', '.avi', '.webm',
  '.mp3', '.aac', '.ogg', '.flac', '.m4a',
  '.docx', '.xlsx', '.pptx', '.pdf'
];

/** Lowercase extension with the dot, from either separator style. */
export function extensionOf(filePath: string): string {
  const base = filePath.split(/[\\/]/).pop() ?? '';
  const dot = base.lastIndexOf('.');
  return dot <= 0 ? '' : base.slice(dot).toLowerCase();
}

export function isImageFile(filePath: string): boolean {
  return IMAGE_EXTENSIONS.includes(extensionOf(filePath));
}

export function isAlreadyCompressed(filePath: string): boolean {
  return ALREADY_COMPRESSED_EXTENSIONS.includes(extensionOf(filePath));
}

/**
 * The modes offered for this file. "copy" is always last because it never shrinks
 * anything and is only there as an explicit duplicate.
 */
export function modesForFile(filePath: string): FileMode[] {
  if (isImageFile(filePath)) return ['image', 'copy'];
  if (isAlreadyCompressed(filePath)) return ['copy'];
  return ['archive', 'copy'];
}

export function defaultModeForFile(filePath: string): FileMode {
  return modesForFile(filePath)[0];
}

/** True when a produced file is no smaller than its source, so the original wins. */
export function producedIsNotSmaller(originalBytes: number, producedBytes: number): boolean {
  return producedBytes >= originalBytes;
}

export const MODE_LABELS: Record<FileMode, string> = {
  image: 'Image → WebP / AVIF',
  archive: 'Archive (ZIP, max compression)',
  copy: 'Copy (no compression)'
};
