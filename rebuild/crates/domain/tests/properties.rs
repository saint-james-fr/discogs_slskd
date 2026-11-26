//! Invariants checked over random sequences of inputs, from random reachable states.

#![expect(
    clippy::expect_used,
    reason = "a fixture that cannot be built has nothing to assert"
)]

use std::time::Duration;

use std::collections::HashSet;

use domain::{
    Catalog, Context, DiscogsId, FailureReason, FetchedRelease, FetchedTrack, FileId,
    FinishedSearch, FoundBy, Input, JobPayload, ListedRelease, MAX_SOURCES, Position, Release,
    ReleaseBuilder, ReleaseId, Scope, SearchTarget, Source, SourceFile, Timestamp, TrackOutcome,
    TransferState, decide,
};
use proptest::prelude::*;
use proptest::test_runner::TestCaseError;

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
        _ => TransferState::Failed(FailureReason::Stalled),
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

fn catalog(renamed: bool) -> Catalog {
    Catalog {
        artist: "Artist".into(),
        title: if renamed {
            "Album (Remastered)"
        } else {
            "Album"
        }
        .into(),
        ..Catalog::default()
    }
}

fn listed(scope: Scope, renamed: bool) -> Input {
    Input::ReleaseListed(Box::new(ListedRelease {
        discogs: DiscogsId(42),
        scope,
        catalog: catalog(renamed),
        added_at: Some(Timestamp(7)),
    }))
}

