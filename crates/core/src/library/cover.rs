//! Cover art for a release's library folder: inside the audio file when the container carries a picture, and
//! `cover.jpg` beside the audio when it cannot. Ported from the reference app's `library/cover-art.ts`.
//!
//! One pass is safe to run twice: a file that already carries art is left alone, an image already in the folder is
//! reused instead of fetched, and an existing `cover.jpg` is never overwritten — unless the user asks for Discogs art.
#![expect(
    clippy::disallowed_methods,
    reason = "this is core::library doing the folder's own I/O: it reads and writes files and runs ffmpeg for the picture stream"
)]

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};

use domain::ReleaseId;

use crate::App;
use crate::store::StoreError;

/// Containers that can carry an attached picture. AIFF, WAV, AAC and Ogg cannot, so their folder gets `cover.jpg`.
const PICTURE_CONTAINERS: &[&str] = &["flac", "mp3", "m4a", "mp4"];
/// Every audio file type the app files.
const AUDIO_EXTENSIONS: &[&str] = &[
    "flac", "mp3", "m4a", "mp4", "aiff", "aif", "wav", "ogg", "oga", "aac",
];
/// An image a previous pass or the user left in the folder wins over Discogs on the automatic pass.
const IMAGE_EXTENSIONS: &[&str] = &["jpg", "jpeg", "png", "webp", "gif", "bmp"];
const COVER_FILE: &str = "cover.jpg";
const MAX_COVER_BYTES: usize = 20 * 1024 * 1024;
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct CoverOutcome {
    pub embedded: u32,
    pub written: u32,
    pub skipped: u32,
    pub failed: u32,
}

/// Ensures the release's folder carries its cover. No folder (not filed yet), no image and an unreadable folder are
/// all a quiet skip: cover art is a finish, not a reason to fail a download.
pub async fn ensure_for_release(app: &App, release: ReleaseId) -> Result<CoverOutcome, StoreError> {
    run_cover_pass(app, release, false).await
}

/// Discogs art over peer folder images and existing embedded pictures — the release page's explicit action.
pub async fn apply_discogs_cover_for_release(
    app: &App,
    release: ReleaseId,
) -> Result<CoverOutcome, StoreError> {
    run_cover_pass(app, release, true).await
}

/// Chosen on-disk art, applied like Discogs: replaces existing embedded pictures and `cover.jpg` when forced.
pub async fn apply_image_for_release(
    app: &App,
    release: ReleaseId,
    image: Vec<u8>,
) -> Result<CoverOutcome, StoreError> {
    apply_image_bytes(app, release, image).await
}

async fn run_cover_pass(
    app: &App,
    release: ReleaseId,
    force_discogs: bool,
) -> Result<CoverOutcome, StoreError> {
    let row = app
        .read(move |conn| crate::release::store::load_release(conn, release))
        .await?;
    let Some(row) = row else {
        return Ok(CoverOutcome {
            skipped: 1,
            ..CoverOutcome::default()
        });
    };
    let Some(folder) = row.album_folder().map(str::to_owned) else {
        return Ok(CoverOutcome {
            skipped: 1,
            ..CoverOutcome::default()
        });
    };
    let cover_url = row.catalog.cover_url.clone();
    let thumb_url = row.catalog.thumb_url.clone();
    let image = fetch_catalog_image(cover_url, thumb_url).await;
    if force_discogs {
        let Some(image) = image else {
            return Ok(CoverOutcome {
                skipped: 1,
                ..CoverOutcome::default()
            });
        };
        return apply_image_bytes(app, release, image).await;
    }
    let outcome = tokio::task::spawn_blocking(move || {
        ensure_in_folder(Path::new(&folder), image.as_deref(), false)
    })
    .await
    .unwrap_or_default();
    Ok(outcome)
}

async fn apply_image_bytes(
    app: &App,
    release: ReleaseId,
    image: Vec<u8>,
) -> Result<CoverOutcome, StoreError> {
    let row = app
        .read(move |conn| crate::release::store::load_release(conn, release))
        .await?;
    let Some(row) = row else {
        return Ok(CoverOutcome {
            skipped: 1,
            ..CoverOutcome::default()
        });
    };
    let Some(folder) = row.album_folder().map(str::to_owned) else {
        return Ok(CoverOutcome {
            skipped: 1,
            ..CoverOutcome::default()
        });
    };
    let outcome = tokio::task::spawn_blocking(move || {
        ensure_in_folder(Path::new(&folder), Some(&image), true)
    })
    .await
    .unwrap_or_default();
    Ok(outcome)
}

