use std::time::Duration;

use super::*;
use crate::ReleaseStatus;
use crate::builder::ReleaseBuilder;
use crate::input::{FetchedTrack, PickedFolder};
use crate::release::{Catalog, TransferState};
use crate::source::{FoundBy, Source, SourceFile};
use crate::values::{FileId, ReleaseId, Timestamp, TransferId};

fn now_ctx() -> Context {
    Context {
        now: Timestamp(1_000),
        ..Context::default()
    }
}

fn catalog(title: &str) -> Catalog {
    Catalog {
        artist: "Artist".into(),
        title: title.into(),
        year: Some(1999),
        genres: vec!["Electronic".into()],
        ..Catalog::default()
    }
}

fn listed(scope: Scope) -> ListedRelease {
    ListedRelease {
        discogs: DiscogsId(42),
        scope,
        catalog: catalog("Album"),
        added_at: Some(Timestamp(500)),
    }
}

fn fetched(positions: &[&str]) -> FetchedRelease {
    FetchedRelease {
        discogs: DiscogsId(42),
        master_id: None,
        catalog: catalog("Album"),
        tracks: positions
            .iter()
            .map(|position| FetchedTrack {
                position: (*position).into(),
                title: format!("Track {position}"),
                duration: Some(Duration::from_secs(200)),
            })
            .collect(),
    }
}

fn list_input(scope: Scope) -> Input {
    Input::ReleaseListed(Box::new(listed(scope)))
}

fn fetch_input(positions: &[&str]) -> Input {
    Input::ReleaseFetched(Box::new(fetched(positions)))
}

/// A release as the first listing and fetch leave it.
fn synced(positions: &[&str]) -> Release {
    let listed = decide(
        &Release::empty(ReleaseId(1)),
        list_input(Scope::Collection),
        &now_ctx(),
    )
    .unwrap();
    decide(&listed.release, fetch_input(positions), &now_ctx())
        .unwrap()
        .release
}

#[test]
fn skip_is_permanent_until_unskip() {
    let release = ReleaseBuilder::new(ReleaseId(1))
        .tracks(&["A1", "A2"])
        .hunting(Timestamp(1))
        .build()
        .unwrap();

    let skipped = decide(&release, Input::SkipRelease, &now_ctx()).unwrap();
    assert!(skipped.release.skipped_at.is_some());
    assert!(!skipped.release.is_hunting());
    assert!(skipped.release.tracks.iter().all(|track| !track.wanted));
    assert!(skipped.withdraw.contains(&JobPayload::ReleaseSearch {
        release: ReleaseId(1),
    }));
    assert_eq!(
        crate::Rollup::of(&skipped.release).status(),
        ReleaseStatus::NothingWanted
    );

    let unskipped = decide(&skipped.release, Input::UnskipRelease, &now_ctx()).unwrap();
    assert!(unskipped.release.skipped_at.is_none());
    assert!(unskipped.release.hunt_paused_at.is_none());
    assert!(unskipped.release.is_hunting());
    assert!(unskipped.release.tracks.iter().all(|track| track.wanted));
}

