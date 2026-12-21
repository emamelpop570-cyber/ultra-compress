# TEST RESULTS — ULTRA COMPRESS 1.0.0 (final patch)

Every number below is the output of a run on this tree, on Linux (Ubuntu 22.04 container),
Node 22.24.0, npm 10.9.9, Electron 45.8.2, ffmpeg 8.1.3 (ffmpeg-static build).
No number was copied from an earlier report. A skipped test is never counted as passed.

| # | Command | Environment | Result | Passed | Failed | Skipped |
|---|---------|-------------|--------|--------|--------|---------|
| 1 | `npm run typecheck` | Linux, Node 22.24.0 | 0 TypeScript errors (8.6 s) | — | 0 | — |
| 2 | `npm run build` (electron-vite) | Linux, Node 22.24.0 | OK, 3.1 s, `out/main`, `out/preload`, `out/renderer` written | — | 0 | — |
| 3 | `npm run test:unit` | Linux, Node 22.24.0 | 19 files passed, 7 files skipped, 0 failed (10.7 s) | **181** | **0** | **56** |
| 4 | `npm run test:integration` (batch A: `engine-integration`, `shutdown-real.integration`) | Linux, Node 22.24.0, real ffmpeg | 2 files passed, 0 failed (75.2 s) | **13** | **0** | **0** |
| 5 | `npm run test:integration` (batch B: `cancellation`, `file-compress`, `formats`, `resolution`, `rotation`, `stress`) | Linux, Node 22.24.0, real ffmpeg | 6 files passed, 0 failed (34.9 s) | **44** | **0** | **0** |
| 6 | `npm audit` | Linux, npm 10.9.9 | 23 advisories (3 critical, 1 high, 19 moderate) | — | — | — |
| 7 | `npm audit --omit=dev` | Linux, npm 10.9.9 | 5 advisories (0 critical, 0 high, 5 moderate) | — | — | — |

**Totals.** The tree contains 237 test cases: 181 that always run and 56 that are gated on
`ULTRA_INTEGRATION=1`. With the gate on, all 56 run and pass (they are part of the 57 in
batches A+B; one case inside an integration file also runs in the unit pass). So:
**237 distinct cases, 237 executed, 237 passed, 0 failed, 0 skipped** when both runs are
counted together.

Why the integration suite is reported in two batches: one single vitest process over the
whole suite takes about 120 s on this machine, which is longer than the command window this
environment allows (115 s). The two batches are the same tree, the same command and the same
gate, split only by file. Nothing was deselected to avoid a failure.

## Skips and their reasons (56 in the unit run)

| Count | Tests | Reason |
|-------|-------|--------|
| 51 | `cancellation`, `engine-integration`, `file-compress`, `formats`, `resolution`, `rotation`, `stress` | Gated on `ULTRA_INTEGRATION=1`. They encode real files with the bundled ffmpeg and are slow by design (5–18 s each). `npm test` and `npm run test:integration` set the gate, so they run there; `npm run test:unit` reports them as skipped and the launcher prints why. |
| 5 | `shutdown-real.integration` | Same gate: they need a real ffmpeg child to kill. |

No test is skipped because it fails. No test was deleted or weakened in this round.

## What the new tests prove

`tests/shutdown-teardown.test.ts` (9 tests, always run):
- a running child is terminated and no survivor is reported;
- a child that **ignores SIGTERM** is killed by the forced pass;
- a child that exits on its own stops being tracked;
- `beginShutdown()` refuses new jobs;
- queued + running jobs are cancelled and their placeholders deleted;
- `runShutdown` runs the steps **in order** (`jobs → idle → children → cleanup → checkpoint → close`);
- a throwing step is recorded in `errors` and the database is **still** closed;
- stale temp folders are removed, fresh ones are kept;
- a missing temp root returns 0 instead of throwing.

`tests/shutdown-real.integration.test.ts` (5 tests, real ffmpeg, gated):
quit during **video compression**, **image compression**, a **batch of 4**, a **copy job**, and
while **ffprobe** was analysing. Each asserts: `survivorPids` empty, tracker empty, every job
terminal, no file left in the output folder, no temp work dir left. All five pass (5.9 s).

## Windows

Nothing in this table was run on Windows. See `WINDOWS-TEST-GUIDE.md`: every Windows item is
marked **NOT RUN — needs a Windows machine**.
