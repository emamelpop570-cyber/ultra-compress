# ULTRA COMPRESS 1.0.0 — Final release patch report

Base: `ULTRA-COMPRESS-1.0.0-RELEASE.zip` (the Release Candidate from the previous round).
This round is a patch on that tree. No rewrite, no architecture change, no feature removed.

Everything below was run on this exact tree, on Linux, with Node 22.24.0 / npm 10.9.9,
Electron 45.8.2, better-sqlite3 13.2.0, electron-builder 26.18.0, ffmpeg 8.1.3.

## 1. Windows integration-test command (fixed)

**The old command did not work on Windows.** `package.json` contained:

```
"test:integration": "ULTRA_INTEGRATION=1 vitest run"
```

`ULTRA_INTEGRATION=1 vitest run` is a POSIX shell assignment. In `cmd.exe` and in
PowerShell, `ULTRA_INTEGRATION=1` is not a variable assignment: cmd tries to run a program
called `ULTRA_INTEGRATION=1`, PowerShell tries to run the command `ULTRA_INTEGRATION=1`, and
both fail immediately. No test ran at all.

**What replaced it:** a Node launcher, `tools/run-vitest.mjs`, that sets the variable in the
child process environment and starts vitest through `process.execPath` with `shell: false`.
There is no shell syntax anywhere, so the same command works in cmd.exe, PowerShell, Git
Bash, Linux and macOS.

```json
"test":            "node tools/run-vitest.mjs",
"test:unit":       "node tools/run-vitest.mjs --unit",
"test:integration":"node tools/run-vitest.mjs --integration",
"typecheck":       "tsc --noEmit"
```

- `npm test` runs everything, integration tests included (`ULTRA_INTEGRATION=1`).
- `npm run test:integration` is the explicit alias of the same full run.
- `npm run test:unit` runs the unit suite only; the gated integration tests are reported as
  **skipped**, never as passed, and the launcher prints why.
- No test was disabled, deleted or skipped to make the command pass. `cross-env` was not
  needed, so no new dependency was added.

All three commands were executed on this tree and their real output is in `TEST-RESULTS.md`.

## 2. Graceful shutdown (rebuilt)

Old behaviour: `before-quit` cancelled the jobs, waited up to 8 s and then called
`app.exit(0)`. That path ends the process without finishing anything: an encoder that was
still running became an orphan, its temp folder stayed on disk, the reserved output file
stayed behind, and SQLite was never closed.

New, ordered teardown in `src/main/services/shutdown.ts` (`runShutdown`), driven from
`src/main/index.ts`:

1. **Refuse new jobs** and stop the queue (`JobManager.beginShutdown`).
2. **Cancel** queued and running jobs (abort signal kills the ffmpeg child).
3. **Wait** for every job to reach a terminal state (`whenIdle`, 6 s), which is when the
   child is dead, the temp dir is gone and the output reservation is released.
4. **Terminate any surviving child** (`ChildTracker.terminateAll`): SIGTERM, grace period,
   then SIGKILL; on Windows `taskkill /PID <pid> /T /F`, which kills the whole process tree,
   because `child.kill()` only reaches the direct child.
5. **Force-clean leftovers** (`JobManager.forceCleanup`): leftover jobs to `cancelled`,
   partial output files deleted, every output reservation released.
6. **Remove temp work dirs** (`cleanStaleTempDirs`), after no child can still be writing.
7. **Checkpoint and close SQLite last** (`closeHistory`).
8. Every step is individually wrapped: a failing step is logged and the rest still run.

`app.exit()` is no longer the teardown. It survives only as the final deadline
(`SHUTDOWN_FINAL_DEADLINE_MS` = 12 s), and before it runs it forces the kill of every
tracked child synchronously (`killAllNow`).

Also added:
- **Every ffmpeg/ffprobe child is tracked.** The video engine passes its tracker to
  `NodeProbe` / `NodeRunner`; the file-compression service registers its own ffmpeg and
  ffprobe children through the same tracker, so a quit sees one complete set.
- **A single temp root** (`<temp>/ultra-compress`) instead of random `os.tmpdir()` folders,
  so leftovers from a previous crash can be found and removed at startup
  (`cleanStaleTempDirs`, 1 hour threshold).
- **Single-instance lock**, so two copies cannot share the database and temp root.

Tested (real ffmpeg, real files): quit during video compression, image compression, a batch
of four queued jobs, a copy job, and while ffprobe was analysing. In every case: 0 surviving
children, 0 partial output files, 0 temp folders, all jobs terminal. See `TEST-RESULTS.md`.

## 3. Review pass (section 5 of the spec)