/// Every `Input` variant points at the table test that covers it; a new variant doesn't compile until it does.
fn table_test_for(input: &Input) -> fn() {
    match input {
        Input::ReleaseListed(_) => first_listing_creates_the_release_and_asks_for_its_tracklist,
        Input::ReleaseFetched(_) => {
            fetch_keeps_intent_adds_new_tracks_and_drops_unfiled_removed_ones
        }
        Input::SetTrackWanted { .. } => untick_cancels_the_tracks_active_transfer,
        Input::HuntRelease => hunt_starts_a_release_search,
        Input::SkipRelease | Input::UnskipRelease => skip_is_permanent_until_unskip,
        Input::StopHunt => {
            crate::hunting::tests::stop_hunt_withdraws_queued_searches_and_keeps_sources
        }
        Input::SearchFinished(_) => {
            crate::hunting::tests::release_search_keeps_clean_sources_and_searches_uncovered_tracks
        }
        Input::SearchTrackNow { .. } => crate::hunting::tests::search_now_skips_the_wait,
        Input::ManualRelease(_) => manual_search_creates_an_other_release_with_every_track_wanted,
        Input::DiscogsMetadata(_) => metadata_only_updates_the_file_not_the_link,
        Input::PickedFolder(_) => picking_a_folder_makes_an_other_release_from_its_file_names,
        Input::RetriesExhausted { .. } => crate::hunting::tests::exhausted_retries_search_again,
        Input::DownloadBest => crate::acquire::tests::download_best_queues_a_transfer_per_track,
        Input::DownloadBestAnyway => crate::acquire::tests::take_anyway_allows_a_below_floor_source,
        Input::CancelTransfers => crate::acquire::tests::cancelling_stops_the_active_transfers,
        Input::CancelTransfer { .. } => {
            crate::acquire::tests::cancelling_one_transfer_keeps_its_siblings_running
        }
        Input::DownloadTracks { .. } => {
            crate::acquire::tests::cherry_pick_queues_only_the_positions_asked
        }
        Input::DownloadPicks { .. } => {
            crate::acquire::tests::plan::download_picks_queues_the_files_and_marks_the_release
        }
        Input::TransferObserved { .. } => crate::acquire::tests::a_completed_transfer_queues_filing,
        Input::TrackFiled { .. } => crate::acquire::tests::filing_marks_the_track,
        Input::LocalFileFiled { .. } => crate::acquire::tests::a_local_file_filing_marks_the_track,
        Input::TrackRepathed { .. } => crate::acquire::tests::a_rename_only_changes_the_filed_path,
        Input::ClearStaleFile { .. } => {
            crate::acquire::tests::clearing_a_stale_filed_path_marks_the_track_missing
        }
        Input::TracklistReplaced { .. } => {
            a_tracklist_refresh_carries_a_filed_file_to_its_new_position
        }
        Input::RemoveTrack { .. } => removing_a_row_drops_it_and_its_queued_search,
        Input::FiledFilesDeleted { .. } => deleting_filed_files_clears_them_in_one_decision,
    }
}

#[test]
fn every_input_variant_has_a_table_test() {
    let inputs = [
        list_input(Scope::Collection),
        fetch_input(&["A1"]),
        Input::SetTrackWanted {
            position: "A1".into(),
            wanted: false,
        },
        Input::HuntRelease,
        Input::SkipRelease,
        Input::UnskipRelease,
        Input::StopHunt,
        Input::SearchFinished(Box::new(crate::input::FinishedSearch {
            target: crate::input::SearchTarget::Release,
            query: String::new(),
            typed: false,
            sources: Vec::new(),
        })),
        Input::SearchTrackNow {
            position: "1".into(),
        },
        Input::ManualRelease(Box::new(fetched(&["A1"]))),
        Input::DiscogsMetadata(Box::new(fetched(&["A1"]))),
        Input::PickedFolder(Box::new(picked())),
        Input::DiscogsMetadata(Box::new(fetched(&["A1"]))),
        Input::RetriesExhausted {
            position: "1".into(),
        },
        Input::DownloadBest,
        Input::DownloadBestAnyway,
        Input::CancelTransfers,
        Input::CancelTransfer {
            position: "1".into(),
        },
        Input::DownloadTracks {
            positions: vec!["1".into()],
        },
        Input::DownloadPicks {
            picks: vec![crate::input::MixPick {
                position: "1".into(),
                peer: "keeper".into(),
                remote_path: "Music\\Artist\\Album\\0 Track 1.flac".into(),
            }],
            whole_release: false,
        },
        Input::TransferObserved {
            transfer: "1:1".into(),
            state: TransferState::Completed,
        },
        Input::TrackFiled {
            transfer: "1:1".into(),
            position: "1".into(),
            file: FileId(1),
            album_folder: "/music/library/Artist - Album".into(),
            path: "/music/library/Artist - Album/Track 1.flac".into(),
        },
        Input::LocalFileFiled {
            position: "1".into(),
            file: FileId(1),
            album_folder: "/music/library/Artist - Album".into(),
            path: "/music/library/Artist - Album/Track 1.flac".into(),
        },
        Input::TrackRepathed {
            position: "1".into(),
            path: "/music/library/Artist - Album/New Name.flac".into(),
        },
        Input::ClearStaleFile {
            position: "1".into(),
        },
        Input::TracklistReplaced(Box::new(fetched(&["A1"]))),
        Input::RemoveTrack {
            position: "A1".into(),
            file: false,
        },
        Input::FiledFilesDeleted {
            positions: vec!["A1".into()],
        },
    ];
    for input in &inputs {
        table_test_for(input)();
    }
}

