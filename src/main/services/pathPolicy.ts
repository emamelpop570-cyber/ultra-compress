/**
 * Path policy for the IPC surface.
 *
 * The renderer is not trusted: a compromised renderer must not be able to launch an
 * arbitrary executable through shell.openPath, or point the compressor at a system
 * folder. Every path that crosses IPC is checked here, against a policy the main
 * process builds from what it actually knows:
 *
 *  - `outputDirectory`  the folder the app is currently configured to write into
 *  - `knownFiles`       files the app produced or was asked to process (job table,
 *                       history table)
 *  - `restrictedRoots`  the app's own install dir and data dir (never a valid output)
 *  - `systemRoots`      OS directories (never a valid output)
 *
 * The functions are pure apart from `realpathSync` (used to stop symlink escapes), so
 * they can be unit tested without Electron.
 */
import { dirname, isAbsolute, resolve, sep } from 'path';
import { existsSync, realpathSync } from 'fs';

export interface PathPolicy {
  outputDirectory: string;
  knownFiles: string[];
  restrictedRoots: string[];
  systemRoots: string[];
}

const IS_WIN = process.platform === 'win32';

/** Comparison form: absolute, no trailing separator, case-folded on Windows. */
function comparable(p: string): string {
  const r = resolve(p);
  const trimmed = r.length > 1 && r.endsWith(sep) ? r.slice(0, -1) : r;
  return IS_WIN ? trimmed.toLowerCase() : trimmed;
}

/** True when `candidate` is `root` or sits below it (segment-aware, no prefix tricks). */
export function isSameOrInside(candidate: string, root: string): boolean {
  if (!root) return false;
  const c = comparable(candidate);
  const r = comparable(root);
  if (!r) return false;
  return c === r || c.startsWith(r.endsWith(sep) ? r : r + sep);
}

/**
 * Absolute path with every existing symlink resolved, including for a path that does
 * not exist yet (its nearest existing ancestor is resolved). This is what stops
 * `/tmp/link-to-etc/passwd` from passing a check that only looks at the string.
 */
export function canonicalPath(p: string): string {
  let current = resolve(p);
  const tail: string[] = [];
  for (let depth = 0; depth < 64; depth++) {
    if (existsSync(current)) {
      let real = current;
      try { real = realpathSync(current); } catch { /* keep the unresolved path */ }
      return tail.length > 0 ? resolve(real, ...tail.reverse()) : real;
    }
    const parent = dirname(current);
    if (parent === current) return resolve(p);
    const segment = current.slice(parent.length).replace(/^[\\/]+/, '');
    if (segment) tail.push(segment);
    current = parent;
  }
  return resolve(p);
}

function assertAbsoluteString(p: unknown, what: string): string {
  if (typeof p !== 'string' || p.trim() === '')
    throw new Error(`${what} must be a non-empty path`);
  if (p.includes('\0')) throw new Error(`${what} contains a null byte`);
  if (!isAbsolute(p)) throw new Error(`${what} must be an absolute path: ${p}`);
  return p;
}

/**
 * A path the renderer may hand to shell.openPath / shell.showItemInFolder.
 * Allowed: anything inside the current output folder, and any file the app produced
 * (or was told to process) plus the folder that contains it. Everything else is
 * refused, because opening it would let a compromised renderer run a program.
 */
export function checkOpenablePath(path: unknown, policy: PathPolicy): string {
  const raw = assertAbsoluteString(path, 'Path');
  const target = canonicalPath(raw);

  if (policy.outputDirectory) {
    const outDir = canonicalPath(policy.outputDirectory);
    if (isSameOrInside(target, outDir)) return target;
  }

  for (const known of policy.knownFiles) {
    if (!known || !isAbsolute(known)) continue;
    const knownPath = canonicalPath(known);
    if (target === knownPath) return target;
    if (target === canonicalPath(dirname(knownPath))) return target;
  }

  throw new Error(
    `Refusing to open ${raw}: it is not inside this app's output folder and is not a file this app produced.`
  );
}

/**
 * The output folder for a new job: absolute, not the filesystem root, not inside the
 * app's own installation or data folder, and not a system directory.
 */
export function checkOutputDirectory(path: unknown, policy: PathPolicy): string {
  const raw = assertAbsoluteString(path, 'Output folder');
  const target = canonicalPath(raw);

  if (dirname(target) === target)
    throw new Error(`Refusing to use ${raw} as the output folder: choose a folder inside it.`);

  for (const restricted of policy.restrictedRoots) {
    if (!restricted || !isAbsolute(restricted)) continue;
    if (isSameOrInside(target, canonicalPath(restricted)))
      throw new Error(
        `Refusing to write into ${raw}: it is inside the app's own installation or data folder. Choose another folder.`
      );
  }

  for (const systemRoot of policy.systemRoots) {
    if (!systemRoot || !isAbsolute(systemRoot)) continue;
    if (isSameOrInside(target, canonicalPath(systemRoot)))
      throw new Error(
        `Refusing to write into ${raw}: it is a system folder. Choose a normal folder such as your Videos folder.`
      );
  }

  return target;
}

/** Default system directories for the current platform. */
export function defaultSystemRoots(platform: NodeJS.Platform = process.platform): string[] {
  if (platform === 'win32') {
    const env = process.env;
    return [
      env.SystemRoot,
      env.windir,
      env.ProgramFiles,
      env['ProgramFiles(x86)'],
      env.ProgramData
    ].filter((v): v is string => typeof v === 'string' && v.length > 0);
  }
  if (platform === 'darwin') {
    return ['/System', '/Library', '/bin', '/sbin', '/usr', '/etc', '/var', '/private/etc', '/private/var'];
  }
  return ['/bin', '/sbin', '/usr', '/etc', '/lib', '/lib32', '/lib64', '/boot', '/dev', '/proc', '/sys', '/var', '/root'];
}
