use std::time::Duration;

use domain::search::{SharedFile, TierOrder};
use domain::{History, JobPayload, PeerName, QualityTier, ReleaseId, ReleaseStatus, Scope};
use dss_core::release::{ListQuery, SearchActivity};
use dss_core::settings::Preferences;
use dss_testkit::{FakePeer, World, release};

const TENDER_BUTTONS: &str = "Music\\Broadcast\\Tender Buttons";
const TRACKS: [&str; 3] = ["Track 1", "Track 2", "Track 3"];
const P8_TRACKS: [&str; 3] = ["Paper Girl", "Microscopic", "Arc Of A Journey"];

fn tender_buttons_p8(w: &mut World) -> ReleaseId {
    w.sync(&dss_testkit::release_tracks(
        1001,
        "Broadcast - Tender Buttons",
        &[
            ("1", P8_TRACKS[0]),
            ("2", P8_TRACKS[1]),
            ("3", P8_TRACKS[2]),
        ],
    ))
}

fn tender_buttons(w: &mut World) -> ReleaseId {
    w.sync(&release(
        1001,
        "Broadcast - Tender Buttons",
        &["1", "2", "3"],
    ))
}

fn peers(w: &World, release: ReleaseId) -> Vec<String> {
    w.view(release)
        .candidates
        .into_iter()
        .map(|candidate| candidate.peer.0)
        .collect()
}

fn release_search(release: ReleaseId) -> JobPayload {
    JobPayload::ReleaseSearch { release }
}

fn numbered_flac(folder: &str, number: u32, title: &str) -> String {
    format!("{folder}\\{number:02} {title}.flac")
}

/// 12.1 (P8): a partial album release-search leaves track searches for gaps, then sources cover every track.
#[test]
fn partial_then_track_searches_then_complete() {
    let mut w = World::new();
    w.slskd()
        .add_peer(FakePeer::new("flac-partial").sharing_album(
            TENDER_BUTTONS,
            &P8_TRACKS[..2],
            "flac",
        ));
    // Not under the album folder: release search must not match track 3 or no gap search runs.
    let third_only = format!("Music\\Broadcast\\03 {}.flac", P8_TRACKS[2]);
    w.slskd()
        .add_peer(FakePeer::new("flac-track").file(SharedFile {
            path: third_only,
            size: 28_000_000,
            extension: String::new(),
            bit_rate: None,
            bit_depth: Some(16),
            sample_rate: Some(44_100),
            length_secs: Some(210),
            locked: false,
        }));
    let id = tender_buttons_p8(&mut w);

    w.user().hunt(id).unwrap();
    assert_eq!(
        w.run_until_idle(),
        [
            release_search(id),
            JobPayload::TrackSearch {
                release: id,
                track: "3".into()
            },
        ],
        "partial album leaves a track search for the gap"
    );
    assert_eq!(w.run_until_idle(), [], "track search finished");

    let view = w.view(id);
    assert_eq!(view.summary.rollup.status(), ReleaseStatus::CandidatesFound);
    assert_eq!(view.summary.rollup.wanted_missing, 3);
    assert!(
        view.candidates
            .iter()
            .any(|candidate| candidate.peer.0 == "flac-partial"),
        "release-search source kept"
    );
    assert!(
        view.candidates
            .iter()
            .any(|candidate| candidate.peer.0 == "flac-track"),
        "track-search source added"
    );

    let third_path = numbered_flac("Music\\Broadcast", 3, P8_TRACKS[2]);
    w.user()
        .queue_mix(
            id,
            &[
                (
                    "1",
                    "flac-partial",
                    &numbered_flac(TENDER_BUTTONS, 1, P8_TRACKS[0]),
                ),
                (
                    "2",
                    "flac-partial",
                    &numbered_flac(TENDER_BUTTONS, 2, P8_TRACKS[1]),
                ),
                ("3", "flac-track", &third_path),
            ],
        )
        .unwrap();
    w.run_until_idle();
    assert_eq!(w.view(id).summary.rollup.status(), ReleaseStatus::Complete);
    assert_eq!(w.view(id).summary.rollup.filed, 3);
}

