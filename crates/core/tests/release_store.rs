//! Store tests: the one place SQL is arranged and inspected directly.
#![cfg(test)]

use std::time::Duration;

use domain::{
    Catalog, DiscogsId, FailureReason, FileId, FoundBy, HuntState, LastSearch, PeerName, Position,
    QueryMemory, Release, ReleaseBuilder, ReleaseId, Rollup, Scope, Source, SourceFile, Timestamp,
    Track, TrackOutcome, Transfer, TransferId, TransferState,
};
use dss_core::release::{get_release, list_active_transfer_lines, list_summaries};
use dss_core::store::open_in_memory;
use dss_core::testing::{load_release, load_releases, save_release};
use proptest::prelude::*;
use rusqlite::Connection;

fn text() -> impl Strategy<Value = String> {
    "[a-zA-Z0-9éøß' \"-]{0,12}"
}

fn scope() -> impl Strategy<Value = Scope> {
    prop_oneof![
        Just(Scope::Collection),
        Just(Scope::Wantlist),
        Just(Scope::Other)
    ]
}

fn catalog() -> impl Strategy<Value = Catalog> {
    let optional = || prop::option::of(text());
    (
        (text(), text(), prop::option::of(1..=9999_u16)),
        (
            prop::collection::vec(text(), 0..3),
            prop::collection::vec(text(), 0..3),
        ),
        (optional(), optional(), optional(), optional(), optional()),
    )
        .prop_map(
            |(
                (artist, title, year),
                (genres, styles),
                (label, catalog_number, format, cover_url, thumb_url),
            )| {
                Catalog {
                    artist,
                    title,
                    year,
                    genres,
                    styles,
                    label,
                    catalog_number,
                    format,
                    cover_url,
                    thumb_url,
                }
            },
        )
}

fn timestamp() -> impl Strategy<Value = Timestamp> {
    (0..2_000_000_000_000_i64).prop_map(Timestamp)
}

fn outcome() -> impl Strategy<Value = TrackOutcome> {
    prop_oneof![
        Just(TrackOutcome::Missing),
        (1..1_000_i64).prop_map(|file| TrackOutcome::Filed {
            file: FileId(file),
            path: format!("/library/Album/{file}.flac"),
        }),
    ]
}

fn transfer_state() -> impl Strategy<Value = TransferState> {
    prop_oneof![
        Just(TransferState::Requested),
        timestamp().prop_map(|since| TransferState::QueuedAtPeer { since }),
        (0..u64::from(u32::MAX)).prop_map(|bytes| TransferState::InProgress { bytes }),
        Just(TransferState::Completed),
        prop_oneof![
            Just(FailureReason::PeerOffline),
            Just(FailureReason::PeerRefused),
            Just(FailureReason::PeerRefusedNonSharer),
            Just(FailureReason::QueueTimeout),
            Just(FailureReason::Stalled),
            Just(FailureReason::TransferLost),
            Just(FailureReason::SizeCheckFailed),
            Just(FailureReason::LibraryWrite),
            Just(FailureReason::EngineUnreachable),
        ]
        .prop_map(TransferState::Failed),
    ]
}

type TrackSeed = (
    bool,
    String,
    Option<u32>,
    bool,
    TrackOutcome,
    Vec<(String, TransferState)>,
    Option<QueryMemory>,
);

fn query_memory() -> impl Strategy<Value = QueryMemory> {
    (text(), any::<bool>()).prop_map(|(query, typed)| QueryMemory { query, typed })
}

fn track_seed() -> impl Strategy<Value = TrackSeed> {
    (
        any::<bool>(),
        text(),
        prop::option::of(0..3_600_000_u32),
        any::<bool>(),
        outcome(),
        prop::collection::vec(("[a-c]{1,2}", transfer_state()), 0..3),
        prop::option::of(query_memory()),
    )
}