fn fetched(positions: impl IntoIterator<Item = String>) -> Input {
    Input::ReleaseFetched(Box::new(FetchedRelease {
        discogs: DiscogsId(42),
        master_id: None,
        catalog: catalog(false),
        tracks: positions
            .into_iter()
            .map(|position| FetchedTrack {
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
                Just(fetched([position(index), position(index)])),
                Just(fetched([position(index), blank])),
            ]
        })
}

/// A file named after a track (or not), honest about its size or claiming a bitrate it doesn't have.
fn file_strategy() -> impl Strategy<Value = SourceFile> {
    (0..POSITIONS + 2, any::<bool>(), any::<bool>(), 100..400_u32).prop_map(
        |(index, lossless, honest, length)| {
            let (extension, bit_rate, size) = if lossless {
                ("flac", None, 25_000_000)
            } else {
                ("mp3", Some(320), if honest { 8_000_000 } else { 600_000 })
            };
            SourceFile {
                path: format!("Music\\Album\\Track {}.{extension}", position(index)),
                size,
                extension: extension.into(),
                bit_rate,
                bit_depth: lossless.then_some(16),
                sample_rate: lossless.then_some(44_100),
                length_secs: Some(length),
            }
        },
    )
}

fn search_strategy() -> impl Strategy<Value = Input> {
    (
        prop::option::of(0..POSITIONS + 2),
        any::<bool>(),
        prop::collection::vec(
            (
                0..4_u8,
                prop::collection::vec(file_strategy(), 1..4),
                any::<u16>(),
            ),
            0..6,
        ),
    )
        .prop_map(|(track, typed, found)| {
            Input::SearchFinished(Box::new(FinishedSearch {
                target: track.map_or(SearchTarget::Release, |index| {
                    SearchTarget::Track(Position(position(index)))
                }),
                query: "Artist Album".into(),
                typed,
                sources: found
                    .into_iter()
                    .map(|(peer, files, speed)| Source {
                        peer: format!("peer{peer}").as_str().into(),
                        directory: "Music\\Album".into(),
                        files,
                        free_slot: speed % 2 == 0,
                        upload_speed: u64::from(speed),
                        queue_length: 0,
                        match_score: 1000,
                        found_by: FoundBy::ReleaseSearch,
                        rejected_at: None,
                    })
                    .collect(),
            }))
        })
}

fn input_strategy() -> impl Strategy<Value = Input> {
    prop_oneof![
        search_strategy(),
        Just(Input::StopHunt),
        malformed_sync_strategy(),
        (0..POSITIONS + 2, any::<bool>()).prop_map(|(index, wanted)| Input::SetTrackWanted {
            position: Position(position(index)),
            wanted,
        }),
        Just(Input::HuntRelease),
        (
            prop_oneof![
                Just(Scope::Collection),
                Just(Scope::Wantlist),
                Just(Scope::Other)
            ],
            any::<bool>()
        )
            .prop_map(|(scope, renamed)| listed(scope, renamed)),
        prop::collection::vec(any::<bool>(), POSITIONS).prop_map(|keep| {
            let kept = keep
                .iter()
                .enumerate()
                .filter(|(_, kept)| **kept)
                .map(|(index, _)| position(index));
            fetched(kept)
        }),
    ]
}

/// Until M3, nothing queues a download without an explicit user command. A new `JobPayload` variant must opt in here.
fn assert_no_download_jobs(job: &JobPayload) -> Result<(), TestCaseError> {
    match job {
        JobPayload::FetchRelease { .. }
        | JobPayload::ReleaseSearch { .. }
        | JobPayload::TrackSearch { .. }
        | JobPayload::CancelTransfers { .. }
        | JobPayload::RequestTransfers { .. }
        | JobPayload::CoverArt { .. }
        | JobPayload::FileTrack { .. } => Ok(()),
        JobPayload::DiscogsSync { .. } => {
            prop_assert!(false, "decide asked for a Discogs sync");
            Ok(())
        }
    }
}

/// What each job kind may ask for, given the state before and after. Exhaustive so a new job kind has to answer.
fn check_job(job: &JobPayload, before: &Release, after: &Release) -> Result<(), TestCaseError> {
    assert_no_download_jobs(job)?;
    prop_assert_eq!(job.release(), Some(before.id));
    match job {
        JobPayload::FetchRelease { discogs, .. } => {
            prop_assert!(!after.tracklist_fetched, "fetched a tracklist twice");
            prop_assert_eq!(Some(*discogs), after.discogs);
        }
        JobPayload::ReleaseSearch { .. } => {
            prop_assert!(
                after.wanted_missing().next().is_some(),
                "searched with nothing missing"
            );
        }
        JobPayload::CoverArt { .. } => {
            prop_assert!(
                after.wanted_missing().next().is_none(),
                "asked for a cover before every wanted track had landed"
            );
        }
        JobPayload::TrackSearch { track, .. } => {
            prop_assert!(after.is_hunting(), "searched a track outside a hunt");
            prop_assert!(
                after
                    .wanted_missing()
                    .any(|wanted| &wanted.position == track),
                "searched track {:?} that isn't wanted and missing",
                track
            );
        }
        JobPayload::DiscogsSync { .. } => unreachable!("caught by assert_no_download_jobs"),
        JobPayload::RequestTransfers { transfer, .. } => {
            let Some(active) = before.transfers.iter().find(|row| &row.id == transfer) else {
                prop_assert!(false, "queued transfer {transfer:?} missing from release");
                return Ok(());
            };
            let Some(track) = before.track(&active.track) else {
                prop_assert!(false, "transfer references a track");
                return Ok(());
            };
            prop_assert!(
                !track.outcome.is_filed(),
                "P9: queued download for filed track {:?}",
                active.track
            );
        }
        JobPayload::FileTrack { position, .. } => {
            let Some(track) = before.track(position) else {
                prop_assert!(false, "file job track");
                return Ok(());
            };
            prop_assert!(
                !track.outcome.is_filed(),
                "P9: file job for filed track {position:?}"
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

/// Every action `next_action` offers must be one `decide` accepts. This is the rule the UI needs: it can render a
/// button from the release alone, and a click can never be refused. Run over random releases, including ones with
/// sources and retries.
#[test]
fn an_offered_action_is_one_decide_accepts() {
    use domain::search::{RankRules, rank_sources};
    use domain::{NextActionKind, next_action};

    let mut runner = proptest::test_runner::TestRunner::default();
    runner
        .run(&release_strategy(), |release| {
            let ctx = Context {
                now: Timestamp(1_000),
                ranking: RankRules::DEFAULT,
                ..Context::default()
            };
            let ranked = rank_sources(&release, ctx.ranking, &ctx.peers);
            let offered = next_action(&release, &ranked);

            // The input a click on that action sends, if any.
            let input = match offered.action {
                NextActionKind::Hunt => Some(Input::HuntRelease),
                NextActionKind::StopHunt => Some(Input::StopHunt),
                NextActionKind::DownloadBest => Some(Input::DownloadBest),
                NextActionKind::TakeAnyway => Some(Input::DownloadBestAnyway),
                NextActionKind::Cancel => Some(Input::CancelTransfers),
                // Nothing the invariant can send: compare and review are pages, retry re-searches one track, and
                // `None` has no button.
                NextActionKind::Compare
                | NextActionKind::Review
                | NextActionKind::Retry
                | NextActionKind::None => None,
            };
            let Some(input) = input else {
                return Ok(());
            };

            let verb = format!("{:?}", offered.action);
            if let Err(refusal) = decide(&release, input.clone(), &ctx) {
                return Err(TestCaseError::fail(format!(
                    "the release offers {verb} ({:?}) but decide refused {input:?}: {refusal}",
                    offered.label
                )));
            }
            // A button with no word is a button nobody can press knowingly.
            prop_assert!(
                !offered.label.is_empty(),
                "{verb} offers a button with no label"
            );
            Ok(())
        })
        .unwrap();
}

#[test]
fn nothing_downloads_without_a_click() {
    let release = ReleaseBuilder::new(ReleaseId(1))
        .discogs(DiscogsId(1))
        .tracks(&["1", "2", "3"])
        .build()
        .unwrap();
    let ctx = Context {
        ..Context::default()
    };
    let hunted = decide(&release, Input::HuntRelease, &ctx).unwrap();
    for job in &hunted.jobs {
        assert_no_download_jobs(job).unwrap();
    }
    assert!(
        hunted.release.transfers.is_empty(),
        "hunting alone must not open a transfer"
    );
}

proptest! {
    #[test]
    fn every_decision_keeps_the_aggregate_consistent(
        start in release_strategy(),
        inputs in prop::collection::vec(input_strategy(), 1..25),
    ) {
        let mut release = start;
        for (step, input) in inputs.into_iter().enumerate() {
            let ctx = Context {
                now: Timestamp(i64::try_from(step).unwrap_or_default()),
                ..Context::default()
            };
            let search = matches!(input, Input::SearchFinished(_));
            let Ok(decision) = decide(&release, input, &ctx) else { continue };

            if search && !release.is_hunting() {
                prop_assert!(decision.is_noop(&release), "a search changed a release nobody is hunting");
            }
            if search {
                prop_assert!(
                    decision.jobs.iter().all(|job| matches!(job, JobPayload::TrackSearch { .. })),
                    "a search asked for something other than more searching"
                );
            }
            let release_sources: Vec<_> = decision
                .release
                .sources
                .iter()
                .filter(|source| source.found_by == FoundBy::ReleaseSearch)
                .collect();
            prop_assert!(release_sources.len() <= MAX_SOURCES);
            let peers: HashSet<_> = release_sources.iter().map(|source| &source.peer).collect();
            prop_assert_eq!(peers.len(), release_sources.len(), "two folders from one peer");

            prop_assert_eq!(decision.release.check_invariants(), Ok(()));
            prop_assert_eq!(decision.release.id, release.id);

            if decision.release != release {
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

/// Row 9.3: a release fails only when no source remains for any wanted track, and never while one does.
///
/// The claim is about a *claim*, so it is checked where the app makes one: after a transfer fails and the track cannot
/// be handed to another source, the release must not look finished — it waits for its retry, which is what keeps
/// "failed" meaning "there is nothing left to try". A release that reported itself done while a usable source sat unused
/// would be the bug this row exists to rule out.
///
/// The release is built with between one and three peers sharing the album, so there is always something to try at the
/// start; a release with no sources could not exercise a failover at all.
#[test]
fn a_release_fails_only_when_no_source_remains() {
    let cases = 32;
    for peer_count in 1..=3_u32 {
        for track_count in 1..=4_usize {
            for _ in 0..cases {
                let mut release = release_with_peers(track_count, peer_count);
                let ctx = Context::default();
                for _ in 0..6 {
                    let Some(transfer) = release
                        .transfers
                        .first()
                        .map(|transfer| transfer.id.clone())
                    else {
                        break;
                    };
                    let Ok(decision) = decide(
                        &release,
                        Input::TransferObserved {
                            transfer,
                            state: TransferState::Failed(FailureReason::TransferLost),
                        },
                        &ctx,
                    ) else {
                        continue;
                    };
                    release = decision.release;

                    if release.wanted_missing().next().is_none() {
                        break;
                    }
                    let waiting = release.tracks.iter().any(|track| track.retry.is_some());
                    let in_flight = !release.transfers.is_empty();
                    let searching = decision.jobs.iter().any(|job| {
                        matches!(
                            job,
                            JobPayload::ReleaseSearch { .. } | JobPayload::TrackSearch { .. }
                        )
                    });
                    assert!(
                        waiting || in_flight || searching,
                        "{track_count} tracks over {peer_count} peers left nothing to try"
                    );
                }
            }
        }
    }
}

/// A release whose `peers` peers each share every track, so a failure always has somewhere else to go at first.
fn release_with_peers(tracks: usize, peers: u32) -> Release {
    let positions: Vec<String> = (1..=tracks).map(|n| n.to_string()).collect();
    let names: Vec<&str> = positions.iter().map(String::as_str).collect();
    let mut release = ReleaseBuilder::new(ReleaseId(1))
        .tracks(&names)
        .hunting(Timestamp(0))
        .build()
        .expect("a built release");
    release.sources = (0..peers)
        .map(|peer| {
            let name = format!("peer-{peer}");
            Source {
                peer: domain::PeerName(name.clone()),
                directory: format!("Music\\{name}\\Album"),
                files: (0..tracks)
                    .map(|n| SourceFile {
                        path: format!("Music\\{name}\\Album\\{:02} Track.flac", n + 1),
                        size: 30_000_000,
                        extension: "flac".into(),
                        bit_rate: None,
                        bit_depth: Some(16),
                        sample_rate: Some(44_100),
                        length_secs: Some(240),
                    })
                    .collect(),
                free_slot: true,
                upload_speed: 1_000,
                queue_length: 0,
                match_score: 1000,
                found_by: FoundBy::ReleaseSearch,
                rejected_at: None,
            }
        })
        .collect();
    // One transfer in flight, so there is something to fail.
    release.transfers.push(domain::Transfer {
        id: "1:1".into(),
        track: Position(positions[0].clone()),
        peer: domain::PeerName("peer-0".into()),
        remote_path: String::new(),
        state: TransferState::Requested,
    });
    release
}
