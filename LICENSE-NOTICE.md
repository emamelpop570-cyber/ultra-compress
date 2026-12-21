# Third-party license notice

ULTRA COMPRESS is MIT-licensed. It bundles third-party binaries that are **not** MIT,
and one of them changes what you may do when you distribute the app.

This file states the facts and the obligations as the licenses themselves write them.
It is not legal advice.

## What is bundled

| Component | Where it comes from | License of the shipped binary |
| --- | --- | --- |
| `ffmpeg` | npm package `ffmpeg-static` (downloaded at install time), unpacked to `resources/ffmpeg.exe` in the packaged app | **GPLv3** |
| `ffprobe` | npm package `ffprobe-static`, unpacked to `resources/ffprobe.exe` | **GPLv3** (part of FFmpeg, same build) |
| `better-sqlite3` | npm package, native module | MIT (SQLite itself is public domain) |
| `archiver`, `react`, `electron` | npm packages | MIT |

## Why the FFmpeg binary is GPLv3

The FFmpeg build that `ffmpeg-static` ships is configured with
`--enable-gpl --enable-version3` and includes:

- **libx264** — H.264 encoder, GPLv2 or later
- **libx265** — H.265/HEVC encoder, GPLv2
- **libaom-av1** — AV1 encoder, BSD-2-Clause (this one is permissive)
- **libwebp** — WebP encoder, BSD-3-Clause (permissive)

`--enable-gpl` makes the whole FFmpeg binary GPL-licensed, and `--enable-version3`
selects **GPLv3** for it. Because libx264 is GPLv2-or-later and FFmpeg is built as GPLv3,
the combined binary you ship is GPLv3.

The app itself uses the encoders the engine needs — `libx264`, `libx265`, `libaom-av1` —
so a non-GPL FFmpeg build would have to drop H.264 and H.265 support.

The exact configuration of the binary you are shipping is printed by:

```
ffmpeg -version
```

The first lines show `configuration: --enable-gpl --enable-version3 ...` and the version
of each bundled library.

## What this means if you distribute the app

The app's own source (this repository, MIT) and the FFmpeg binary are separate programs:
the app starts `ffmpeg` as a child process and does not link against it. The GPLv3
obligations below apply to the FFmpeg (and ffprobe) binary you redistribute with it.

If you hand the app — installer, portable exe, zip — to anyone else, GPLv3 requires you to:

1. **Give every recipient the license text.** Ship the full GPLv3 text alongside the
   binary. `ffmpeg-static` includes it at `node_modules/ffmpeg-static/LICENSE`
   (and `ffmpeg.LICENSE`); copy it into your distribution, for example next to
   `resources/ffmpeg.exe`.
2. **Provide the corresponding source code** for that binary — FFmpeg, libx264, libx265
   and the build scripts/configuration used to produce it — or a written offer, valid
   for at least three years, to supply it for no more than the cost of physically
   performing the distribution (GPLv3 §6). A common way is to point at the upstream
   sources plus the exact build configuration:
   - FFmpeg: https://ffmpeg.org/download.html
   - x264: https://code.videolan.org/videolan/x264
   - x265: https://bitbucket.org/multicoreware/x265_git
   - The static Linux build recipe: https://johnvansickle.com/ffmpeg/
   - The npm packaging and download source: https://github.com/eugeneware/ffmpeg-static
3. **Keep the notices intact.** Do not remove copyright notices, the license files, or
   the build information from the binaries or their accompanying files.
4. **Do not add restrictions.** You may not impose terms on the GPL-covered binary that
   are narrower than GPLv3 (no "no commercial use", no added EULAs covering that binary).
5. **Mark any modification.** If you patch or rebuild the FFmpeg binary, the modified
   binary must also be GPLv3, and the changes must be stated.
6. **Offer the same rights to everyone you distribute to**, including anyone who gets the
   app from someone else.

If you only use the app yourself and never distribute it, GPLv3 does not oblige you to
publish anything.

If you plan to sell the app, publish it on a store, or ship it inside another product,
check these obligations with a lawyer before you ship: the safest route is to keep
FFmpeg as a separate, replaceable binary, ship its license and source offer, and leave
the app's own MIT code as it is.

## Files in this repository

- `LICENSE-NOTICE.md` — this file.
- The app's own license: see `package.json` (`"license": "MIT"`).
