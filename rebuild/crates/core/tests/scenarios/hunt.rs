use domain::{History, JobPayload, Rejected, ReleaseStatus};
use dss_core::release::HandleError;
use dss_testkit::{World, release};

#[test]
fn hunting_a_release_runs_its_search_once() {
    let mut w = World::new();
    let id = w.sync(&release(1001, "Broadcast - Tender Buttons", &["1", "2"]));

    w.user().hunt(id).unwrap();
    w.user().hunt(id).unwrap();

    assert_eq!(w.view(id).summary.rollup.status(), ReleaseStatus::Hunting);
    assert_eq!(
        w.run_until_idle(),
        [
            JobPayload::ReleaseSearch { release: id },
            JobPayload::TrackSearch {
                release: id,
                track: "1".into()
            },
            JobPayload::TrackSearch {
                release: id,
                track: "2".into()
            },
        ],
        "nobody shares it, so each missing track gets its own search"
    );
    assert_eq!(w.run_until_idle(), []);
}

#[test]
fn stopping_a_hunt_withdraws_its_queued_search() {
    let mut w = World::new();
    let id = w.sync(&release(1002, "Broadcast - Haha Sound", &["1", "2"]));
    w.user().hunt(id).unwrap();

    w.user().stop_hunt(id).unwrap();

    assert_eq!(w.view(id).summary.rollup.status(), ReleaseStatus::NotHunted);
    assert_eq!(w.run_until_idle(), []);
    assert_eq!(w.history(id).last(), Some(&History::HuntStopped));
}

#[test]
fn a_release_with_nothing_wanted_cannot_be_hunted() {
    let mut w = World::new();
    let id = w.sync(&release(7, "Stereolab - Dots and Loops", &["A1"]));
    w.user().untick(id, "A1").unwrap();

    let result = w.user().hunt(id);

    assert!(matches!(
        result,
        Err(HandleError::Rejected(Rejected::NothingToHunt))
    ));
    assert_eq!(w.run_until_idle(), []);
}

/// The library's "Hunt selected" is allowed to mean "I want this release": it wants every track first, then
/// sends the ordinary hunt. The domain still refuses a bare hunt of a nothing-wanted release, above.
#[test]
fn hunting_a_nothing_wanted_selection_wants_it_first() {
    let mut w = World::new();
    let id = w.sync(&release(8, "Stereolab - Dots and Loops", &["A1", "A2"]));
    w.user().untick(id, "A1").unwrap();
    w.user().untick(id, "A2").unwrap();
    assert_eq!(
        w.view(id).summary.rollup.status(),
        ReleaseStatus::NothingWanted
    );

    let started = w.user().hunt_selected(&[id]).unwrap();

    assert_eq!(started, 1);
    let view = w.view(id);
    assert!(view.tracks.iter().all(|track| track.wanted));
    assert_eq!(view.summary.rollup.status(), ReleaseStatus::Hunting);
}
