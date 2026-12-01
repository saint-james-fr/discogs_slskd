//! A settings write reaches every client, whatever it changed: folders, preferences, the window, the scope, the link.

use dss_core::Notice;
use dss_testkit::World;

#[test]
fn saving_the_folders_announces_the_change() {
    let mut world = World::new();
    let folders = world.folders();

    world.user().save_folders(folders).expect("save folders");

    assert_eq!(
        world.notices().last(),
        Some(&Notice::SettingsChanged),
        "a settings write tells every client to reread"
    );
}
