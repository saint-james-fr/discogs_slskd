use std::time::Duration;

use super::*;
use crate::builder::ReleaseBuilder;
use crate::decide::decide;
use crate::input::Input;
use crate::source::SourceFile;
use crate::values::{ReleaseId, Timestamp};

fn now_ctx() -> Context {
    Context {
        now: Timestamp(5_000),
        ..Context::default()
    }
}

fn hunting(positions: &[&str]) -> ReleaseBuilder {
    ReleaseBuilder::new(ReleaseId(1))
        .tracks(positions)
        .hunting(Timestamp(1_000))
}

fn flac(directory: &str, title: &str) -> SourceFile {
    SourceFile {
        path: format!("{directory}\\{title}.flac"),
        size: 30_000_000,
        extension: "flac".into(),
        bit_rate: None,
        bit_depth: Some(16),
        sample_rate: Some(44_100),
        length_secs: Some(180),
    }
}

/// Claims 320 kbps in a tenth of the bytes that takes.
fn fake_mp3(directory: &str, title: &str) -> SourceFile {
    SourceFile {
        path: format!("{directory}\\{title}.mp3"),
        size: 700_000,
        extension: "mp3".into(),
        bit_rate: Some(320),
        bit_depth: None,
        sample_rate: None,
        length_secs: Some(180),
    }
}

fn source(peer: &str, directory: &str, files: Vec<SourceFile>) -> Source {
    Source {
        peer: peer.into(),
        directory: directory.into(),
        files,
        free_slot: true,
        upload_speed: 1_000,
        queue_length: 0,
        match_score: 1000,
        found_by: FoundBy::ReleaseSearch,
        rejected_at: None,
    }
}

fn album(peer: &str, titles: &[&str]) -> Source {
    let directory = format!("Music\\{peer}\\Album");
    let files = titles.iter().map(|title| flac(&directory, title)).collect();
    source(peer, &directory, files)
}

fn finished(target: SearchTarget, query: &str, typed: bool, sources: Vec<Source>) -> Input {
    Input::SearchFinished(Box::new(FinishedSearch {
        target,
        query: query.into(),
        typed,
        sources,
    }))
}

fn peers(release: &Release) -> Vec<&str> {
    release
        .sources
        .iter()
        .map(|source| source.peer.0.as_str())
        .collect()
}

#[test]
pub(crate) fn release_search_keeps_clean_sources_and_searches_uncovered_tracks() {
    let release = hunting(&["A1", "A2", "A3"]).build().unwrap();
    // A search on a common word ("April") comes back with every other album that shares it: April Wine holds none
    // of this release's tracks, so it is not a source and it is not "hidden" either — found stays 1.
    let junk = source(
        "april-wine",
        "Music\\April Wine\\Power Play",
        vec![flac("Music\\April Wine\\Power Play", "Power Play")],
    );
    let fake = source(
        "fake",
        "Music\\fake",
        vec![
            fake_mp3("Music\\fake", "Track A1"),
            fake_mp3("Music\\fake", "Track A2"),
            fake_mp3("Music\\fake", "Track A3"),
        ],
    );
    let input = finished(
        SearchTarget::Release,
        "Artist Album",
        false,
        vec![album("good", &["Track A1", "Track A2"]), junk, fake],
    );

    let d = decide(&release, input, &now_ctx()).unwrap();

    assert_eq!(peers(&d.release), ["good"]);
    assert_eq!(
        d.release.last_search,
        Some(LastSearch {
            at: now_ctx().now,
            query: "Artist Album".into(),
            found: 1
        })
    );
    assert_eq!(
        d.release.query_memory,
        Some(QueryMemory {
            query: "Artist Album".into(),
            typed: false
        })
    );
    assert_eq!(
        d.history,
        [History::Searched {
            track: None,
            query: "Artist Album".into(),
            found: 1,
            hidden: 1
        }]
    );
    assert_eq!(
        d.jobs,
        [JobPayload::TrackSearch {
            release: release.id,
            track: "A3".into()
        }]
    );
}

