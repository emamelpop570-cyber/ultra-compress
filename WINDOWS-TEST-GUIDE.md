# WINDOWS TEST GUIDE — ULTRA COMPRESS 1.0.0 (final patch)

> **Status: NOT RUN.**
> This build was produced and tested on Linux. No Windows 10 or Windows 11 machine was
> available, no Windows VM, and no wine. Nothing in this guide has been executed on Windows,
> no `SETUP.exe` was built, and the app was never installed or launched on Windows.
> Every step below is written so you can run it yourself and compare against the expected
> result. Do not treat any step as verified until you have seen its result.

## 0. What you need

- Windows 10 x64 or Windows 11 x64, an account with admin rights for the installer test.
- Node.js 20 or newer (22 recommended) and npm, for the build steps.
- A real MP4 (ideally a phone video recorded in portrait) and a real PNG.

## 1. Install the dependencies

```
npm install
```

Expected: `better-sqlite3` is rebuilt for the Windows Electron ABI by the `postinstall`
step (`electron-builder install-app-deps`). If it prints a compiler error, install the
"Desktop development with C++" workload of Visual Studio Build Tools and run
`npm run rebuild` again.

## 2. Type check

```
npm run typecheck
```

Expected: no output, exit code 0.

## 3. Unit tests

```
npm run test:unit
```

Expected: `Test Files 19 passed | 7 skipped`, `Tests 181 passed | 56 skipped`, 0 failed.
The 56 skips are the integration tests, gated on `ULTRA_INTEGRATION=1`; they must be
reported as skipped, never as passed.

## 4. Integration tests (real ffmpeg)

```
npm run test:integration
```

Expected: `Tests 237 passed`, 0 failed, 0 skipped, roughly 2 minutes. This is the command
that **did not exist in a working form before**: the old script was
`ULTRA_INTEGRATION=1 vitest run`, which cmd.exe and PowerShell cannot execute. It is now a
Node launcher (`tools/run-vitest.mjs`) with no shell syntax, so the same command works in
CMD, PowerShell and Git Bash.

If it fails with "vitest is not installed", run `npm install` first.

## 5. Build the app

```
npm run build
```

Expected: `out/main`, `out/preload`, `out/renderer` are written, no error.

## 6. Run the app from source

```
npx electron .
```

Expected: the window opens, the dashboard shows, no error in the terminal.

## 7. Build the installer

```
npm run package
```

Expected: `dist/ULTRA COMPRESS Setup 1.0.0.exe` plus a portable exe.
**This step was never run here** (it needs Windows to compile `better-sqlite3` for the
Windows Electron ABI). If it fails at `better-sqlite3`, the build is trying to cross-compile
a native module, which is not supported.

## 8. Install and launch

1. Run the setup exe, install to the default folder.
2. Launch from the Start Menu.
Expected: the app opens; `%APPDATA%\ultra-compress\ultra-compress.db` is created on first
history write.

## 9. Video compression

1. Drop an MP4 into the Video screen, choose Balanced, H.264, 720p, start.
2. While it runs, open Task Manager and look for `ffmpeg.exe`.
Expected: one `ffmpeg.exe` per running job; output appears in the output folder; the result
card reports the real sizes.

## 10. Portrait phone video (rotation)

1. Compress a portrait clip (a phone video stored sideways).
Expected: the output is **portrait** (e.g. 720x1280), not stretched. This was a real bug in
the Release Candidate and is fixed: planning and verification both use display dimensions.

## 11. Image compression

1. Drop a PNG, choose Image mode, WebP, start.
Expected: a `.webp` file is produced and is smaller; if it would be larger, the original is
kept and the card says so.

## 12. Cancel

1. Start a large video, press Cancel while it runs.
Expected: the job ends as "Cancelled", no output file is left, no `ffmpeg.exe` remains in
Task Manager.

## 13. Batch

1. Add 4+ files, start the batch, watch the queue.
Expected: jobs run up to the configured concurrency, progress bars advance independently,
each output name is unique (no overwrite of an earlier result).

## 14. Backup and restore

1. Settings → back up the history to a `.db` file.
2. Clear history, then restore from that file.
Expected: the entries come back; a non-database file is rejected with a clear message.

## 15. Offline

1. Disconnect the network (or block the app in the firewall) and repeat steps 9–12.
Expected: everything works; the app never needs the network.

## 16. Quit while a job is running (the point of this patch)

1. Start a long video compression.
2. Close the window with the X **while it is encoding**.
Expected, in this order:
- the window closes after the encoder stops, not instantly;
- Task Manager shows **no `ffmpeg.exe` and no `ffprobe.exe`** a second later;
- no half-written output file is left in the output folder;
- no `ultra-compress` temp folder is left in `%TEMP%`;
- relaunching shows the job as cancelled in History.

Repeat the same check while an **image** compression, a **batch**, a **copy job** and an
**ffprobe** analysis are running. The teardown terminates the whole process tree
(`taskkill /T /F`), so a child of a child cannot survive either.

## 17. Single instance

1. Launch the app twice.
Expected: the second launch focuses the first window instead of opening a second one.

## Reporting

Record the Windows version, the exact command, the output and the screenshot for each step.
Anything that differs from "Expected" is a real finding: this build has not been run on
Windows at all.
