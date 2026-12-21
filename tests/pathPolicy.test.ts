/**
 * Path policy tests: the renderer must not be able to open an arbitrary program or
 * point a job at a system folder.
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import {
  canonicalPath, checkOpenablePath, checkOutputDirectory, defaultSystemRoots,
  isSameOrInside, type PathPolicy
} from '../src/main/services/pathPolicy';

const root = mkdtempSync(join(tmpdir(), 'ucpolicy-'));
const outputDir = join(root, 'out');
const produced = join(outputDir, 'clip_compressed.mp4');
const sourceFile = join(root, 'source.mp4');
const appRoot = join(root, 'app-install');
const dataDir = join(root, 'app-data');

mkdirSync(outputDir, { recursive: true });
mkdirSync(appRoot, { recursive: true });
mkdirSync(dataDir, { recursive: true });
writeFileSync(produced, 'x');
writeFileSync(sourceFile, 'x');

const policy: PathPolicy = {
  outputDirectory: outputDir,
  knownFiles: [produced, sourceFile],
  restrictedRoots: [appRoot, dataDir],
  systemRoots: defaultSystemRoots()
};

afterAll(() => { rmSync(root, { recursive: true, force: true }); });

describe('checkOpenablePath — what the app may open', () => {
  it('accepts a file inside the output folder', () => {
    expect(checkOpenablePath(produced, policy)).toBe(canonicalPath(produced));
  });

  it('accepts the output folder itself', () => {
    expect(checkOpenablePath(outputDir, policy)).toBe(canonicalPath(outputDir));
  });

  it('accepts a file the app produced even outside the current output folder', () => {
    const other: PathPolicy = { ...policy, outputDirectory: join(root, 'elsewhere') };
    expect(checkOpenablePath(produced, other)).toBe(canonicalPath(produced));
    // ...and the folder that contains it, which "Show in folder" needs
    expect(checkOpenablePath(outputDir, other)).toBe(canonicalPath(outputDir));
  });

  it('rejects an arbitrary executable', () => {
    const exe = process.platform === 'win32'
      ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe')
      : '/usr/bin/env';
    expect(() => checkOpenablePath(exe, policy)).toThrow(/Refusing to open/);
  });

  it('rejects a path outside the app output that the app never produced', () => {
    expect(() => checkOpenablePath(join(root, 'stranger.exe'), policy))
      .toThrow(/Refusing to open/);
  });

  it('rejects a prefix trick that only looks like it is inside the output folder', () => {
    const sibling = `${outputDir}-evil`;
    mkdirSync(sibling, { recursive: true });
    expect(() => checkOpenablePath(join(sibling, 'evil.exe'), policy)).toThrow(/Refusing/);
  });

  it('rejects a relative path, an empty path and a null byte', () => {
    expect(() => checkOpenablePath('clip.mp4', policy)).toThrow(/absolute/);
    expect(() => checkOpenablePath('', policy)).toThrow(/non-empty/);
    expect(() => checkOpenablePath(`${produced}\0.mp4`, policy)).toThrow(/null byte/);
    expect(() => checkOpenablePath(42, policy)).toThrow(/non-empty/);
  });

  it('rejects a symlink that points out of the output folder', () => {
    const link = join(outputDir, 'link.mp4');
    try {
      symlinkSync('/usr/bin/env', link);
    } catch {
      return; // symlinks unavailable on this machine (Windows without privilege)
    }
    expect(() => checkOpenablePath(link, policy)).toThrow(/Refusing/);
  });
});

describe('checkOutputDirectory — where a job may write', () => {
  it('accepts a normal folder and creates the canonical form', () => {
    const target = join(root, 'renders');
    expect(checkOutputDirectory(target, policy)).toBe(canonicalPath(target));
  });

  it('rejects a relative path and the filesystem root', () => {
    expect(() => checkOutputDirectory('renders', policy)).toThrow(/absolute/);
    const fsRoot = resolve('/');
    expect(() => checkOutputDirectory(fsRoot, policy)).toThrow(/Refusing/);
  });

  it('rejects the app install folder and its data folder', () => {
    expect(() => checkOutputDirectory(join(appRoot, 'out'), policy)).toThrow(/installation or data/);
    expect(() => checkOutputDirectory(dataDir, policy)).toThrow(/installation or data/);
  });

  it('rejects a system folder', () => {
    const sys = defaultSystemRoots()[0];
    if (!sys) return;
    expect(() => checkOutputDirectory(join(sys, 'ultra-out'), policy)).toThrow(/system folder/);
  });

  it('accepts a folder that merely shares a prefix with a restricted one', () => {
    const lookalike = `${appRoot}-exports`;
    mkdirSync(lookalike, { recursive: true });
    expect(checkOutputDirectory(lookalike, policy)).toBe(canonicalPath(lookalike));
  });
});

describe('isSameOrInside', () => {
  it('is segment-aware, not string-prefix based', () => {
    expect(isSameOrInside('/a/b/c', '/a/b')).toBe(true);
    expect(isSameOrInside('/a/b', '/a/b')).toBe(true);
    expect(isSameOrInside('/a/bc', '/a/b')).toBe(false);
    expect(isSameOrInside('/a/b', '/a/b/c')).toBe(false);
  });
});

describe('defaultSystemRoots', () => {
  it('returns absolute directories for the current platform', () => {
    const roots = defaultSystemRoots();
    expect(Array.isArray(roots)).toBe(true);
    for (const r of roots) expect(r.startsWith('/') || /^[A-Za-z]:/.test(r)).toBe(true);
  });
});
