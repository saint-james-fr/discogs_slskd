//! P11 (stories 7.1–7.4): the auto stages start hunts and downloads on their own, and pause when blocked.

use domain::auto_plan::Paused;
use domain::{ReleaseId, ReleaseStatus};
use dss_core::auto_hunt::{AUTO_TRANSFER_IN_FLIGHT_CEILING, AutoFacts};
use dss_core::settings::Preferences;
use dss_testkit::{DiscogsRelease, FakePeer, World, release_tracks};

const TENDER_BUTTONS: &str = "Music\\Broadcast\\Tender Buttons";
const TENDER_TRACKS: [&str; 2] = ["Paper Girl", "Microscopic"];
const HAHA_TRACKS: [&str; 2] = ["Man Is Not A Bird", "Valerie"];

/// The two releases the collection holds: one a peer shares, one nobody does.
fn tender_buttons() -> DiscogsRelease {
    release_tracks(
        1001,
        "Broadcast - Tender Buttons",
        &[("1", TENDER_TRACKS[0]), ("2", TENDER_TRACKS[1])],
    )
}

fn haha_sound() -> DiscogsRelease {
    release_tracks(
        1002,
        "Broadcast - Haha Sound",
        &[("1", HAHA_TRACKS[0]), ("2", HAHA_TRACKS[1])],
    )
}

/// Facts a pass cannot read from the store: the disk guard's verdict and folder reachability.
#[derive(Debug)]
struct Blocked {
    disk_ok: bool,
    volumes_readable: bool,
}

impl AutoFacts for Blocked {
    fn disk_ok(&self) -> bool {
        self.disk_ok
    }

    fn volumes_readable(&self) -> bool {
        self.volumes_readable
    }
}

const HEALTHY: Blocked = Blocked {
    disk_ok: true,
    volumes_readable: true,
};

fn stages(search: bool, transfer: bool) -> Preferences {
    Preferences {
        auto_search: search,
        auto_transfer: transfer,
        ..Preferences::default()
    }
}

fn sharing_tender_buttons(w: &mut World) {
    w.slskd().add_peer(FakePeer::new("flac-full").sharing_album(
        TENDER_BUTTONS,
        &TENDER_TRACKS,
        "flac",
    ));
}

/// 7.1: the search stage hunts what nobody hunts yet; the transfer stage stops at candidates.
#[test]
fn auto_search_only() {
    let mut w = World::new();
    w.user().save_preferences(stages(true, false)).unwrap();
    sharing_tender_buttons(&mut w);
    let with_source: ReleaseId = w.sync(&tender_buttons());
    let without_source: ReleaseId = w.sync(&haha_sound());

    let pass = w.auto_pass(&HEALTHY);

    assert_eq!(pass.started, 2, "both releases were hunted");
    assert_eq!(pass.paused, None);
    assert_eq!(
        w.view(with_source).summary.rollup.status(),
        ReleaseStatus::CandidatesFound,
        "search does not download: a candidate waits for the user"
    );
    assert_eq!(
        w.view(without_source).summary.rollup.status(),
        ReleaseStatus::Hunting
    );
    assert_eq!(
        w.view(with_source).summary.rollup.active_transfers,
        0,
        "the transfer stage is off"
    );
}

/// 7.1: the transfer stage downloads the best source of what is already hunting, without searching again.
#[test]
fn auto_transfer_only() {
    let mut w = World::new();
    sharing_tender_buttons(&mut w);
    let with_source = w.sync(&tender_buttons());
    let not_hunted = w.sync(&haha_sound());
    w.user().hunt(with_source).unwrap();
    w.run_until_idle();
    assert_eq!(
        w.view(with_source).summary.rollup.status(),
        ReleaseStatus::CandidatesFound
    );

    w.user().save_preferences(stages(false, true)).unwrap();
    let pass = w.auto_pass(&HEALTHY);

    assert_eq!(pass.started, 1);
    assert_eq!(pass.releases, [with_source]);
    assert_eq!(
        w.view(with_source).summary.rollup.status(),
        ReleaseStatus::Complete,
        "the transfer stage files the album"
    );
    assert_eq!(
        w.view(not_hunted).summary.rollup.status(),
        ReleaseStatus::NotHunted,
        "with the search stage off, a release nobody hunted is left alone"
    );
}