fn source_file() -> impl Strategy<Value = SourceFile> {
    let optional = || prop::option::of(any::<u32>());
    (
        text(),
        0..u64::from(u32::MAX),
        "[a-z0-9]{0,4}",
        (optional(), optional(), optional(), optional()),
    )
        .prop_map(
            |(path, size, extension, (bit_rate, bit_depth, sample_rate, length_secs))| SourceFile {
                path,
                size,
                extension,
                bit_rate,
                bit_depth,
                sample_rate,
                length_secs,
            },
        )
}

/// A source; `track` picks the position of a track search, which `release` maps onto a track it holds.
type SourceSeed = (Source, Option<usize>);

fn source() -> impl Strategy<Value = SourceSeed> {
    (
        (text(), text(), prop::collection::vec(source_file(), 0..3)),
        (
            any::<bool>(),
            0..u64::from(u32::MAX),
            any::<u32>(),
            any::<u16>(),
        ),
        prop::option::of(0..6_usize),
    )
        .prop_map(
            |(
                (peer, directory, files),
                (free_slot, upload_speed, queue_length, match_score),
                track,
            )| {
                (
                    Source {
                        peer: PeerName(peer),
                        directory,
                        files,
                        free_slot,
                        upload_speed,
                        queue_length,
                        match_score,
                        found_by: FoundBy::ReleaseSearch,
                        rejected_at: None,
                    },
                    track,
                )
            },
        )
}

fn last_search() -> impl Strategy<Value = LastSearch> {
    (timestamp(), text(), any::<u32>()).prop_map(|(at, query, found)| LastSearch {
        at,
        query,
        found,
    })
}

/// Any reachable release with the given id. Positions come from a small set so two releases share tracks,
/// which is what exercises updates rather than insert-everything.
fn release(id: i64) -> impl Strategy<Value = Release> {
    (
        prop::option::of(1..1_000_000_i64),
        catalog(),
        scope(),
        prop::option::of(timestamp()),
        prop::option::of(timestamp()),
        any::<bool>(),
        prop::option::of(timestamp()),
        prop::collection::vec(track_seed(), 6),
        prop::collection::vec(source(), 0..4),
        prop::option::of(last_search()),
        prop::option::of(query_memory()),
    )
        .prop_map(
            move |(
                discogs,
                catalog,
                scope,
                added_at,
                last_filed_at,
                fetched,
                hunting,
                seeds,
                sources,
                last_search,
                query_memory,
            )| {
                let mut tracks = Vec::new();
                let mut transfers: Vec<Transfer> = Vec::new();
                for (index, (present, title, duration, wanted, outcome, seeded, memory)) in
                    seeds.into_iter().enumerate()
                {
                    if !present {
                        continue;
                    }
                    let position = Position(format!("P{index}"));
                    let filed = outcome.is_filed();
                    let mut active = false;
                    for (k, (peer, state)) in seeded.into_iter().enumerate() {
                        let state = if state.is_active() && (filed || active) {
                            TransferState::Completed
                        } else {
                            state
                        };
                        active |= state.is_active();
                        transfers.push(Transfer {
                            id: TransferId(format!("{id}-{index}-{k}")),
                            track: position.clone(),
                            remote_path: format!("Music\\{peer}\\{}.flac", position.0),
                            peer: PeerName(peer),
                            state,
                        });
                    }
                    tracks.push(Track {
                        position,
                        title,
                        duration: duration.map(|ms| Duration::from_millis(u64::from(ms))),
                        wanted,
                        outcome,
                        query_memory: memory,
                        hunt: None,
                        retry: None,
                    });
                }
                let something_missing = tracks
                    .iter()
                    .any(|track| track.wanted && !track.outcome.is_filed());
                let hunt = match hunting {
                    Some(since) if something_missing => HuntState::Hunting { since },
                    _ => HuntState::NotHunted,
                };
                Release {
                    id: ReleaseId(id),
                    discogs: discogs.map(|n| DiscogsId(n * 100 + id)),
                    tracklist_fetched: fetched || !tracks.is_empty(),
                    catalog,
                    scope,
                    added_at,
                    hunt,
                    last_filed_at,
                    skipped_at: None,
                    hunt_paused_at: None,
                    sources: sources
                        .into_iter()
                        .map(|(source, track)| Source {
                            found_by: track
                                .and_then(|index| tracks.get(index))
                                .map_or(FoundBy::ReleaseSearch, |track| {
                                    FoundBy::TrackSearch(track.position.clone())
                                }),
                            ..source
                        })
                        .collect(),
                    tracks,
                    transfers,
                    last_search,
                    query_memory,
                    library_folder: None,
                    download_requested_at: Some(Timestamp(12_345)),
                }
            },
        )
}

