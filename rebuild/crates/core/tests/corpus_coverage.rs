//! The corpus harness's own inventory.
//!
//! A journey without a matrix, or a refusal reason the domain can produce but no case names, fails here — the same
//! way a stale IPC binding fails the gate. The manifest is data (`fixtures/corpus/coverage.json`) so the gap is
//! reviewable, and this file is the exhaustive side that makes adding a variant a compile error.

use domain::{DownloadBlocked, MatchProblem, Position};
use dss_testkit::corpus::{self, JourneyState};

/// Every journey the harness promises to cover. A name here must appear in the manifest; adding one turns the
/// gate red until its matrix (or a reasoned deferral) exists.
const JOURNEYS: [&str; 11] = [
    "matcher",
    "filed-ratchet",
    "download",
    "lookup",
    "transfers",
    "hunt-auto",
    "needs-you",
    "filing",
    "disk",
    "engine",
    "settings",
];

#[test]
fn the_manifest_declares_every_journey() {
    let coverage = corpus::coverage().expect("the committed coverage manifest loads");
    for journey in JOURNEYS {
        let Some(entry) = coverage.journey(journey) else {
            panic!("{journey} has no entry in the coverage manifest");
        };
        match entry.state {
            JourneyState::Matrix => assert!(
                entry.cases > 0,
                "{journey} claims a matrix but declares no cases"
            ),
            JourneyState::Deferred => assert!(
                entry
                    .note
                    .as_deref()
                    .is_some_and(|note| !note.trim().is_empty()),
                "{journey} is deferred without saying what is missing"
            ),
        }
    }
    for entry in &coverage.journeys {
        assert!(
            JOURNEYS.contains(&entry.name.as_str()),
            "the manifest names {}, which the journey list does not",
            entry.name
        );
    }
}

#[test]
fn every_refusal_reason_is_declared() {
    let coverage = corpus::coverage().expect("the committed coverage manifest loads");
    for blocked in variants() {
        // The exhaustive match below fails to compile when the domain gains a variant, so a new refusal cannot
        // quietly arrive without a manifest decision.
        let label = name(&blocked);
        let message = blocked.to_string();
        let declared = coverage
            .refusals
            .iter()
            .any(|entry| message.contains(entry.reason.as_str()));
        assert!(
            declared,
            "the manifest has no entry for the {label} refusal ({message:?})"
        );
    }
    for entry in &coverage.refusals {
        assert!(
            JOURNEYS.contains(&entry.covered_by.as_str()) || entry.covered_by == "domain-acquire",
            "{} is covered by {}, which is not a journey",
            entry.reason,
            entry.covered_by
        );
    }
}

/// One value per variant, so `name` must be updated when the domain grows one.
fn variants() -> Vec<DownloadBlocked> {
    vec![
        DownloadBlocked::NoSources,
        DownloadBlocked::NothingMissing,
        DownloadBlocked::NoFileForTrack(Position("1".to_owned())),
        DownloadBlocked::UnverifiedFile {
            position: Position("1".to_owned()),
            problem: MatchProblem::Title,
        },
        DownloadBlocked::SourceChanged,
        DownloadBlocked::UnknownSize,
        DownloadBlocked::NothingChosen,
    ]
}

/// The exhaustive half: adding a `DownloadBlocked` variant is a compile error here.
fn name(blocked: &DownloadBlocked) -> &'static str {
    match blocked {
        DownloadBlocked::NoSources => "no-sources",
        DownloadBlocked::NothingMissing => "nothing-missing",
        DownloadBlocked::NoFileForTrack(_) => "no-file-for-track",
        DownloadBlocked::UnverifiedFile { .. } => "unverified-file",
        DownloadBlocked::SourceChanged => "source-changed",
        DownloadBlocked::UnknownSize => "unknown-size",
        DownloadBlocked::NothingChosen => "nothing-chosen",
    }
}
