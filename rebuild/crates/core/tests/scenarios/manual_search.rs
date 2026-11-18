//! P6 (stories 13.1, 13.3): manual search finds a release on Discogs by typed words, and the pick becomes an
//! "Other" release that the auto stages never touch.

use domain::{DiscogsId, ReleaseStatus, Scope};
use dss_testkit::{World, release_tracks};

fn not_the_collection() -> dss_testkit::DiscogsRelease {
    release_tracks(
        2001,
        "Broadcast - Work and Non Work",
        &[("1", "Accidentals"), ("2", "The Book Lovers")],
    )
}

/// A Discogs release the collection does not hold, registered so manual search can find and fetch it.
fn known_to_discogs(w: &mut World) {
    w.discogs().add(&not_the_collection());
}

#[test]
fn manual_search_creates_other_release() {
    let mut w = World::new();
    known_to_discogs(&mut w);

    // Discogs knows a release the collection does not hold.
    let found = w.search_discogs("broadcast work and non work");
    assert!(
        !found.is_empty(),
        "a release Discogs knows is found by its words"
    );
    assert_eq!(found[0].artist, "Broadcast");
    assert_eq!(found[0].title, "Work and Non Work");

    let id = w.keep_manual_release(DiscogsId(2001));

    let view = w.view(id);
    assert_eq!(
        view.summary.scope,
        Scope::Other,
        "a manual release is neither collection nor wantlist"
    );
    assert_eq!(view.summary.artist, "Broadcast");
    assert_eq!(view.tracks.len(), 2, "its tracklist came with the pick");
    assert!(
        view.tracks.iter().all(|track| track.wanted),
        "every track is wanted until the user unticks"
    );
    assert_eq!(
        view.summary.rollup.status(),
        ReleaseStatus::NotHunted,
        "keeping it does not hunt it: the user decides"
    );
}

#[test]
fn a_manual_release_is_never_fed_by_the_auto_stages() {
    let mut w = World::new();
    known_to_discogs(&mut w);
    let id = w.keep_manual_release(DiscogsId(2001));
    w.user()
        .save_preferences(dss_core::settings::Preferences {
            auto_search: true,
            auto_include_wantlist: true,
            ..Default::default()
        })
        .unwrap();

    let pass = w.auto_pass(&dss_core::auto_hunt::HealthyAuto);

    assert!(
        !pass.releases.contains(&id),
        "the auto stages leave a manual release alone, even with the wantlist widened"
    );
    assert_eq!(w.view(id).summary.rollup.status(), ReleaseStatus::NotHunted);
}

#[test]
fn manual_search_repick_keeps_the_release_it_already_had() {
    let mut w = World::new();
    // The collection holds this release already, with one track filed.
    let owned = w.sync(&not_the_collection());
    w.user().hunt(owned).unwrap();
    w.run_until_idle();

    // Typing the same words and picking the same release must not make a second row.
    let again = w.keep_manual_release(DiscogsId(2001));

    assert_eq!(
        again, owned,
        "the pick merged into the release already held"
    );
    assert_eq!(
        w.view(again).summary.scope,
        Scope::Collection,
        "an owned release stays owned"
    );
    assert_eq!(
        w.list().len(),
        1,
        "one release, not a collection row and an Other row"
    );
}