/// 7.2: the auto scope is the collection, so a wantlist release waits for the user.
#[test]
fn auto_scope_filter() {
    let mut w = World::new();
    w.user().save_preferences(stages(true, true)).unwrap();
    sharing_tender_buttons(&mut w);
    let wanted = w.sync(&haha_sound().wanted());
    let owned = w.sync(&tender_buttons());

    let pass = w.auto_pass(&HEALTHY);

    assert_eq!(pass.started, 1, "only the collection release is fed");
    assert_eq!(pass.releases, [owned]);
    assert_eq!(
        w.view(wanted).summary.rollup.status(),
        ReleaseStatus::NotHunted,
        "a wantlist release waits for the user"
    );
}

/// 7.3: a full disk or an unlistable volume pauses both stages, and user clicks still work.
#[test]
fn auto_pauses_when_blocked() {
    let mut w = World::new();
    w.user().save_preferences(stages(true, true)).unwrap();
    sharing_tender_buttons(&mut w);
    let id = w.sync(&tender_buttons());

    let full = w.auto_pass(&Blocked {
        disk_ok: false,
        volumes_readable: true,
    });
    assert_eq!(full.started, 0);
    assert_eq!(full.paused, Some(Paused::DiskFull));
    assert_eq!(
        w.view(id).summary.rollup.status(),
        ReleaseStatus::NotHunted,
        "nothing was hunted ahead of a download the guard would refuse"
    );

    let offline = w.auto_pass(&Blocked {
        disk_ok: true,
        volumes_readable: false,
    });
    assert_eq!(offline.paused, Some(Paused::VolumeOffline));
    assert_eq!(w.view(id).summary.rollup.status(), ReleaseStatus::NotHunted);

    // The user's own click ignores the pause.
    w.user().hunt(id).unwrap();
    w.run_until_idle();
    assert_eq!(
        w.view(id).summary.rollup.status(),
        ReleaseStatus::CandidatesFound
    );
}

/// 7.1: with both stages off, a pass does nothing and says why.
#[test]
fn both_stages_off_starts_nothing() {
    let mut w = World::new();
    let id = w.sync(&tender_buttons());

    let pass = w.auto_pass(&HEALTHY);

    assert_eq!(pass.started, 0);
    assert_eq!(pass.paused, Some(Paused::BothStagesOff));
    assert_eq!(w.view(id).summary.rollup.status(), ReleaseStatus::NotHunted);
}

/// Story 7.2 / `wantlist-sync`: the auto scope covers the collection, and the wantlist only when the user widened
/// it. A manual "Other" release never becomes automatic either way.
#[test]
fn the_wantlist_joins_the_auto_scope_only_when_widened() {
    let mut w = World::new();
    sharing_tender_buttons(&mut w);
    let collection = w.sync(&tender_buttons());
    let wanted = w.sync(&haha_sound().wanted());

    // Collection only: the wantlist release is left for the user.
    w.user()
        .save_preferences(Preferences {
            auto_search: true,
            auto_include_wantlist: false,
            ..Preferences::default()
        })
        .unwrap();
    let narrow = w.auto_pass(&HEALTHY);
    assert_eq!(narrow.releases, [collection]);

    // Widened: the wantlist release is fed too.
    w.user()
        .save_preferences(Preferences {
            auto_search: true,
            auto_include_wantlist: true,
            ..Preferences::default()
        })
        .unwrap();
    let wide = w.auto_pass(&HEALTHY);
    assert_eq!(
        wide.releases,
        [wanted],
        "the collection one was already hunted; the wantlist one was not"
    );
}

/// Story 7.2: the saved filter narrows what a pass starts, using the library's own vocabulary.
#[test]
fn the_auto_scope_filter_narrows_a_pass() {
    let mut w = World::new();
    sharing_tender_buttons(&mut w);
    let electronic = w.sync(&tender_buttons());
    // A release in another genre, which the filter can exclude.
    let mut other = haha_sound();
    other.listed.catalog.genres = vec!["Jazz".to_owned()];
    other.fetched.catalog.genres = vec!["Jazz".to_owned()];
    let jazz = w.sync(&other);
    w.user()
        .save_preferences(Preferences {
            auto_search: true,
            ..Preferences::default()
        })
        .unwrap();
    w.user()
        .save_auto_scope(dss_core::settings::auto_scope::AutoScope {
            genres: vec!["Electronic".to_owned()],
            ..Default::default()
        })
        .unwrap();

    let filtered = w.auto_pass(&HEALTHY);

    assert_eq!(
        filtered.releases,
        [electronic],
        "the genre filter fed only the Electronic release"
    );
    assert_eq!(
        w.view(jazz).summary.rollup.status(),
        ReleaseStatus::NotHunted,
        "the release outside the filter waits for the user"
    );
}

