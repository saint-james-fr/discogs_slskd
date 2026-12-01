use serde::{Deserialize, Serialize};

use crate::values::{PeerName, Position, Timestamp};

/// One folder on one peer that a search matched to the release. Only what the peer said is stored; tier,
/// coverage, size check and rank are computed when read (`search::rank_sources`), so a rule change applies to
/// sources already found.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Source {
    pub peer: PeerName,
    /// As the peer wrote it.
    pub directory: String,
    pub files: Vec<SourceFile>,
    pub free_slot: bool,
    pub upload_speed: u64,
    pub queue_length: u32,
    /// From `search::match_folder`, in thousandths.
    pub match_score: u16,
    pub found_by: FoundBy,
    /// Once a transfer from this peer fails, the source is not used again for this release (failover).
    pub rejected_at: Option<Timestamp>,
}

/// An audio file of a source, as slskd described it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SourceFile {
    /// The peer's full path: what a transfer asks for.
    pub path: String,
    pub size: u64,
    /// Settled from the file name when slskd sent none.
    pub extension: String,
    pub bit_rate: Option<u32>,
    pub bit_depth: Option<u32>,
    pub sample_rate: Option<u32>,
    pub length_secs: Option<u32>,
}

/// A share's identity: the peer and the files it offers, by name and quality. A peer re-sharing one rip under
/// three folder names is one share, not three rows in the sources pane; the folder and the byte size are left out
/// on purpose (a copy differs there), while a different rendition keeps a different quality and stays separate.
pub type ShareKey = (PeerName, Vec<ShareFile>);
pub type ShareFile = (
    String,
    String,
    Option<u32>,
    Option<u32>,
    Option<u32>,
    Option<u32>,
);

#[must_use]
pub fn share_key(source: &Source) -> ShareKey {
    let mut files: Vec<ShareFile> = source
        .files
        .iter()
        .map(|file| {
            let name = file
                .path
                .rsplit(['\\', '/'])
                .next()
                .unwrap_or(&file.path)
                .to_ascii_lowercase();
            (
                name,
                file.extension.to_ascii_lowercase(),
                file.bit_rate,
                file.bit_depth,
                file.sample_rate,
                file.length_secs,
            )
        })
        .collect();
    files.sort();
    (source.peer.clone(), files)
}

/// A release search replaces the sources it found last time; a track search adds to them.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(tag = "kind", content = "position", rename_all = "snake_case")]
pub enum FoundBy {
    ReleaseSearch,
    TrackSearch(Position),
}

/// The last release search: when, with which words, and how many sources it left after the size check.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LastSearch {
    pub at: Timestamp,
    pub query: String,
    pub found: u32,
}

/// The query that last found usable sources (S8). Later searches start with it. A query the user typed is
/// never replaced automatically.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct QueryMemory {
    pub query: String,
    pub typed: bool,
}

impl QueryMemory {
    /// What the memory becomes after `query` found usable sources.
    pub fn after_success(current: Option<&Self>, query: &str, typed: bool) -> Option<Self> {
        match current {
            Some(memory) if memory.typed && !typed => Some(memory.clone()),
            _ => Some(Self {
                query: query.to_owned(),
                typed,
            }),
        }
    }
}
