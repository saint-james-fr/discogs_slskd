use crate::release::{HuntState, Release};

/// Per-release counts the list and the release page are labeled from. The store computes the same numbers
/// with one `GROUP BY`; `Rollup::of` is the reference it is tested against.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Rollup {
    pub tracks: u32,
    pub wanted: u32,
    pub filed: u32,
    pub wanted_missing: u32,
    pub needs_you: u32,
    pub active_transfers: u32,
    pub hunting: bool,
}

/// What a release needs next, most urgent first.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReleaseStatus {
    /// Every wanted track is filed.
    Complete,
    /// The user unticked every track.
    NothingWanted,
    /// At least one wanted track is downloading or queued at a peer.
    Transferring,
    /// Hunting can't progress on some wanted track without the user.
    NeedsYou,
    /// Hunting, nothing transferring yet.
    Hunting,
    /// Wanted tracks are missing and nobody asked to hunt them.
    NotHunted,
}

fn count(n: usize) -> u32 {
    u32::try_from(n).unwrap_or(u32::MAX)
}

impl Rollup {
    pub fn of(release: &Release) -> Self {
        let wanted_missing: Vec<_> = release.wanted_missing().collect();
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
            wanted_missing: count(wanted_missing.len()),
            needs_you: count(
                wanted_missing
                    .iter()
                    .filter(|track| track.outcome.needs_you().is_some())
                    .count(),
            ),
            active_transfers: count(
                release
                    .transfers
                    .iter()
                    .filter(|transfer| transfer.state.is_active())
                    .count(),
            ),
            hunting: match release.hunt {
                HuntState::Hunting { .. } => true,
                HuntState::NotHunted => false,
            },
        }
    }

    pub fn status(&self) -> ReleaseStatus {
        if self.wanted == 0 {
            ReleaseStatus::NothingWanted
        } else if self.wanted_missing == 0 {
            ReleaseStatus::Complete
        } else if self.active_transfers > 0 {
            ReleaseStatus::Transferring
        } else if self.needs_you > 0 {
            ReleaseStatus::NeedsYou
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
    use crate::release::{NeedsYou, TrackOutcome, TransferState};
    use crate::values::{FileId, ReleaseId, Timestamp};

    fn status(builder: ReleaseBuilder) -> ReleaseStatus {
        Rollup::of(&builder.build().unwrap()).status()
    }

    fn two_tracks() -> ReleaseBuilder {
        ReleaseBuilder::new(ReleaseId(1)).tracks(&["A1", "A2"])
    }

    #[test]
    fn statuses_in_order_of_urgency() {
        let below_floor = TrackOutcome::Missing {
            attempts: 3,
            next_try_at: None,
            needs_you: Some(NeedsYou::OnlyBelowFloor),
        };
        let cases = [
            (
                two_tracks().unwanted("A1").unwanted("A2"),
                ReleaseStatus::NothingWanted,
            ),
            (
                two_tracks().filed("A1", FileId(1)).unwanted("A2"),
                ReleaseStatus::Complete,
            ),
            (
                two_tracks()
                    .hunting(Timestamp(0))
                    .outcome("A1", below_floor.clone())
                    .transfer("t", "A2", "bob", TransferState::Requested),
                ReleaseStatus::Transferring,
            ),
            (
                two_tracks()
                    .hunting(Timestamp(0))
                    .outcome("A1", below_floor.clone()),
                ReleaseStatus::NeedsYou,
            ),
            (
                two_tracks().hunting(Timestamp(0)).filed("A1", FileId(1)),
                ReleaseStatus::Hunting,
            ),
            (two_tracks(), ReleaseStatus::NotHunted),
        ];
        for (builder, expected) in cases {
            assert_eq!(status(builder), expected);
        }
    }

    #[test]
    fn needs_you_on_an_unticked_track_does_not_count() {
        let rollup = Rollup::of(
            &two_tracks()
                .outcome(
                    "A1",
                    TrackOutcome::Missing {
                        attempts: 1,
                        next_try_at: None,
                        needs_you: Some(NeedsYou::NotFoundYet),
                    },
                )
                .unwanted("A1")
                .build()
                .unwrap(),
        );
        assert_eq!(rollup.needs_you, 0);
    }
}