#[test]
fn hunt_finds_candidates_ranked_by_acquisition_rank() {
    let mut w = World::new();
    w.slskd()
        .add_peer(FakePeer::new("flac-partial").sharing_album(
            TENDER_BUTTONS,
            &TRACKS[..2],
            "flac",
        ));
    w.slskd()
        .add_peer(FakePeer::new("mp3-full").sharing_album(TENDER_BUTTONS, &TRACKS, "mp3"));
    w.slskd().add_peer(
        FakePeer::new("flac-full")
            .sharing_album(TENDER_BUTTONS, &TRACKS, "flac")
            .busy(20),
    );
    let id = tender_buttons(&mut w);

    w.user().hunt(id).unwrap();

    assert_eq!(
        w.run_until_idle(),
        [release_search(id)],
        "every track is held, so no track search"
    );
    assert_eq!(
        peers(&w, id),
        ["flac-full", "mp3-full", "flac-partial"],
        "coverage first, then tier, then the peer's queue"
    );
    let view = w.view(id);
    assert_eq!(view.summary.rollup.status(), ReleaseStatus::CandidatesFound);
    assert_eq!(
        view.summary.rollup.active_transfers, 0,
        "candidates found does not start a download"
    );
    assert_eq!(view.summary.search, SearchActivity::Idle);
    assert_eq!(
        view.last_search.map(|search| (search.query, search.found)),
        Some(("broadcast tender buttons".to_owned(), 3))
    );
    assert_eq!(
        w.history(id).last(),
        Some(&History::Searched {
            track: None,
            query: "broadcast tender buttons".into(),
            found: 3,
            hidden: 0
        })
    );
    assert_eq!(
        w.slskd().searches(),
        Vec::<String>::new(),
        "nothing left in slskd"
    );
}

/// 8.2: a source under the floor is kept and shown, flagged, after every source that clears it, whatever it
/// covers. Bulk download refusing it comes with transfers (M3).
#[test]
fn below_floor_candidates_are_flagged_and_ranked_last() {
    let mut w = World::new();
    w.user()
        .save_preferences(Preferences {
            quality_floor: Some(QualityTier::Flac),
            ..Preferences::default()
        })
        .unwrap();
    w.slskd()
        .add_peer(FakePeer::new("mp3-full").sharing_album(TENDER_BUTTONS, &TRACKS, "mp3"));
    w.slskd()
        .add_peer(FakePeer::new("flac-partial").sharing_album(
            TENDER_BUTTONS,
            &TRACKS[..1],
            "flac",
        ));
    let id = tender_buttons(&mut w);

    w.user().hunt(id).unwrap();
    w.run_until_idle();

    let flags: Vec<(String, bool)> = w
        .view(id)
        .candidates
        .into_iter()
        .map(|candidate| (candidate.peer.0, candidate.below_floor))
        .collect();
    assert_eq!(
        flags,
        [
            ("flac-partial".to_owned(), false),
            ("mp3-full".to_owned(), true)
        ]
    );
}

/// 8.3: the best source misses tracks and another tier holds clearly more files, so the page compares them; a
/// second FLAC folder identical to the first gets no column of its own.
#[test]
fn a_contested_release_compares_distinct_sources() {
    let mut w = World::new();
    w.slskd().add_peer(
        FakePeer::new("flac-a")
            .sharing_album(TENDER_BUTTONS, &["Track 1"], "flac")
            .speed(2_000_000),
    );
    w.slskd()
        .add_peer(FakePeer::new("flac-b").sharing_album(TENDER_BUTTONS, &TRACKS[..2], "flac"));
    w.slskd().add_peer(FakePeer::new("mp3-extra").sharing_album(
        TENDER_BUTTONS,
        &[TRACKS[0], TRACKS[1], "Bonus Mix"],
        "mp3",
    ));
    let id = w.sync(&release(
        1001,
        "Broadcast - Tender Buttons",
        &["1", "2", "3"],
    ));

    w.user().hunt(id).unwrap();
    w.run_until_idle();

    let view = w.view(id);
    assert_eq!(peers(&w, id), ["flac-b", "mp3-extra", "flac-a"]);
    assert!(view.contested);
    assert_eq!(view.comparison, [0, 1, 2]);
}