#[test]
fn removing_a_row_drops_it_and_its_queued_search() {
    let mut release = ReleaseBuilder::new(ReleaseId(1))
        .tracks(&["A1", "A2"])
        .filed("A1", FileId(7))
        .source("keeper", &["A2"])
        .build()
        .unwrap();
    release.sources.push(Source {
        peer: "one-track".into(),
        directory: r"Music\one-track\Album".into(),
        files: Vec::new(),
        free_slot: true,
        upload_speed: 1_000_000,
        queue_length: 0,
        match_score: 1000,
        found_by: FoundBy::TrackSearch("A2".into()),
        rejected_at: None,
    });
    let decision = decide(
        &release,
        Input::RemoveTrack {
            position: "A2".into(),
            file: true,
        },
        &now_ctx(),
    )
    .unwrap();

    assert_eq!(decision.release.tracks.len(), 1);
    assert_eq!(decision.release.tracks[0].position, Position("A1".into()));
    assert!(decision.withdraw.contains(&JobPayload::TrackSearch {
        release: ReleaseId(1),
        track: "A2".into(),
    }));
    assert!(
        decision
            .release
            .sources
            .iter()
            .all(|source| source.found_by != FoundBy::TrackSearch("A2".into())),
        "the removed track's track-search source goes with it"
    );
    assert_eq!(
        decision.release.sources.len(),
        1,
        "a release-search source stays"
    );
    assert_eq!(
        decision.history,
        [History::TrackRemoved {
            position: "A2".into(),
            file: true,
        }]
    );
    assert_eq!(decision.release.check_invariants(), Ok(()));
}

#[test]
fn removing_the_last_wanted_missing_track_ends_the_hunt() {
    let release = ReleaseBuilder::new(ReleaseId(1))
        .tracks(&["A1", "A2"])
        .filed("A1", FileId(7))
        .hunting(Timestamp(1))
        .build()
        .unwrap();
    let decision = decide(
        &release,
        Input::RemoveTrack {
            position: "A2".into(),
            file: false,
        },
        &now_ctx(),
    )
    .unwrap();

    assert!(!decision.release.is_hunting());
    assert!(decision.history.contains(&History::HuntEnded));
}

#[test]
fn a_running_transfer_keeps_its_row() {
    let release = ReleaseBuilder::new(ReleaseId(1))
        .tracks(&["A1", "A2"])
        .transfer("t1", "A2", "peer", TransferState::InProgress { bytes: 10 })
        .build()
        .unwrap();

    assert_eq!(
        decide(
            &release,
            Input::RemoveTrack {
                position: "A2".into(),
                file: false,
            },
            &now_ctx(),
        ),
        Err(Rejected::TrackTransferring("A2".into()))
    );
}

#[test]
fn a_tracklist_refresh_carries_a_filed_file_to_its_new_position() {
    let release = ReleaseBuilder::new(ReleaseId(1))
        .discogs(DiscogsId(42))
        .tracks(&["1", "2"])
        .track_title("1", "The Musician")
        .track_title("2", "Hello Again")
        .filed("1", FileId(7))
        .build()
        .unwrap();
    let fetched = FetchedRelease {
        discogs: DiscogsId(42),
        master_id: None,
        catalog: catalog("Musicmagic"),
        tracks: vec![
            FetchedTrack {
                position: "A1".into(),
                title: "The Musician".into(),
                duration: None,
            },
            FetchedTrack {
                position: "A2".into(),
                title: "Hello Again".into(),
                duration: None,
            },
        ],
    };
    let decision = decide(
        &release,
        Input::TracklistReplaced(Box::new(fetched)),
        &now_ctx(),
    )
    .unwrap();
    let positions: Vec<String> = decision
        .release
        .tracks
        .iter()
        .map(|track| track.position.0.clone())
        .collect();
    assert_eq!(positions, ["A1", "A2"]);
    let a1 = decision.release.track(&Position("A1".into())).unwrap();
    match &a1.outcome {
        TrackOutcome::Filed { file, path } => {
            assert_eq!(*file, FileId(7));
            assert_eq!(path, "/library/Album/1.flac");
        }
        TrackOutcome::Missing => panic!("the file must follow the title"),
    }
    assert_eq!(
        decision.history.first(),
        Some(&History::TracklistFetched {
            added: vec!["A1".into(), "A2".into()],
            removed: vec!["1".into(), "2".into()],
        })
    );
}

