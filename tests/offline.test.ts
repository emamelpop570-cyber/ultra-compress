/**
 * Offline-first (spec item 10): the app must not depend on the network at runtime.
 * Checked against the real source tree, and against the real build output when a build
 * exists (the check is reported as skipped, never as passed, when it does not).
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, readdirSync, statSync } from 'fs';
import { join, extname } from 'path';

const ROOT = join(__dirname, '..');
const TEXT = new Set(['.ts', '.tsx', '.css', '.html', '.json']);

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (TEXT.has(extname(full))) out.push(full);
  }
  return out;
}

const REMOTE = /https?:\/\/(?!localhost|127\.0\.0\.1)/;

describe('source tree', () => {
  it('the renderer and shared code reference no remote origin', () => {
    const files = [...walk(join(ROOT, 'src', 'renderer')), ...walk(join(ROOT, 'src', 'shared'))];
    expect(files.length).toBeGreaterThan(10);
    const offenders: string[] = [];
    for (const f of files) {
      const text = readFileSync(f, 'utf-8');
      if (REMOTE.test(text)) offenders.push(f);
    }
    expect(offenders).toEqual([]);
  });

  it('the stylesheet loads no remote font or import', () => {
    const css = readFileSync(join(ROOT, 'src', 'renderer', 'styles', 'index.css'), 'utf-8');
    expect(css).not.toMatch(/@import\s+url\(\s*['"]?https?:/i);
    expect(css).not.toMatch(/url\(\s*['"]?https?:/i);
  });

  it('the renderer makes no network calls', () => {
    for (const f of walk(join(ROOT, 'src', 'renderer'))) {
      const text = readFileSync(f, 'utf-8');
      expect(/\bfetch\s*\(/.test(text), f).toBe(false);
      expect(/XMLHttpRequest|WebSocket|EventSource/.test(text), f).toBe(false);
    }
  });

  it('fonts come from the platform, not from a download', () => {
    const cfg = readFileSync(join(ROOT, 'tailwind.config.js'), 'utf-8');
    expect(cfg).toMatch(/Segoe UI|system-ui/);
    expect(cfg).not.toMatch(/fonts\.googleapis|fonts\.gstatic/);
  });
});

describe('build output', () => {
  const outDir = join(ROOT, 'out', 'renderer');
  const built = existsSync(outDir);

  it.skipIf(!built)('the built bundle references no remote origin', () => {
    const files = walk(outDir).filter((f) => /\.(js|css|html)$/.test(f));
    expect(files.length).toBeGreaterThan(0);
    const offenders: string[] = [];
    for (const f of files) {
      let text = readFileSync(f, 'utf-8');
      // CSS comments carry documentation links (Tailwind's preflight notes); they are
      // text, never fetched. Only real loads count: url(...) and @import.
      if (f.endsWith('.css')) {
        text = text.replace(/\/\*[\s\S]*?\*\//g, '');
        if (/@import\s+(url\()?\s*['"]?https?:/i.test(text)) offenders.push(f + ' (@import)');
        if (/url\(\s*['"]?https?:/i.test(text)) offenders.push(f + ' (url)');
        continue;
      }
      if (/https?:\/\/(?!localhost|127\.0\.0\.1|www\.w3\.org)/.test(text)) offenders.push(f);
    }
    expect(offenders).toEqual([]);
  });

  it.skipIf(!built)('the built index.html carries the CSP meta tag', () => {
    const html = readFileSync(join(outDir, 'index.html'), 'utf-8');
    expect(html).toContain('http-equiv="Content-Security-Policy"');
    expect(html).toContain("default-src 'none'");
  });
});
