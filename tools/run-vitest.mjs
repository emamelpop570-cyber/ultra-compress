#!/usr/bin/env node
/**
 * Cross-platform test launcher.
 *
 * The old script was `"test:integration": "ULTRA_INTEGRATION=1 vitest run"`. That is a
 * POSIX shell assignment: cmd.exe and PowerShell treat `ULTRA_INTEGRATION=1` as the name
 * of a program, so the command failed on Windows before a single test ran.
 *
 * This launcher does the same job with no shell at all: it sets the variable in the
 * child's environment and starts vitest through `process.execPath`, so the same command
 * works in cmd.exe, PowerShell, Git Bash, and Linux/macOS shells.
 *
 * Usage:
 *   node tools/run-vitest.mjs                full suite, integration tests included
 *   node tools/run-vitest.mjs --unit         unit suite only (integration tests skip)
 *   node tools/run-vitest.mjs --integration  full suite (explicit alias of the default)
 *
 * Any other argument is passed through to vitest, e.g. `--reporter=verbose`.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);

const argv = process.argv.slice(2);
const unitOnly = argv.includes('--unit');
const passthrough = argv.filter((a) => a !== '--unit' && a !== '--integration');
const mode = unitOnly ? 'unit' : 'all';

/** Resolve vitest's CLI entry from the installed package, whatever npm layout is used. */
function vitestCli() {
  let pkgPath;
  try {
    pkgPath = require.resolve('vitest/package.json');
  } catch {
    throw new Error('vitest is not installed. Run "npm install" first.');
  }
  const dir = dirname(pkgPath);
  const candidates = [join(dir, 'vitest.mjs'), join(dir, 'dist', 'cli', 'cli.js')];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(`Cannot find vitest's CLI entry next to ${pkgPath}.`);
}

const env = { ...process.env };
if (mode === 'all') env.ULTRA_INTEGRATION = '1';
else delete env.ULTRA_INTEGRATION;

const built = existsSync(join(process.cwd(), 'out'));
console.log(`[tests] mode: ${mode === 'all' ? 'unit + integration (ULTRA_INTEGRATION=1)' : 'unit only'}`);
if (!built) {
  console.log('[tests] out/ is missing: the 2 offline checks on the built bundle will skip. Run "npm run build" to run them.');
}

const child = spawn(process.execPath, [vitestCli(), 'run', ...passthrough], {
  stdio: 'inherit',
  env,
  shell: false,
  windowsHide: true
});

child.on('error', (err) => {
  console.error(`[tests] failed to start vitest: ${err.message}`);
  process.exit(1);
});

child.on('exit', (code, signal) => {
  if (signal) {
    console.error(`[tests] vitest was terminated by ${signal}`);
    process.exit(1);
  }
  process.exit(code ?? 1);
});