#[test]
fn manual_search_creates_an_other_release_with_every_track_wanted() {
    let d = decide(
        &Release::empty(ReleaseId(1)),
        Input::ManualRelease(Box::new(fetched(&["A1", "A2"]))),
        &now_ctx(),
    )
    .unwrap();

    assert_eq!(
        d.release.scope,
        Scope::Other,
        "a manual release is neither collection nor wantlist"
    );
    assert_eq!(d.release.discogs, Some(DiscogsId(42)));
    assert!(d.release.tracklist_fetched);
    assert_eq!(d.release.tracks.len(), 2, "every track arrives, wanted");
    assert!(
        d.release.tracks.iter().all(|track| track.wanted),
        "a manual release is wanted in full until the user unticks"
    );
    assert!(
        d.jobs.is_empty(),
        "the tracklist came with the pick, so nothing to fetch"
    );
    // The release arrives with its tracklist, so the timeline records the tracks and the catalog; it was never
    // listed (it starts as `Other`), which is why there is no `Listed` line here.
    assert_eq!(
        d.history,
        [
            History::TracklistFetched {
                added: vec!["A1".into(), "A2".into()],
                removed: Vec::new()
            },
            History::CatalogChanged
        ]
    );
}

#[test]
fn a_manual_release_never_becomes_automatic() {
    let manual = decide(
        &Release::empty(ReleaseId(1)),
        Input::ManualRelease(Box::new(fetched(&["A1"]))),
        &now_ctx(),
    )
    .unwrap()
    .release;

    assert_eq!(manual.scope, Scope::Other);
    assert!(
        !matches!(manual.scope, Scope::Collection | Scope::Wantlist),
        "an Other release is outside every automatic scope"
    );
}

#[test]
fn re_picking_a_release_keeps_what_is_already_filed() {
    let fetched_first = decide(
        &Release::empty(ReleaseId(1)),
        fetch_input(&["A1", "A2"]),
        &now_ctx(),
    )
    .unwrap()
    .release;
    let mut owned = fetched_first;
    owned.scope = Scope::Collection;
    owned.tracks[0].outcome = TrackOutcome::Filed {
        file: FileId(1),
        path: "/library/Album/A1.flac".into(),
    };

    let repicked = decide(
        &owned,
        Input::ManualRelease(Box::new(fetched(&["A1", "A2", "A3"]))),
        &now_ctx(),
    )
    .unwrap()
    .release;

    assert_eq!(
        repicked.scope,
        Scope::Collection,
        "an owned release stays owned when it is picked again"
    );
    assert!(
        repicked.tracks[0].outcome.is_filed(),
        "re-picking never unfiles a track"
    );
    assert_eq!(repicked.tracks.len(), 3, "the new pressing's third track");
    assert!(repicked.tracks[2].wanted);
}

#[test]
fn first_listing_creates_the_release_and_asks_for_its_tracklist() {
    let d = decide(
        &Release::empty(ReleaseId(1)),
        list_input(Scope::Wantlist),
        &now_ctx(),
    )
    .unwrap();
    assert_eq!(d.release.discogs, Some(DiscogsId(42)));
    assert_eq!(d.release.catalog, catalog("Album"));
    assert_eq!(d.release.scope, Scope::Wantlist);
    assert_eq!(d.release.added_at, Some(Timestamp(500)));
    assert!(!d.release.tracklist_fetched);
    assert_eq!(
        d.history,
        [History::Listed {
            scope: Scope::Wantlist
        }]
    );
    assert_eq!(
        d.jobs,
        [JobPayload::FetchRelease {
            release: ReleaseId(1),
            discogs: DiscogsId(42),
        }]
    );
}

#[test]
fn listing_again_before_the_fetch_asks_again_without_a_change() {
    let first = decide(
        &Release::empty(ReleaseId(1)),
        list_input(Scope::Collection),
        &now_ctx(),
    )
    .unwrap();
    let again = decide(&first.release, list_input(Scope::Collection), &now_ctx()).unwrap();
    assert_eq!(again.release, first.release);
    assert!(again.history.is_empty());
    assert_eq!(again.jobs, first.jobs);
}

#[test]
fn listing_a_fetched_release_with_nothing_new_is_a_noop() {
    let release = synced(&["A1"]);
    let d = decide(&release, list_input(Scope::Collection), &now_ctx()).unwrap();
    assert!(d.is_noop(&release));
}

#[test]
fn listing_before_the_fetch_takes_new_metadata() {
    let first = decide(
        &Release::empty(ReleaseId(1)),
        list_input(Scope::Collection),
        &now_ctx(),
    )
    .unwrap();
    let mut renamed = listed(Scope::Collection);
    renamed.catalog = catalog("Album (Remastered)");
    let d = decide(
        &first.release,
        Input::ReleaseListed(Box::new(renamed)),
        &now_ctx(),
    )
    .unwrap();
    assert_eq!(d.release.catalog.title, "Album (Remastered)");
    assert_eq!(d.history, [History::CatalogChanged]);
}