#[test]
fn a_release_search_after_a_failed_source_downloads_again_when_the_user_asked_for_it() {
    let mut release = hunting(&["A1", "A2"]).build().unwrap();
    release.download_requested_at = Some(Timestamp(500));
    let input = finished(
        SearchTarget::Release,
        "Artist Album",
        false,
        vec![album("full", &["Track A1", "Track A2"])],
    );

    let d = decide(&release, input, &now_ctx()).unwrap();

    assert_eq!(
        d.release.transfers.len(),
        2,
        "the complete source is taken for both missing tracks"
    );
    assert!(
        d.jobs
            .iter()
            .all(|job| matches!(job, JobPayload::RequestTransfers { .. })),
        "and the requests are queued in the same transaction: {:?}",
        d.jobs
    );
    assert!(
        d.history
            .iter()
            .any(|entry| matches!(entry, History::DownloadQueued { .. })),
        "the timeline says the release downloaded again"
    );
}

#[test]
fn a_release_search_without_a_download_intent_only_lists_sources() {
    let mut release = hunting(&["A1", "A2"]).build().unwrap();
    release.download_requested_at = None;
    let input = finished(
        SearchTarget::Release,
        "Artist Album",
        false,
        vec![album("full", &["Track A1", "Track A2"])],
    );

    let d = decide(&release, input, &now_ctx()).unwrap();

    assert!(d.release.transfers.is_empty());
    assert!(
        !d.jobs
            .iter()
            .any(|job| matches!(job, JobPayload::RequestTransfers { .. }))
    );
}

#[test]
fn nothing_found_still_searches_every_missing_track_and_keeps_the_memory() {
    let release = hunting(&["A1", "A2"])
        .unwanted("A2")
        .query_memory("old words", false)
        .build()
        .unwrap();

    let d = decide(
        &release,
        finished(SearchTarget::Release, "new words", false, Vec::new()),
        &now_ctx(),
    )
    .unwrap();

    assert_eq!(d.release.query_memory, release.query_memory);
    assert_eq!(d.release.last_search.map(|search| search.found), Some(0));
    assert_eq!(
        d.jobs,
        [JobPayload::TrackSearch {
            release: release.id,
            track: "A1".into()
        }]
    );
}

#[test]
fn a_typed_query_is_not_replaced_by_a_suggested_one() {
    let release = hunting(&["A1"])
        .query_memory("my words", true)
        .build()
        .unwrap();
    let input = finished(
        SearchTarget::Release,
        "suggested",
        false,
        vec![album("p", &["Track A1"])],
    );

    let d = decide(&release, input, &now_ctx()).unwrap();

    assert_eq!(d.release.query_memory, release.query_memory);
}

#[test]
fn a_release_search_replaces_its_sources_one_folder_per_peer() {
    let release = hunting(&["A1", "A2"])
        .source("old", &["A1", "A2"])
        .build()
        .unwrap();
    let mut track_source = album("single", &["Track A2"]);
    track_source.found_by = FoundBy::TrackSearch("A2".into());
    let mut release = release;
    release.sources.push(track_source);
    let partial = album("p", &["Track A1"]);
    let full = Source {
        directory: "Music\\p\\Other".into(),
        ..album("p", &["Track A1", "Track A2"])
    };

    let d = decide(
        &release,
        finished(SearchTarget::Release, "q", false, vec![partial, full]),
        &now_ctx(),
    )
    .unwrap();

    assert_eq!(peers(&d.release), ["p", "single"]);
    assert_eq!(d.release.sources[0].directory, "Music\\p\\Other");
    assert!(d.jobs.is_empty(), "every track is held");
}

#[test]
fn a_release_search_keeps_twenty_sources() {
    let release = hunting(&["A1"]).build().unwrap();
    let found: Vec<Source> = (0..30)
        .map(|peer| album(&format!("peer{peer:02}"), &["Track A1"]))
        .collect();

    let d = decide(
        &release,
        finished(SearchTarget::Release, "q", false, found),
        &now_ctx(),
    )
    .unwrap();

    assert_eq!(d.release.sources.len(), MAX_SOURCES);
    assert_eq!(d.release.last_search.map(|search| search.found), Some(30));
}

#[test]
fn a_track_search_adds_files_whose_length_fits() {
    let mut release = hunting(&["A1", "A2"]).build().unwrap();
    release.tracks[1].duration = Some(Duration::from_mins(5));
    let with_length = |peer: &str, secs: u32| {
        let mut file = flac(&format!("Music\\{peer}"), "Track A2");
        file.length_secs = Some(secs);
        file.size = 60_000_000;
        source(peer, &format!("Music\\{peer}"), vec![file])
    };
    let input = finished(
        SearchTarget::Track("A2".into()),
        "Artist Track A2",
        true,
        vec![with_length("close", 308), with_length("far", 330)],
    );

    let d = decide(&release, input, &now_ctx()).unwrap();

    assert_eq!(peers(&d.release), ["close"]);
    assert_eq!(
        d.release.sources[0].found_by,
        FoundBy::TrackSearch("A2".into())
    );
    assert_eq!(
        d.release.tracks[1].query_memory,
        Some(QueryMemory {
            query: "Artist Track A2".into(),
            typed: true
        })
    );
    assert_eq!(
        d.release.last_search, None,
        "only release searches count as the last search"
    );
    assert!(d.jobs.is_empty());
}