fn save_new(conn: &mut Connection, release: &Release) {
    let tx = conn.transaction().unwrap();
    save_release(&tx, None, release).unwrap();
    tx.commit().unwrap();
}

proptest! {
    #[test]
    fn saved_releases_load_back_identical(first in release(1), second in release(1)) {
        prop_assert_eq!(first.check_invariants(), Ok(()));
        let mut conn = open_in_memory().unwrap();

        save_new(&mut conn, &first);
        prop_assert_eq!(load_release(&conn, first.id).unwrap(), Some(first.clone()));

        let tx = conn.transaction().unwrap();
        save_release(&tx, Some(&first), &second).unwrap();
        tx.commit().unwrap();
        prop_assert_eq!(load_release(&conn, second.id).unwrap(), Some(second));
    }

    #[test]
    fn stored_rollup_agrees_with_rollup_of(releases in prop::collection::vec(any::<u8>(), 1..6)
        .prop_flat_map(|seeds| (1..=i64::try_from(seeds.len()).unwrap()).map(release).collect::<Vec<_>>()))
    {
        let mut conn = open_in_memory().unwrap();
        for release in &releases {
            save_new(&mut conn, release);
        }
        // Then every release changes once, so the rollup is checked after updates too.
        let releases: Vec<Release> = releases
            .into_iter()
            .map(|before| {
                let mut after = before.clone();
                if let Some(track) = after.tracks.first_mut() {
                    track.wanted = !track.wanted;
                }
                save_release(&conn, Some(&before), &after).unwrap();
                after
            })
            .collect();
        let summaries = list_summaries(&conn).unwrap();
        prop_assert_eq!(summaries.len(), releases.len());
        for summary in summaries {
            let release = releases.iter().find(|release| release.id == summary.id).unwrap();
            prop_assert_eq!(summary.rollup, Rollup::of(release));
        }
    }
}

#[test]
fn get_release_exposes_album_folder_from_filed_paths_when_claim_is_missing() {
    let mut conn = open_in_memory().unwrap();
    let release = ReleaseBuilder::new(ReleaseId(1))
        .tracks(&["A1"])
        .filed("A1", FileId(7))
        .build()
        .unwrap();
    assert!(release.library_folder.is_none());
    save_new(&mut conn, &release);

    let detail = get_release(&conn, ReleaseId(1)).unwrap().unwrap();
    assert_eq!(detail.library_folder.as_deref(), Some("/library/Album"));
}

#[test]
fn skipped_and_paused_markers_survive_a_save() {
    let mut conn = open_in_memory().unwrap();
    let release = ReleaseBuilder::new(ReleaseId(1))
        .tracks(&["A1", "A2"])
        .build()
        .unwrap();
    save_new(&mut conn, &release);

    let mut changed = release.clone();
    changed.skipped_at = Some(Timestamp(1_700_000_000_000));
    changed.hunt_paused_at = Some(Timestamp(1_700_000_001_000));
    for track in &mut changed.tracks {
        track.wanted = false;
    }
    save_release(&conn, Some(&release), &changed).unwrap();

    let loaded = load_release(&conn, ReleaseId(1)).unwrap().unwrap();
    assert_eq!(loaded.skipped_at, changed.skipped_at);
    assert_eq!(loaded.hunt_paused_at, changed.hunt_paused_at);
    assert_eq!(
        Rollup::of(&loaded).status(),
        domain::ReleaseStatus::NothingWanted
    );
}

