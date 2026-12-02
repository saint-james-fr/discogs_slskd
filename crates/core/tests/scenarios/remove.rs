use dss_core::Notice;
use dss_core::release::HandleError;
use dss_testkit::{World, release};

/// Removing a release forgets it completely: the row the lists read, and the queued search that would otherwise wake
/// up against a release that no longer exists.
#[test]
fn removing_a_release_drops_its_row_and_queued_work() {
    let mut w = World::new();
    let id = w.sync(&release(1001, "Broadcast - Tender Buttons", &["1", "2"]));
    w.user().hunt(id).unwrap();
    assert!(w.job_count("queued") > 0, "the hunt queued searches");

    w.user().remove(id).unwrap();

    assert!(w.list().is_empty(), "the release row is gone");
    assert_eq!(w.job_count("queued"), 0, "its queued work went with it");
    assert_eq!(
        w.notices().last(),
        Some(&Notice::ReleaseChanged {
            release: id,
            library_disk: false,
        })
    );
}

#[test]
fn removing_a_release_twice_says_it_is_already_gone() {
    let mut w = World::new();
    let id = w.sync(&release(1002, "Broadcast - Haha Sound", &["1"]));
    w.user().remove(id).unwrap();

    assert!(matches!(
        w.user().remove(id),
        Err(HandleError::UnknownRelease(seen)) if seen == id
    ));
}
