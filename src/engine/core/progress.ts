export interface ProgressEvent { outTimeSec: number; speed: string; done: boolean; }
/** Parses `ffmpeg -progress pipe:1` key=value blocks; tolerant of chunk boundaries. */
export class ProgressParser {
  private buf = ''; private cur: Record<string, string> = {};
  feed(chunk: string): ProgressEvent[] {
    const out: ProgressEvent[] = [];
    this.buf += chunk;
    const lines = this.buf.split(/\r?\n/); this.buf = lines.pop() ?? '';
    for (const l of lines) {
      const i = l.indexOf('='); if (i < 0) continue;
      const k = l.slice(0, i).trim(), v = l.slice(i + 1).trim();
      this.cur[k] = v;
      if (k === 'progress') {
        const us = Number(this.cur['out_time_us'] ?? this.cur['out_time_ms']);
        out.push({ outTimeSec: Number.isFinite(us) && us > 0 ? us / 1e6 : 0, speed: this.cur['speed'] ?? '', done: v === 'end' });
        this.cur = {};
      }
    }
    return out;
  }
}