#[test]
fn an_unchanged_save_writes_nothing_and_a_track_change_writes_the_track_and_the_rollup() {
    let mut conn = open_in_memory().unwrap();
    let release = ReleaseBuilder::new(ReleaseId(1))
        .tracks(&["A1", "A2", "A3"])
        .transfer("t1", "A1", "alice", TransferState::Requested)
        .build()
        .unwrap();
    save_new(&mut conn, &release);

    let before = conn.total_changes();
    save_release(&conn, Some(&release), &release).unwrap();
    assert_eq!(conn.total_changes(), before);

    let mut changed = release.clone();
    changed.tracks[1].wanted = false;
    save_release(&conn, Some(&release), &changed).unwrap();
    assert_eq!(conn.total_changes(), before + 2);

    let mut renamed = changed.clone();
    renamed.catalog.label = Some("Warp".into());
    save_release(&conn, Some(&changed), &renamed).unwrap();
    assert_eq!(
        conn.total_changes(),
        before + 3,
        "the search index is left alone"
    );
}

#[test]
fn unknown_release_loads_as_none() {
    let conn = open_in_memory().unwrap();
    assert_eq!(load_release(&conn, ReleaseId(404)).unwrap(), None);
}

#[test]
fn search_index_follows_renames_and_ignores_accents() {
    let mut conn = open_in_memory().unwrap();
    let mut release = ReleaseBuilder::new(ReleaseId(1)).build().unwrap();
    release.catalog.artist = "Björk".into();
    release.catalog.title = "Homogenic".into();
    save_new(&mut conn, &release);

    let matches = |conn: &Connection, query: &str| -> i64 {
        conn.query_row(
            "SELECT count(*) FROM releases_fts WHERE releases_fts MATCH ?1",
            [query],
            |row| row.get(0),
        )
        .unwrap()
    };
    assert_eq!(matches(&conn, "bjork"), 1);

    let mut renamed = release.clone();
    renamed.catalog.title = "Vespertine".into();
    save_release(&conn, Some(&release), &renamed).unwrap();
    assert_eq!(matches(&conn, "homogenic"), 0);
    assert_eq!(matches(&conn, "vespertine"), 1);
}

#[test]
fn the_schema_refuses_a_filed_track_without_a_file() {
    let mut conn = open_in_memory().unwrap();
    save_new(
        &mut conn,
        &ReleaseBuilder::new(ReleaseId(1)).build().unwrap(),
    );
    let result = conn.execute(
        "INSERT INTO tracks (release_id, position, ordinal, title, wanted, outcome) VALUES (1, 'A1', 0, 't', 1, 'filed')",
        [],
    );
    assert!(result.is_err());
}

#[test]
fn the_schema_refuses_two_active_transfers_for_one_track() {
    let mut conn = open_in_memory().unwrap();
    let release = ReleaseBuilder::new(ReleaseId(1))
        .tracks(&["A1"])
        .transfer("t1", "A1", "alice", TransferState::Requested)
        .build()
        .unwrap();
    save_new(&mut conn, &release);
    let result = conn.execute(
        "INSERT INTO transfers (id, release_id, position, ordinal, peer, state) VALUES ('t2', 1, 'A1', 1, 'bob', 'requested')",
        [],
    );
    assert!(result.is_err());
}

