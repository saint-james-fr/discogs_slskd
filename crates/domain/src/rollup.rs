use crate::peer::PeerFilters;
use crate::release::Release;
use crate::search::{RankRules, RankedSource, rank_sources};

/// Per-release counts the list and the release page are labeled from. The store computes the same numbers
/// with one `GROUP BY`; `Rollup::of` is the reference it is tested against.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Rollup {
    pub tracks: u32,
    pub wanted: u32,
    pub filed: u32,
    pub wanted_missing: u32,
    pub active_transfers: u32,
    /// The user skipped the release: never hunt it, Auto ignores it.
    pub skipped: bool,
    pub hunting: bool,
    /// Sources kept from searches, whether or not the hunt goes on.
    pub sources: u32,
}

/// What a release needs next, most urgent first.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReleaseStatus {
    /// No tracklist yet, or Discogs lists no tracks.
    NoTracks,
    /// The user unticked every track.
    NothingWanted,
    /// Every wanted track is filed.
    Complete,
    /// At least one wanted track is downloading or queued at a peer.
    Transferring,
    /// Hunting, and searches found sources to pick from.
    CandidatesFound,
    /// Hunting, nothing found or transferring yet.
    Hunting,
    /// Wanted tracks are missing and nobody asked to hunt them.
    NotHunted,
}

fn count(n: usize) -> u32 {
    u32::try_from(n).unwrap_or(u32::MAX)
}

impl Rollup {
    pub fn of(release: &Release) -> Self {
        Self {
            tracks: count(release.tracks.len()),
            wanted: count(release.tracks.iter().filter(|track| track.wanted).count()),
            filed: count(
                release
                    .tracks
                    .iter()
                    .filter(|track| track.outcome.is_filed())
                    .count(),
            ),
            wanted_missing: count(release.wanted_missing().count()),
            skipped: release.skipped_at.is_some(),
            active_transfers: count(
                release
                    .transfers
                    .iter()
                    .filter(|transfer| transfer.state.is_active())
                    .count(),
            ),
            hunting: release.is_hunting(),
            sources: count(release.sources.len()),
        }
    }

    pub fn status(&self) -> ReleaseStatus {
        if self.tracks == 0 {
            ReleaseStatus::NoTracks
        } else if self.skipped {
            // The stored status value stays `nothing_wanted`; the UI calls it Skipped.
            ReleaseStatus::NothingWanted
        } else if self.wanted == 0 {
            // A release with no wanted tracks that was never skipped is simply never hunted yet.
            ReleaseStatus::NotHunted
        } else if self.wanted_missing == 0 {
            ReleaseStatus::Complete
        } else if self.active_transfers > 0 {
            ReleaseStatus::Transferring
        } else if self.hunting && self.sources > 0 {
            ReleaseStatus::CandidatesFound
        } else if self.hunting {
            ReleaseStatus::Hunting
        } else {
            ReleaseStatus::NotHunted
        }
    }
}

/// Where each track of a release stands, for the list's progress bar. Every track lands in exactly one bucket, in
/// the order the bar paints them: `filed` (in the library), `found` (a source clears the floor), `downloading` (a
/// transfer is live), `remaining` (only a below-floor source, or nothing), `unwanted` (unticked).
///
/// `filed` and `found` are both good news and share the green family; the bar only paints what the hunt is doing,
/// so a release nobody hunts has no `found` and no `remaining` even when its tracks are wanted.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct TrackProgress {
    pub filed: u32,
    /// A wanted, missing track with a kept source that clears the quality floor.
    pub found: u32,
    /// A wanted, missing track with a live transfer: requested, queued at the peer, or moving.
    pub downloading: u32,
    /// A wanted, missing track with only a below-floor source, or with no source at all.
    pub remaining: u32,
    pub unwanted: u32,
}