/// A stopped hunt is paused for Auto: the user said stop, so the next pass leaves it alone until a manual Hunt.
#[test]
fn auto_leaves_a_stopped_hunt_alone() {
    let mut w = World::new();
    w.user().save_preferences(stages(true, false)).unwrap();
    let id = w.sync(&tender_buttons());
    w.user().hunt(id).unwrap();
    w.run_until_idle();
    w.user().stop_hunt(id).unwrap();
    w.run_until_idle();

    let pass = w.auto_pass(&HEALTHY);

    assert!(
        !pass.releases.contains(&id),
        "the paused release stayed paused"
    );
    assert_eq!(w.view(id).summary.rollup.status(), ReleaseStatus::NotHunted);

    // A manual Hunt clears the pause, and the next pass may pick it up again.
    w.user().hunt(id).unwrap();
    w.run_until_idle();
    let resumed = w.auto_pass(&HEALTHY);
    assert!(!resumed.releases.contains(&id), "it is already hunting");
}

/// A skipped release is never Auto's business, even when its tracks are still missing.
#[test]
fn auto_leaves_a_skipped_release_alone() {
    let mut w = World::new();
    w.user().save_preferences(stages(true, false)).unwrap();
    let id = w.sync(&tender_buttons());
    w.user().skip(id).unwrap();
    w.run_until_idle();

    let pass = w.auto_pass(&HEALTHY);

    assert!(!pass.releases.contains(&id));
    assert_eq!(
        w.view(id).summary.rollup.status(),
        ReleaseStatus::NothingWanted
    );
}

/// Legacy scope `status` must not starve a stage. Each saved picker value (and none) still lets Search hunt
/// then Transfer download — the live footgun was `not_hunted` blocking `DownloadBest`.
#[test]
fn legacy_scope_status_does_not_block_search_then_transfer() {
    use dss_core::settings::auto_scope::{AutoScope, StatusName};

    let statuses = [
        None,
        Some(StatusName::NoTracks),
        Some(StatusName::NothingWanted),
        Some(StatusName::Complete),
        Some(StatusName::Transferring),
        Some(StatusName::CandidatesFound),
        Some(StatusName::Hunting),
        Some(StatusName::NotHunted),
    ];

    for status in statuses {
        let mut w = World::new();
        sharing_tender_buttons(&mut w);
        let id = w.sync(&tender_buttons());
        w.user().save_preferences(stages(true, true)).unwrap();
        w.user()
            .save_auto_scope(AutoScope {
                status,
                ..Default::default()
            })
            .unwrap();

        let hunt = w.auto_pass(&HEALTHY);
        assert!(
            hunt.releases.contains(&id),
            "Search must still hunt with scope status {status:?}"
        );
        w.run_until_idle();
        assert_eq!(
            w.view(id).summary.rollup.status(),
            ReleaseStatus::CandidatesFound,
            "after hunt, status {status:?}"
        );

        let download = w.auto_pass(&HEALTHY);
        assert!(
            download.releases.contains(&id),
            "Transfer must still DownloadBest with scope status {status:?}"
        );
        w.run_until_idle();
        assert_eq!(
            w.view(id).summary.rollup.status(),
            ReleaseStatus::Complete,
            "filed after transfer despite scope status {status:?}"
        );
    }
}

/// Sync + hunt a Transfer backlog with unique peer files (no cross-album title matches).
fn candidates_backlog(w: &mut World, n: usize, discogs_base: i64) -> Vec<ReleaseId> {
    let mut peer = FakePeer::new("burst");
    let mut ids = Vec::with_capacity(n);
    for i in 0..n {
        let t1 = format!("Track{i}a");
        let t2 = format!("Track{i}b");
        let titles = [t1.as_str(), t2.as_str()];
        let folder = format!("Music\\Burst\\Album{i}");
        peer = peer.sharing_album(&folder, &titles, "flac");
        let release = release_tracks(
            discogs_base + i64::try_from(i).expect("small backlog"),
            &format!("Burst - Album{i}"),
            &[("1", titles[0]), ("2", titles[1])],
        );
        ids.push(w.sync(&release));
    }
    w.slskd().add_peer(peer);
    for &id in &ids {
        w.user().hunt(id).unwrap();
    }
    w.run_until_idle();
    for &id in &ids {
        assert_eq!(
            w.view(id).summary.rollup.status(),
            ReleaseStatus::CandidatesFound
        );
    }
    ids
}