/// The tier order is a setting; changing it reorders sources already found, without searching again.
#[test]
fn the_tier_order_setting_reorders_candidates() {
    let mut w = World::new();
    w.slskd()
        .add_peer(FakePeer::new("flac-full").sharing_album(TENDER_BUTTONS, &TRACKS, "flac"));
    w.slskd()
        .add_peer(FakePeer::new("mp3-full").sharing_album(TENDER_BUTTONS, &TRACKS, "mp3"));
    let id = tender_buttons(&mut w);
    w.user().hunt(id).unwrap();
    w.run_until_idle();
    assert_eq!(peers(&w, id), ["flac-full", "mp3-full"]);

    let mp3_first = TierOrder::new([
        QualityTier::Mp3High,
        QualityTier::Wav,
        QualityTier::Flac,
        QualityTier::Alac,
        QualityTier::Mp3Low,
        QualityTier::Other,
    ])
    .unwrap();
    w.user()
        .save_preferences(Preferences {
            tier_order: mp3_first,
            ..Preferences::default()
        })
        .unwrap();

    assert_eq!(w.run_until_idle(), []);
    assert_eq!(peers(&w, id), ["mp3-full", "flac-full"]);
}

#[test]
fn contradicted_sizes_are_hidden() {
    let mut w = World::new();
    w.slskd()
        .add_peer(FakePeer::new("honest").sharing_album(TENDER_BUTTONS, &TRACKS, "flac"));
    let transcode =
        TRACKS
            .iter()
            .enumerate()
            .fold(FakePeer::new("transcoder"), |peer, (index, title)| {
                peer.file(SharedFile {
                    path: format!("{TENDER_BUTTONS}\\{:02} {title}.mp3", index + 1),
                    // 320 kbps for four minutes is 9.6 MB, not 0.7.
                    size: 700_000,
                    extension: "mp3".into(),
                    bit_rate: Some(320),
                    bit_depth: None,
                    sample_rate: None,
                    length_secs: Some(240),
                    locked: false,
                })
            });
    w.slskd().add_peer(transcode);
    let id = tender_buttons(&mut w);

    w.user().hunt(id).unwrap();
    w.run_until_idle();

    assert_eq!(peers(&w, id), ["honest"]);
    assert!(matches!(
        w.history(id).last(),
        Some(History::Searched {
            found: 1,
            hidden: 1,
            ..
        })
    ));
}

#[test]
fn remembered_query_comes_first() {
    let mut w = World::new();
    w.slskd().add_peer(FakePeer::new("digger").sharing_album(
        "Music\\Alex Attias\\Patinete",
        &["Track A", "Track B"],
        "flac",
    ));
    let id = w.sync(&release(
        2001,
        "Alex Attias & Ed Motta - Patinete / Sus 4 Jam",
        &["A", "B"],
    ));

    w.user().hunt(id).unwrap();
    w.run_until_idle();

    let starts = |w: &World| -> Vec<String> {
        w.slskd()
            .requests()
            .into_iter()
            .filter(|request| request.starts_with("start "))
            .collect()
    };
    assert_eq!(
        starts(&w),
        [
            "start alex attias ed motta patinete sus 4 jam",
            "start alex attias patinete"
        ],
        "nobody answered the full credit line, so the short one was tried"
    );
    assert_eq!(peers(&w, id), ["digger"]);

    w.user().stop_hunt(id).unwrap();
    w.user().hunt(id).unwrap();
    w.run_until_idle();

    assert_eq!(
        starts(&w)[2..],
        ["start alex attias patinete"],
        "the query that worked goes first, and answered"
    );
}

#[test]
fn engine_down_jobs_wait() {
    let mut w = World::new();
    w.slskd()
        .add_peer(FakePeer::new("p").sharing_album(TENDER_BUTTONS, &TRACKS, "flac"));
    let id = tender_buttons(&mut w);
    w.engine_down();

    w.user().hunt(id).unwrap();

    assert_eq!(w.run_until_idle(), []);
    assert_eq!(w.view(id).summary.search, SearchActivity::Queued);
    assert_eq!(w.slskd().requests(), Vec::<String>::new());

    w.engine_up();

    assert_eq!(w.run_until_idle(), [release_search(id)]);
    assert_eq!(peers(&w, id), ["p"]);
}

