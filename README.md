# ULTRA COMPRESS

Professional offline file & video compression software for Windows.
Electron 45 + React UI, one compression engine shared by the app (and reusable from a phone build).

## Features
- Video compression: MP4, MKV, MOV, AVI, WebM, WMV, FLV, M4V
- Three quality modes: High, Balanced, Extreme
- Codecs: H.264, H.265/HEVC, AV1
- Target-size compression with two-pass encoding and one corrective retry
- Rotation-aware: a phone video stored sideways (display matrix) is planned and scaled in
  the orientation the viewer sees, so portrait clips stay portrait
- File compression: Images (WebP/AVIF) and archives (ZIP), with an explicit copy for
  formats that are already compressed
- Batch processing with job queue
- SQLite-backed history
- 100% offline

## Running and testing

```
npm install          # also rebuilds better-sqlite3 for Electron
npm run typecheck    # tsc --noEmit
npm run test:unit    # fast suite; integration tests report as skipped, with the reason
npm test             # full suite, integration tests included (real ffmpeg encodes)
npm run test:integration  # explicit alias of the full suite
npm run build        # electron-vite build
npm run package      # Windows installer (must be run on Windows)
```

`npm test`, `npm run test:unit` and `npm run test:integration` all go through
`tools/run-vitest.mjs`, a Node launcher that sets `ULTRA_INTEGRATION` in the child
environment. It contains no shell syntax, so the same commands work in **cmd.exe**,
**PowerShell**, Git Bash, Linux and macOS. The previous
`"test:integration": "ULTRA_INTEGRATION=1 vitest run"` did not work on Windows: cmd.exe and
PowerShell do not support that variable-assignment prefix.

## Layout

```
src/
  engine/            ← the compression engine (video only)
    core/            pure TypeScript: no Node, no Electron, no DOM
                     types, calc (planning), command (ffmpeg argv), probe, progress,
                     queue, validate + the ports MediaProbe / TranscodeRunner / FileSystemPort
    node/            Node implementation of the ports: NodeProbe, NodeRunner, compressVideo
  main/              Electron main process
    services/engine.ts   the only bridge app <-> engine (type mapping, binary paths)
    services/jobs.ts     job manager: state, progress events, history (compression is delegated)
    services/fileCompress.ts  images/archives/PDF (not part of the engine)
    ipc.ts, index.ts, preload.ts, history.ts, settings.ts, paths.ts
  renderer/          React UI (Dashboard, Video, File, Batch, History, Settings, About)
  shared/            types, UI constants (profiles.ts), display helpers (format.ts), validation
```

### One source of truth for video

Planning (`planCompression`), ffmpeg argv (`buildFfmpegArgs`), target-size math, two-pass
handling, the temp work dir, cancel and cleanup all live in `src/engine`. The main process
never builds an ffmpeg command and never decides a bitrate; it calls `createEngine()` and
tracks jobs on top of it. `src/main/services/ffmpeg.ts` and the plan/args functions that used
to live in `src/shared/calculations.ts` are gone.

Engine rules (enforced in code, tested):
- Target MB = 1,000,000 bytes with a 3% mux reserve, so output never exceeds the number typed.
- Success is judged on the actual output bytes, and the verdict is reported even when it fails.
- At most one corrective re-encode, only after a measured overshoot.
- Originals are never written to; work happens in a temp dir that is always removed.
- A cancelled job kills ffmpeg and leaves no partial file.

### Reusing core on a phone later

`src/engine/core` imports nothing but its own files (there is a unit test that enforces this).
Implement `MediaProbe`, `TranscodeRunner` and `FileSystemPort` with the platform's FFmpeg
wrapper (or MediaCodec / AVAssetWriter), feed `buildFfmpegArgs(plan, …)` or map `Plan` to the
platform encoder, report progress 0..1, and reuse `JobQueue`. See `src/engine/README.md`.

## Security posture

- `sandbox: true` on the renderer, `contextIsolation: true`, `nodeIntegration: false`.
- A Content-Security-Policy is injected into the built `index.html`: local scripts only,
  no remote origin, no `unsafe-eval`, no frames, no forms (`electron.vite.config.ts`).
- Navigation away from the app page is blocked and `window.open` is denied
  (`src/main/index.ts`).
- Paths coming from the renderer are checked in `src/main/services/pathPolicy.ts`:
  `shell:openFile` / `shell:openFolder` only accept paths inside the configured output
  folder or files the app produced (job table + history), and a job's output folder must
  be absolute, outside the app's install/data folders, and not a system folder.

## File compression honesty

- Modes are decided per file by `src/shared/filePolicy.ts`, which both the UI and the
  main process use, so the screen cannot offer a mode that would fail.
