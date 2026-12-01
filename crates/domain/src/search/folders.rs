//! What peers answered, grouped the way a release is shared: one folder on one peer.

use std::collections::HashMap;

use super::text::fold;
use crate::quality::QualityTier;
use crate::values::PeerName;

/// slskd reports one average bitrate per file and cannot tell CBR from VBR: a V0 rip averages 220 to 280 kbps.
/// 220 is the floor of a genuine V1 encode, well above the 128 to 192 most low-quality folders hold.
pub const MP3_GOOD_KBPS: u32 = 220;

const AUDIO_EXTENSIONS: [&str; 11] = [
    "flac", "wav", "aif", "aiff", "alac", "mp3", "m4a", "ogg", "opus", "aac", "wma",
];

/// One file in a peer's answer, as slskd describes it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SharedFile {
    /// The peer's full path, with its own separators.
    pub path: String,
    pub size: u64,
    /// As declared; often empty.
    pub extension: String,
    pub bit_rate: Option<u32>,
    pub bit_depth: Option<u32>,
    pub sample_rate: Option<u32>,
    pub length_secs: Option<u32>,
    /// A locked file cannot be transferred.
    pub locked: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PeerAnswer {
    pub peer: PeerName,
    pub files: Vec<SharedFile>,
    pub free_slot: bool,
    pub upload_speed: u64,
    pub queue_length: u32,
}

/// An audio file in a folder, with its extension settled and its tier.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FolderFile {
    pub file: SharedFile,
    pub tier: QualityTier,
}

/// One folder on one peer: what a source is made of.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Folder {
    pub peer: PeerName,
    pub directory: String,
    pub files: Vec<FolderFile>,
    /// The tier most files share; ties go to the better tier.
    pub tier: QualityTier,
    pub free_slot: bool,
    pub upload_speed: u64,
    pub queue_length: u32,
    /// The folded path. The artist must be here: a folder named after the artist identifies the release.
    pub folder_text: String,
    /// The folded file names. The title is often only here ("01 where is my sunshine.mp3"); never the artist.
    pub file_names_text: String,
}

/// The file's extension, from the file name when slskd sends none.
pub fn extension_of(path: &str, declared: &str) -> String {
    let declared = declared.trim();
    let declared = declared.strip_prefix('.').unwrap_or(declared);
    if !declared.is_empty() {
        return declared.to_lowercase();
    }
    base_name(path)
        .rsplit_once('.')
        .map(|(_, extension)| extension.to_lowercase())
        .unwrap_or_default()
}

/// The tier of an audio file, `None` for anything else (covers, logs, cue sheets).
pub fn classify(
    path: &str,
    declared_extension: &str,
    bit_rate: Option<u32>,
) -> Option<QualityTier> {
    let extension = extension_of(path, declared_extension);
    if !AUDIO_EXTENSIONS.contains(&extension.as_str()) {
        return None;
    }
    Some(match extension.as_str() {
        "flac" => QualityTier::Flac,
        "wav" | "aif" | "aiff" => QualityTier::Wav,
        "alac" => QualityTier::Alac,
        // An MP3 with no bitrate cannot be judged.
        "mp3" => match bit_rate {
            Some(kbps) if kbps >= MP3_GOOD_KBPS => QualityTier::Mp3High,
            Some(_) => QualityTier::Mp3Low,
            None => QualityTier::Other,
        },
        // m4a holds AAC or ALAC, which the file list cannot tell apart.
        _ => QualityTier::Other,
    })
}

/// Every peer's audio files grouped by folder, in the order the peers answered. Locked files never count.
pub fn folders_of(answers: &[PeerAnswer]) -> Vec<Folder> {
    let mut folders = Vec::new();
    for answer in answers {
        let mut by_directory: Vec<(String, Vec<FolderFile>)> = Vec::new();
        let mut index: HashMap<String, usize> = HashMap::new();
        for file in audio_files(answer) {
            let directory = directory_of(&file.file.path).to_owned();
            let at = *index.entry(directory.clone()).or_insert_with(|| {
                by_directory.push((directory, Vec::new()));
                by_directory.len() - 1
            });
            by_directory[at].1.push(file);
        }
        for (directory, files) in by_directory {
            let folder_text = fold(&directory);
            folders.push(folder(answer, directory, files, folder_text));
        }
    }
    folders
}

/// One folder per audio file, for a track search: a track lives in a file, so matching a folder would find the
/// album and not the song. The folder's name still counts, as peers often leave the artist to it.
pub fn track_folders_of(answers: &[PeerAnswer]) -> Vec<Folder> {
    answers
        .iter()
        .flat_map(|answer| {
            audio_files(answer).map(move |file| {
                let directory = directory_of(&file.file.path).to_owned();
                let folder_text = fold(&format!("{directory} {}", base_name(&file.file.path)));
                folder(answer, directory, vec![file], folder_text)
            })
        })
        .collect()
}

fn audio_files(answer: &PeerAnswer) -> impl Iterator<Item = FolderFile> + '_ {
    answer
        .files
        .iter()
        .filter(|file| !file.locked)
        .filter_map(|file| {
            let tier = classify(&file.path, &file.extension, file.bit_rate)?;
            let mut file = file.clone();
            file.extension = extension_of(&file.path, &file.extension);
            Some(FolderFile { file, tier })
        })
}

fn folder(
    answer: &PeerAnswer,
    directory: String,
    files: Vec<FolderFile>,
    folder_text: String,
) -> Folder {
    let names: Vec<&str> = files
        .iter()
        .map(|file| base_name(&file.file.path))
        .collect();
    Folder {
        peer: answer.peer.clone(),
        tier: dominant_tier(&files),
        file_names_text: fold(&names.join(" ")),
        directory,
        files,
        free_slot: answer.free_slot,
        upload_speed: answer.upload_speed,
        queue_length: answer.queue_length,
        folder_text,
    }
}

fn dominant_tier(files: &[FolderFile]) -> QualityTier {
    let mut counts: HashMap<QualityTier, usize> = HashMap::new();
    for file in files {
        *counts.entry(file.tier).or_default() += 1;
    }
    counts
        .into_iter()
        .max_by(|(tier_a, count_a), (tier_b, count_b)| {
            count_a.cmp(count_b).then(tier_b.cmp(tier_a))
        })
        .map_or(QualityTier::Other, |(tier, _)| tier)
}

/// The last component of a peer path, whichever separator the peer uses.
pub fn base_name(path: &str) -> &str {
    path.rsplit(['\\', '/']).next().unwrap_or(path)
}

/// Everything before the last component, kept as the peer wrote it so a transfer can ask for it back.
pub fn directory_of(path: &str) -> &str {
    path.rfind(['\\', '/']).map_or("", |at| &path[..at])
}