#[test]
fn a_track_search_does_not_add_a_file_twice() {
    let release = hunting(&["A1"]).build().unwrap();
    let input = || {
        finished(
            SearchTarget::Track("A1".into()),
            "q",
            false,
            vec![album("p", &["Track A1"])],
        )
    };

    let first = decide(&release, input(), &now_ctx()).unwrap().release;
    let second = decide(&first, input(), &now_ctx()).unwrap();

    assert_eq!(second.release.sources, first.sources);
}

#[test]
fn late_results_change_nothing() {
    let stopped = ReleaseBuilder::new(ReleaseId(1))
        .tracks(&["A1"])
        .build()
        .unwrap();
    let release_search = finished(
        SearchTarget::Release,
        "q",
        false,
        vec![album("p", &["Track A1"])],
    );
    assert!(
        decide(&stopped, release_search, &now_ctx())
            .unwrap()
            .is_noop(&stopped)
    );

    let filed = hunting(&["A1", "A2"])
        .filed("A2", crate::values::FileId(9))
        .build()
        .unwrap();
    let track_search = finished(
        SearchTarget::Track("A2".into()),
        "q",
        false,
        vec![album("p", &["Track A2"])],
    );
    assert!(
        decide(&filed, track_search, &now_ctx())
            .unwrap()
            .is_noop(&filed)
    );

    let gone = finished(SearchTarget::Track("Z9".into()), "q", false, Vec::new());
    assert!(decide(&filed, gone, &now_ctx()).unwrap().is_noop(&filed));
}

#[test]
pub(crate) fn stop_hunt_withdraws_queued_searches_and_keeps_sources() {
    let release = hunting(&["A1", "A2"]).source("p", &["A1"]).build().unwrap();

    let d = decide(&release, Input::StopHunt, &now_ctx()).unwrap();

    assert!(!d.release.is_hunting());
    assert_eq!(d.release.hunt_paused_at, Some(now_ctx().now));
    assert_eq!(d.release.sources, release.sources);
    assert_eq!(d.history, [History::HuntStopped]);
    assert_eq!(d.withdraw, search_jobs(&release));
    assert!(
        decide(&d.release, Input::StopHunt, &now_ctx())
            .unwrap()
            .is_noop(&d.release)
    );

    let resumed = decide(&d.release, Input::HuntRelease, &now_ctx()).unwrap();
    assert!(resumed.release.is_hunting());
    assert_eq!(resumed.release.hunt_paused_at, None);
}

#[test]
pub(crate) fn exhausted_retries_search_again() {
    let release = hunting(&["A1"]).build().unwrap();
    let mut waiting = release.clone();
    waiting.tracks[0].retry = Some(crate::retry::TrackRetry {
        attempts: crate::retry::TrackRetry::MAX_ATTEMPTS,
        next_try_at: Some(Timestamp(9_999)),
    });

    let d = decide(
        &waiting,
        Input::RetriesExhausted {
            position: "A1".into(),
        },
        &now_ctx(),
    )
    .unwrap();

    assert_eq!(
        d.jobs,
        [JobPayload::ReleaseSearch {
            release: release.id
        }],
        "a fresh search replaces the stale peer list"
    );
    assert_eq!(d.release.tracks[0].retry, None, "the budget is spent");
    assert_eq!(
        d.history,
        [History::RetriesExhausted {
            position: "A1".into()
        }]
    );
}

