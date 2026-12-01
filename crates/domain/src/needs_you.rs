//! What asks for a person, and what the app is still handling (stories 11.1, 11.2, 12.2). Pure: the release and
//! its ranked sources in, the lanes out, so the store query and the page label from the same rules.

use crate::release::{FailureReason, Release, TrackOutcome, TransferState};
use crate::search::{RankedSource, verified_match};
use crate::values::Position;

/// A reason a release shows in Needs you, in the order the list shows them: the cost of leaving it.
///
/// The order matters and is the reference app's: what is broken and blocking comes before what merely wants a choice,
/// which comes before what is only information. `Lane` is `Ord` on declaration order, so the list order is this order.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Lane {
    /// The library could not be written. Another retry cannot fix the path.
    CantFile,
    /// Several sources disagree and only the user can choose which one is meant (8.3).
    Contested,
    /// The album is short of its Discogs tracklist: a partial mix or a short folder copy (the reference's
    /// "Incomplete tracklist").
    IncompleteAlbum,
    /// Every automatic retry for a track is spent. The app searched once more and then stopped (10.4).
    OutOfRetries,
    /// The last search did not finish: the engine went away mid-search, so nothing was learned.
    SearchStopped,
    /// Every copy of a missing track is under the quality floor. Hunting goes on in the background.
    UnderYourFloor,
    /// A source claims a missing track, but its file name is only a fuzzy title or note match.
    Unverified,
    /// Searched several times and still nothing. Informational: the badge does not count it.
    NotFoundYet,
}

impl Lane {
    /// Whether this lane counts toward the sidebar badge. Only "not found yet" is information rather than a decision.
    pub const fn counts_toward_badge(self) -> bool {
        match self {
            Self::CantFile
            | Self::Contested
            | Self::IncompleteAlbum
            | Self::OutOfRetries
            | Self::SearchStopped
            | Self::UnderYourFloor
            | Self::Unverified => true,
            Self::NotFoundYet => false,
        }
    }
}

/// One lane entry: the release, why it is here, and which track when the reason is about one.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LaneEntry {
    pub lane: Lane,
    pub track: Option<Position>,
}