#[test]
fn active_transfer_lines_are_ordered_like_the_list_and_exclude_finished_files() {
    let mut conn = open_in_memory().unwrap();
    let mut first = ReleaseBuilder::new(ReleaseId(1))
        .catalog(Catalog {
            artist: "Zeta".into(),
            title: "Later".into(),
            ..Catalog::default()
        })
        .tracks(&["A1", "A2", "A3"])
        .source("alice", &["A1", "A2"])
        .transfer("t1", "A1", "alice", TransferState::Requested)
        .transfer("t2", "A2", "alice", TransferState::InProgress { bytes: 10 })
        .transfer("t0", "A3", "alice", TransferState::Completed)
        .build()
        .unwrap();
    let remote_path = first.sources[0].files[0].path.clone();
    first
        .transfers
        .iter_mut()
        .find(|transfer| transfer.id.0 == "t1")
        .unwrap()
        .remote_path = remote_path;
    let second = ReleaseBuilder::new(ReleaseId(2))
        .catalog(Catalog {
            artist: "Alpha".into(),
            title: "Earlier".into(),
            ..Catalog::default()
        })
        .tracks(&["B1"])
        .transfer(
            "t3",
            "B1",
            "bob",
            TransferState::QueuedAtPeer {
                since: Timestamp(5),
            },
        )
        .build()
        .unwrap();
    save_new(&mut conn, &first);
    save_new(&mut conn, &second);

    let lines = list_active_transfer_lines(&conn).unwrap();

    assert_eq!(lines.len(), 3);
    assert_eq!(lines[0].summary.id, second.id);
    assert_eq!(lines[0].summary.artist, "Alpha");
    assert_eq!(lines[0].transfer.id.0, "t3");
    assert_eq!(
        lines[0].transfer.state,
        TransferState::QueuedAtPeer {
            since: Timestamp(5)
        }
    );
    assert_eq!(lines[1].summary.id, first.id);
    assert_eq!(lines[1].summary.artist, "Zeta");
    assert_eq!(lines[1].transfer.id.0, "t1");
    assert_eq!(lines[1].transfer.expected_size, Some(30_000_000));
    assert_eq!(lines[2].transfer.id.0, "t2");
    assert_eq!(
        lines[2].transfer.state,
        TransferState::InProgress { bytes: 10 }
    );
}

#[test]
fn load_releases_matches_loading_one_at_a_time() {
    let mut conn = open_in_memory().unwrap();
    let first = ReleaseBuilder::new(ReleaseId(1))
        .tracks(&["A1", "A2"])
        .filed("A1", FileId(7))
        .hunting(Timestamp(10))
        .last_search(1)
        .source("alice", &["A2"])
        .transfer("t1", "A2", "alice", TransferState::Requested)
        .build()
        .unwrap();
    let second = ReleaseBuilder::new(ReleaseId(2))
        .tracks(&["B1", "B2", "B3"])
        .unwanted("B3")
        .build()
        .unwrap();
    save_new(&mut conn, &first);
    save_new(&mut conn, &second);

    let batch = load_releases(&conn, &[second.id, first.id]).unwrap();

    assert_eq!(batch.len(), 2);
    assert_eq!(batch.get(&first.id), Some(&first));
    assert_eq!(batch.get(&second.id), Some(&second));
    assert_eq!(batch.get(&ReleaseId(404)), None);
    assert!(load_releases(&conn, &[]).unwrap().is_empty());
}

#[test]
fn batch_loading_spans_more_than_one_chunk() {
    let mut conn = open_in_memory().unwrap();
    let first = ReleaseBuilder::new(ReleaseId(1))
        .tracks(&["A1"])
        .build()
        .unwrap();
    let second = ReleaseBuilder::new(ReleaseId(2))
        .tracks(&["B1"])
        .build()
        .unwrap();
    save_new(&mut conn, &first);
    save_new(&mut conn, &second);

    // One real release at each end of the first chunk boundary.
    let mut ids = vec![ReleaseId(10_000); 1_001];
    ids[0] = first.id;
    ids[1_000] = second.id;

    let batched = load_releases(&conn, &ids).unwrap();
    assert_eq!(batched.len(), 2);
    assert_eq!(batched.get(&first.id), Some(&first));
    assert_eq!(batched.get(&second.id), Some(&second));
}

proptest! {
    #[test]
    fn batch_loading_matches_one_at_a_time(first in release(1), second in release(2)) {
        let mut conn = open_in_memory().unwrap();
        save_new(&mut conn, &first);
        save_new(&mut conn, &second);

        let batched = load_releases(&conn, &[second.id, first.id]).unwrap();
        let single_first = load_release(&conn, first.id).unwrap();
        let single_second = load_release(&conn, second.id).unwrap();

        prop_assert_eq!(batched.get(&first.id), single_first.as_ref());
        prop_assert_eq!(batched.get(&second.id), single_second.as_ref());
        prop_assert!(!batched.contains_key(&ReleaseId(404)));
    }
}