/// Catalog cover bytes for compare-with-disk (same fetch as the automatic embed pass).
pub async fn fetch_catalog_image(
    cover_url: Option<String>,
    thumb_url: Option<String>,
) -> Option<Vec<u8>> {
    if let Some(bytes) = fetch_cover(cover_url).await {
        return Some(bytes);
    }
    fetch_cover(thumb_url).await
}

/// The bytes of the first usable image URL. A missing cover is not an error: the file simply keeps its own art.
async fn fetch_cover(url: Option<String>) -> Option<Vec<u8>> {
    let url = url?;
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .ok()?;
    let response = client.get(url).send().await.ok()?;
    if !response.status().is_success() {
        return None;
    }
    let typed_image = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value.starts_with("image/"));
    let bytes = response.bytes().await.ok()?;
    if bytes.is_empty() || bytes.len() > MAX_COVER_BYTES {
        return None;
    }
    (typed_image || looks_like_image(&bytes)).then(|| bytes.to_vec())
}

fn looks_like_image(bytes: &[u8]) -> bool {
    bytes.len() >= 4
        && ((bytes[0] == 0xFF && bytes[1] == 0xD8)
            || bytes.starts_with(b"\x89PNG")
            || bytes.starts_with(b"GIF8")
            || (bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP"))
}

fn ensure_in_folder(folder: &Path, fetched: Option<&[u8]>, force_discogs: bool) -> CoverOutcome {
    let mut outcome = CoverOutcome::default();
    let Ok(entries) = std::fs::read_dir(folder) else {
        return CoverOutcome {
            skipped: 1,
            ..CoverOutcome::default()
        };
    };
    let mut audio = Vec::new();
    let mut images = Vec::new();
    let mut has_cover_file = false;
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(extension) = extension(&path) else {
            continue;
        };
        if AUDIO_EXTENSIONS.contains(&extension.as_str()) {
            audio.push(path);
        } else if IMAGE_EXTENSIONS.contains(&extension.as_str()) {
            if entry
                .file_name()
                .to_string_lossy()
                .eq_ignore_ascii_case(COVER_FILE)
            {
                has_cover_file = true;
            }
            images.push(path);
        }
    }
    if audio.is_empty() {
        return CoverOutcome {
            skipped: 1,
            ..CoverOutcome::default()
        };
    }
    images.sort();
    let local_image = images.into_iter().next();
    // A fetched image is written once, under a name no real image uses, and removed after the pass.
    let scratch = fetched.and_then(|bytes| scratch_path(folder, bytes));
    let prefer_discogs = force_discogs && fetched.is_some();
    let image = if prefer_discogs {
        scratch.clone().or(local_image.clone())
    } else {
        local_image.clone().or_else(|| scratch.clone())
    };
    let Some(image) = image else {
        return CoverOutcome {
            skipped: 1,
            ..CoverOutcome::default()
        };
    };

    let mut needs_beside = false;
    for path in &audio {
        let picture_container = extension(path)
            .is_some_and(|extension| PICTURE_CONTAINERS.contains(&extension.as_str()));
        if !picture_container {
            needs_beside = true;
            continue;
        }
        if has_picture(path) && !prefer_discogs {
            outcome.skipped += 1;
            continue;
        }
        if embed_picture(path, &image) {
            outcome.embedded += 1;
        } else {
            // A container that promised a picture but refused one still gets the folder fallback.
            needs_beside = true;
            outcome.failed += 1;
        }
    }
    if needs_beside && (!has_cover_file || prefer_discogs) && write_beside(folder, &image) {
        outcome.written += 1;
    }
    if let Some(path) = scratch {
        let _removed = std::fs::remove_file(path);
    }
    outcome
}

/// The image file a fetched cover becomes. The extension is cosmetic — ffmpeg sniffs the bytes — but keeping the
/// original `.jpg` name out of the way means a user's own cover is never overwritten.
fn scratch_path(folder: &Path, bytes: &[u8]) -> Option<PathBuf> {
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    let id = NEXT.fetch_add(1, Ordering::Relaxed);
    let path = folder.join(format!(
        ".darksoulseek-cover-{}-{id}.jpg",
        std::process::id()
    ));
    std::fs::write(&path, bytes).ok()?;
    Some(path)
}

fn write_beside(folder: &Path, image: &Path) -> bool {
    std::fs::copy(image, folder.join(COVER_FILE)).is_ok()
}

/// Whether the file already carries an attached picture. A null output makes the map succeed only when there is a
/// video stream to map, which avoids needing ffprobe beside ffmpeg.
fn has_picture(file: &Path) -> bool {
    use std::process::Command;
    Command::new(super::ffmpeg::binary())
        .args(["-v", "error", "-i"])
        .arg(file)
        .args(["-map", "0:v", "-c", "copy", "-f", "null", "-"])
        .output()
        .is_ok_and(|output| output.status.success())
}

fn embed_picture(audio: &Path, image: &Path) -> bool {
    use std::process::Command;
    let Some(extension) = extension(audio) else {
        return false;
    };
    let temp = audio.with_file_name(format!(
        ".{}.cover-tmp.{extension}",
        audio
            .file_stem()
            .map_or("track", |stem| stem.to_str().unwrap_or("track"))
    ));
    let status = Command::new(super::ffmpeg::binary())
        .args(["-v", "error", "-y", "-i"])
        .arg(audio)
        .arg("-i")
        .arg(image)
        .args(["-map", "0:a", "-map", "1:v", "-c:a", "copy"])
        .args(["-c:v", if is_jpeg(image) { "copy" } else { "mjpeg" }])
        .args(["-disposition:v", "attached_pic"])
        .args(["-metadata:s:v", "title=Album cover"])
        .args(["-metadata:s:v", "comment=Cover (front)"])
        .arg(&temp)
        .status();
    let Ok(status) = status else {
        drop(std::fs::remove_file(&temp));
        return false;
    };
    if !status.success() {
        drop(std::fs::remove_file(&temp));
        return false;
    }
    std::fs::rename(&temp, audio).is_ok()
}

fn is_jpeg(image: &Path) -> bool {
    extension(image).is_some_and(|extension| extension == "jpg" || extension == "jpeg")
}

fn extension(path: &Path) -> Option<String> {
    path.extension()
        .and_then(std::ffi::OsStr::to_str)
        .map(str::to_ascii_lowercase)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_folder_without_audio_is_skipped() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("cover.jpg"), b"not really an image").unwrap();
        let outcome = ensure_in_folder(dir.path(), None, false);
        assert_eq!(
            outcome,
            CoverOutcome {
                skipped: 1,
                ..CoverOutcome::default()
            }
        );
    }

    #[test]
    fn a_fetched_cover_beside_aiff_is_written_and_a_second_pass_keeps_it() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("track.aiff"), b"audio").unwrap();
        let outcome = ensure_in_folder(dir.path(), Some(b"image bytes"), false);
        assert_eq!(outcome.written, 1);
        assert!(dir.path().join(COVER_FILE).exists());

        let again = ensure_in_folder(dir.path(), Some(b"other image"), false);
        assert_eq!(again.written, 0, "an existing cover is left alone");
        let leftovers = std::fs::read_dir(dir.path())
            .unwrap()
            .flatten()
            .filter(|entry| {
                entry
                    .file_name()
                    .to_string_lossy()
                    .starts_with(".darksoulseek-cover-")
            })
            .count();
        assert_eq!(leftovers, 0, "the fetched scratch image is removed");
    }

    #[test]
    fn forced_discogs_beats_a_stray_download_image() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("track.aiff"), b"audio").unwrap();
        std::fs::write(dir.path().join("peer-folder.jpg"), b"wrong art").unwrap();
        let outcome = ensure_in_folder(dir.path(), Some(b"discogs art"), true);
        assert_eq!(outcome.written, 1);
        assert_eq!(
            std::fs::read(dir.path().join(COVER_FILE)).unwrap(),
            b"discogs art"
        );
    }

    #[test]
    fn a_stray_download_image_wins_on_the_default_pass() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("track.aiff"), b"audio").unwrap();
        std::fs::write(dir.path().join("peer-folder.jpg"), b"peer art").unwrap();
        let outcome = ensure_in_folder(dir.path(), Some(b"discogs art"), false);
        assert_eq!(outcome.written, 1);
        assert_eq!(
            std::fs::read(dir.path().join(COVER_FILE)).unwrap(),
            b"peer art"
        );
    }
}
