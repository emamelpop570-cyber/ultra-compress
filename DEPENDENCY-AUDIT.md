# DEPENDENCY AUDIT — ULTRA COMPRESS 1.0.0 (final patch)

Command: `npm audit --json` and `npm audit --omit=dev --json`, run on this tree with
npm 10.9.9 against `package-lock.json` as delivered.

## Headline

| Scope | Critical | High | Moderate | Low | Total |
|-------|----------|------|----------|-----|-------|
| All dependencies | 3 | 1 | 19 | 0 | **23** |
| Production dependencies only (`--omit=dev`) | 0 | 0 | 5 | 0 | **5** |

**Every critical and every high advisory is in a development/build dependency.** The five
that reach production are all moderate, all in the `archiver` family, and none of them is in
a code path this app uses on untrusted input.

## Production dependencies (5 moderate)

| Package | Severity | Direct? | Range | Reached through | What it actually does here |
|---------|----------|---------|-------|-----------------|----------------------------|
| `archiver` | moderate | yes (dependency) | 7.0.0 – 7.0.1 | direct | Creates the ZIP for "archive" mode |
| `archiver-utils` | moderate | no | >= 5.0.1 | archiver | File collection for the archive |
| `zip-stream` | moderate | no | 6.0.0 – 6.0.1 | archiver | ZIP entry writer |
| `glob` | moderate | no | <= 14.0.5 | archiver-utils | Glob matching of the files to add |
| `minimatch` | moderate | no | 7.0.0 – 11.0.7 | glob | Pattern matching |

Advisories behind them (the ones that make these packages "moderate"):

- `GHSA-3g3m-2fjr-6pw4` — Glob: `AbortSignal` cancellation bypass allows post-timeout
  filesystem traversal.
- `GHSA-c6wh-w8c3-cv3g` — Glob: absolute `ignore` pattern silently bypassed when the root
  path contains braces.
- `GHSA-c859-jr93-m5j4` — minimatch: `minimatch.escape()` output matches more or less than
  the literal input.
- `GHSA-g3hv-75wg-m249` — minimatch: denial of service via globparts amplification.

**Why they are not fixed:** there is no patched version inside the majors that `archiver`
7.0.1 supports. `archiver` itself is at its latest release (7.0.1); moving `glob`/`minimatch`
past the advisory range means `glob` 14.0.6+ and `minimatch` 11.0.8+, which are major jumps
that `archiver-utils` 5 does not declare. The only "fix" npm offers is downgrading
`electron-builder` to 24.13.3, which is a **major downgrade** of the packaging toolchain and
would break the Electron 45 build.

**Risk assessment, and why it is accepted:** the app only ever *creates* a ZIP from files the
user explicitly selected in a native file dialog. It never **extracts** an archive, never
accepts a pattern or a path from a document, and never runs an archive through glob with an
attacker-supplied `ignore` list. The three realistic attack shapes in those advisories
(cancellation bypass during a long traversal, a brace-containing root, pattern
amplification from an untrusted pattern) require an attacker to control the pattern or the
root path, which the user owns here. Residual risk: low. Revisit when `archiver` 8 ships with
updated `glob`/`minimatch`.

## Development and build dependencies (18: 3 critical, 1 high, 14 moderate)

| Package | Severity | Direct? | Fix available | Why it is not applied |
|---------|----------|---------|---------------|-----------------------|
| `vitest` | critical | yes (dev) | vitest >= 4.1.12 (major) | Vitest 4 requires Vite 6/7 and Node 20+; the project is on Vitest 2 + Vite 5 + electron-vite 2. A major bump of the whole test toolchain is not a patch-round change, and it would have to be re-verified end to end. The advisories (`GHSA-5xrq-8626-4rwp`, `GHSA-qxg6-89mg-rqv8`, `GHSA-82fw-gwwq-j7x9`) concern the Vitest **UI server** and manual mock registration — neither is used: tests run headless with `vitest run`, no UI server is started. |
| `vite` | critical | yes (dev) | vite >= 6.4.6 (major) | Vite is the dev server/bundler for the renderer. The critical advisory (`GHSA-p4f5-76q4-ffq7`) is "network-exposed development server permits RCE": it needs `--host` to expose the dev server to the network. `electron-vite dev` is used locally only, never with `--host`. Bumping Vite 5 → 6 is a major change to the build toolchain (and electron-vite 2 pins Vite 5). |
| `tinypool` | critical | no | tinypool >= 2.1.2 | Pulled in by Vitest 2. Prototype-pollution gadget in worker options: reachable only by code that already runs in the test process. Fixed only by the Vitest major. |
| `tar` | high | no | tar >= 8.0.2 (major) | Comes from `electron-builder`'s dependency chain (used to unpack build tools). Many advisories (symlink containment, PAX parsing, DoS on crafted archives). Exploitation requires feeding a malicious tar to the **build** tooling, not to the app. The fix is `electron-builder` 27 (alpha at the time of writing). |
| `electron-builder`, `app-builder-lib`, `dmg-builder`, `electron-builder-squirrel-windows`, `electron-winstaller`, `@electron/asar`, `@electron/universal`, `@vitest/mocker`, `electron-vite`, `esbuild`, `vite-node`, `rimraf`, `semver`, `temp`, `glob`, `minimatch` | moderate | mixed | several require majors | Same reasoning: build-time only. `esbuild`'s dev-server advisory needs the dev server to be reachable from a browser; `electron-vite` <= 3.0.0 is affected and 4.x is a major. |

**No blind `npm audit fix --force` was run.** That command's own suggested "fix" is to
downgrade `electron-builder` to 24.13.3 and to move `vite`/`vitest` to majors the project is
not built against — it would trade a build-time advisory for a broken build.

## What was verified after the audit

`archiver`, `better-sqlite3`, Electron and electron-builder were all exercised on this tree
after the audit, unchanged from the Release Candidate versions:

- `archiver` — the archive tests in `file-compress.integration` / `formats.integration` create
  real ZIPs and read them back (44 tests in batch B, all passing).
- `better-sqlite3` 13.2.0 — rebuilt for Node 22, then used by the history and reservation
  suites (SQLite open, write, checkpoint, close) — all passing.
- `electron` 45.8.2 — `npx electron --version` reports `v45.8.2`.
- `electron-builder` 26.18.0 — resolved and invoked by the packaging config; the Windows
  target cannot be produced here (see `WINDOWS-TEST-GUIDE.md`).

## Honest statement

The project is **not** vulnerability-free. npm's warning list is shorter than the real risk
list in one direction and longer in another: 18 of the 23 advisories are in tools that never
ship inside the app, and the 5 that do ship are moderate, in the ZIP-creation path, and
currently have no compatible fix. Both facts are recorded here rather than hidden behind
"0 vulnerabilities" after a forced downgrade.