#[test]
fn rate_limited_search_retries_later() {
    let mut w = World::new();
    w.slskd()
        .add_peer(FakePeer::new("p").sharing_album(TENDER_BUTTONS, &TRACKS, "flac"));
    w.slskd().rate_limit_starts(1);
    let id = tender_buttons(&mut w);

    w.user().hunt(id).unwrap();

    assert_eq!(w.run_until_idle(), [release_search(id)]);
    let view = w.view(id);
    assert_eq!(
        view.summary.search,
        SearchActivity::Queued,
        "waiting to retry"
    );
    assert!(view.candidates.is_empty());

    w.advance(Duration::from_secs(5));

    assert_eq!(w.run_until_idle(), [release_search(id)]);
    assert_eq!(peers(&w, id), ["p"]);
}

#[test]
fn a_logged_out_slskd_leaves_no_search_behind() {
    let mut w = World::new();
    w.slskd().set_logged_in(false);
    let id = tender_buttons(&mut w);

    w.user().hunt(id).unwrap();

    assert_eq!(w.run_until_idle(), [release_search(id)]);
    assert_eq!(
        w.slskd().searches(),
        Vec::<String>::new(),
        "slskd keeps a refused search until it is deleted"
    );
    assert_eq!(w.view(id).summary.search, SearchActivity::Queued);
}

#[test]
fn cancelling_a_queued_search() {
    let mut w = World::new();
    let id = tender_buttons(&mut w);
    w.engine_down();
    w.user().hunt(id).unwrap();
    assert_eq!(w.view(id).summary.search, SearchActivity::Queued);

    w.user().stop_hunt(id).unwrap();

    assert_eq!(w.view(id).summary.search, SearchActivity::Idle);
    w.engine_up();
    assert_eq!(w.run_until_idle(), []);
}

#[test]
fn bulk_hunt_by_filter() {
    let mut w = World::new();
    let first = w.sync(&release(1, "Broadcast - Haha Sound", &["1"]));
    let hunted = w.sync(&release(2, "Broadcast - Tender Buttons", &["1"]));
    let wanted = w.sync(&release(3, "Stereolab - Emperor Tomato Ketchup", &["1"]).wanted());
    w.user().hunt(hunted).unwrap();
    w.engine_down();

    let started = w
        .user()
        .hunt_matching(ListQuery {
            scope: Some(Scope::Collection),
            ..ListQuery::default()
        })
        .unwrap();

    assert_eq!(
        started, 1,
        "the other collection release was already hunted"
    );
    assert_eq!(
        w.view(first).summary.rollup.status(),
        ReleaseStatus::Hunting
    );
    assert_eq!(
        w.view(wanted).summary.rollup.status(),
        ReleaseStatus::NotHunted
    );
}

#[test]
fn search_states_in_the_queue() {
    let mut w = World::new();
    w.slskd()
        .add_peer(FakePeer::new("p").sharing_album(TENDER_BUTTONS, &TRACKS, "flac"));
    let shared = tender_buttons(&mut w);
    let unshared = w.sync(&release(4, "Nobody - Shares This", &["1"]));
    let idle = w.sync(&release(5, "Nobody - Wants This", &["1"]));
    w.engine_down();
    w.user().hunt(shared).unwrap();
    w.user().hunt(unshared).unwrap();

    let states = |w: &World| -> Vec<(ReleaseId, ReleaseStatus, SearchActivity)> {
        let mut rows: Vec<_> = w
            .list()
            .into_iter()
            .map(|row| (row.id, row.rollup.status(), row.search))
            .collect();
        rows.sort_by_key(|row| row.0);
        rows
    };
    assert_eq!(
        states(&w),
        [
            (shared, ReleaseStatus::Hunting, SearchActivity::Queued),
            (unshared, ReleaseStatus::Hunting, SearchActivity::Queued),
            (idle, ReleaseStatus::NotHunted, SearchActivity::Idle),
        ]
    );

    w.engine_up();
    w.run_until_idle();

    assert_eq!(
        states(&w),
        [
            (shared, ReleaseStatus::CandidatesFound, SearchActivity::Idle),
            (unshared, ReleaseStatus::Hunting, SearchActivity::Idle),
            (idle, ReleaseStatus::NotHunted, SearchActivity::Idle),
        ]
    );
    assert!(
        w.notices().contains(&dss_core::Notice::JobsChanged(shared)),
        "the list hears when a search starts and ends"
    );
    assert!(w.view(shared).candidates[0].peer == PeerName::from("p"));
}
