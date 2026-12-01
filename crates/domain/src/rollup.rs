use crate::release::Release;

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
}
