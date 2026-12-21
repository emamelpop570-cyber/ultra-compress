import { CompressOptions } from './types';
export const VIDEO_EXT = ['mp4', 'mkv', 'mov', 'avi', 'webm', 'wmv', 'flv', 'm4v'];
const abs = /^([a-zA-Z]:[\\/]|\/|\\\\)/;
export function isSafePath(p: unknown): p is string {
  return typeof p === 'string' && p.length > 0 && p.length < 4096 && !p.includes('\0') && abs.test(p) && !p.split(/[\\/]/).includes('..');
}
export const extOf = (p: string) => (p.split(/[\\/]/).pop() ?? '').split('.').pop()!.toLowerCase();
export interface CompressRequest { input: string; outputDir: string; options: CompressOptions; }
/** Validates untrusted IPC payloads. Throws with a user-safe message; returns a clean copy. */
export function validateCompressRequest(x: any): CompressRequest {
  if (!x || typeof x !== 'object') throw new Error('Invalid request');
  if (!isSafePath(x.input) || !VIDEO_EXT.includes(extOf(x.input))) throw new Error('Unsupported or unsafe input path');
  if (!isSafePath(x.outputDir)) throw new Error('Unsafe output directory');
  const o = x.options ?? {};
  const oneOf = (v: any, l: any[], n: string) => { if (!l.includes(v)) throw new Error(`Invalid ${n}`); return v; };
  const range = (v: any, lo: number, hi: number, n: string) => { if (typeof v !== 'number' || !(v >= lo && v <= hi)) throw new Error(`Invalid ${n}`); return v; };
  return { input: x.input, outputDir: x.outputDir, options: {
    mode: oneOf(o.mode, ['high', 'balanced', 'extreme'], 'mode'), codec: oneOf(o.codec, ['h264', 'h265', 'av1'], 'codec'),
    maxHeight: o.maxHeight == null ? null : oneOf(o.maxHeight, [2160, 1440, 1080, 720, 480, 360], 'resolution'),
    fps: o.fps == null ? null : range(o.fps, 1, 120, 'fps'), audioKbps: range(o.audioKbps, 16, 320, 'audio bitrate'),
    removeAudio: o.removeAudio === true, targetMB: o.targetMB == null ? null : range(o.targetMB, 0.1, 100000, 'target size') } };
}
