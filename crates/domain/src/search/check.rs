//! S2: a file's size against what it claims. The byte count and the duration are hard to fake, so they can
//! contradict a claimed bitrate (lossy: strong evidence) or hint at a lossy source behind a lossless file
//! (weak: quiet music compresses well). Missing data means unchecked, never clean. Thresholds adapted from Seek
//! (github.com/IvaKap/seek, app/src/domain/quality.ts).

use crate::source::SourceFile;

/// Shorter files: tags and headers dominate the size.
const MIN_LENGTH_SECS: u32 = 30;
/// Below this claimed bitrate a size check says little.
const MIN_LOSSY_KBPS: u32 = 160;
/// slskd cannot tell VBR from CBR, and a VBR file can sit well below its average: 78 %, in percent.
const LOSSY_FLOOR_PERCENT: u128 = 78;
/// A real lossless encode stays above 30 % of uncompressed stereo PCM, in percent.
const LOSSLESS_FLOOR_PERCENT: u128 = 30;
const LOSSLESS_EXTENSIONS: [&str; 5] = ["flac", "wav", "aif", "aiff", "alac"];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FileCheck {
    Ok,
    /// A lossy file far smaller than its bitrate implies: hidden (S2).
    Contradicted,
    /// A lossless file small enough to hint at a lossy source: ranked lower, still shown.
    Inferred,
    Unchecked,
}

/// A source as a whole. A contradicted file makes it suspect, and suspect sources are never kept.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum SourceCheck {
    Clean,
    Unverified,
    Suspect,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SourceVerdict {
    pub check: SourceCheck,
    pub checked_files: u32,
    /// Contradicted plus inferred: what the UI says was flagged.
    pub flagged_files: u32,
}

/// `length_secs` is the peer's duration, or the Discogs duration of the track the file holds when the peer
/// sent none.
pub fn check_file(file: &SourceFile, length_secs: Option<u32>) -> FileCheck {
    let Some(length) = length_secs.filter(|length| *length >= MIN_LENGTH_SECS) else {
        return FileCheck::Unchecked;
    };
    if file.size == 0 {
        return FileCheck::Unchecked;
    }
    let bits = u128::from(file.size) * 8;
    let length = u128::from(length);

    if LOSSLESS_EXTENSIONS.contains(&file.extension.as_str()) {
        let (Some(sample_rate), Some(bit_depth)) = (file.sample_rate, file.bit_depth) else {
            return FileCheck::Unchecked;
        };
        let pcm_bits = u128::from(sample_rate) * u128::from(bit_depth) * 2 * length;
        return if bits * 100 < pcm_bits * LOSSLESS_FLOOR_PERCENT {
            FileCheck::Inferred
        } else {
            FileCheck::Ok
        };
    }

    let Some(kbps) = file.bit_rate.filter(|kbps| *kbps >= MIN_LOSSY_KBPS) else {
        return FileCheck::Unchecked;
    };
    let claimed_bits = u128::from(kbps) * 1000 * length;
    if bits * 100 < claimed_bits * LOSSY_FLOOR_PERCENT {
        FileCheck::Contradicted
    } else {
        FileCheck::Ok
    }
}

/// Clean needs no flag at all and at least half the files checked.
pub fn check_source(checks: &[FileCheck]) -> SourceVerdict {
    let count = |wanted: FileCheck| checks.iter().filter(|check| **check == wanted).count();
    let checked = checks.len() - count(FileCheck::Unchecked);
    let contradicted = count(FileCheck::Contradicted);
    let inferred = count(FileCheck::Inferred);
    let check = if contradicted > 0 {
        SourceCheck::Suspect
    } else if inferred == 0 && checked > 0 && checked * 2 >= checks.len() {
        SourceCheck::Clean
    } else {
        SourceCheck::Unverified
    };
    SourceVerdict {
        check,
        checked_files: u32::try_from(checked).unwrap_or(u32::MAX),
        flagged_files: u32::try_from(contradicted + inferred).unwrap_or(u32::MAX),
    }
}