#[test]
fn a_track_search_that_finds_nothing_waits_longer_each_time() {
    let release = hunting(&["A1"]).build().unwrap();
    let miss = || finished(SearchTarget::Track("A1".into()), "q", false, Vec::new());

    // First miss: soon, and nothing is queued now — the claim materializes the wait when it ends.
    let first = decide(&release, miss(), &now_ctx()).unwrap();
    let hunt = first.release.tracks[0].hunt.expect("the track waits");
    assert_eq!(hunt.misses, 1);
    assert_eq!(hunt.next_try_at, now_ctx().now.plus(TrackHunt::gap(1)));
    assert!(
        first.jobs.is_empty(),
        "a miss queues nothing: the queue sweeps due waits"
    );

    // Each later miss grows the wait, never shrinks it, and stops growing at the cap.
    let mut state = first.release;
    let mut waits = vec![TrackHunt::gap(1)];
    for _ in 0..8 {
        state = decide(&state, miss(), &now_ctx()).unwrap().release;
        waits.push(TrackHunt::gap(state.tracks[0].hunt.unwrap().misses));
    }
    assert!(waits.windows(2).all(|pair| pair[1] >= pair[0]), "{waits:?}");
    assert_eq!(*waits.last().unwrap(), TrackHunt::gap(u32::MAX));
    assert_eq!(state.tracks[0].hunt.unwrap().misses, 9);
}

#[test]
fn a_track_search_that_finds_a_source_ends_its_wait() {
    let waiting = hunting(&["A1"]).build().unwrap();
    let mut waiting = decide(
        &waiting,
        finished(SearchTarget::Track("A1".into()), "q", false, Vec::new()),
        &now_ctx(),
    )
    .unwrap()
    .release;
    waiting.tracks[0].hunt.as_mut().unwrap().misses = 4;

    let d = decide(
        &waiting,
        finished(
            SearchTarget::Track("A1".into()),
            "q",
            false,
            vec![album("p", &["Track A1"])],
        ),
        &now_ctx(),
    )
    .unwrap();

    assert_eq!(d.release.tracks[0].hunt, None, "found, so no more waiting");
    assert!(d.jobs.is_empty());
}

#[test]
fn a_track_search_finding_a_rejected_peer_does_not_end_the_retry_wait() {
    let mut release = hunting(&["A1"]).build().unwrap();
    let mut refused = album("p", &["Track A1"]);
    refused.found_by = FoundBy::TrackSearch(Position("A1".into()));
    refused.rejected_at = Some(Timestamp(1));
    release.sources.push(refused);
    let retry = crate::retry::TrackRetry {
        attempts: 1,
        next_try_at: Some(now_ctx().now.plus(crate::retry::TrackRetry::gap(1))),
    };
    release.tracks[0].retry = Some(retry);

    // The retry asks again and finds the same peer's file, which that peer already refused.
    let d = decide(
        &release,
        finished(
            SearchTarget::Track("A1".into()),
            "q",
            false,
            vec![album("p", &["Track A1"])],
        ),
        &now_ctx(),
    )
    .unwrap();

    assert_eq!(
        d.release.tracks[0].retry,
        Some(retry),
        "nothing usable was found, so the wait stands instead of resetting the ladder"
    );
    assert!(
        d.release
            .sources
            .iter()
            .all(|source| source.peer == PeerName("p".into()) && source.rejected_at.is_some()),
        "the fresh copy from the refused peer stays rejected"
    );
    assert!(d.jobs.is_empty(), "nothing is queued from the refused peer");
}

#[test]
fn a_release_search_searches_every_uncovered_gap_again() {
    let release = hunting(&["A1", "A2"]).build().unwrap();
    let after_first = decide(
        &release,
        finished(SearchTarget::Track("A1".into()), "q", false, Vec::new()),
        &now_ctx(),
    )
    .unwrap()
    .release;
    let waited_until = after_first.tracks[0].hunt.unwrap().next_try_at;

    // A fresh release search reset the sources: both gaps are searched again. A1's wait is unchanged, so a
    // later release search does not shorten it.
    let d = decide(
        &after_first,
        finished(SearchTarget::Release, "q", false, Vec::new()),
        &now_ctx(),
    )
    .unwrap();

    assert_eq!(
        d.jobs,
        [
            JobPayload::TrackSearch {
                release: release.id,
                track: "A1".into()
            },
            JobPayload::TrackSearch {
                release: release.id,
                track: "A2".into()
            },
        ]
    );
    assert_eq!(
        d.release.tracks[0].hunt.unwrap().next_try_at,
        waited_until,
        "the wait it earned does not move"
    );
}

#[test]
fn a_source_covering_the_gap_clears_the_wait() {
    let release = hunting(&["A1"]).build().unwrap();
    let waiting = decide(
        &release,
        finished(SearchTarget::Track("A1".into()), "q", false, Vec::new()),
        &now_ctx(),
    )
    .unwrap()
    .release;

    let d = decide(
        &waiting,
        finished(
            SearchTarget::Release,
            "q",
            false,
            vec![album("p", &["Track A1"])],
        ),
        &now_ctx(),
    )
    .unwrap();

    assert_eq!(d.release.tracks[0].hunt, None);
    assert!(d.jobs.is_empty());
}

