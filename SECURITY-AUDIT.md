# SECURITY AUDIT — ULTRA COMPRESS 1.0.0 (final patch)

Scope: the whole app as delivered in `ULTRA-COMPRESS-1.0.0-RELEASE-FINAL.zip`.
Method: code review of every main-process, preload, shared and engine file, plus the tests
that enforce the properties below. Findings are separated into what is enforced in code and
what is a residual risk.

## 1. Renderer isolation — sound

- `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, `webviewTag: false`
  (`src/main/index.ts`).
- The preload exposes a fixed, named API surface only (`src/main/preload.ts`); no `ipcRenderer`
  object, no dynamic channel names.
- `setWindowOpenHandler` denies every new window; `will-navigate` / `will-redirect` are
  blocked unless the URL is the app's own page; `will-attach-webview` is prevented.
- Every permission request is denied (`setPermissionRequestHandler` /
  `setPermissionCheckHandler`), and any non-local request is cancelled in `onBeforeRequest`.

## 2. Content Security Policy — enforced twice

- A `<meta>` CSP is injected into the built `index.html` by `electron.vite.config.ts`.
- The same policy is set as a response header for the app's own page, and any
  `Content-Security-Policy` header the page already had is removed first
  (`hardenSession`), so a stale or weaker header cannot win.
- Policy: local scripts only, no remote origin, no `unsafe-eval`, no frames, no forms.
- `tests/offline.test.ts` fails if the built bundle references a remote origin or loses the
  CSP meta tag. Both checks ran in this round (built bundle present).

## 3. IPC — sender validation on every handler

`isTrustedSender` requires: a live `BrowserWindow` for the sender, the sender being that
window's own `webContents`, the sender frame being the main frame, and the frame URL being
the app page (dev URL or the resolved `renderer/index.html`). Every handler is wrapped, so
there is no unvalidated channel. Payloads are validated per handler: file paths must exist
and be regular files, settings patches are whitelisted key by key with type and range checks,
`__proto__`/`constructor`/`prototype` are rejected (prototype-pollution guard), and
`VideoInfo` coming back from the renderer is re-validated field by field.

## 4. Path policy — no arbitrary open

`shell:openFile` / `shell:openFolder` accept only paths the app itself produced (live job
table + history, capped at 500 entries) or paths inside the validated output folder. The
output folder itself is validated: absolute, not a system root, not the app's install folder,
not the data folder. A stored setting pointing at a system folder is neutralised at read
time, not trusted because it is stored.

Folder scan for batch mode: symlinks are not followed, depth (24) and file count (20 000) are
bounded, unreadable directories are skipped instead of throwing.

## 5. Output reservation — no silent overwrite

A name is claimed with `O_EXCL` before any encoding starts, so two concurrent jobs cannot
pick the same path and an existing file is never overwritten. The claim is released on every
exit path; a placeholder that never received bytes is deleted. New in this round:
`releaseAll({force})` at shutdown also deletes a **partially written** file left by a job that
was killed mid-write (the path only ever existed because the app created it, so removing it
cannot destroy user data).

## 6. Process handling — the fix in this round

Before: quit called `app.exit()` after 8 s, leaving ffmpeg/ffprobe children running as
orphans, temp folders on disk and SQLite open. Now:

- every ffmpeg/ffprobe spawn (video engine **and** file compression) is registered in a
  `ChildTracker`;
- quit runs an ordered teardown: refuse new jobs → stop queue → cancel → wait → terminate
  remaining children (SIGTERM, grace, SIGKILL; `taskkill /T /F` on Windows for the whole
  tree) → delete partial outputs and temp dirs → release reservations → checkpoint and close
  SQLite last;
- a 12 s final deadline exists, and before it fires it force-kills every tracked child
  synchronously. `app.exit()` is only that last resort, never the cleanup;
- a single-instance lock stops two copies sharing the database and temp root.

Verified with real encoders: five scenarios (video, image, batch, copy, ffprobe) leave zero
surviving children, zero partial files and zero temp folders.

## 7. Database

SQLite is opened with WAL, `synchronous = NORMAL` and `busy_timeout = 5000`. Restore is not
a file copy: the candidate file is opened read-only, `integrity_check` is run, and it is
staged before replacing the live database; a failure restores a working database and reports
why. The database is closed last during shutdown, after every writer has stopped.

## 8. Archive handling

The app **creates** ZIPs; it never extracts an archive. There is therefore no Zip Slip surface
inside the app: no archive-supplied path is ever joined to a destination and written. (This is
also why the `archiver` advisories are moderate rather than critical for this product — see
`DEPENDENCY-AUDIT.md`.)

## 9. Residual risks

1. **Windows-specific code paths are unexecuted**: `taskkill /T /F`, `NUL` null sink,
   `resources/ffmpeg.exe`, NSIS packaging. Implemented and type-checked, not run.
2. **5 moderate advisories in production dependencies** (the `archiver` chain), no compatible
   fix; reasoned acceptance in `DEPENDENCY-AUDIT.md`.
3. **18 advisories in dev/build dependencies** (3 critical, 1 high), all in tools that do not
   ship inside the app; fixing them requires major upgrades of the build toolchain.
4. **SIGKILL of the app itself** bypasses all teardown; the startup temp sweep and per-job
   cleanup are the recovery path, and a killed job leaves no output file because the output
   path is only written by a final rename.
5. **A malicious media file** is parsed by the bundled ffmpeg. That is inherent to any
   compressor that shells out to ffmpeg; the app does not add parsers of its own.
