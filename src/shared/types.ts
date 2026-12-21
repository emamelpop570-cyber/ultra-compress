export type CompressionMode = 'high' | 'balanced' | 'extreme';
export type VideoCodec = 'h264' | 'h265' | 'av1';
export type VideoResolution = 'original' | '2160p' | '1080p' | '720p' | '480p' | '360p';
export type AudioQuality = 'high' | 'medium' | 'low' | 'none';
export type FpsMode = 'original' | '30' | '24' | '15';

export interface VideoInfo {
  path: string;
  size: number;
  duration: number;
  width: number;
  height: number;
  fps: number;
  videoCodec: string;
  videoBitrate: number;
  audioCodec?: string;
  audioBitrate?: number;
  hasAudio: boolean;
  format: string;
}

export interface CompressionSettings {
  mode: CompressionMode;
  codec: VideoCodec;
  resolution: VideoResolution;
  audioQuality: AudioQuality;
  fps: FpsMode;
  targetSizeMB?: number;
  removeAudio: boolean;
  qualityBased: boolean;
  crf?: number;
}

export interface CompressionPlan {
  videoBitrate: number;
  audioBitrate: number;
  width: number;
  height: number;
  fps: number;
  useTwoPass: boolean;
  estimatedSizeMB: number;
  achievable: boolean;
  warnings: string[];
  reasoning: string;
  crf?: number;
}

export type JobStatus =
  | 'pending' | 'analyzing' | 'running'
  | 'completed' | 'failed' | 'cancelled';

export interface CompressionResult {
  originalSize: number;
  compressedSize: number;
  savedBytes: number;
  savedPercent: number;
  durationMs: number;
  outputPath: string;
  outputFormat: string;
  /** The size the user asked for, in MB. Null/absent for quality-based runs. */
  requestedTargetMB?: number | null;
  /**
   * The engine's verdict on the requested target, judged on the real output bytes.
   * null = no target was requested, so there is nothing to judge.
   */
  targetMet?: boolean | null;
  /**
   * True when the compressed result was not smaller than the source, so nothing was
   * written and the original file is untouched. outputPath then points at the original.
   */
  keptOriginal?: boolean;
}

export interface Job {
  id: string;
  type: 'video' | 'file';
  inputPath: string;
  outputPath: string;
  fileName: string;
  fileSize: number;
  status: JobStatus;
  progress: number;
  message?: string;
  startedAt?: number;
  completedAt?: number;
  settings: CompressionSettings | FileCompressionSettings;
  result?: CompressionResult;
  error?: string;
}

export interface FileCompressionSettings {
  /** 'pdf' is gone: it needed Ghostscript, which is not bundled. */
  mode: 'image' | 'archive' | 'copy';
  imageQuality?: number;
  imageFormat?: 'webp' | 'avif' | 'keep';
  archiveLevel?: number;
}

export interface HistoryEntry {
  id: number;
  fileName: string;
  originalSize: number;
  compressedSize: number;
  savedPercent: number;
  method: string;
  settings: string;
  date: number;
  status: 'success' | 'failure';
  error?: string;
  outputPath?: string;
}

export interface AppSettings {
  outputDirectory: string;
  defaultMode: CompressionMode;
  defaultCodec: VideoCodec;
  defaultResolution: VideoResolution;
  /** Drives the encoder thread count (see shared/cpu.ts). */
  cpuUsage: 'low' | 'medium' | 'high';
  maxConcurrentJobs: number;
  autoOpenOutput: boolean;
}

export interface DashboardStats {
  totalFilesCompressed: number;
  totalSpaceSaved: number;
  recentFiles: HistoryEntry[];
}