/// Every lane this release belongs to. A release can be in several: one track under the floor while another was
/// never found, or a filing failure next to a hunt that goes on.
///
/// `search_failed` is the one fact a release cannot carry: a search that could not run leaves a failed job, and the job
/// queue is the store's, not the aggregate's. It is passed in rather than guessed — `History::Searched { found: 0 }`
/// means the search *ran* and found nothing, which is information, not a stopped search.
pub fn lanes(
    release: &Release,
    ranked: &[RankedSource<'_>],
    search_failed: bool,
) -> Vec<LaneEntry> {
    let mut entries = Vec::new();

    let cannot_file = release.transfers.iter().any(|transfer| {
        matches!(
            transfer.state,
            TransferState::Failed(FailureReason::LibraryWrite)
        )
    });
    if cannot_file {
        entries.push(LaneEntry {
            lane: Lane::CantFile,
            track: None,
        });
    }

    // Sources disagree: the best-quality copy and the most complete one are not the same, so only the user can say
    // which is meant (8.3). Release-level, because the choice is between whole folders.
    if crate::search::is_contested(ranked, &release.tracks) {
        entries.push(LaneEntry {
            lane: Lane::Contested,
            track: None,
        });
    }

    // A short album: the release has a tracklist and some wanted track is neither filed nor unticked, yet at least one
    // wanted track *is* filed. That is the difference between "partly here" and "not started", and only the former is
    // an incomplete album. Saying it any other way would put every unstarted release in this lane.
    let filed_count = release
        .tracks
        .iter()
        .filter(|track| track.outcome.is_filed())
        .count();
    // A track already downloading is not waiting on the user: the album is in progress, not incomplete.
    let downloading = release.tracks.iter().any(|track| {
        release
            .active_transfers_for(&track.position)
            .next()
            .is_some()
    });
    if filed_count > 0
        && release.tracklist_fetched
        && release.wanted_missing().next().is_some()
        && !cannot_file
        && !downloading
    {
        entries.push(LaneEntry {
            lane: Lane::IncompleteAlbum,
            track: None,
        });
    }

    // The search stopped: a `last_search` with nothing found and the engine not ready is indistinguishable from "no
    // match", so this lane reads the failure the app actually records — a track whose retries are spent *and* whose
    // last search found nothing, which is what `RetriesExhausted` writes before the release search.
    for (index, track) in release.tracks.iter().enumerate() {
        if !track.wanted || matches!(track.outcome, TrackOutcome::Filed { .. }) {
            continue;
        }
        let holds: Vec<&RankedSource<'_>> = ranked
            .iter()
            .filter(|candidate| candidate.tracks.get(index).is_some_and(Option::is_some))
            .collect();
        let below_floor_only =
            !holds.is_empty() && holds.iter().all(|candidate| candidate.below_floor);
        if below_floor_only {
            entries.push(LaneEntry {
                lane: Lane::UnderYourFloor,
                track: Some(track.position.clone()),
            });
        }
        if !below_floor_only
            && !holds.is_empty()
            && !holds
                .iter()
                .any(|candidate| candidate_verified(release, candidate, index))
        {
            entries.push(LaneEntry {
                lane: Lane::Unverified,
                track: Some(track.position.clone()),
            });
        }
        // Out of retries: the budget is spent and nothing arrived. The app searched the release once more, so this is
        // the point where it genuinely stops trying and asks.
        if track.retry.is_some_and(|retry| retry.exhausted()) {
            entries.push(LaneEntry {
                lane: Lane::OutOfRetries,
                track: Some(track.position.clone()),
            });
        }
        let searched_enough = track
            .hunt
            .is_some_and(|hunt| hunt.misses >= crate::TrackHunt::ROUNDS_BEFORE_NEEDS_YOU);
        if searched_enough {
            entries.push(LaneEntry {
                lane: Lane::NotFoundYet,
                track: Some(track.position.clone()),
            });
        }
    }

    // The search stopped: a job that could not run leaves a failed search job, which is the only record that says
    // "nothing was learned" rather than "nothing was there".
    if search_failed {
        entries.push(LaneEntry {
            lane: Lane::SearchStopped,
            track: None,
        });
    }

    entries
}

/// Whether the candidate's file for one track is an exact title match, not a note like "Live" or "Remix".
fn candidate_verified(release: &Release, candidate: &RankedSource<'_>, index: usize) -> bool {
    let Some(file_index) = candidate.tracks.get(index).copied().flatten() else {
        return false;
    };
    let Some(file) = candidate.source.files.get(file_index) else {
        return false;
    };
    let Some(track) = release.tracks.get(index) else {
        return false;
    };
    verified_match(
        &file.path,
        &track.title,
        Some(&release.catalog.artist),
        file.length_secs,
        track.duration,
    )
}

/// The badge: how many entries ask for a decision. "Not found yet" is left out.
pub fn badge_count(entries: &[LaneEntry]) -> u32 {
    u32::try_from(
        entries
            .iter()
            .filter(|entry| entry.lane.counts_toward_badge())
            .count(),
    )
    .unwrap_or(u32::MAX)
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;
    use crate::builder::ReleaseBuilder;
    use crate::peer::PeerFilters;
    use crate::release::{Transfer, TransferState};
    use crate::search::{RankRules, rank_sources};
    use crate::source::{FoundBy, Source, SourceFile};
    use crate::values::ReleaseId;

    fn flac(peer: &str) -> Source {
        Source {
            peer: peer.into(),
            directory: format!("Music\\{peer}\\Album"),
            files: vec![SourceFile {
                path: format!("Music\\{peer}\\Album\\01 Track A1.flac"),
                size: 30_000_000,
                extension: "flac".into(),
                bit_rate: None,
                bit_depth: Some(16),
                sample_rate: Some(44_100),
                length_secs: Some(180),
            }],
            free_slot: true,
            upload_speed: 1_000,
            queue_length: 0,
            match_score: 1000,
            found_by: FoundBy::ReleaseSearch,
            rejected_at: None,
        }
    }

    fn mp3(peer: &str) -> Source {
        Source {
            files: vec![SourceFile {
                path: format!("Music\\{peer}\\Album\\01 Track A1.mp3"),
                size: 9_600_000,
                extension: "mp3".into(),
                bit_rate: Some(320),
                bit_depth: None,
                sample_rate: None,
                length_secs: Some(180),
            }],
            ..flac(peer)
        }
    }

    fn ranked(release: &Release, floor: Option<crate::QualityTier>) -> Vec<RankedSource<'_>> {
        rank_sources(
            release,
            RankRules {
                floor,
                ..RankRules::DEFAULT
            },
            &PeerFilters::default(),
        )
    }

    fn hunting() -> ReleaseBuilder {
        ReleaseBuilder::new(ReleaseId(1))
            .tracks(&["A1"])
            .hunting(crate::values::Timestamp(0))
    }

    #[test]
    fn a_fuzzy_title_is_an_unverified_match_not_an_automatic_download() {
        let mut release = hunting().duration("A1", 200).build().unwrap();
        let mut source = flac("fuzzy");
        source.files[0].path = "Music\\fuzzy\\Album\\01 Track A1 (Live).flac".into();
        release.sources.push(source);
        let ranked = ranked(&release, None);

        let entries = lanes(&release, &ranked, false);

        assert!(entries.iter().any(|entry| entry.lane == Lane::Unverified));
        assert_eq!(badge_count(&entries), 1);
    }

    #[test]
    fn a_copy_under_the_floor_asks_for_a_decision_and_hunting_goes_on() {
        let mut release = hunting().build().unwrap();
        release.sources.push(mp3("lossy"));

        let entries = lanes(
            &release,
            &ranked(&release, Some(crate::QualityTier::Flac)),
            false,
        );

        assert_eq!(
            entries,
            [LaneEntry {
                lane: Lane::UnderYourFloor,
                track: Some(Position("A1".into()))
            }]
        );
        assert_eq!(badge_count(&entries), 1);
        assert!(release.is_hunting(), "the lane does not stop the hunt");
    }

    #[test]
    fn a_copy_above_the_floor_asks_for_nothing() {
        let mut release = hunting().build().unwrap();
        release.sources.push(flac("lossless"));

        assert!(
            lanes(
                &release,
                &ranked(&release, Some(crate::QualityTier::Flac)),
                false
            )
            .is_empty(),
            "a good copy is a download, not a decision"
        );
    }

    #[test]
    fn rounds_without_a_finding_show_up_without_ringing_the_badge() {
        let mut release = hunting().build().unwrap();
        release.tracks[0].hunt = Some(crate::TrackHunt {
            misses: crate::TrackHunt::ROUNDS_BEFORE_NEEDS_YOU,
            next_try_at: crate::values::Timestamp(1),
        });

        let entries = lanes(&release, &ranked(&release, None), false);

        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].lane, Lane::NotFoundYet);
        assert_eq!(badge_count(&entries), 0, "information, not a decision");
        assert_eq!(
            crate::TrackHunt::gap(1),
            Duration::from_mins(15),
            "the first wait, for reference"
        );
    }

    #[test]
    fn a_library_write_failure_asks_at_once() {
        let mut release = hunting().build().unwrap();
        release.sources.push(flac("lossless"));
        release.transfers.push(Transfer {
            id: "t".into(),
            track: Position("A1".into()),
            peer: "lossless".into(),
            remote_path: String::new(),
            state: TransferState::Failed(FailureReason::LibraryWrite),
        });
        // A failed transfer on a wanted track is allowed: the hunt keeps it missing.
        let entries = lanes(&release, &ranked(&release, None), false);
        assert_eq!(entries[0].lane, Lane::CantFile);
        assert_eq!(badge_count(&entries), 1);
    }

    #[test]
    fn contested_folders_ask_the_user_to_choose() {
        // The shape `is_contested` is defined for, and the one the rank goldens pin: **no tracklist**, so the peer
        // median decides completeness. A short FLAC then ranks top by tier while a fuller MP3 holds more, which is the
        // trade-off only the user can settle. With a tracklist, coverage outranks tier and the fuller copy simply wins,
        // so there is nothing to ask.
        let mut release = ReleaseBuilder::new(ReleaseId(1)).build().unwrap();
        let file = |peer: &str, n: usize, extension: &str| SourceFile {
            path: format!("Music\\{peer}\\Album\\{n}.{extension}"),
            size: if extension == "mp3" {
                9_600_000
            } else {
                30_000_000
            },
            extension: extension.into(),
            bit_rate: (extension == "mp3").then_some(320),
            bit_depth: (extension != "mp3").then_some(16),
            sample_rate: Some(44_100),
            length_secs: Some(180),
        };
        release.sources.push(Source {
            peer: "flac-short".into(),
            directory: "Music\\flac-short\\Album".into(),
            files: vec![file("flac-short", 1, "flac")],
            ..flac("flac-short")
        });
        release.sources.push(Source {
            peer: "mp3-full".into(),
            directory: "Music\\mp3-full\\Album".into(),
            files: (1..=7).map(|n| file("mp3-full", n, "mp3")).collect(),
            ..mp3("mp3-full")
        });

        let entries = lanes(&release, &ranked(&release, None), false);

        assert!(
            entries.iter().any(|entry| entry.lane == Lane::Contested),
            "a short better copy next to a fuller worse one is a choice: {entries:?}"
        );
        assert!(
            entries
                .iter()
                .any(|entry| entry.lane == Lane::Contested && entry.track.is_none()),
            "the choice is between whole folders, so the lane is release-level"
        );
    }

    #[test]
    fn one_clear_best_copy_is_not_contested() {
        let mut release = hunting().build().unwrap();
        release.sources.push(flac("lossless"));

        let entries = lanes(&release, &ranked(&release, None), false);

        assert!(
            !entries.iter().any(|entry| entry.lane == Lane::Contested),
            "a single good folder asks nothing: {entries:?}"
        );
    }

    #[test]
    fn a_partly_filed_album_is_incomplete_and_an_unstarted_one_is_not() {
        let partly = ReleaseBuilder::new(ReleaseId(1))
            .tracks(&["A1", "A2"])
            .filed("A1", crate::values::FileId(1))
            .build()
            .unwrap();
        let entries = lanes(&partly, &ranked(&partly, None), false);
        assert!(
            entries
                .iter()
                .any(|entry| entry.lane == Lane::IncompleteAlbum),
            "one of two tracks filed is a short album: {entries:?}"
        );

        // Nothing filed yet: that is a hunt to start, not an album to finish.
        let unstarted = hunting().build().unwrap();
        let entries = lanes(&unstarted, &ranked(&unstarted, None), false);
        assert!(
            !entries
                .iter()
                .any(|entry| entry.lane == Lane::IncompleteAlbum),
            "an unstarted album is not incomplete: {entries:?}"
        );
    }

    #[test]
    fn an_album_already_downloading_is_not_incomplete() {
        let downloading = ReleaseBuilder::new(ReleaseId(2))
            .tracks(&["A1", "A2"])
            .filed("A1", crate::values::FileId(1))
            .transfer("2:A2", "A2", "peer", crate::TransferState::Requested)
            .build()
            .unwrap();

        let entries = lanes(&downloading, &ranked(&downloading, None), false);

        assert!(
            !entries
                .iter()
                .any(|entry| entry.lane == Lane::IncompleteAlbum),
            "a running download is work in progress: {entries:?}"
        );
    }

    #[test]
    fn a_track_out_of_retries_asks_at_once() {
        let mut release = hunting().build().unwrap();
        release.tracks[0].retry = Some(crate::TrackRetry {
            attempts: crate::TrackRetry::MAX_ATTEMPTS,
            next_try_at: None,
        });

        let entries = lanes(&release, &ranked(&release, None), false);

        assert!(
            entries.iter().any(|entry| entry.lane == Lane::OutOfRetries),
            "a spent retry budget asks for a person: {entries:?}"
        );
        assert_eq!(badge_count(&entries), 1);
    }

    #[test]
    fn a_track_still_retrying_is_not_out_of_retries() {
        let mut release = hunting().build().unwrap();
        release.tracks[0].retry = Some(crate::TrackRetry {
            attempts: 2,
            next_try_at: Some(crate::values::Timestamp(9_999)),
        });

        let entries = lanes(&release, &ranked(&release, None), false);

        assert!(
            !entries.iter().any(|entry| entry.lane == Lane::OutOfRetries),
            "the app is still handling it: {entries:?}"
        );
    }

    #[test]
    fn a_search_that_found_nothing_is_information_not_a_stopped_search() {
        use crate::source::LastSearch;

        // The search ran and the peers had nothing. `found: 0` says exactly that, so it must not be read as a failure:
        // a stopped search is a job that could not run, and only the store knows that.
        let mut release = hunting().build().unwrap();
        release.last_search = Some(LastSearch {
            at: crate::values::Timestamp(1_000),
            query: "artist album".into(),
            found: 0,
        });

        let entries = lanes(&release, &ranked(&release, None), false);

        assert!(
            !entries
                .iter()
                .any(|entry| entry.lane == Lane::SearchStopped),
            "a search that ran and found nothing is not stopped: {entries:?}"
        );
    }

    #[test]
    fn a_search_job_that_could_not_run_is_a_stopped_search() {
        // The store reports the failed job; the domain only has to say where it goes and that it rings the badge.
        let release = hunting().build().unwrap();

        let entries = lanes(&release, &ranked(&release, None), true);

        assert_eq!(
            entries,
            [LaneEntry {
                lane: Lane::SearchStopped,
                track: None
            }],
            "the choice is about the whole release, so it names no track"
        );
        assert_eq!(badge_count(&entries), 1, "a person has to look at it");
    }

    #[test]
    fn the_lanes_are_ordered_by_what_leaving_them_costs() {
        // Ord on the enum is the list order the page shows: broken and blocking first, information last.
        assert!(Lane::CantFile < Lane::Contested);
        assert!(Lane::Contested < Lane::OutOfRetries);
        assert!(Lane::OutOfRetries < Lane::UnderYourFloor);
        assert!(Lane::UnderYourFloor < Lane::NotFoundYet);
        assert!(
            !Lane::NotFoundYet.counts_toward_badge(),
            "the only lane that is information rather than a decision"
        );
    }

    #[test]
    fn a_filed_or_unticked_track_asks_for_nothing() {
        let filed = ReleaseBuilder::new(ReleaseId(1))
            .tracks(&["A1"])
            .filed("A1", crate::values::FileId(1))
            .build()
            .unwrap();
        let mut filed = filed;
        filed.sources.push(mp3("lossy"));
        assert!(
            lanes(
                &filed,
                &ranked(&filed, Some(crate::QualityTier::Flac)),
                false
            )
            .is_empty()
        );

        let mut unticked = ReleaseBuilder::new(ReleaseId(1))
            .tracks(&["A1"])
            .unwanted("A1")
            .build()
            .unwrap();
        unticked.sources.push(mp3("lossy"));
        assert!(
            lanes(
                &unticked,
                &ranked(&unticked, Some(crate::QualityTier::Flac)),
                false
            )
            .is_empty()
        );
    }
}