#[test]
pub(crate) fn search_now_skips_the_wait() {
    let release = hunting(&["A1"]).build().unwrap();
    let waiting = decide(
        &release,
        finished(SearchTarget::Track("A1".into()), "q", false, Vec::new()),
        &now_ctx(),
    )
    .unwrap()
    .release;

    let d = decide(
        &waiting,
        Input::SearchTrackNow {
            position: "A1".into(),
        },
        &now_ctx(),
    )
    .unwrap();

    assert_eq!(
        d.jobs,
        [JobPayload::TrackSearch {
            release: release.id,
            track: "A1".into()
        }]
    );
    let hunt = d.release.tracks[0].hunt.expect("still in the loop");
    assert_eq!(hunt.misses, 1, "asking now does not count as a miss");
    assert!(hunt.next_try_at < now_ctx().now, "the wait is behind us");
}

#[test]
fn search_now_is_refused_for_a_track_that_is_not_missing() {
    let filed = hunting(&["A1", "A2"])
        .filed("A2", crate::values::FileId(1))
        .build()
        .unwrap();
    let result = decide(
        &filed,
        Input::SearchTrackNow {
            position: "A2".into(),
        },
        &now_ctx(),
    );
    assert!(matches!(result, Err(Rejected::TrackNotWanted(_))));

    let unknown = decide(
        &filed,
        Input::SearchTrackNow {
            position: "Z9".into(),
        },
        &now_ctx(),
    );
    assert!(matches!(unknown, Err(Rejected::UnknownTrack(_))));

    let stopped = ReleaseBuilder::new(ReleaseId(1))
        .tracks(&["A1"])
        .build()
        .unwrap();
    let not_hunting = decide(
        &stopped,
        Input::SearchTrackNow {
            position: "A1".into(),
        },
        &now_ctx(),
    );
    assert!(matches!(not_hunting, Err(Rejected::NothingToHunt)));
}

#[test]
fn a_hunt_that_ends_withdraws_its_searches() {
    let release = hunting(&["A1"]).build().unwrap();
    let input = Input::SetTrackWanted {
        position: "A1".into(),
        wanted: false,
    };

    let d = decide(&release, input, &now_ctx()).unwrap();

    assert_eq!(d.withdraw, search_jobs(&release));
}

#[test]
fn a_track_search_keeps_one_share_of_the_same_file() {
    let release = hunting(&["A1"]).build().unwrap();
    // The reported shape: one peer, three folder names, one file each — the same track at the same quality, in
    // three encodes a few kilobytes apart.
    let folder = |name: &str, size: u64| {
        let directory = format!("Music\\peer\\{name}");
        let file = SourceFile {
            size,
            ..flac(&directory, "Track A1")
        };
        source("peer", &directory, vec![file])
    };
    let input = finished(
        SearchTarget::Track("A1".into()),
        "q",
        false,
        vec![
            folder("April-If-2001", 21_756_425),
            folder("April-If-2019", 21_747_088),
            folder("April-If-2001-b", 21_748_683),
        ],
    );

    let d = decide(&release, input, &now_ctx()).unwrap();

    assert_eq!(
        d.release.sources.len(),
        1,
        "one share, not three rows: {:?}",
        peers(&d.release)
    );
}

#[test]
fn a_peer_re_sharing_one_file_under_many_names_does_not_use_up_the_other_peers_room() {
    // `MAX_SOURCES` folder names for the same file are one source; if each consumed a slot, twenty re-shares
    // would stop the loop before another peer's file for that track could be kept at all.
    let release = hunting(&["A1"]).build().unwrap();
    let re_shared: Vec<Source> = (1..=MAX_SOURCES)
        .map(|n| {
            let directory = format!("Music\\peer\\share-{n}");
            source("peer", &directory, vec![flac(&directory, "Track A1")])
        })
        .collect();
    let other = source(
        "other",
        "Music\\other",
        vec![flac("Music\\other", "Track A1")],
    );
    let mut sources = re_shared;
    sources.push(other);
    let input = finished(SearchTarget::Track("A1".into()), "q", false, sources);

    let d = decide(&release, input, &now_ctx()).unwrap();

    assert_eq!(
        peers(&d.release),
        ["peer", "other"],
        "the duplicate share is one row and the other peer still fits"
    );
}
