# Bundle FFmpeg in the desktop builds (2.1.0)

**Status:** released 2026-12-05 (v2.1.0)  
**Issue:** #50  
**Related:** [first-release-pipeline](2026-12-04-first-release-pipeline-plan.md)

## Goal

Desktop users should not install FFmpeg separately. Cover embedding, gallery thumbnails and container repair must
work out of the box on **macOS arm64, macOS x64 and Windows x64** — Windows is a first-class target in the checks, not
an afterthought.

## What ships

| Target | Binary | Source |
|--------|--------|--------|
| `aarch64-apple-darwin` | `ffmpeg/ffmpeg` | osxexperts.net 9.1 (arm64) |
| `x86_64-apple-darwin` | `ffmpeg/ffmpeg` | evermeet.cx 9.1 (Intel) |
| `x86_64-pc-windows-msvc` | `ffmpeg/ffmpeg.exe` | gyan.dev 9.1 essentials |

`scripts/fetch-ffmpeg.sh <target>` verifies a pinned SHA-256 and stages `dist/ffmpeg-<target>/` (the archives are
mirrored in this repository's `ffmpeg-9.1` prerelease so a provider's rate limit cannot block a release);
`scripts/stage-ffmpeg.sh <triple>` copies binary + `LICENSE.txt` + `SOURCE.txt` to `dist/ffmpeg/`, the directory
`tauri.conf.json` bundles as `ffmpeg/`. The macOS binaries are ad-hoc signed during staging so Apple silicon can run
the nested executable.

## Runtime

`src-tauri` resolves `<resource dir>/ffmpeg/ffmpeg[.exe]` at startup and calls
`dss_core::library::set_bundled_ffmpeg`; the library's `artwork`, `cover` and `tags_writer` modules all run that
path. If the resource is missing (dev build, unusual shell), the old `"ffmpeg"` PATH lookup stays in place.

## Validation

`scripts/check-bundled-ffmpeg.sh` runs the staged binary on the host that will ship it and proves the four jobs the
app asks for:

1. `-version`
2. thumbnail: `scale` + `image2pipe` + `mjpeg`
3. remux: `-map 0 -c copy`
4. attached cover: `-disposition:v attached_pic` then reading the picture stream back

The release workflow runs it on macOS arm64, macOS x64 **and Windows x64** before building the bundles.

## Licensing

FFmpeg 9.1 is GPLv3. It is a separate executable, not linked into the app. `licenses/FFmpeg-GPLv3.txt` and
`licenses/FFmpeg-SOURCE.txt` ship inside the bundle; `THIRD_PARTY_NOTICES.md` is attached to the release and the
matching `ffmpeg-9.1.tar.xz` source tarball is attached to every GitHub Release.

## Out of scope

- Linux desktop (not a shipped posture; the server image already installs ffmpeg).
