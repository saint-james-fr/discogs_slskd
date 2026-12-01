//! Reading what a downloaded file really is (M6-U3): its duration, bitrate, sample rate and bit depth, taken from the
//! container's own header.
//!
//! **No ffmpeg process.** The plan assumed an ffprobe call, but the numbers S2 needs — duration above all — are in every
//! container's header, and `lofty` already parses all of them (it is the tag writer's dependency). Spawning a binary per
//! file would add a packaged sidecar, a failure mode, and latency, to read 42 bytes of FLAC and the `mvhd` box of an
//! M4A. The old app took the same view: `durationOf` walks the header rather than shelling out.
//!
//! This is the input to two decisions:
//!
//! - **The post-download S2 check** (row S2's download half): a file whose real duration contradicts the quality it
//!   claimed is not filed. At search time the *peer's* claimed duration was the only evidence; now the bytes are here.
//! - **The transcode verdict** (row 8.5): a lossless file that decodes to far less than its format implies is a lossy
//!   source wearing a lossless header.

use std::path::Path;

use lofty::file::AudioFile as _;
use lofty::probe::Probe;

/// What a file's header says about it. Every field is optional because a container may omit it, and a missing field is
/// "not checked", never "clean".
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct AudioTruth {
    /// Whole seconds, which is the precision the size check works in.
    pub duration_secs: Option<u32>,
    pub bitrate_kbps: Option<u32>,
    pub sample_rate: Option<u32>,
    pub bit_depth: Option<u8>,
}

/// Reads the file's own numbers, or `None` when the container cannot be read (a truncated download, or a file that is
/// not audio at all). `None` means the caller cannot check it, which is exactly what it must say rather than guessing.
#[must_use]
pub fn read_audio(path: &Path) -> Option<AudioTruth> {
    let tagged = Probe::open(path)
        .ok()?
        // Artwork is skipped: this reads the duration and bitrate, and a picture block can cost a megabyte read per
        // file on a network share.
        .options(lofty::config::ParseOptions::new().read_cover_art(false))
        .read()
        .ok()?;
    let properties = tagged.properties();
    let duration = properties.duration();
    let secs = duration.as_secs();
    Some(AudioTruth {
        duration_secs: u32::try_from(secs).ok().filter(|secs| *secs > 0),
        bitrate_kbps: properties.overall_bitrate(),
        sample_rate: properties.sample_rate(),
        bit_depth: properties.bit_depth(),
    })
}

#[cfg(test)]
mod tests {
    #![expect(
        clippy::disallowed_methods,
        reason = "the test writes a real file, because reading its header is what is under test"
    )]

    use std::fs;

    use super::*;

    /// The same one-second FLAC the tag tests use: real audio, so its header carries real numbers.
    const PEER_FLAC: &[u8] = include_bytes!("../../tests/fixtures/tags/peer.flac");

    fn write(dir: &Path, name: &str, bytes: &[u8]) -> std::path::PathBuf {
        let path = dir.join(name);
        fs::write(&path, bytes).expect("the fixture");
        path
    }

    #[test]
    fn a_real_flac_reports_its_own_numbers() {
        let dir = tempfile::tempdir().expect("a temp dir");
        let path = write(dir.path(), "peer.flac", PEER_FLAC);

        let truth = read_audio(&path).expect("a readable file");

        assert_eq!(
            truth.duration_secs,
            Some(1),
            "the fixture is one second of audio"
        );
        assert_eq!(truth.sample_rate, Some(44_100));
        assert!(truth.bit_depth.is_some(), "a FLAC carries its bit depth");
        assert!(truth.bitrate_kbps.is_some(), "and its overall bitrate");
    }

    #[test]
    fn a_file_that_is_not_audio_has_no_numbers_rather_than_zeroes() {
        let dir = tempfile::tempdir().expect("a temp dir");
        let path = write(dir.path(), "notes.flac", b"this is not audio");

        assert_eq!(
            read_audio(&path),
            None,
            "unreadable means unchecked, never clean"
        );
    }

    #[test]
    fn a_missing_file_is_unchecked_not_an_error() {
        assert_eq!(read_audio(Path::new("/nowhere/nothing.flac")), None);
    }
}