#[test]
fn listing_after_the_fetch_keeps_the_fetched_metadata() {
    let release = synced(&["A1"]);
    let mut renamed = listed(Scope::Collection);
    renamed.catalog = catalog("Album (Remastered)");
    let d = decide(
        &release,
        Input::ReleaseListed(Box::new(renamed)),
        &now_ctx(),
    )
    .unwrap();
    assert!(d.is_noop(&release));
}

#[test]
fn a_new_date_added_is_recorded() {
    let release = synced(&["A1"]);
    let mut readded = listed(Scope::Collection);
    readded.added_at = Some(Timestamp(800));
    let d = decide(
        &release,
        Input::ReleaseListed(Box::new(readded)),
        &now_ctx(),
    )
    .unwrap();
    assert_eq!(d.release.added_at, Some(Timestamp(800)));
    assert_eq!(d.history, [History::CatalogChanged]);
    assert!(d.jobs.is_empty());
}

#[test]
fn the_wantlist_never_downgrades_a_collection_release_or_its_date() {
    let release = synced(&["A1"]);
    let mut wanted = listed(Scope::Wantlist);
    wanted.added_at = Some(Timestamp(900));
    let d = decide(&release, Input::ReleaseListed(Box::new(wanted)), &now_ctx()).unwrap();
    assert_eq!(d.release.scope, Scope::Collection);
    assert_eq!(d.release.added_at, Some(Timestamp(500)));
    assert!(d.is_noop(&release));
}

#[test]
fn buying_a_wanted_release_moves_it_to_the_collection() {
    let wanted = decide(
        &Release::empty(ReleaseId(1)),
        list_input(Scope::Wantlist),
        &now_ctx(),
    )
    .unwrap()
    .release;
    let mut bought = listed(Scope::Collection);
    bought.added_at = Some(Timestamp(800));
    let d = decide(&wanted, Input::ReleaseListed(Box::new(bought)), &now_ctx()).unwrap();
    assert_eq!(d.release.scope, Scope::Collection);
    assert_eq!(d.release.added_at, Some(Timestamp(800)));
    assert_eq!(
        d.history,
        [History::Listed {
            scope: Scope::Collection
        }]
    );
}

#[test]
fn first_fetch_wants_every_track() {
    let listed = decide(
        &Release::empty(ReleaseId(1)),
        list_input(Scope::Collection),
        &now_ctx(),
    )
    .unwrap()
    .release;
    let d = decide(&listed, fetch_input(&["A1", "A2", "B1"]), &now_ctx()).unwrap();
    assert!(d.release.tracklist_fetched);
    assert!(d.release.tracks.iter().all(|track| track.wanted));
    assert_eq!(d.release.wanted_missing().count(), 3);
    assert_eq!(d.release.hunt, HuntState::NotHunted);
    assert_eq!(
        d.history,
        [History::TracklistFetched {
            added: vec!["A1".into(), "A2".into(), "B1".into()],
            removed: Vec::new(),
        }]
    );
    assert!(d.jobs.is_empty());
}

#[test]
fn a_release_discogs_lists_no_tracks_for_is_still_fetched() {
    let listed = decide(
        &Release::empty(ReleaseId(1)),
        list_input(Scope::Collection),
        &now_ctx(),
    )
    .unwrap()
    .release;
    let d = decide(&listed, fetch_input(&[]), &now_ctx()).unwrap();
    assert!(d.release.tracklist_fetched);
    assert_eq!(
        d.history,
        [History::TracklistFetched {
            added: Vec::new(),
            removed: Vec::new(),
        }]
    );
    let relisted = decide(&d.release, list_input(Scope::Collection), &now_ctx()).unwrap();
    assert!(relisted.is_noop(&d.release));
}

#[test]
fn fetch_keeps_intent_adds_new_tracks_and_drops_unfiled_removed_ones() {
    let release = ReleaseBuilder::new(ReleaseId(1))
        .discogs(DiscogsId(42))
        .tracks(&["A1", "A2", "A3", "A4"])
        .unwanted("A1")
        .filed("A3", FileId(7))
        .build()
        .unwrap();

    let d = decide(&release, fetch_input(&["A1", "A2", "B1"]), &now_ctx()).unwrap();

    let positions: Vec<_> = d
        .release
        .tracks
        .iter()
        .map(|t| t.position.0.as_str())
        .collect();
    assert_eq!(positions, ["A1", "A2", "B1", "A3"]);
    assert!(!d.release.track(&"A1".into()).unwrap().wanted);
    assert!(d.release.track(&"B1".into()).unwrap().wanted);
    assert_eq!(
        d.history,
        [
            History::TracklistFetched {
                added: vec!["B1".into()],
                removed: vec!["A4".into()],
            },
            History::CatalogChanged,
        ]
    );
    assert!(d.jobs.is_empty());
}

