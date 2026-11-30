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

    assert_eq!(w.repair_rollups(), 1, "one release needed repair");

    assert_eq!(w.list()[0].rollup.filed, 0, "the rollup is back in step");
    assert_eq!(w.notices().last(), Some(&Notice::ReleaseChanged(id)));
}
