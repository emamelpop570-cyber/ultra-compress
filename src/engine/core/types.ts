export type Codec = 'h264' | 'h265' | 'av1';
export type Mode = 'high' | 'balanced' | 'extreme';

export interface MediaInfo {
  path: string; sizeBytes: number; durationSec: number;
  /**
   * DISPLAY dimensions: what the viewer sees, after the container's rotation matrix is
   * applied. A phone clip recorded in portrait is stored as 1920x1080 plus a 90 degree
   * matrix; here it is 1080x1920. `rotation` below says how that was derived.
   */
  width: number; height: number; fps: number;
  videoCodec: string; videoBitrate: number; formatBitrate: number;
  audioCodec?: string; audioBitrate?: number; audioStreams: number;
  /**
   * Display rotation in degrees, normalised to 0/90/180/270 (absolute value of the
   * container's display matrix). 90 or 270 means width and height above are swapped
   * relative to the coded frame.
   */
  rotation?: number;
}
export interface CompressOptions {
  mode: Mode; codec: Codec;
  /** Target for the SHORTER side in pixels (1080 = 1080p); null = original. Never upscales. */
  maxHeight: number | null;
  fps: number | null;         // null = original
  audioKbps: number; removeAudio: boolean;
  targetMB: number | null;    // null = quality-based (CRF)
}
export interface Plan {
  codec: Codec; mode: Mode;
  crf: number | null; videoKbps: number | null; twoPass: boolean;
  width: number; height: number; fps: number;
  audioKbps: number; removeAudio: boolean;
  estimatedBytes: number; estimateKind: 'target' | 'rough';
  feasible: boolean; warnings: string[];
}
/** Platform ports: Electron, Node CLI or React Native supply their own implementations. */
export interface MediaProbe {
  /** `signal` lets a cancelled job kill the probe instead of waiting for it. */
  probe(path: string, opts?: { signal?: AbortSignal }): Promise<MediaInfo>;
}
export interface TranscodeRunner {
  run(args: string[], o: { durationSec: number; onProgress?: (f: number) => void; signal?: AbortSignal }): Promise<void>;
}
export interface FileSystemPort {
  size(path: string): Promise<number>; remove(path: string): Promise<void>;
  rename(from: string, to: string): Promise<void>; freeBytes(dir: string): Promise<number>;
}