#[test]
fn identical_fetch_is_a_noop() {
    let release = synced(&["A1", "A2"]);
    let d = decide(&release, fetch_input(&["A1", "A2"]), &now_ctx()).unwrap();
    assert!(d.is_noop(&release));
}

#[test]
fn input_from_another_discogs_release_is_rejected() {
    let release = synced(&["A1"]);
    let mismatch = Err(Rejected::DiscogsMismatch {
        expected: DiscogsId(42),
        got: DiscogsId(99),
    });
    let mut other_listing = listed(Scope::Collection);
    other_listing.discogs = DiscogsId(99);
    assert_eq!(
        decide(
            &release,
            Input::ReleaseListed(Box::new(other_listing)),
            &now_ctx()
        ),
        mismatch
    );
    let mut other_fetch = fetched(&["A1"]);
    other_fetch.discogs = DiscogsId(99);
    assert_eq!(
        decide(
            &release,
            Input::ReleaseFetched(Box::new(other_fetch)),
            &now_ctx()
        ),
        mismatch
    );
}

#[test]
fn tracklists_with_duplicate_or_blank_positions_are_rejected() {
    let release = synced(&[]);
    let cases = [
        (&["A1", "A1"][..], Rejected::DuplicatePosition("A1".into())),
        (&["A1", ""][..], Rejected::BlankPosition),
        (&["A1", "  "][..], Rejected::BlankPosition),
    ];
    for (positions, expected) in cases {
        assert_eq!(
            decide(&release, fetch_input(positions), &now_ctx()),
            Err(expected)
        );
    }
}

#[test]
fn untick_cancels_the_tracks_active_transfer() {
    let release = ReleaseBuilder::new(ReleaseId(1))
        .tracks(&["A1", "A2"])
        .transfer("t1", "A1", "alice", TransferState::InProgress { bytes: 10 })
        .build()
        .unwrap();

    let d = decide(
        &release,
        Input::SetTrackWanted {
            position: "A1".into(),
            wanted: false,
        },
        &now_ctx(),
    )
    .unwrap();

    assert!(!d.release.track(&"A1".into()).unwrap().wanted);
    assert_eq!(
        d.jobs,
        [JobPayload::CancelTransfers {
            release: ReleaseId(1),
            transfers: vec![TransferId::from("t1")],
        }]
    );
}

#[test]
fn retick_is_recorded_without_jobs() {
    let release = ReleaseBuilder::new(ReleaseId(1))
        .tracks(&["A1"])
        .unwanted("A1")
        .build()
        .unwrap();
    let d = decide(
        &release,
        Input::SetTrackWanted {
            position: "A1".into(),
            wanted: true,
        },
        &now_ctx(),
    )
    .unwrap();
    assert!(d.jobs.is_empty());
    assert_eq!(d.history.len(), 1);
}

#[test]
fn untick_of_unknown_track_is_rejected() {
    let release = ReleaseBuilder::new(ReleaseId(1))
        .tracks(&["A1"])
        .build()
        .unwrap();
    assert_eq!(
        decide(
            &release,
            Input::SetTrackWanted {
                position: "Z9".into(),
                wanted: false,
            },
            &now_ctx(),
        ),
        Err(Rejected::UnknownTrack("Z9".into()))
    );
}

#[test]
fn hunt_starts_a_release_search() {
    let release = ReleaseBuilder::new(ReleaseId(3))
        .tracks(&["A1"])
        .build()
        .unwrap();
    let d = decide(&release, Input::HuntRelease, &now_ctx()).unwrap();
    assert_eq!(
        d.release.hunt,
        HuntState::Hunting {
            since: now_ctx().now
        }
    );
    assert_eq!(
        d.jobs,
        [JobPayload::ReleaseSearch {
            release: ReleaseId(3)
        }]
    );
    assert_eq!(d.history, [History::HuntStarted]);
}

#[test]
fn hunting_twice_changes_nothing() {
    let release = ReleaseBuilder::new(ReleaseId(3))
        .tracks(&["A1"])
        .hunting(Timestamp(5))
        .build()
        .unwrap();
    let d = decide(&release, Input::HuntRelease, &now_ctx()).unwrap();
    assert!(d.is_noop(&release));
}