impl TrackProgress {
    /// The exact partition, from the same ranked sources the release page shows.
    #[must_use]
    pub fn of(release: &Release, ranked: &[RankedSource<'_>]) -> Self {
        let mut progress = Self::default();
        for (index, track) in release.tracks.iter().enumerate() {
            if track.outcome.is_filed() {
                progress.filed += 1;
            } else if release
                .transfers
                .iter()
                .any(|transfer| transfer.state.is_active() && transfer.track == track.position)
            {
                progress.downloading += 1;
            } else if !track.wanted {
                progress.unwanted += 1;
            } else if ranked.iter().any(|source| {
                !source.below_floor && source.tracks.get(index).is_some_and(Option::is_some)
            }) {
                progress.found += 1;
            } else {
                progress.remaining += 1;
            }
        }
        progress
    }

    /// The partition the stored rollup supports: no source is ranked, so `found` stays empty and whatever is
    /// missing is `remaining`. The list uses this only for releases with no kept source to rank.
    #[must_use]
    pub fn from_rollup(rollup: Rollup) -> Self {
        let filed = rollup.filed.min(rollup.tracks);
        let downloading = rollup.active_transfers.min(rollup.wanted_missing);
        let remaining = rollup.wanted_missing.saturating_sub(downloading);
        Self {
            filed,
            found: 0,
            downloading,
            remaining,
            unwanted: rollup
                .tracks
                .saturating_sub(filed)
                .saturating_sub(downloading)
                .saturating_sub(remaining),
        }
    }

    /// The exact partition for one release under the user's current floor and peer filters.
    #[must_use]
    pub fn ranked(release: &Release, rules: RankRules, peers: &PeerFilters) -> Self {
        Self::of(release, &rank_sources(release, rules, peers))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::builder::ReleaseBuilder;
    use crate::release::TransferState;
    use crate::values::{FileId, ReleaseId, Timestamp};

    fn two_tracks() -> ReleaseBuilder {
        ReleaseBuilder::new(ReleaseId(1)).tracks(&["A1", "A2"])
    }

    #[test]
    fn statuses_in_order_of_urgency() {
        let cases = [
            (ReleaseBuilder::new(ReleaseId(1)), ReleaseStatus::NoTracks),
            (
                two_tracks().unwanted("A1").unwanted("A2"),
                ReleaseStatus::NotHunted,
            ),
            (
                two_tracks().skipped(Timestamp(1)),
                ReleaseStatus::NothingWanted,
            ),
            (
                two_tracks().filed("A1", FileId(1)).unwanted("A2"),
                ReleaseStatus::Complete,
            ),
            (
                two_tracks().hunting(Timestamp(0)).transfer(
                    "t",
                    "A2",
                    "bob",
                    TransferState::Requested,
                ),
                ReleaseStatus::Transferring,
            ),
            (
                two_tracks().hunting(Timestamp(0)).source("peer", &["A2"]),
                ReleaseStatus::CandidatesFound,
            ),
            (
                two_tracks().hunting(Timestamp(0)).filed("A1", FileId(1)),
                ReleaseStatus::Hunting,
            ),
            (
                two_tracks().source("peer", &["A2"]),
                ReleaseStatus::NotHunted,
            ),
            (two_tracks(), ReleaseStatus::NotHunted),
        ];
        for (builder, expected) in cases {
            assert_eq!(Rollup::of(&builder.build().unwrap()).status(), expected);
        }
    }

    fn progress(builder: ReleaseBuilder) -> TrackProgress {
        let release = builder.build().unwrap();
        TrackProgress::ranked(&release, RankRules::DEFAULT, &PeerFilters::default())
    }

    #[test]
    fn progress_puts_every_track_in_one_bucket() {
        // A1 filed, A2 unticked, A3 moving, A4 covered above the floor, A5 with no source at all.
        assert_eq!(
            progress(
                ReleaseBuilder::new(ReleaseId(1))
                    .tracks(&["A1", "A2", "A3", "A4", "A5"])
                    .filed("A1", FileId(1))
                    .unwanted("A2")
                    .transfer("t", "A3", "bob", TransferState::InProgress { bytes: 1 })
                    .source("peer", &["A4"])
            ),
            TrackProgress {
                filed: 1,
                found: 1,
                downloading: 1,
                remaining: 1,
                unwanted: 1,
            }
        );
    }

    #[test]
    fn a_below_floor_source_leaves_the_track_remaining() {
        let below = RankRules {
            floor: Some(crate::quality::QualityTier::Flac),
            ..RankRules::DEFAULT
        };
        let mut release = ReleaseBuilder::new(ReleaseId(1))
            .tracks(&["A1", "A2"])
            .source("peer", &["A1", "A2"])
            .build()
            .unwrap();
        // The builder's source is FLAC, so lower the file to MP3 to put it under the floor.
        for file in &mut release.sources[0].files {
            file.extension = "mp3".into();
            file.bit_rate = Some(128);
            file.path = file.path.replace(".flac", ".mp3");
        }
        assert_eq!(
            TrackProgress::ranked(&release, below, &PeerFilters::default()).remaining,
            2
        );
    }

    #[test]
    fn the_stored_rollup_fallback_never_invents_a_found_track() {
        assert_eq!(
            TrackProgress::from_rollup(Rollup {
                tracks: 5,
                wanted: 4,
                filed: 1,
                wanted_missing: 3,
                active_transfers: 1,
                ..Rollup::default()
            }),
            TrackProgress {
                filed: 1,
                found: 0,
                downloading: 1,
                remaining: 2,
                unwanted: 1,
            }
        );
    }
}
