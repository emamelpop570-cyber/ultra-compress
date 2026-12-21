# src/engine — the compression engine

Moved in from the standalone `1core` project (`packages/core` + `packages/engine-node`).
Video only. File compression (images, archives, PDFs) stays in `src/main/services/fileCompress.ts`.

## core/ (pure TypeScript)
Zero Node/Electron imports (a unit test in `tests/engine-core.test.ts` fails the build if one appears).

| file | job |
| --- | --- |
| `types.ts` | `MediaInfo`, `CompressOptions`, `Plan` + the ports `MediaProbe`, `TranscodeRunner`, `FileSystemPort` |
| `calc.ts` | CRF/preset tables, target-size math, resolution ladder, `targetVerdict`, `retryKbps` |
| `command.ts` | `buildFfmpegArgs` — argv arrays only, never a shell string |
| `probe.ts` | `parseFfprobe` — turns ffprobe JSON into `MediaInfo` |
| `progress.ts` | `ProgressParser` — `-progress pipe:1` blocks, tolerant of chunk splits |
| `queue.ts` | `JobQueue` — concurrency, cancel, pause |
| `validate.ts` | `validateCompressRequest` — untrusted IPC payloads |

## node/ (Node implementation)
- `ffmpeg.ts` — `NodeProbe` (ffprobe via execFile), `NodeRunner` (ffmpeg via spawn, streamed
  progress, SIGKILL on abort), `CancelledError`.
- `compress.ts` — `compressVideo`: probe → plan → free-space check → encode into a temp dir →
  verify the output really opens → rename to the final name (de-duplicated) → remove the temp dir.
  Includes the target-size verdict and the single corrective retry.

## Rules
- Target MB = 1,000,000 bytes, 3% mux reserve, so output never exceeds the number the user typed.
- Success is judged on actual output bytes; an unmet target is reported, not hidden.
- At most one re-encode, only after a measured overshoot.
- Originals are never written to. The temp dir is always removed, including on cancel and error.

## AV1
The bundled ffmpeg has no libsvtav1, so AV1 uses `libaom-av1` with `-cpu-used 6 -row-mt 1`
and no `-preset`; CRF encodes add `-b:v 0`. Target-size AV1 skips two-pass.

## Reusing core from a phone build
Implement `MediaProbe` + `TranscodeRunner` with the platform FFmpeg wrapper (or
MediaCodec / AVAssetWriter), feed it `buildFfmpegArgs(plan, …)` or map `Plan` to platform
encoder params, report progress 0..1, implement `FileSystemPort` with platform file APIs,
and reuse `JobQueue`. Keep pickers/permissions in the platform layer.