#[test]
fn hunt_with_everything_filed_is_rejected() {
    let release = ReleaseBuilder::new(ReleaseId(3))
        .tracks(&["A1"])
        .filed("A1", FileId(1))
        .build()
        .unwrap();
    assert_eq!(
        decide(&release, Input::HuntRelease, &now_ctx()),
        Err(Rejected::NothingToHunt)
    );
}

#[test]
fn unticking_the_last_missing_track_ends_the_hunt_and_a_retick_can_hunt_again() {
    let release = ReleaseBuilder::new(ReleaseId(3))
        .tracks(&["A1", "A2"])
        .filed("A1", FileId(1))
        .hunting(Timestamp(5))
        .build()
        .unwrap();
    let untick = |wanted| Input::SetTrackWanted {
        position: "A2".into(),
        wanted,
    };

    let ended = decide(&release, untick(false), &now_ctx()).unwrap();
    assert_eq!(ended.release.hunt, HuntState::NotHunted);
    assert_eq!(ended.history.last(), Some(&History::HuntEnded));

    let reticked = decide(&ended.release, untick(true), &now_ctx()).unwrap();
    let hunted = decide(&reticked.release, Input::HuntRelease, &now_ctx()).unwrap();
    assert_eq!(
        hunted.jobs,
        [JobPayload::ReleaseSearch {
            release: ReleaseId(3)
        }]
    );
}

/// A folder a peer shared for typed words: two tracks, no catalog.
fn picked() -> PickedFolder {
    PickedFolder {
        artist: "Broadcast".into(),
        title: "Tender Buttons".into(),
        source: Source {
            peer: "peer".into(),
            directory: "Music\\Broadcast\\Tender Buttons".into(),
            files: vec![
                SourceFile {
                    path: "Music\\Broadcast\\Tender Buttons\\01 Paper Girl.flac".into(),
                    size: 30_000_000,
                    extension: "flac".into(),
                    bit_rate: None,
                    bit_depth: Some(16),
                    sample_rate: Some(44_100),
                    length_secs: Some(220),
                },
                SourceFile {
                    path: "Music\\Broadcast\\Tender Buttons\\02 Microscopic.flac".into(),
                    size: 28_000_000,
                    extension: "flac".into(),
                    bit_rate: None,
                    bit_depth: Some(16),
                    sample_rate: Some(44_100),
                    length_secs: Some(200),
                },
            ],
            free_slot: true,
            upload_speed: 1_000,
            queue_length: 0,
            match_score: 1000,
            found_by: FoundBy::ReleaseSearch,
            rejected_at: None,
        },
        tracks: vec![
            FetchedTrack {
                position: "1".into(),
                title: "Paper Girl".into(),
                duration: Some(Duration::from_secs(220)),
            },
            FetchedTrack {
                position: "2".into(),
                title: "Microscopic".into(),
                duration: Some(Duration::from_secs(200)),
            },
        ],
    }
}

#[test]
fn picking_a_folder_makes_an_other_release_from_its_file_names() {
    let d = decide(
        &Release::empty(ReleaseId(1)),
        Input::PickedFolder(Box::new(picked())),
        &now_ctx(),
    )
    .unwrap();

    assert_eq!(
        d.release.scope,
        Scope::Other,
        "neither collection nor wantlist"
    );
    assert_eq!(
        d.release.discogs, None,
        "no catalog named it, and none is invented"
    );
    assert_eq!(d.release.catalog.artist, "Broadcast", "read off the folder");
    assert_eq!(d.release.catalog.title, "Tender Buttons");
    assert_eq!(
        d.release.catalog.format.as_deref(),
        Some("FLAC"),
        "the format it was shared in, for the tags"
    );
    assert_eq!(d.release.tracks.len(), 2, "one track per file");
    assert!(d.release.tracks.iter().all(|track| track.wanted));
    assert_eq!(
        d.release.tracks[0].title, "Paper Girl",
        "the file's own name is the title"
    );
    assert_eq!(
        d.release.sources.len(),
        1,
        "the picked folder is the release's source, so Download is one click"
    );
    assert_eq!(d.release.sources[0].peer, "peer".into());
    assert!(
        d.release.is_hunting(),
        "picking starts the pursuit, which is what lets a stalled file fail over and retry"
    );
    assert!(
        d.jobs.is_empty(),
        "and it queues no search: the picked folder is the answer"
    );
}

