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

fn synced(positions: impl IntoIterator<Item = String>, wantlist: bool) -> Input {
    Input::ReleaseSynced(Box::new(SyncedRelease {
        discogs: DiscogsId(42),
        artist: "Artist".into(),
        title: "Album".into(),
        scope: if wantlist {
            Scope::Wantlist
        } else {
            Scope::Collection
        },
        tracks: positions
            .into_iter()
            .map(|position| SyncedTrack {
                title: format!("Track {position}"),
                position: Position(position),
                duration: Some(Duration::from_mins(3)),
            })
            .collect(),
    }))
}

/// Discogs tracklists with headings or index tracks: repeated or blank positions.
fn malformed_sync_strategy() -> impl Strategy<Value = Input> {
    (
        0..POSITIONS,
        prop_oneof![Just(String::new()), Just(" ".to_owned())],
    )
        .prop_flat_map(|(index, blank)| {
            prop_oneof![
                Just(synced([position(index), position(index)], false)),
                Just(synced([position(index), blank], false)),
            ]
        })
}

fn input_strategy() -> impl Strategy<Value = Input> {
    prop_oneof![
        malformed_sync_strategy(),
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
                let kept = keep
                    .iter()
                    .enumerate()
                    .filter(|(_, kept)| **kept)
                    .map(|(index, _)| position(index));
                synced(kept, wantlist)
            }),
    ]
}

/// What each job kind may ask for, given the state before and after. Exhaustive so a new job kind has to answer.
fn check_job(job: &JobPayload, before: &Release, after: &Release) -> Result<(), TestCaseError> {
    prop_assert_eq!(job.release(), before.id);
    match job {
        JobPayload::ReleaseSearch { .. } => {
            prop_assert!(
                after.wanted_missing().next().is_some(),
                "searched with nothing missing"
            );
        }
        JobPayload::CancelTransfers { transfers, .. } => {
            for id in transfers {
                let transfer = before.transfers.iter().find(|t| &t.id == id);
                prop_assert!(
                    transfer.is_some_and(|t| t.state.is_active()),
                    "cancelled transfer {:?} that wasn't active",
                    id
                );
                let unwanted = transfer
                    .and_then(|t| after.track(&t.track))
                    .is_some_and(|track| !track.wanted);
                prop_assert!(unwanted, "cancelled transfer {:?} of a wanted track", id);
            }
        }
    }
    Ok(())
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
                check_job(job, &release, &decision.release)?;
            }

            for (pos, outcome) in filed_positions(&release) {
                let after = decision.release.track(&pos).map(|t| t.outcome.clone());
                prop_assert_eq!(after, Some(outcome), "a filed track was lost");
            }

            release = decision.release;
        }
    }
}
