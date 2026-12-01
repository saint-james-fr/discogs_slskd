use std::time::Duration;

use domain::{DiscogsId, History, JobPayload, ReleaseId, Scope};
use dss_core::collection::DiscogsError;
use dss_core::settings::SettingsError;
use dss_testkit::{DISCOGS_TOKEN, SOULSEEK_PASSWORD, SOULSEEK_USER, World, release};

fn id_of(w: &World, title: &str) -> ReleaseId {
    w.list()
        .into_iter()
        .find(|summary| summary.title == title)
        .unwrap_or_else(|| panic!("no release titled {title:?}"))
        .id
}

fn requests_since(w: &World, before: usize) -> Vec<String> {
    w.discogs().requests().split_off(before)
}

/// Adds releases 1..=count to the Discogs collection, oldest first, and syncs them in.
fn collection_of(w: &mut World, count: i64) {
    for discogs in 1..=count {
        w.discogs().add(&release(
            discogs,
            &format!("Artist - Album {discogs}"),
            &["1"],
        ));
    }
    w.user().sync_discogs(true).unwrap();
    w.run_until_idle();
}

#[test]
fn onboarding_then_first_full_sync() {
    let mut w = World::fresh_install();
    w.discogs()
        .add(&release(1001, "Broadcast - Tender Buttons", &["1", "2"]));
    w.discogs()
        .add(&release(1002, "Stereolab - Dots and Loops", &["A1"]));
    w.discogs()
        .add(&release(2001, "Pram - Helium", &["1", "2", "3"]).wanted());

    w.user().connect_discogs(DISCOGS_TOKEN).unwrap();
    let folders = w.folders();
    w.user().save_folders(folders).unwrap();
    w.user()
        .save_soulseek_account(SOULSEEK_USER, SOULSEEK_PASSWORD, false)
        .unwrap();
    w.user().finish_onboarding().unwrap();
    let ran = w.run_until_idle();

    assert_eq!(ran[0], JobPayload::DiscogsSync { full: true });
    let mut listed: Vec<_> = w
        .list()
        .into_iter()
        .map(|summary| (summary.title, summary.scope, summary.rollup.wanted))
        .collect();
    listed.sort_by(|a, b| a.0.cmp(&b.0));
    assert_eq!(
        listed,
        [
            ("Dots and Loops".to_owned(), Scope::Collection, 1),
            ("Helium".to_owned(), Scope::Wantlist, 3),
            ("Tender Buttons".to_owned(), Scope::Collection, 2),
        ]
    );
    let fetches = w
        .discogs()
        .requests()
        .iter()
        .filter(|request| request.starts_with("release "))
        .count();
    assert_eq!(fetches, 3, "each tracklist is fetched once");
}

#[test]
fn launch_sync_adds_only_new_releases() {
    let mut w = World::new();
    w.discogs().set_page_size(2);
    collection_of(&mut w, 5);
    let before = w.discogs().requests().len();

    w.discogs()
        .add(&release(6, "Artist - Album 6", &["1", "2"]));
    let ran = w.launch();

    assert_eq!(ran[0], JobPayload::DiscogsSync { full: false });
    assert_eq!(
        requests_since(&w, before),
        ["collection 1", "collection 2", "wantlist 1", "release 6"],
        "page 2 held nothing new, so the sync stopped there"
    );
    assert_eq!(w.list().len(), 6);
    assert_eq!(w.view(id_of(&w, "Album 6")).tracks.len(), 2);
}

#[test]
fn a_launch_with_nothing_new_reads_one_page_per_list() {
    let mut w = World::new();
    w.discogs().set_page_size(2);
    collection_of(&mut w, 5);
    let before = w.discogs().requests().len();

    w.launch();

    assert_eq!(requests_since(&w, before), ["collection 1", "wantlist 1"]);
}

#[test]
fn full_sync_walks_every_page() {
    let mut w = World::new();
    w.discogs().set_page_size(2);
    collection_of(&mut w, 5);
    let before = w.discogs().requests().len();

    w.user().sync_discogs(true).unwrap();
    w.run_until_idle();

    let lists: Vec<_> = requests_since(&w, before)
        .into_iter()
        .filter(|request| !request.starts_with("release "))
        .collect();
    assert_eq!(
        lists,
        ["collection 1", "collection 2", "collection 3", "wantlist 1"]
    );
}

#[test]
fn full_sync_refreshes_tracklists() {
    let mut w = World::new();
    w.discogs()
        .add(&release(1001, "Broadcast - Tender Buttons", &["1", "2"]));
    w.user().sync_discogs(false).unwrap();
    w.run_until_idle();
    let id = id_of(&w, "Tender Buttons");

    w.discogs().edit(&release(
        1001,
        "Broadcast - Tender Buttons",
        &["1", "2", "3"],
    ));
    w.launch();
    assert_eq!(
        w.view(id).tracks.len(),
        2,
        "an incremental sync doesn't refetch"
    );

    w.user().sync_discogs(true).unwrap();
    w.run_until_idle();

    assert_eq!(w.view(id).tracks.len(), 3);
    assert_eq!(
        w.history(id).last(),
        Some(&History::TracklistFetched {
            added: vec!["3".into()],
            removed: Vec::new(),
        })
    );
}

