import { spawn } from 'child_process';
import { MediaInfo, MediaProbe, TranscodeRunner, ProgressParser, parseFfprobe } from '../core';
import type { ChildTracker } from './children';
export class CancelledError extends Error { constructor() { super('Cancelled'); } }

/** Kills a child process the moment the signal aborts; resolves with its stdout. */
function runCollect(
  bin: string, args: string[], signal?: AbortSignal, tracker?: ChildTracker, label = 'ffprobe'
): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    if (signal?.aborted) return reject(new CancelledError());
    const p = spawn(bin, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    // Registered so quit can be sure no probe outlives the app (see children.ts).
    tracker?.track(p, label);
    let out = '';
    let err = '';
    let cancelled = false;
    p.stdout.on('data', (d) => { out += d.toString(); });
    p.stderr.on('data', (d) => { err = (err + d.toString()).slice(-4000); });
    const onAbort = () => { cancelled = true; p.kill('SIGKILL'); };
    signal?.addEventListener('abort', onAbort, { once: true });
    p.on('error', (e) => { signal?.removeEventListener('abort', onAbort); reject(e); });
    p.on('close', (code) => {
      signal?.removeEventListener('abort', onAbort);
      if (cancelled) return reject(new CancelledError());
      if (code === 0) return resolve(out);
      reject(new Error(`ffprobe exited with ${code}: ${err.trim().slice(0, 300)}`));
    });
  });
}

/**
 * ffprobe adapter. Cancellable: an aborted signal kills the probe process, so a job
 * cancelled while it is still analysing does not leave a probe running.
 */
export class NodeProbe implements MediaProbe {
  constructor(private ffprobe = 'ffprobe', private tracker?: ChildTracker) {}
  async probe(path: string, opts: { signal?: AbortSignal } = {}): Promise<MediaInfo> {
    let out: string;
    try {
      out = await runCollect(
        this.ffprobe,
        ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', path],
        opts.signal,
        this.tracker,
        'ffprobe'
      );
    } catch (e: any) {
      if (e instanceof CancelledError) throw e;
      throw new Error(`Cannot read file (corrupted or unsupported): ${String(e?.message ?? e).slice(0, 300)}`);
    }
    let json: any;
    try { json = JSON.parse(out); }
    catch { throw new Error('Cannot read file: ffprobe returned unreadable output.'); }
    return parseFfprobe(path, json);
  }
}

/** Runs ffmpeg as a child process: no shell, streamed progress, kill on abort. */
export class NodeRunner implements TranscodeRunner {
  constructor(private ffmpeg = 'ffmpeg', private tracker?: ChildTracker) {}
  run(args: string[], o: { durationSec: number; onProgress?: (f: number) => void; signal?: AbortSignal }) {
    return new Promise<void>((resolve, reject) => {
      if (o.signal?.aborted) return reject(new CancelledError());
      const p = spawn(this.ffmpeg, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      this.tracker?.track(p, 'ffmpeg');
      const parser = new ProgressParser(); let tail = ''; let cancelled = false;
      p.stdout.on('data', (d) => { for (const e of parser.feed(d.toString())) o.onProgress?.(Math.min(1, e.outTimeSec / o.durationSec)); });
      p.stderr.on('data', (d) => { tail = (tail + d).slice(-4000); });
      const onAbort = () => { cancelled = true; p.kill('SIGKILL'); };
      o.signal?.addEventListener('abort', onAbort, { once: true });
      p.on('error', (e) => { o.signal?.removeEventListener('abort', onAbort); reject(e); });
      p.on('close', (code) => {
        o.signal?.removeEventListener('abort', onAbort);
        if (cancelled) reject(new CancelledError());
        else if (code === 0) resolve(); else reject(new Error(`ffmpeg exited with ${code}: ${tail.trim().split('\n').slice(-3).join(' ')}`));
      });
    });
  }
}
