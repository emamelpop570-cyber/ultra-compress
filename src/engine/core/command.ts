import { Plan } from './types';
import { PRESET } from './calc';

export interface ArgsOpts { input: string; output: string; pass?: 1 | 2; passLog?: string; threads?: number; nullSink?: string; }

/**
 * Encoder names.
 * AV1 uses libaom-av1, not libsvtav1: the bundled ffmpeg-static build has no libsvtav1
 * (checked with `ffmpeg -encoders`), and libaom is the AV1 encoder it does ship.
 */
const ENC = { h264: 'libx264', h265: 'libx265', av1: 'libaom-av1' } as const;

/** Pure: builds an argv array (never a shell string, so no injection surface). */
export function buildFfmpegArgs(p: Plan, o: ArgsOpts): string[] {
  const a = ['-hide_banner', '-nostdin', '-y', '-progress', 'pipe:1', '-nostats', '-i', o.input, '-map', '0:v:0'];
  if (!p.removeAudio) a.push('-map', '0:a:0?');
  a.push('-map_metadata', '0', '-sn', '-dn');
  const vf: string[] = [];
  // ffmpeg auto-rotates by default: it applies the input's display matrix before the
  // filter chain and drops it from the output, so `scale` receives upright frames and
  // the planned dimensions are the ones the viewer sees. The planner swaps the coded
  // dimensions for sideways sources (see parseFfprobe), which is what keeps a portrait
  // phone clip portrait instead of stretching it into the coded landscape frame.
  vf.push(`scale=${p.width}:${p.height}:flags=lanczos`);
  a.push('-vf', vf.join(','), '-r', String(p.fps), '-pix_fmt', 'yuv420p', '-c:v', ENC[p.codec]);
  // libaom-av1 takes -cpu-used and -row-mt; it rejects -preset.
  if (p.codec === 'av1') a.push('-cpu-used', PRESET.av1[p.mode], '-row-mt', '1');
  else a.push('-preset', PRESET[p.codec][p.mode]);
  if (p.codec === 'h265') a.push('-tag:v', 'hvc1');
  if (p.crf != null) a.push('-crf', String(p.crf), ...(p.codec === 'av1' ? ['-b:v', '0'] : []));
  else {
    const k = p.videoKbps!;
    a.push('-b:v', `${k}k`, '-maxrate', `${Math.round(k * 1.5)}k`, '-bufsize', `${k * 2}k`);
    if (o.pass && p.codec === 'h264') a.push('-pass', String(o.pass), '-passlogfile', o.passLog!);
    if (o.pass && p.codec === 'h265') a.push('-x265-params', `pass=${o.pass}:stats=${o.passLog}:log-level=error`);
  }
  if (o.threads) a.push('-threads', String(o.threads));
  if (o.pass === 1) a.push('-an', '-f', 'null', o.nullSink ?? '/dev/null');
  else {
    if (p.removeAudio) a.push('-an'); else a.push('-c:a', 'aac', '-b:a', `${p.audioKbps}k`, '-ac', '2');
    a.push('-movflags', '+faststart', '-f', 'mp4', o.output);
  }
  return a;
}
