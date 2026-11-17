//! Invariants checked over random sequences of inputs, from random reachable states.

use std::time::Duration;

use domain::{
    Context, DiscogsId, FileId, Input, JobPayload, Position, Release, ReleaseBuilder, ReleaseId,
    Scope, SyncedRelease, SyncedTrack, Timestamp, TrackOutcome, TransferState, decide,
};
use proptest::prelude::*;

const POSITIONS: usize = 8;

fn position(index: usize) -> String {
    format!("P{index}")
}

#[derive(Debug, Clone)]
struct TrackSeed {
    present: bool,
    wanted: bool,
    filed: bool,
    transfer: Option<u8>,
}

fn transfer_state(seed: u8, filed: bool) -> TransferState {
    match (seed % 5, filed) {
        (0, false) => TransferState::Requested,
        (1, false) => TransferState::QueuedAtPeer {
            since: Timestamp(0),
        },
        (2, false) => TransferState::InProgress { bytes: 1 },
        (3, _) | (_, true) => TransferState::Completed,
        _ => TransferState::Failed(domain::FailureReason::Stalled),
    }
}

fn release_strategy() -> impl Strategy<Value = Release> {
    (
        prop::collection::vec(
            (
                any::<bool>(),
                any::<bool>(),
                any::<bool>(),
                prop::option::of(any::<u8>()),
            )
                .prop_map(|(present, wanted, filed, transfer)| TrackSeed {
                    present,
                    wanted,
                    filed,
                    transfer,
                }),
            POSITIONS,
        ),
        any::<bool>(),
    )
        .prop_filter_map("seeds always build a valid release", |(seeds, hunting)| {
            let mut builder = ReleaseBuilder::new(ReleaseId(1)).discogs(DiscogsId(42));
            for (index, seed) in seeds.iter().enumerate().filter(|(_, seed)| seed.present) {
                let pos = position(index);
                builder = builder.tracks(&[pos.as_str()]);
                if !seed.wanted {
                    builder = builder.unwanted(&pos);
                }
                if seed.filed {
                    builder = builder.filed(&pos, FileId(i64::try_from(index).unwrap_or_default()));
                }
                if let Some(state) = seed.transfer {
                    builder = builder.transfer(
                        &format!("t{index}"),
                        &pos,
                        "peer",
                        transfer_state(state, seed.filed),
                    );
                }
            }
            if hunting {
                builder = builder.hunting(Timestamp(0));
            }
            builder.build().ok()
        })
}

fn input_strategy() -> impl Strategy<Value = Input> {
    prop_oneof![
        (0..POSITIONS + 2, any::<bool>()).prop_map(|(index, wanted)| Input::SetTrackWanted {
            position: Position(position(index)),
            wanted,
        }),
        Just(Input::HuntRelease),
        (
            prop::collection::vec(any::<bool>(), POSITIONS),
            prop::bool::weighted(0.1)
        )
            .prop_map(|(keep, wantlist)| {
                Input::ReleaseSynced(Box::new(SyncedRelease {
                    discogs: DiscogsId(42),
                    artist: "Artist".into(),
                    title: "Album".into(),
                    scope: if wantlist {
                        Scope::Wantlist
                    } else {
                        Scope::Collection
                    },
                    tracks: keep
                        .iter()
                        .enumerate()
                        .filter(|(_, kept)| **kept)
                        .map(|(index, _)| SyncedTrack {
                            position: Position(position(index)),
                            title: format!("Track {index}"),
                            duration: Some(Duration::from_mins(3)),
                        })
                        .collect(),
                }))
            }),
    ]
}

/// Tracks a job asks slskd to download. Exhaustive so a new job kind has to answer.
fn requested_tracks(job: &JobPayload) -> Vec<Position> {
    match job {
        JobPayload::ReleaseSearch { .. } | JobPayload::CancelTransfers { .. } => Vec::new(),
    }
}

fn filed_positions(release: &Release) -> Vec<(Position, TrackOutcome)> {
    release
        .tracks
        .iter()
        .filter(|track| track.outcome.is_filed())
        .map(|track| (track.position.clone(), track.outcome.clone()))
        .collect()
}

proptest! {
    #[test]
    fn every_decision_keeps_the_aggregate_consistent(
        start in release_strategy(),
        inputs in prop::collection::vec(input_strategy(), 1..25),
    ) {
        let mut release = start;
        for (step, input) in inputs.into_iter().enumerate() {
            let ctx = Context { now: Timestamp(i64::try_from(step).unwrap_or_default()) };
            let Ok(decision) = decide(&release, input, &ctx) else { continue };

            prop_assert_eq!(decision.release.check_invariants(), Ok(()));
            prop_assert_eq!(decision.release.id, release.id);

            if !decision.is_noop(&release) {
                prop_assert!(!decision.history.is_empty(), "a state change without history");
            }

            for job in &decision.jobs {
                prop_assert_eq!(job.release(), release.id);
                for track in requested_tracks(job) {
                    let wanted = decision.release.track(&track).is_some_and(|t| t.wanted);
                    prop_assert!(wanted, "requested a transfer for unwanted track {:?}", track);
                }
            }

            for (pos, outcome) in filed_positions(&release) {
                let after = decision.release.track(&pos).map(|t| t.outcome.clone());
                prop_assert_eq!(after, Some(outcome), "a filed track was lost");
            }

            release = decision.release;
        }
    }
}