/// #68 slice 3: empty in-flight → at most the ceiling starts; leftovers wait for a later pass.
#[test]
fn auto_transfer_admits_up_to_in_flight_ceiling() {
    let backlog = AUTO_TRANSFER_IN_FLIGHT_CEILING + 3;
    let mut w = World::new();
    let ids = candidates_backlog(&mut w, backlog, 2000);

    w.user().save_preferences(stages(false, true)).unwrap();
    // World::auto_pass drains jobs, so started releases file and free the ceiling for pass two.
    let first = w.auto_pass(&HEALTHY);
    assert_eq!(
        first.started as usize, AUTO_TRANSFER_IN_FLIGHT_CEILING,
        "one pass starts at most the in-flight ceiling when none are already transferring"
    );

    let unfinished = ids
        .iter()
        .copied()
        .filter(|&id| !first.releases.contains(&id))
        .collect::<Vec<_>>();
    assert_eq!(unfinished.len(), backlog - AUTO_TRANSFER_IN_FLIGHT_CEILING);
    for id in &unfinished {
        assert_eq!(
            w.view(*id).summary.rollup.status(),
            ReleaseStatus::CandidatesFound,
            "unadmitted release {id:?} waits"
        );
    }

    let second = w.auto_pass(&HEALTHY);
    assert_eq!(
        second.started as usize,
        unfinished.len(),
        "a later pass drains the remainder once in-flight drops"
    );
}

/// #68 slice 3: while the ceiling is full of active transfers, Auto must not start another burst.
#[test]
fn auto_transfer_holds_while_in_flight_is_full() {
    let backlog = AUTO_TRANSFER_IN_FLIGHT_CEILING + 4;
    let mut w = World::new();
    let ids = candidates_backlog(&mut w, backlog, 3000);
    w.user().save_preferences(stages(false, true)).unwrap();

    // Call App::auto_pass directly so jobs stay queued and releases keep active_transfer_count > 0.
    let first = w
        .block_on(w.app().auto_pass(&HEALTHY))
        .expect("first auto pass");
    assert_eq!(first.started as usize, AUTO_TRANSFER_IN_FLIGHT_CEILING);
    assert!(
        first
            .releases
            .iter()
            .all(|&id| w.view(id).summary.rollup.active_transfers > 0),
        "started releases must count as in-flight before jobs drain"
    );

    let second = w
        .block_on(w.app().auto_pass(&HEALTHY))
        .expect("second auto pass");
    assert_eq!(
        second.started, 0,
        "full in-flight ceiling blocks another DownloadBest burst"
    );
    let held_back = ids
        .iter()
        .copied()
        .find(|&id| !first.releases.contains(&id));
    assert!(
        held_back.is_some_and(|id| {
            w.view(id).summary.rollup.status() == ReleaseStatus::CandidatesFound
        }),
        "an unadmitted backlog release stays candidates_found"
    );
}

/// #68 follow-up: a download that failed is not handed to the same peer again on the next pass. The retry ladder
/// owns the track's next try, and the failure's rejection of that source stands; the auto pass starts nothing until
/// the wait has run out. Without both, a refused peer was re-queued every 30 s and the Transfers page flickered.
#[test]
fn auto_does_not_redo_a_download_the_retry_ladder_is_waiting_on() {
    let mut w = World::new();
    let id = candidates_backlog(&mut w, 1, 4000)[0];
    w.user().save_preferences(stages(false, true)).unwrap();
    // The peer refuses every file it is asked for.
    w.slskd().fail_downloads_from("burst");

    let first = w.auto_pass(&HEALTHY);
    assert_eq!(first.started, 1, "the pass starts the download");

    let retry = w.view(id).tracks[0]
        .retry
        .expect("a failed track waits on its retry ladder");
    assert!(
        retry.next_try_at.is_some(),
        "the first failure leaves a wait, so the ladder owns the next try"
    );
    assert!(
        w.view(id).candidates.is_empty(),
        "the peer that refused stays rejected for this release"
    );

    for pass in 1..=3 {
        assert_eq!(
            w.auto_pass(&HEALTHY).started,
            0,
            "pass {pass} must leave the release to the ladder"
        );
    }
    assert_eq!(
        w.view(id).summary.rollup.active_transfers,
        0,
        "nothing was re-queued"
    );
}
