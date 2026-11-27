//! The corpus record shapes. `serde` types shared by the recorder (which writes) and the loader (which reads), so
//! a fixture cannot drift from the tests that consume it.

use std::path::PathBuf;

use serde::{Deserialize, Serialize};

/// Why the committed fixtures could not be read.
#[derive(Debug, thiserror::Error)]
pub enum CorpusError {
    #[error("reading {path}: {source}")]
    Read {
        path: PathBuf,
        source: std::io::Error,
    },
    #[error("parsing {path}: {source}")]
    Parse {
        path: PathBuf,
        source: serde_json::Error,
    },
}

/// The capture's provenance. Written once by the recorder, reviewed like code.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Manifest {
    /// `YYYY-MM-DD`, passed in by the recording command so no clock is read here.
    pub captured_on: String,
    pub slskd_version: String,
    /// The deterministic seed the sampler used; the same store and seed give the same releases.
    pub seed: u64,
    pub release_searches: u32,
    pub track_searches: u32,
    pub offers: u32,
    pub peers: u32,
    pub files: u32,
    /// What the store snapshot was, without anyone's absolute path.
    pub store: String,
    pub note: String,
}

/// Which kind of search produced an offer. A release search answers with folders; a track search answers with the
/// folder around one file.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SearchMode {
    Release,
    Track,
}

/// One peer's answer, as the corpus keeps it. A search is the set of offers sharing `search`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OfferRecord {
    /// Stable across one capture: `release-01`, `track-07`.
    pub search: String,
    pub mode: SearchMode,
    pub query: String,
    /// The Discogs release the query came from, when it has one (a manual "Other" release may not).
    #[serde(default)]
    pub discogs: Option<i64>,
    /// Sanitized: `peer-01`. Never the real Soulseek username.
    pub peer: String,
    pub directory: String,
    pub free_slot: bool,
    pub upload_speed: u64,
    pub queue_length: u32,
    pub files: Vec<FileRecord>,
    /// Hand-reviewed expectation. `None` means the offer takes part in the bulk invariants only.
    #[serde(default)]
    pub expect: Option<Expectation>,
}

/// One file a peer reported, with the fields the matcher and the size check use.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FileRecord {
    pub path: String,
    pub size: u64,
    pub extension: String,
    pub bit_rate: Option<u32>,
    pub bit_depth: Option<u32>,
    pub sample_rate: Option<u32>,
    pub length_secs: Option<u32>,
    /// A peer can lock a file; slskd reports it and no transfer can be requested.
    #[serde(default)]
    pub locked: bool,
}

/// What the app should do with a curated offer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Expectation {
    pub outcome: Outcome,
    /// Transfers queued when the expectation is `queued`.
    #[serde(default)]
    pub transfers: u32,
    /// A substring of the refusal message when the expectation is `refused`.
    #[serde(default)]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Outcome {
    Queued,
    Refused,
}

/// One filed track's own path against its own title: matcher ground truth, not a peer answer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FiledRecord {
    #[serde(default)]
    pub discogs: Option<i64>,
    pub artist: String,
    pub title: String,
    pub duration_ms: Option<i64>,
    /// Relative to the library root.
    pub path: String,
}

/// A sampled release's real tracklist, so a linked pick can be judged against the catalog it was searched for.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CatalogRecord {
    pub discogs: i64,
    pub artist: String,
    pub title: String,
    pub tracks: Vec<CatalogTrack>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CatalogTrack {
    pub position: String,
    pub title: String,
    pub duration_ms: Option<i64>,
}

impl CatalogRecord {
    /// The Discogs side as the scenario harness takes it, with the store's real durations.
    pub fn discogs_release(&self) -> crate::fixtures::DiscogsRelease {
        let name = format!("{} - {}", self.artist, self.title);
        let tracks: Vec<(&str, &str, Option<u64>)> = self
            .tracks
            .iter()
            .map(|track| {
                (
                    track.position.as_str(),
                    track.title.as_str(),
                    track
                        .duration_ms
                        .and_then(|ms| u64::try_from(ms).ok())
                        .map(|ms| ms / 1000),
                )
            })
            .collect();
        crate::fixtures::release_tracks_with_durations(self.discogs, &name, &tracks)
    }
}

/// What the corpus harness claims to cover, kept as data so a journey without cases is visible.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Coverage {
    pub journeys: Vec<JourneyEntry>,
    pub refusals: Vec<RefusalEntry>,
}

impl Coverage {
    /// One journey's declared coverage.
    pub fn journey(&self, name: &str) -> Option<&JourneyEntry> {
        self.journeys.iter().find(|entry| entry.name == name)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct JourneyEntry {
    pub name: String,
    pub state: JourneyState,
    #[serde(default)]
    pub cases: u32,
    /// Why a deferred journey is deferred, or what a matrix covers.
    #[serde(default)]
    pub note: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum JourneyState {
    /// A generated matrix exists and runs in the gate.
    Matrix,
    /// Declared, not yet generated; the note says what is missing.
    Deferred,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RefusalEntry {
    /// The message the user sees (a substring of the domain's error).
    pub reason: String,
    /// Where a case produces it.
    pub covered_by: String,
}

/// A reviewed case where the filed path does not verify against its title (a wrong file on disk, or a naming
/// convention the matcher is deliberately allowed to miss).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Exception {
    #[serde(default)]
    pub discogs: Option<i64>,
    pub path: String,
    pub reason: String,
    /// Where the review is recorded: a release id, a report line, a note.
    pub evidence: String,
}

impl SearchMode {
    /// The domain mode this capture used.
    pub fn lookup_mode(self) -> domain::lookup::LookupMode {
        match self {
            Self::Release => domain::lookup::LookupMode::Release,
            Self::Track => domain::lookup::LookupMode::Track,
        }
    }
}

impl FileRecord {
    /// The domain file this record describes.
    pub fn shared_file(&self) -> domain::search::SharedFile {
        domain::search::SharedFile {
            path: self.path.clone(),
            size: self.size,
            extension: self.extension.clone(),
            bit_rate: self.bit_rate,
            bit_depth: self.bit_depth,
            sample_rate: self.sample_rate,
            length_secs: self.length_secs,
            locked: self.locked,
        }
    }

    /// The file as the search/pick code sees it (no `locked`: a source file is what lookup keeps).
    pub fn source_file(&self) -> domain::SourceFile {
        domain::SourceFile {
            path: self.path.clone(),
            size: self.size,
            extension: self.extension.clone(),
            bit_rate: self.bit_rate,
            bit_depth: self.bit_depth,
            sample_rate: self.sample_rate,
            length_secs: self.length_secs,
        }
    }

    /// The recorder's side: one reported file as a record.
    pub fn of(file: &domain::search::SharedFile) -> Self {
        Self {
            path: file.path.clone(),
            size: file.size,
            extension: file.extension.clone(),
            bit_rate: file.bit_rate,
            bit_depth: file.bit_depth,
            sample_rate: file.sample_rate,
            length_secs: file.length_secs,
            locked: file.locked,
        }
    }
}

impl OfferRecord {
    /// The peer's answer in the shape `domain::lookup` consumes.
    pub fn peer_answer(&self) -> domain::search::PeerAnswer {
        domain::search::PeerAnswer {
            peer: domain::PeerName(self.peer.clone()),
            files: self.files.iter().map(FileRecord::shared_file).collect(),
            free_slot: self.free_slot,
            upload_speed: self.upload_speed,
            queue_length: self.queue_length,
        }
    }
}