- PDF optimisation is gone: it needed Ghostscript, which is not bundled.
- Already-compressed formats (docx/xlsx/pptx/zip/pdf/...) only offer an explicit copy.
- A result that is not smaller than the source is deleted and the original is kept, and
  the result card says so.
- File jobs can be cancelled, and a partial output is deleted on failure or cancel.

## Licenses

The app is MIT. The bundled `ffmpeg` / `ffprobe` binaries are **GPLv3** builds that include
libx264 and libx265 — see [LICENSE-NOTICE.md](LICENSE-NOTICE.md) for the facts and what a
distributor has to do.

## AV1 note
The bundled `ffmpeg-static` build has **no libsvtav1**. AV1 therefore encodes with
`libaom-av1 -cpu-used 6 -row-mt 1 -b:v 0` and never gets `-preset` (libaom rejects it).

## Setup
```bash
npm install       # also rebuilds better-sqlite3 for Electron
npm run dev       # or RUN.bat on Windows
```
Build the Windows installer: `npm run package` (or `BUILD-EXE.bat`).

## Verify
```bash
npx tsc --noEmit          # typecheck
npm test                  # unit tests: engine core, jobs, history, policy (no ffmpeg)
npm run test:integration  # the same suite plus real ffmpeg encodes, formats, stress
npm run build             # electron-vite build -> out/
```
Exact counts and the environment they were produced in are in
[TEST-RESULTS.md](TEST-RESULTS.md). Integration tests are gated behind
`ULTRA_INTEGRATION=1` on purpose, so a plain `npm test` never needs a working encoder.

## Requirements

- Windows 10 or 11, x64 (target platform; see Known limitations)
- Node.js 22 or newer and npm, for development and for building the EXE
  (Electron 45 ships Node 24; the toolchain here was Node 22.24)
- No internet connection at runtime

## Install dependencies

    npm install

`postinstall` runs `electron-builder install-app-deps`, which rebuilds `better-sqlite3`
for the Electron ABI. If that fails, run `npm run rebuild`.

## Development

    npm run dev

## Tests

    npx tsc --noEmit          # type check
    npm test                  # unit tests (fast, no ffmpeg)
    npm run test:integration  # unit + real ffmpeg integration + stress tests

Integration and stress tests encode real files and are gated behind
`ULTRA_INTEGRATION=1`; they are the same tests, not a different suite.

## Build and install the EXE

    npm run package     # NSIS installer + portable, x64, into dist/

or `BUILD-EXE.bat` on Windows. `RUN.bat` starts the app from source. Run the installer
from `dist/`; no internet connection is needed afterwards.

The installer can only be built on Windows (or a machine with the Windows toolchain):
`electron-builder.yml` copies `node_modules/ffmpeg-static/ffmpeg.exe` and the win32 x64
`ffprobe.exe` into the app's resources, and those binaries only exist in a dependency tree
installed on Windows. See [WINDOWS-TEST-GUIDE.md](WINDOWS-TEST-GUIDE.md).

## Codecs

- Video out: H.264, H.265/HEVC (hvc1), AV1 (libaom). Audio out: AAC.
- Video in: MP4, MKV, MOV, AVI, WebM, WMV, FLV, M4V.
- Images out: WebP, AVIF, or the original format kept (JPEG, PNG, WebP, AVIF, TIFF).
- Archives out: ZIP (a container around one file; the app does not re-compress a file's
  internal format).

## Known limitations

- No PDF compression: it needs an engine that is not bundled, and the UI says so.
- BMP and other formats with no compression cannot use "keep format"; the app refuses and
  suggests WebP or AVIF.
- Archives of already-compressed formats (ZIP, DOCX, MP4, JPEG, ...) are refused, because
  re-zipping them makes them bigger.
- A target smaller than the source can achieve is reported as "target not met" with the
  real size, never silently "done".
- Resolution targets apply to the shorter side and never upscale.
- Windows 7 and 32-bit are not supported. Hardware acceleration is off by design.
- A Windows installer was **not built or installed in the environment this release was
  verified in** (Linux, no Windows toolchain). [WINDOWS-TEST-GUIDE.md](WINDOWS-TEST-GUIDE.md)
  is the checklist to run on a real Windows 10/11 machine before shipping it to users.

## Offline policy

The app makes no network requests: the CSP allows no remote origin, every non-local
request is cancelled at the session level, fonts are the platform's own, and nothing is
loaded remotely. Everything it needs ships with it.

## Where data lives

- Settings: `%APPDATA%\ULTRA COMPRESS\settings.json`
- History database: `%APPDATA%\ULTRA COMPRESS\ultra-compress.db` (WAL)
- Default output folder: `%USERPROFILE%\Videos\UltraCompress`
- Backups: wherever you save them from History -> Backup (a consistent SQLite snapshot)
- Logs: console/stdout only; no log file on disk