Reviewed IPC, preload, path validation, file permissions, SQLite, backup/restore, ffmpeg,
ffprobe, target size, rotation metadata, output reservation, cancellation, batch queue,
progress synchronisation, file compression and installer resources.

Fixed in this round:

| # | Area | Problem | Fix |
|---|------|---------|-----|
| 1 | Shutdown | `app.exit()` ended the process with encoders alive | Ordered teardown + child tracker (section 2) |
| 2 | Shutdown | File-compression ffmpeg/ffprobe children were invisible to quit | Registered in the same `ChildTracker` |
| 3 | Shutdown | Temp work dirs were random `os.tmpdir()` folders, untraceable after a crash | One temp root + startup sweep |
| 4 | Shutdown | `discard()` only deleted 0-byte files, so a job killed mid-copy left a partial file | `discard({force})` + `releaseAll` used by shutdown |
| 5 | Shutdown | No guard against a new job being queued while quitting | `beginShutdown()` refuses new jobs |
| 6 | Process | Two app instances could open the same database | `requestSingleInstanceLock` |
| 7 | Tests | `test:integration` was POSIX-only | `tools/run-vitest.mjs` |

Reviewed and found sound (no change needed): IPC sender validation (window, main frame,
app URL), settings patch whitelist incl. prototype keys, path policy for `shell:open*`,
symlink-free bounded folder scan, CSP injection plus response-header CSP and request
blocking, `sandbox`/`contextIsolation`/`nodeIntegration` webPreferences, output reservation
via `O_EXCL`, target-size verdict on real bytes, rotation handled in display space on both
plan and verification, archive creation (the app creates zips, it never extracts untrusted
archives), history backup/restore with integrity check.

## 4. Windows installer and Windows testing — NOT DONE

- No `ULTRA-COMPRESS-1.0.0-SETUP.exe` is delivered. It was not built.
- Windows was never run. No Windows machine, no Windows VM, no wine is available here.
- electron-builder cannot produce the Windows installer from this Linux box because
  `better-sqlite3` is a native module that has to be compiled for the Windows Electron ABI;
  cross-compiling it from source is not supported, and the build fails at that step.
- The honest status of every Windows item is in `WINDOWS-TEST-GUIDE.md`, marked
  **NOT RUN — needs a Windows machine**, with the expected result for each step.

## 5. Files changed in this round

```
package.json                                  test scripts (Windows-safe)
tools/run-vitest.mjs                          NEW  cross-platform test launcher
src/engine/node/children.ts                   NEW  child-process tracker + tree kill
src/engine/node/index.ts                      export the tracker
src/engine/node/ffmpeg.ts                     track ffmpeg/ffprobe children
src/main/services/engine.ts                   one tracker per engine, exposed
src/main/services/jobs.ts                     beginShutdown / forceCleanup / new-job guard
src/main/services/reservation.ts              forced discard + releaseAll
src/main/services/fileCompress.ts             track its ffmpeg/ffprobe children
src/main/services/shutdown.ts                 NEW  ordered teardown
src/main/index.ts                             teardown wiring, single instance, temp root
tests/shutdown-teardown.test.ts               NEW  9 unit tests
tests/shutdown-real.integration.test.ts       NEW  5 real-encoder tests
README.md                                     test commands unified
WINDOWS-TEST-GUIDE.md                         rewritten, NOT RUN marked
RELEASE-REPORT.md                             this file
TEST-RESULTS.md                               NEW  numbers from this tree
SECURITY-AUDIT.md                             rewritten
DEPENDENCY-AUDIT.md                           NEW  full npm audit findings
```

## 6. Remaining risks

1. **Windows is unverified.** Nothing in this build has been installed, launched or
   compressed on Windows 10 or 11. The Windows-specific code paths (taskkill tree kill,
   `NUL` null sink, `ffmpeg.exe` resource paths, NSIS packaging) are implemented and
   type-checked, but not executed.
2. **The installer does not exist yet.** It must be built on Windows
   (`npm install && npm run package`), which also builds `better-sqlite3` for the Windows
   Electron ABI.
3. **5 moderate advisories remain in production dependencies** (the `archiver` chain:
   `archiver`, `archiver-utils`, `zip-stream`, `glob`, `minimatch`). There is no fixed
   version inside the current major, and the vulnerable paths are pattern matching while
   *creating* a zip, not extracting one. Full reasoning in `DEPENDENCY-AUDIT.md`.
4. **The full suite in one process takes longer than this environment's command window**
   (~120 s), so the integration run was executed in two batches on the same tree. The
   numbers in `TEST-RESULTS.md` are the real output of those batches.
5. **ffmpeg is a child process.** If the OS kills the app with SIGKILL, no teardown runs at
   all; the startup temp sweep and the per-job temp cleanup are the recovery path.
