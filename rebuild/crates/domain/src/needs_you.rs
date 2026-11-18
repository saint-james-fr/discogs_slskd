//! What asks for a person, and what the app is still handling (stories 11.1, 11.2, 12.2). Pure: the release and
//! its ranked sources in, the lanes out, so the store query and the page label from the same rules.

use crate::release::{FailureReason, Release, TrackOutcome, TransferState};
use crate::search::RankedSource;
use crate::values::Position;

/// A reason a release shows in Needs you, in the order the list shows them: the cost of leaving it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Lane {
    /// The library could not be written. Another retry cannot fix the path.
    CantFile,
    /// Every copy of a missing track is under the quality floor. Hunting goes on in the background.
    UnderYourFloor,
    /// Searched several times and still nothing. Informational: the badge does not count it.
    NotFoundYet,
}

impl Lane {
    /// Whether this lane counts toward the sidebar badge. "Not found yet" is information, not a decision.
    pub const fn counts_toward_badge(self) -> bool {
        match self {
            Self::CantFile | Self::UnderYourFloor => true,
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
pub fn lanes(release: &Release, ranked: &[RankedSource<'_>]) -> Vec<LaneEntry> {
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

    entries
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
    fn a_copy_under_the_floor_asks_for_a_decision_and_hunting_goes_on() {
        let mut release = hunting().build().unwrap();
        release.sources.push(mp3("lossy"));

        let entries = lanes(&release, &ranked(&release, Some(crate::QualityTier::Flac)));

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
            lanes(&release, &ranked(&release, Some(crate::QualityTier::Flac))).is_empty(),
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

        let entries = lanes(&release, &ranked(&release, None));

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
            state: TransferState::Failed(FailureReason::LibraryWrite),
        });
        // A failed transfer on a wanted track is allowed: the hunt keeps it missing.
        let entries = lanes(&release, &ranked(&release, None));
        assert_eq!(entries[0].lane, Lane::CantFile);
        assert_eq!(badge_count(&entries), 1);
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
        assert!(lanes(&filed, &ranked(&filed, Some(crate::QualityTier::Flac))).is_empty());

        let mut unticked = ReleaseBuilder::new(ReleaseId(1))
            .tracks(&["A1"])
            .unwanted("A1")
            .build()
            .unwrap();
        unticked.sources.push(mp3("lossy"));
        assert!(
            lanes(
                &unticked,
                &ranked(&unticked, Some(crate::QualityTier::Flac))
            )
            .is_empty()
        );
    }
}
