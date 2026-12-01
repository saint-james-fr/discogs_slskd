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

#[test]
fn repicking_another_pressing_replaces_the_catalog_and_keeps_filed_tracks() {
    let mut w = World::new();
    known_to_discogs(&mut w);
    // A second pressing of the same album: two tracks, one of which the first pressing also has.
    w.discogs().add(&release_tracks(
        2002,
        "Broadcast - Work and Non Work (reissue)",
        &[
            ("1", "Accidentals"),
            ("2", "The Book Lovers"),
            ("3", "Where Youth and Laughter Go"),
        ],
    ));

    let id = w.keep_manual_release(DiscogsId(2001));
    assert_eq!(w.view(id).tracks.len(), 2);

    let opened = w.repick_manual_release(id, DiscogsId(2002)).unwrap();

    assert_eq!(opened, id, "the same row is reopened, not a second one");
    let view = w.view(opened);
    assert_eq!(view.summary.title, "Work and Non Work (reissue)");
    assert_eq!(view.tracks.len(), 3, "the new pressing's third track");
    assert_eq!(
        view.summary.scope,
        Scope::Other,
        "a manual release stays manual"
    );
    assert_eq!(w.list().len(), 1, "still one row");
}

#[test]
fn repicking_a_release_the_library_holds_points_at_that_row() {
    let mut w = World::new();
    known_to_discogs(&mut w);
    // A different manual release, and one the collection already owns.
    w.discogs().add(&release_tracks(
        2003,
        "Broadcast - Ha ha Sound",
        &[("1", "Colour Me In")],
    ));
    let held = w.sync(&not_the_collection());
    let manual = w.keep_manual_release(DiscogsId(2003));
    assert_ne!(manual, held);

    let error = w
        .repick_manual_release(manual, DiscogsId(2001))
        .unwrap_err();

    match error {
        dss_core::manual::ManualError::AlreadyHeld { release } => assert_eq!(
            release, held,
            "the app says which row to open instead of duplicating it"
        ),
        // Every other answer means the pick was accepted, which is the bug this test is watching for.
        dss_core::manual::ManualError::NoToken
        | dss_core::manual::ManualError::Discogs(_)
        | dss_core::manual::ManualError::Store(_)
        | dss_core::manual::ManualError::Release(_)
        | dss_core::manual::ManualError::UnknownSearch
        | dss_core::manual::ManualError::UnknownSuggestion
        | dss_core::manual::ManualError::Tags(_) => {
            panic!("expected the already-held answer, got {error}")
        }
    }
    assert_eq!(
        w.view(manual).summary.title,
        "Ha ha Sound",
        "a refused re-pick leaves the release as it was"
    );
}