#[test]
fn a_folder_name_the_folder_of_which_says_nothing_is_refused() {
    let mut blank = picked();
    blank.title = "   ".into();
    assert_eq!(
        decide(
            &Release::empty(ReleaseId(1)),
            Input::PickedFolder(Box::new(blank)),
            &now_ctx(),
        ),
        Err(Rejected::BlankPosition)
    );
}

#[test]
fn linking_discogs_after_a_pick_keeps_the_tracks_and_the_source() {
    let picked = decide(
        &Release::empty(ReleaseId(1)),
        Input::PickedFolder(Box::new(picked())),
        &now_ctx(),
    )
    .unwrap()
    .release;

    // The user confirms a Discogs match afterwards (P6: "Optional, afterwards").
    let linked = decide(
        &picked,
        Input::ManualRelease(Box::new(fetched(&["1", "2", "3"]))),
        &now_ctx(),
    )
    .unwrap();

    assert_eq!(
        linked.release.discogs,
        Some(DiscogsId(42)),
        "the catalog arrives"
    );
    assert_eq!(
        linked.release.tracks.len(),
        3,
        "and its third track with it"
    );
    assert_eq!(
        linked.release.scope,
        Scope::Other,
        "linking does not make it a collection release"
    );
    assert_eq!(
        linked.release.sources.len(),
        1,
        "the folder the user picked is still the source"
    );
}

#[test]
pub(crate) fn metadata_only_updates_the_file_not_the_link() {
    let release = ReleaseBuilder::new(ReleaseId(1))
        .tracks(&["1"])
        .track_title("1", "paper girl")
        .build()
        .unwrap();
    let mut matched = fetched(&["A1"]);
    matched.tracks[0].title = "Paper Girl".into();

    let d = decide(
        &release,
        Input::DiscogsMetadata(Box::new(matched)),
        &now_ctx(),
    )
    .unwrap();

    assert_eq!(d.release.catalog.artist, "Artist");
    assert_eq!(d.release.catalog.title, "Album");
    assert_eq!(d.release.tracks[0].title, "Paper Girl");
    assert_eq!(d.release.tracks[0].duration, Some(Duration::from_secs(200)));
    assert_eq!(
        d.release.discogs, None,
        "the file gets metadata, not an album the app has to keep in sync"
    );
    assert_eq!(d.release.tracks.len(), 1, "no new tracks are added");
    assert_eq!(d.history, [History::CatalogChanged]);
}

#[test]
fn deleting_filed_files_clears_them_in_one_decision() {
    let release = ReleaseBuilder::new(ReleaseId(1))
        .tracks(&["A1", "A2", "A3"])
        .filed("A1", FileId(7))
        .filed("A2", FileId(8))
        .build()
        .unwrap();
    let decision = decide(
        &release,
        Input::FiledFilesDeleted {
            positions: vec!["A1".into(), "A2".into(), "gone".into()],
        },
        &now_ctx(),
    )
    .unwrap();

    assert!(
        decision
            .release
            .tracks
            .iter()
            .filter(|track| track.position != Position("A3".into()))
            .all(|track| !track.outcome.is_filed()),
        "both filed rows become missing"
    );
    assert_eq!(
        decision.history,
        [History::FiledFilesDeleted {
            positions: vec!["A1".into(), "A2".into()],
        }],
        "one history row for the whole user action"
    );
}

#[test]
fn a_completed_transfer_keeps_its_row_until_filing() {
    let release = ReleaseBuilder::new(ReleaseId(1))
        .tracks(&["A1", "A2"])
        .transfer("t1", "A2", "peer", TransferState::Completed)
        .build()
        .unwrap();

    assert_eq!(
        decide(
            &release,
            Input::RemoveTrack {
                position: "A2".into(),
                file: false,
            },
            &now_ctx(),
        ),
        Err(Rejected::TrackTransferring("A2".into())),
        "the file job would run after the row is gone"
    );
}

#[test]
fn deleting_a_file_withdraws_its_pending_file_job() {
    let release = ReleaseBuilder::new(ReleaseId(1))
        .tracks(&["A1", "A2"])
        .filed("A1", FileId(7))
        .transfer("t1", "A1", "peer", TransferState::Completed)
        .build()
        .unwrap();
    let decision = decide(
        &release,
        Input::FiledFilesDeleted {
            positions: vec!["A1".into()],
        },
        &now_ctx(),
    )
    .unwrap();

    assert!(decision.withdraw.contains(&JobPayload::FileTrack {
        release: ReleaseId(1),
        transfer: "t1".into(),
        position: "A1".into(),
        remote_path: String::new(),
    }));
}
