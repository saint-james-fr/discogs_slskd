//! What a release needs next, and what the user can do about it. Pure: the release and its ranked sources in, the
//! next action out, so the list row, the release page and the eligibility invariant all read one function.

use crate::release::{FailureReason, Release, TrackOutcome, TransferState};
use crate::retry::TrackRetry;
use crate::search::{RankedSource, is_contested};
use crate::values::Position;

/// The thing the app offers on a release, one at a time.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NextActionKind {
    /// Nobody has hunted it: start.
    Hunt,
    /// A hunt is running: stop it.
    StopHunt,
    /// A source holds the wanted tracks: take it.
    DownloadBest,
    /// Several sources disagree and the choice is the user's: compare them.
    Compare,
    /// Every source is below the floor, or the failing one was: take one by hand anyway.
    TakeAnyway,
    /// Download retries are running: wait, or try now.
    Retry,
    /// Downloads are in flight and can be stopped (story 6.2).
    Cancel,
    /// The user has to fix something the app cannot (a folder it cannot write).
    Review,
    /// Nothing to start: filed, nothing wanted, or a tracklist missing.
    None,
}

/// One action with the words that go with it: the state line, the evidence under it, and the button.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NextAction {
    pub action: NextActionKind,
    pub headline: String,
    pub detail: String,
    /// Empty when there is no button.
    pub label: String,
}

/// What the release is doing, as one value. This is `Rollup::status` plus the two facts the list needs that it does
/// not carry: an active transfer and a search that is queued or running.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Phase {
    NoTracks,
    NothingWanted,
    Complete,
    Transferring,
    CandidatesFound,
    Hunting,
    NotHunted,
}

impl Phase {
    /// The plain status, before the activity on top of it.
    #[must_use]
    pub fn of(release: &Release) -> Self {
        if release.tracks.is_empty() {
            return Self::NoTracks;
        }
        if release.tracks.iter().all(|track| !track.wanted) {
            return Self::NothingWanted;
        }
        if release.wanted_missing().next().is_none() {
            return Self::Complete;
        }
        if release
            .transfers
            .iter()
            .any(|transfer| transfer.state.is_active())
        {
            return Self::Transferring;
        }
        if release.is_hunting() {
            return if release.sources.is_empty() {
                Self::Hunting
            } else {
                Self::CandidatesFound
            };
        }
        Self::NotHunted
    }
}

