use dss_core::Notice;
use dss_testkit::{World, release};

/// Repairing rewrites the stored rollup the lists read, and announces the release so every open page refreshes.
#[test]
fn repairing_a_rollup_rewrites_it_and_announces_the_release() {
    let mut w = World::new();
    let id = w.sync(&release(1004, "Broadcast - Work and Non Work", &["1", "2"]));

    w.corrupt_rollup(id);
    assert_eq!(
        w.list()[0].rollup.filed,
        1,
        "the stored rollup now disagrees with the tracks"
    );

    let repaired = w.repair_rollups();
    assert_eq!(repaired.releases, 1, "one release needed repair");
    assert_eq!(repaired.statuses, 0, "the count was wrong, not the label");

    assert_eq!(w.list()[0].rollup.filed, 0, "the rollup is back in step");
    assert_eq!(
        w.notices().last(),
        Some(&Notice::ReleaseChanged {
            release: id,
            library_disk: false,
        })
    );
}

/// A status can drift on its own. The repair counts it, because the label is what a user sees; the second run
/// finding nothing is what proves the stored column was rewritten.
#[test]
fn repairing_a_status_counts_it_and_does_nothing_the_second_time() {
    let mut w = World::new();
    let id = w.sync(&release(1004, "Broadcast - Work and Non Work", &["1", "2"]));

    w.corrupt_status(id);

    let repaired = w.repair_rollups();
    assert_eq!(repaired.releases, 1);
    assert_eq!(repaired.statuses, 1, "the label moved back");

    let again = w.repair_rollups();
    assert_eq!(again.releases, 0, "a second repair finds nothing");
    assert_eq!(again.statuses, 0);
}
