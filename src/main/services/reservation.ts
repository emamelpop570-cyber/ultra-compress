/**
 * Output path reservation.
 *
 * Two jobs that both want "clip_compressed.mp4" must never write to the same file, and
 * a file that already exists must never be overwritten without the user asking for it.
 * Checking `existsSync` before encoding is a race: with concurrent jobs both checks can
 * pass before either file is created.
 *
 * So a name is claimed the only way a filesystem can claim one atomically: by creating
 * the file itself with O_EXCL (`'wx'`). A second job asking for the same name gets
 * EEXIST and moves to the next candidate. The claimed file is a 0-byte placeholder that
 * the encoder later replaces; `release()` removes it again if nothing was written.
 *
 * Pure Node, no Electron, so it is unit tested directly.
 */
import { closeSync, existsSync, mkdirSync, openSync, statSync, unlinkSync } from 'fs';
import { extname, join, resolve } from 'path';

export class OutputReservations {
  /** resolved path -> whether real bytes were written there by the owning job */
  private claimed = new Map<string, boolean>();

  constructor(private maxCandidates = 1000) {}

  /**
   * Claim a free path in `dir` for `stem` + `ext`. Never returns an existing file's
   * path and never returns a path another live reservation holds.
   */
  reserve(dir: string, stem: string, ext: string): string {
    mkdirSync(dir, { recursive: true });
    const cleanStem = stem || 'output';
    const cleanExt = ext.startsWith('.') ? ext : ext ? `.${ext}` : '';
    for (let i = 0; i < this.maxCandidates; i++) {
      const name = i === 0 ? `${cleanStem}${cleanExt}` : `${cleanStem}_${i}${cleanExt}`;
      const candidate = resolve(join(dir, name));
      if (this.claimed.has(candidate)) continue;
      try {
        closeSync(openSync(candidate, 'wx'));
        this.claimed.set(candidate, false);
        return candidate;
      } catch (err: any) {
        if (err?.code === 'EEXIST') continue;
        throw new Error(`Cannot create the output file in ${dir}: ${err?.message ?? err}`);
      }
    }
    throw new Error(`Could not find a free output name for ${cleanStem}${cleanExt} in ${dir}`);
  }

  /** Reserve a specific desired path (used by tests and by callers that already chose one). */
  reservePath(desired: string): string {
    const target = resolve(desired);
    if (this.claimed.has(target)) throw new Error(`Output path already reserved: ${desired}`);
    const dir = target.slice(0, target.length - extname(target).length);
    return this.reserve(
      // dirname without importing path again
      target.includes('/') || target.includes('\\')
        ? target.slice(0, Math.max(target.lastIndexOf('/'), target.lastIndexOf('\\')))
        : '.',
      // stem: file name without extension
      dir.slice(Math.max(dir.lastIndexOf('/'), dir.lastIndexOf('\\')) + 1),
      extname(target)
    );
  }

  /** The owning job really wrote bytes here, so releasing must keep the file. */
  markWritten(path: string): void {
    const key = resolve(path);
    if (this.claimed.has(key)) this.claimed.set(key, true);
  }

  isReserved(path: string): boolean {
    return this.claimed.has(resolve(path));
  }

  /**
   * Give the name back. A placeholder that never received bytes is deleted so the user
   * does not find empty files next to a cancelled or failed job; a written output is
   * kept. Returns true when the path was held by this registry.
   */
  release(path: string, opts: { deleteEmpty?: boolean } = {}): boolean {
    const key = resolve(path);
    if (!this.claimed.has(key)) return false;
    const written = this.claimed.get(key) === true;
    this.claimed.delete(key);
    if (written || opts.deleteEmpty === false) return true;
    try {
      if (existsSync(key) && statSync(key).size === 0) unlinkSync(key);
    } catch { /* the encoder may already have replaced it */ }
    return true;
  }

  /**
   * Force-delete a partial output the owning job left behind.
   *
   * Shutdown passes `force: true`: a job killed mid-copy can leave a non-empty file at
   * the reserved path, and the path only ever existed because we created it, so removing
   * it cannot destroy anything the user had.
   */
  discard(path: string, opts: { force?: boolean } = {}): boolean {
    const key = resolve(path);
    this.claimed.delete(key);
    try {
      if (!existsSync(key)) return false;
      if (!opts.force && statSync(key).size !== 0) return false;
      unlinkSync(key);
      return true;
    } catch {
      return false;
    }
  }

  /** Release every claim, deleting placeholders (and, with `force`, partial outputs). */
  releaseAll(opts: { force?: boolean } = {}): { released: number; removed: number } {
    const paths = this.paths();
    let removed = 0;
    for (const p of paths) if (this.discard(p, opts)) removed++;
    return { released: paths.length, removed };
  }

  get size(): number {
    return this.claimed.size;
  }

  paths(): string[] {
    return Array.from(this.claimed.keys());
  }
}