/// The next action for a release, given its ranked sources (empty when it has none).
#[must_use]
pub fn next_action(release: &Release, ranked: &[RankedSource<'_>]) -> NextAction {
    let missing = count(release.wanted_missing().count());
    let some_track =
        |headline: &str, detail: String, action: NextActionKind, label: &str| NextAction {
            action,
            headline: headline.to_owned(),
            detail,
            label: label.to_owned(),
        };

    match Phase::of(release) {
        Phase::NoTracks => some_track(
            "No tracklist",
            "Discogs has not sent this release's tracks yet.".to_owned(),
            NextActionKind::None,
            "",
        ),
        Phase::NothingWanted => some_track(
            "Nothing wanted",
            "Every track is unticked, so there is nothing to hunt.".to_owned(),
            NextActionKind::None,
            "",
        ),
        Phase::Complete => some_track("In library", String::new(), NextActionKind::None, ""),
        Phase::Transferring => {
            let active = count(
                release
                    .transfers
                    .iter()
                    .filter(|transfer| transfer.state.is_active())
                    .count(),
            );
            // A download in flight can always be stopped: that is the user's escape from a dead peer (6.2).
            some_track(
                "Downloading",
                format!("{active} of {missing} tracks on the way"),
                NextActionKind::Cancel,
                "Cancel",
            )
        }
        Phase::CandidatesFound => {
            // A track that failed and is waiting for its next automatic try is the more urgent fact: the sources
            // on the release may all have been tried already.
            if let Some(retrying) = retrying(release) {
                return some_track("Retrying", retrying, NextActionKind::Retry, "Try now");
            }
            let all_below_floor =
                !ranked.is_empty() && ranked.iter().all(|source| source.below_floor);
            if all_below_floor {
                return some_track(
                    "Under your floor",
                    "Every source is below the quality you asked for.".to_owned(),
                    NextActionKind::TakeAnyway,
                    "Take anyway",
                );
            }
            if is_contested(ranked, &release.tracks) {
                return some_track(
                    "Sources disagree",
                    "The best quality and the most complete are not the same one.".to_owned(),
                    NextActionKind::Compare,
                    "Compare",
                );
            }
            some_track(
                "A source is ready",
                String::new(),
                NextActionKind::DownloadBest,
                "Download",
            )
        }
        Phase::Hunting => some_track("Hunting", String::new(), NextActionKind::StopHunt, "Stop"),
        Phase::NotHunted => some_track(
            "Not hunted",
            format!(
                "{missing} {} still missing",
                if missing == 1 {
                    "track is"
                } else {
                    "tracks are"
                }
            ),
            NextActionKind::Hunt,
            "Hunt",
        ),
    }
}

/// "1 track, retry 2 of 5 in about an hour", when a track is waiting for another automatic try.
fn retrying(release: &Release) -> Option<String> {
    let track = release.tracks.iter().find(|track| {
        track.wanted
            && !matches!(track.outcome, TrackOutcome::Filed { .. })
            && track.retry.is_some_and(|retry| !retry.exhausted())
    })?;
    let retry = track.retry?;
    Some(format!(
        "{} · retry {} of {}",
        track.position.0,
        retry.attempts,
        TrackRetry::MAX_ATTEMPTS
    ))
}

/// A transfer that failed because the library could not be written: only the user can fix the folder.
#[must_use]
pub fn cannot_file(release: &Release) -> Option<Position> {
    release
        .transfers
        .iter()
        .find(|transfer| {
            matches!(
                transfer.state,
                TransferState::Failed(FailureReason::LibraryWrite)
            )
        })
        .map(|transfer| transfer.track.clone())
}

fn count(value: usize) -> u32 {
    u32::try_from(value).unwrap_or(u32::MAX)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::builder::ReleaseBuilder;
    use crate::quality::QualityTier;
    use crate::release::{Transfer, TransferState};
    use crate::search::{RankRules, rank_sources};
    use crate::source::{FoundBy, Source, SourceFile};
    use crate::values::{ReleaseId, Timestamp};

    fn source(peer: &str, titles: &[&str], extension: &str) -> Source {
        Source {
            peer: peer.into(),
            directory: format!("Music\\{peer}\\Album"),
            files: titles
                .iter()
                .enumerate()
                .map(|(index, title)| SourceFile {
                    path: format!("Music\\{peer}\\Album\\{:02} {title}.{extension}", index + 1),
                    size: if extension == "mp3" {
                        9_600_000
                    } else {
                        30_000_000
                    },
                    extension: extension.into(),
                    bit_rate: (extension == "mp3").then_some(320),
                    bit_depth: (extension != "mp3").then_some(16),
                    sample_rate: (extension != "mp3").then_some(44_100),
                    length_secs: Some(180),
                })
                .collect(),
            free_slot: true,
            upload_speed: 1_000,
            queue_length: 0,
            match_score: 1000,
            found_by: FoundBy::ReleaseSearch,
            rejected_at: None,
        }
    }

    fn ranked(release: &Release, floor: Option<QualityTier>) -> Vec<RankedSource<'_>> {
        rank_sources(
            release,
            RankRules {
                floor,
                ..RankRules::DEFAULT
            },
            &crate::PeerFilters::default(),
        )
    }

    fn next(release: &Release) -> NextAction {
        next_action(release, &ranked(release, None))
    }

    #[test]
    fn a_release_nobody_hunted_says_so_and_offers_hunting() {
        let release = ReleaseBuilder::new(ReleaseId(1))
            .tracks(&["A1", "A2"])
            .build()
            .unwrap();

        let action = next(&release);
        assert_eq!(action.action, NextActionKind::Hunt);
        assert_eq!(action.label, "Hunt");
        assert_eq!(action.headline, "Not hunted");
        assert_eq!(action.detail, "2 tracks are still missing");
    }

    #[test]
    fn hunting_offers_stopping() {
        let release = ReleaseBuilder::new(ReleaseId(1))
            .tracks(&["A1"])
            .hunting(Timestamp(0))
            .build()
            .unwrap();

        assert_eq!(next(&release).action, NextActionKind::StopHunt);
        assert_eq!(next(&release).label, "Stop");
    }

    #[test]
    fn a_ready_source_offers_the_download() {
        let mut release = ReleaseBuilder::new(ReleaseId(1))
            .tracks(&["A1", "A2"])
            .hunting(Timestamp(0))
            .build()
            .unwrap();
        release
            .sources
            .push(source("peer", &["Track A1", "Track A2"], "flac"));

        let action = next(&release);
        assert_eq!(action.action, NextActionKind::DownloadBest);
        assert_eq!(action.label, "Download");
        assert_eq!(action.headline, "A source is ready");
    }

    #[test]
    fn a_source_below_the_floor_is_the_users_choice() {
        let mut release = ReleaseBuilder::new(ReleaseId(1))
            .tracks(&["A1"])
            .hunting(Timestamp(0))
            .build()
            .unwrap();
        release.sources.push(source("lossy", &["Track A1"], "mp3"));

        let action = next_action(&release, &ranked(&release, Some(QualityTier::Flac)));
        assert_eq!(action.action, NextActionKind::TakeAnyway);
        assert_eq!(action.label, "Take anyway");
        assert_eq!(action.headline, "Under your floor");
    }

    #[test]
    fn a_track_waiting_for_a_retry_is_the_more_urgent_fact() {
        let mut release = ReleaseBuilder::new(ReleaseId(1))
            .tracks(&["A1"])
            .hunting(Timestamp(0))
            .build()
            .unwrap();
        release.sources.push(source("peer", &["Track A1"], "flac"));
        release.tracks[0].retry = Some(TrackRetry {
            attempts: 2,
            next_try_at: Some(Timestamp(9_999)),
        });

        let action = next(&release);
        assert_eq!(action.action, NextActionKind::Retry);
        assert_eq!(action.label, "Try now");
        assert_eq!(action.detail, "A1 · retry 2 of 5");
    }

    #[test]
    fn an_exhausted_retry_is_not_still_retrying() {
        let mut release = ReleaseBuilder::new(ReleaseId(1))
            .tracks(&["A1"])
            .hunting(Timestamp(0))
            .build()
            .unwrap();
        release.sources.push(source("peer", &["Track A1"], "flac"));
        release.tracks[0].retry = Some(TrackRetry {
            attempts: TrackRetry::MAX_ATTEMPTS,
            next_try_at: None,
        });

        assert_eq!(next(&release).action, NextActionKind::DownloadBest);
    }

    #[test]
    fn an_active_transfer_says_how_many_are_on_the_way() {
        let mut release = ReleaseBuilder::new(ReleaseId(1))
            .tracks(&["A1", "A2"])
            .hunting(Timestamp(0))
            .build()
            .unwrap();
        release.transfers.push(Transfer {
            id: "t".into(),
            track: "A1".into(),
            peer: "peer".into(),
            remote_path: String::new(),
            state: TransferState::Requested,
        });

        let action = next(&release);
        assert_eq!(
            action.action,
            NextActionKind::Cancel,
            "a download in flight can be stopped"
        );
        assert_eq!(action.label, "Cancel");
        assert_eq!(action.headline, "Downloading");
        assert_eq!(action.detail, "1 of 2 tracks on the way");
    }

    #[test]
    fn complete_nothing_wanted_and_no_tracks_offer_no_action() {
        let complete = ReleaseBuilder::new(ReleaseId(1))
            .tracks(&["A1"])
            .filed("A1", crate::FileId(1))
            .build()
            .unwrap();
        assert_eq!(next(&complete).action, NextActionKind::None);
        assert_eq!(next(&complete).headline, "In library");

        let unwanted = ReleaseBuilder::new(ReleaseId(1))
            .tracks(&["A1"])
            .unwanted("A1")
            .build()
            .unwrap();
        assert_eq!(next(&unwanted).action, NextActionKind::None);
        assert_eq!(next(&unwanted).headline, "Nothing wanted");

        let none = ReleaseBuilder::new(ReleaseId(1)).build().unwrap();
        assert_eq!(next(&none).action, NextActionKind::None);
        assert_eq!(next(&none).headline, "No tracklist");
    }

    #[test]
    fn a_library_write_failure_names_the_track() {
        let mut release = ReleaseBuilder::new(ReleaseId(1))
            .tracks(&["A1"])
            .hunting(Timestamp(0))
            .build()
            .unwrap();
        release.transfers.push(Transfer {
            id: "t".into(),
            track: "A1".into(),
            peer: "peer".into(),
            remote_path: String::new(),
            state: TransferState::Failed(FailureReason::LibraryWrite),
        });

        assert_eq!(cannot_file(&release), Some(Position("A1".into())));
    }
}
