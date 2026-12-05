//! The `FFmpeg` executable: the copy the desktop bundles, or the one on `PATH`.
//!
//! The shell that carries `FFmpeg` calls [`set_bundled_ffmpeg`] once at startup. A dev build or a shell without a
//! bundled copy leaves the name alone, which is what `Command::new("ffmpeg")` did before this module existed.

use std::path::{Path, PathBuf};
use std::sync::OnceLock;

static BUNDLED: OnceLock<PathBuf> = OnceLock::new();

/// Points every `FFmpeg` call at the executable this shell carries. Called once, before the app starts working.
pub fn set_bundled_ffmpeg(path: PathBuf) {
    if let Err(already) = BUNDLED.set(path) {
        tracing::debug!(path = %already.display(), "the bundled ffmpeg was already set");
    }
}

/// The executable to run: the bundled one when the shell set it, else the `PATH` lookup.
pub(crate) fn binary() -> &'static Path {
    BUNDLED.get().map_or(Path::new("ffmpeg"), PathBuf::as_path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn without_a_bundle_ffmpeg_is_still_the_path_lookup() {
        assert_eq!(binary(), Path::new("ffmpeg"));
    }
}
