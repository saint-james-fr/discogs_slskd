use super::*;

/// A folder a peer shared for typed words: two tracks, no catalog.
pub(super) fn picked() -> PickedFolder {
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
pub(super) fn picking_a_folder_makes_an_other_release_from_its_file_names() {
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
pub(super) fn deleting_filed_files_clears_them_in_one_decision() {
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
