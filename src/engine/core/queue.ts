export type JobState = 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
export interface JobCtx { signal: AbortSignal; progress(f: number): void; }
export interface QueueEvent { id: string; state: JobState; progress?: number; error?: string; }
interface Job { id: string; state: JobState; run: (c: JobCtx) => Promise<unknown>; ac: AbortController; settle: (e: { state: JobState; result?: unknown; error?: string }) => void; }
/** Platform-free job queue. Pause stops new jobs starting; running jobs finish (OS-level suspend is a platform concern). */
export class JobQueue {
  private jobs = new Map<string, Job>(); private running = 0; private paused = false;
  constructor(private concurrency: number, private on: (e: QueueEvent) => void = () => {}) {}
  add(id: string, run: Job['run']) {
    if (this.jobs.has(id)) throw new Error(`Duplicate job ${id}`);
    return new Promise<{ state: JobState; result?: unknown; error?: string }>((settle) => {
      this.jobs.set(id, { id, state: 'queued', run, ac: new AbortController(), settle });
      this.on({ id, state: 'queued' }); this.pump();
    });
  }
  setConcurrency(n: number) { this.concurrency = Math.max(1, n); this.pump(); }
  pause() { this.paused = true; } resume() { this.paused = false; this.pump(); }
  cancel(id: string) {
    const j = this.jobs.get(id); if (!j) return;
    if (j.state === 'queued') this.finish(j, 'cancelled'); else if (j.state === 'running') j.ac.abort();
  }
  cancelAll() { for (const id of [...this.jobs.keys()]) this.cancel(id); }
  private finish(j: Job, state: JobState, extra: { result?: unknown; error?: string } = {}) {
    j.state = state; this.jobs.delete(j.id); this.on({ id: j.id, state, error: extra.error }); j.settle({ state, ...extra });
  }
  private pump() {
    if (this.paused) return;
    for (const j of this.jobs.values()) {
      if (this.running >= this.concurrency) break;
      if (j.state !== 'queued') continue;
      j.state = 'running'; this.running++; this.on({ id: j.id, state: 'running' });
      j.run({ signal: j.ac.signal, progress: (f) => this.on({ id: j.id, state: 'running', progress: f }) })
        .then((r) => this.finish(j, 'done', { result: r }),
              (e) => this.finish(j, j.ac.signal.aborted ? 'cancelled' : 'failed', { error: String(e?.message ?? e) }))
        .finally(() => { this.running--; this.pump(); });
    }
  }
}
