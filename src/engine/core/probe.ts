import { MediaInfo } from './types';
const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
export function parseRate(r?: string): number {
  if (!r) return 0; const [a, b] = r.split('/').map(Number);
  return b ? a / b : num(a);
}

/**
 * Display rotation of a video stream, normalised to 0/90/180/270.
 *
 * ffprobe puts it in `side_data_list[].rotation` (a display matrix, the modern way) or,
 * for older files, in `tags.rotate`. The sign convention differs between ffmpeg versions
 * and between the two places, so only the magnitude matters here: a quarter turn either
 * way means the stored frame is sideways and its width and height must be swapped.
 */
export function parseRotation(stream: any): number {
  const side = Array.isArray(stream?.side_data_list)
    ? stream.side_data_list.find((s: any) => s && typeof s.rotation === 'number')
    : undefined;
  const raw = side ? Number(side.rotation) : Number(stream?.tags?.rotate ?? 0);
  if (!Number.isFinite(raw) || raw === 0) return 0;
  const quarter = Math.round(Math.abs(raw) / 90) * 90;
  return ((quarter % 360) + 360) % 360;
}
/** Pure parser for `ffprobe -print_format json -show_format -show_streams`. */
export function parseFfprobe(path: string, j: any): MediaInfo {
  const streams: any[] = j?.streams ?? [];
  const v = streams.find((s) => s.codec_type === 'video' && s.disposition?.attached_pic !== 1);
  if (!v) throw new Error('No video stream found: the file is corrupted or not a video.');
  const audio = streams.filter((s) => s.codec_type === 'audio');
  const f = j.format ?? {};
  const duration = num(f.duration) || num(v.duration);
  if (!(duration > 0)) throw new Error('Could not determine the duration of the file.');
  // A phone video stores a landscape frame plus a rotation matrix. Everything downstream
  // (scaling, target-size math, output verification) works on what the viewer sees, so
  // the coded dimensions are swapped here once instead of in every caller.
  const rotation = parseRotation(v);
  const sideways = rotation === 90 || rotation === 270;
  const codedW = num(v.width);
  const codedH = num(v.height);
  return { path, sizeBytes: num(f.size), durationSec: duration,
    width: sideways ? codedH : codedW, height: sideways ? codedW : codedH,
    fps: parseRate(v.avg_frame_rate) || parseRate(v.r_frame_rate), videoCodec: v.codec_name ?? 'unknown',
    videoBitrate: num(v.bit_rate), formatBitrate: num(f.bit_rate), audioStreams: audio.length,
    audioCodec: audio[0]?.codec_name, audioBitrate: num(audio[0]?.bit_rate) || undefined, rotation };
}
