use domain::{History, ReleaseStatus};
use dss_core::Notice;
use dss_testkit::{World, release};

#[test]
fn synced_release_is_listed_with_every_track_wanted_then_unticking_shows_at_once() {
    let mut w = World::new();
    let id = w.sync(&release(
        1001,
        "Broadcast - Tender Buttons",
        &["1", "2", "3"],
    ));

    let listed = w.list();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].artist, "Broadcast");
    assert_eq!(listed[0].rollup.wanted, 3);
    assert_eq!(listed[0].rollup.status(), ReleaseStatus::NotHunted);

    w.user().untick(id, "2").unwrap();

    let view = w.view(id);
    assert_eq!(view.summary.rollup.wanted, 2);
    assert!(!view.tracks[1].wanted);
    assert_eq!(
        w.notices(),
        [
            Notice::ReleaseChanged {
                release: id,
                library_disk: false,
            },
            Notice::ReleaseChanged {
                release: id,
                library_disk: false,
            },
            Notice::ReleaseChanged {
                release: id,
                library_disk: false,
            }
        ],
        "listed, tracklist fetched, unticked"
    );
    assert_eq!(
        w.history(id).last(),
        Some(&History::TrackWantedChanged {
            position: "2".into(),
            wanted: false,
        })
    );
}

#[test]
fn listing_again_keeps_what_the_user_unticked_and_fetches_nothing() {
    let mut w = World::new();
    let id = w.sync(&release(1001, "Broadcast - Tender Buttons", &["1", "2"]));
    w.user().untick(id, "1").unwrap();

    let again = w.sync(&release(1001, "Broadcast - Tender Buttons", &["1", "2"]));

    assert_eq!(again, id);
    let wanted: Vec<_> = w.view(id).tracks.iter().map(|track| track.wanted).collect();
    assert_eq!(wanted, [false, true]);
    assert_eq!(w.run_until_idle(), []);
}

#[test]
fn unticking_every_track_leaves_nothing_wanted() {
    let mut w = World::new();
    let id = w.sync(&release(7, "Stereolab - Dots and Loops", &["A1", "A2"]));

    w.user().untick(id, "A1").unwrap();
    w.user().untick(id, "A2").unwrap();

    assert_eq!(
        w.view(id).summary.rollup.status(),
        ReleaseStatus::NothingWanted
    );
}
