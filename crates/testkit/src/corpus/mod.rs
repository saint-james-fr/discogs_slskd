//! The committed corpus: real folder shapes, real search answers, and the library's own filed paths.
//!
//! One fact per line, typed. The loader rejects an unknown field, so a typo in a fixture fails loudly rather than
//! being ignored. Nothing here reads the live store, the network or the user's disk: the recorder that produced
//! these files is a one-time tool (`crates/core/examples/record_corpus.rs`), and the files are committed.

use std::path::{Path, PathBuf};

use serde::Deserialize;

mod record;
mod trace;

pub use record::{
    CatalogRecord, CatalogTrack, CorpusError, Coverage, Exception, Expectation, FileRecord,
    FiledRecord, JourneyEntry, JourneyState, Manifest, OfferRecord, Outcome, RefusalEntry,
    SearchMode,
};
pub use trace::explain_download;

/// The fixtures' directory, resolved from this crate so tests do not depend on the working directory.
pub fn root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../core/tests/fixtures/corpus")
}

/// The capture's provenance: what produced these files, and how to reproduce the sample.
pub fn manifest() -> Result<Manifest, CorpusError> {
    read_json(&root().join("MANIFEST.json"))
}

/// Every captured peer offer, in file order.
pub fn offers() -> Result<Vec<OfferRecord>, CorpusError> {
    read_jsonl(&root().join("offers").join("live.jsonl"))
}

/// Hand-written cases with a reviewed expectation, alongside the captured bulk. Each is real data (a folder a
/// peer really offered) with one labelled outcome.
pub fn curated() -> Result<Vec<OfferRecord>, CorpusError> {
    let path = root().join("offers").join("curated.jsonl");
    if !path.exists() {
        return Ok(Vec::new());
    }
    read_jsonl(&path)
}

/// The sampled releases' real tracklists, for linked picks.
pub fn catalogs() -> Result<Vec<CatalogRecord>, CorpusError> {
    read_jsonl(&root().join("catalogs.jsonl"))
}

/// The catalog of one Discogs release, when the sample captured it.
pub fn catalog(discogs: i64) -> Result<Option<CatalogRecord>, CorpusError> {
    Ok(catalogs()?.into_iter().find(|row| row.discogs == discogs))
}

/// What the harness claims to cover: every journey and every refusal reason.
pub fn coverage() -> Result<Coverage, CorpusError> {
    read_json(&root().join("coverage.json"))
}

/// The library's own `title` ↔ `filed_path` pairs, the matcher's ground truth.
pub fn filed() -> Result<Vec<FiledRecord>, CorpusError> {
    read_jsonl(&root().join("filed-ground-truth.jsonl"))
}

/// Reviewed rows where the library's own file does not verify against its title.
pub fn exceptions() -> Result<Vec<Exception>, CorpusError> {
    read_json(&root().join("exceptions.json"))
}

fn read_json<T: for<'de> Deserialize<'de>>(path: &Path) -> Result<T, CorpusError> {
    let body = std::fs::read_to_string(path).map_err(|source| CorpusError::Read {
        path: path.to_owned(),
        source,
    })?;
    serde_json::from_str(&body).map_err(|source| CorpusError::Parse {
        path: path.to_owned(),
        source,
    })
}

fn read_jsonl<T: for<'de> Deserialize<'de>>(path: &Path) -> Result<Vec<T>, CorpusError> {
    let body = std::fs::read_to_string(path).map_err(|source| CorpusError::Read {
        path: path.to_owned(),
        source,
    })?;
    body.lines()
        .filter(|line| !line.trim().is_empty())
        .map(|line| {
            serde_json::from_str(line).map_err(|source| CorpusError::Parse {
                path: path.to_owned(),
                source,
            })
        })
        .collect()
}