#[test]
fn resync_never_deletes() {
    let mut w = World::new();
    collection_of(&mut w, 2);

    w.discogs().remove(DiscogsId(1));
    w.user().sync_discogs(true).unwrap();
    w.run_until_idle();

    assert_eq!(w.list().len(), 2);
}

#[test]
fn wantlist_is_a_scope() {
    let mut w = World::new();
    let wanted = release(2001, "Pram - Helium", &["1"]).wanted();
    w.discogs().add(&wanted);
    w.user().sync_discogs(false).unwrap();
    w.run_until_idle();
    let id = id_of(&w, "Helium");
    assert_eq!(w.list()[0].scope, Scope::Wantlist);

    w.discogs().add(&release(2001, "Pram - Helium", &["1"]));
    w.launch();

    assert_eq!(w.list().len(), 1);
    assert_eq!(w.list()[0].scope, Scope::Collection);
    assert_eq!(
        w.history(id).last(),
        Some(&History::Listed {
            scope: Scope::Collection
        })
    );
}

#[test]
fn discogs_actions_need_a_token() {
    let mut fresh = World::fresh_install();
    let refused = fresh.user().sync_discogs(true);
    assert!(
        matches!(refused, Err(SettingsError::DiscogsMissing)),
        "{refused:?}"
    );

    let mut w = World::new();
    w.discogs()
        .add(&release(1001, "Broadcast - Tender Buttons", &["1"]));
    w.user().disconnect_discogs().unwrap();
    let before = w.discogs().requests().len();

    assert_eq!(w.launch(), [], "no launch sync without Discogs");
    let refused = w.user().sync_discogs(false);
    assert!(
        matches!(refused, Err(SettingsError::DiscogsMissing)),
        "{refused:?}"
    );
    assert_eq!(requests_since(&w, before), Vec::<String>::new());
}

#[test]
fn a_sync_queued_before_disconnecting_fails_without_asking_discogs() {
    let mut w = World::new();
    w.discogs()
        .add(&release(1001, "Broadcast - Tender Buttons", &["1"]));
    w.user().sync_discogs(false).unwrap();
    w.user().disconnect_discogs().unwrap();
    let before = w.discogs().requests().len();

    assert_eq!(
        w.run_until_idle(),
        [JobPayload::DiscogsSync { full: false }]
    );
    w.advance(Duration::from_hours(1));

    assert_eq!(w.run_until_idle(), [], "a missing token is not retried");
    assert_eq!(requests_since(&w, before), Vec::<String>::new());
    assert!(w.list().is_empty());
}

#[test]
fn a_sync_that_failed_halfway_is_finished_by_its_retry() {
    let mut w = World::new();
    w.discogs().set_page_size(2);
    collection_of(&mut w, 2);
    for discogs in 3..=6 {
        w.discogs().add(&release(
            discogs,
            &format!("Artist - Album {discogs}"),
            &["1"],
        ));
    }
    w.discogs()
        .fail_on("collection 2", DiscogsError::Unreachable("offline".into()));

    w.launch();
    w.advance(Duration::from_hours(1));
    w.run_until_idle();

    let mut titles: Vec<_> = w.list().into_iter().map(|summary| summary.title).collect();
    titles.sort();
    assert_eq!(
        titles,
        [
            "Album 1", "Album 2", "Album 3", "Album 4", "Album 5", "Album 6"
        ],
        "page 1 held nothing new on the retry, but the pages after it were never read"
    );
}

#[test]
fn two_copies_of_a_release_keep_one_date_added() {
    let mut w = World::new();
    let copy = release(7, "Artist - Album 7", &["1"]);
    w.discogs().add(&copy);
    w.discogs().add_copy(&copy);
    w.user().sync_discogs(true).unwrap();
    w.run_until_idle();
    let id = id_of(&w, "Album 7");
    let before = w.history(id).len();

    w.user().sync_discogs(true).unwrap();
    w.run_until_idle();

    assert_eq!(w.history(id).len(), before, "a resync changes nothing");
}

#[test]
fn launch_retries_tracklists_that_never_arrived() {
    let mut w = World::new();
    w.discogs()
        .add(&release(1001, "Broadcast - Tender Buttons", &["1", "2"]));
    w.discogs().fail_on(
        "release 1001",
        DiscogsError::NotFound("release 1001".into()),
    );
    w.user().sync_discogs(false).unwrap();
    w.run_until_idle();
    let id = id_of(&w, "Tender Buttons");
    assert!(w.view(id).tracks.is_empty());

    w.launch();

    assert_eq!(w.view(id).tracks.len(), 2);
}
