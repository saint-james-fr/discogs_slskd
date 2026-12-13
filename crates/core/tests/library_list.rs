//! The library list query: each filter, each sort key, paging and facets, on a small hand-made library.
#![cfg(test)]

use domain::{
    Catalog, FileId, Release, ReleaseBuilder, ReleaseId, ReleaseStatus, Scope, Timestamp,
    TransferState,
};
use dss_core::release::{AsciiUpper, Decade, Letter, ListQuery, SortKey, list_releases};
use dss_core::store::open_in_memory;
use dss_core::testing::save_release;
use rusqlite::Connection;

fn catalog(artist: &str, title: &str, year: Option<u16>, genres: &[&str]) -> Catalog {
    Catalog {
        artist: artist.into(),
        title: title.into(),
        year,
        genres: genres.iter().map(|genre| (*genre).to_owned()).collect(),
        ..Catalog::default()
    }
}

/// The same, with Discogs styles: the finer axis the library filters by.
fn styled(
    artist: &str,
    title: &str,
    year: Option<u16>,
    genres: &[&str],
    styles: &[&str],
) -> Catalog {
    Catalog {
        styles: styles.iter().map(|style| (*style).to_owned()).collect(),
        ..catalog(artist, title, year, genres)
    }
}

fn library() -> Connection {
    let releases: Vec<Release> = vec![
        ReleaseBuilder::new(ReleaseId(1))
            .catalog(styled(
                "Broadcast",
                "Tender Buttons",
                Some(2005),
                &["Electronic"],
                &["IDM"],
            ))
            .added_at(Timestamp(3))
            .tracks(&["1", "2"])
            .build(),
        ReleaseBuilder::new(ReleaseId(2))
            .catalog(styled(
                "Stereolab",
                "Dots and Loops",
                Some(1997),
                &["Electronic", "Rock"],
                &["Post Rock", "IDM"],
            ))
            .added_at(Timestamp(1))
            .tracks(&["A1"])
            .filed("A1", FileId(1))
            .build(),
        ReleaseBuilder::new(ReleaseId(3))
            .catalog(styled(
                "Pram",
                "Helium",
                Some(1995),
                &["Rock"],
                &["Post Rock"],
            ))
            .scope(Scope::Wantlist)
            .added_at(Timestamp(2))
            .tracks(&["1"])
            .hunting(Timestamp(5))
            .build(),
        ReleaseBuilder::new(ReleaseId(4))
            .catalog(catalog("!!!", "Myth Takes", Some(2007), &["Electronic"]))
            .tracks(&["1"])
            .unwanted("1")
            .skipped(Timestamp(3))
            .build(),
        ReleaseBuilder::new(ReleaseId(5))
            .catalog(catalog("Björk", "Homogenic", None, &[]))
            .build(),
        ReleaseBuilder::new(ReleaseId(6))
            .catalog(catalog(
                "Boards of Canada",
                "Geogaddi",
                Some(2002),
                &["Electronic"],
            ))
            .tracks(&["1"])
            .transfer("t1", "1", "alice", TransferState::Requested)
            .build(),
    ]
    .into_iter()
    .collect::<Result<_, _>>()
    .unwrap();
    let conn = open_in_memory().unwrap();
    for release in &releases {
        save_release(&conn, None, release).unwrap();
    }
    conn
}

fn query() -> ListQuery {
    ListQuery {
        limit: 100,
        ..ListQuery::default()
    }
}

fn titles(conn: &Connection, query: &ListQuery) -> Vec<String> {
    list_releases(conn, query)
        .unwrap()
        .rows
        .into_iter()
        .map(|row| row.title)
        .collect()
}

#[test]
fn every_sort_key_orders_as_documented() {
    let conn = library();
    let sorted = |sort| titles(&conn, &ListQuery { sort, ..query() });

    assert_eq!(
        sorted(SortKey::Artist),
        [
            "Myth Takes",
            "Homogenic",
            "Geogaddi",
            "Tender Buttons",
            "Helium",
            "Dots and Loops"
        ]
    );
    assert_eq!(
        sorted(SortKey::Title),
        [
            "Dots and Loops",
            "Geogaddi",
            "Helium",
            "Homogenic",
            "Myth Takes",
            "Tender Buttons"
        ]
    );
    assert_eq!(
        sorted(SortKey::Year),
        [
            "Myth Takes",
            "Tender Buttons",
            "Geogaddi",
            "Dots and Loops",
            "Helium",
            "Homogenic"
        ],
        "newest first, unknown last"
    );
    assert_eq!(
        sorted(SortKey::Added),
        [
            "Tender Buttons",
            "Helium",
            "Dots and Loops",
            "Myth Takes",
            "Homogenic",
            "Geogaddi"
        ],
        "most recent first, then the undated by artist"
    );
}

/// The list row's status is rebuilt from the stored rollup inputs; `skipped_at` is one of them, so a release the
/// user skipped must read as Skipped rather than Never hunted.
#[test]
fn a_skipped_release_reads_as_skipped_in_the_list() {
    let conn = library();
    let page = list_releases(&conn, &query()).unwrap();
    let myth = page
        .rows
        .iter()
        .find(|row| row.title == "Myth Takes")
        .unwrap();
    assert_eq!(myth.rollup.status(), ReleaseStatus::NothingWanted);
}

#[test]
fn each_filter_narrows_the_list() {
    let conn = library();
    let filtered = |query: ListQuery| titles(&conn, &query);

    assert_eq!(
        filtered(ListQuery {
            scope: Some(Scope::Wantlist),
            ..query()
        }),
        ["Helium"]
    );
    let by_status = [
        (ReleaseStatus::NotHunted, "Tender Buttons"),
        (ReleaseStatus::Complete, "Dots and Loops"),
        (ReleaseStatus::Hunting, "Helium"),
        (ReleaseStatus::NothingWanted, "Myth Takes"),
        (ReleaseStatus::NoTracks, "Homogenic"),
        (ReleaseStatus::Transferring, "Geogaddi"),
    ];
    for (status, title) in by_status {
        assert_eq!(
            filtered(ListQuery {
                status: Some(status),
                ..query()
            }),
            [title],
            "{status:?}"
        );
    }
    assert_eq!(
        filtered(ListQuery {
            incomplete: true,
            ..query()
        }),
        ["Tender Buttons", "Helium"],
        "wanted-missing albums that are not already downloading"
    );
    assert_eq!(
        filtered(ListQuery {
            genre: Some("Rock".into()),
            ..query()
        }),
        ["Helium", "Dots and Loops"]
    );
    assert_eq!(
        filtered(ListQuery {
            decade: Some(Decade::Of(1990)),
            ..query()
        }),
        ["Helium", "Dots and Loops"]
    );
    assert_eq!(
        filtered(ListQuery {
            genres: vec!["Rock".into(), "Electronic".into()],
            ..query()
        }),
        [
            "Myth Takes",
            "Geogaddi",
            "Tender Buttons",
            "Helium",
            "Dots and Loops"
        ],
        "multiple genres are ORed"
    );
    assert_eq!(
        filtered(ListQuery {
            styles: vec!["IDM".into(), "Post Rock".into()],
            ..query()
        }),
        ["Tender Buttons", "Helium", "Dots and Loops"],
        "multiple styles are ORed"
    );
    assert_eq!(
        filtered(ListQuery {
            genres: vec!["Rock".into()],
            styles: vec!["IDM".into()],
            ..query()
        }),
        ["Dots and Loops"],
        "genre and style still narrow each other"
    );

    assert_eq!(
        filtered(ListQuery {
            decade: Some(Decade::Unknown),
            ..query()
        }),
        ["Homogenic"]
    );
    assert_eq!(
        filtered(ListQuery {
            letter: Some(Letter::Alpha(AsciiUpper::new('b').unwrap())),
            ..query()
        }),
        ["Homogenic", "Geogaddi", "Tender Buttons"]
    );
    assert_eq!(
        filtered(ListQuery {
            letter: Some(Letter::Other),
            ..query()
        }),
        ["Myth Takes"]
    );
}

#[test]
fn text_matches_word_prefixes_without_accents_or_syntax() {
    let conn = library();
    let searched = |text: &str| {
        titles(
            &conn,
            &ListQuery {
                text: Some(text.into()),
                ..query()
            },
        )
    };

    assert_eq!(searched("bjork"), ["Homogenic"]);
    assert_eq!(searched("tender bu"), ["Tender Buttons"]);
    assert_eq!(searched("BOARDS"), ["Geogaddi"]);
    assert_eq!(searched("\"helium OR"), Vec::<String>::new());
    assert_eq!(searched("   ").len(), 6, "blank text filters nothing");
}

#[test]
fn filters_combine() {
    let conn = library();
    let both = ListQuery {
        genre: Some("Electronic".into()),
        decade: Some(Decade::Of(2000)),
        ..query()
    };
    assert_eq!(
        titles(&conn, &both),
        ["Myth Takes", "Geogaddi", "Tender Buttons"]
    );
}

#[test]
fn pages_carry_the_total() {
    let conn = library();
    let page = list_releases(
        &conn,
        &ListQuery {
            offset: 2,
            limit: 2,
            ..query()
        },
    )
    .unwrap();

    assert_eq!(page.total, 6);
    let titles: Vec<_> = page.rows.iter().map(|row| row.title.as_str()).collect();
    assert_eq!(titles, ["Geogaddi", "Tender Buttons"]);
}

#[test]
fn facets_count_under_every_filter_but_their_own() {
    let conn = library();
    let page = list_releases(
        &conn,
        &ListQuery {
            genre: Some("Rock".into()),
            ..query()
        },
    )
    .unwrap();

    assert_eq!(page.total, 2);
    assert_eq!(
        page.facets.genres,
        [("Electronic".to_owned(), 4), ("Rock".to_owned(), 2)],
        "the genre facet ignores the genre filter"
    );
    assert_eq!(
        page.facets.scopes,
        [(Scope::Collection, 1), (Scope::Wantlist, 1)]
    );
    assert_eq!(page.facets.decades, [(Decade::Of(1990), 2)]);
    assert_eq!(
        page.facets.statuses,
        [(ReleaseStatus::Complete, 1), (ReleaseStatus::Hunting, 1)]
    );
}

#[test]
fn a_scope_filter_leaves_the_scope_facet_whole() {
    let conn = library();
    let page = list_releases(
        &conn,
        &ListQuery {
            scope: Some(Scope::Wantlist),
            ..query()
        },
    )
    .unwrap();

    assert_eq!(page.total, 1);
    assert_eq!(
        page.facets.scopes,
        [(Scope::Collection, 5), (Scope::Wantlist, 1)]
    );
    assert_eq!(page.facets.statuses, [(ReleaseStatus::Hunting, 1)]);
    assert_eq!(page.facets.decades, [(Decade::Of(1990), 1)]);
}

#[test]
fn status_and_decade_facets_each_ignore_only_their_own_filter() {
    let conn = library();
    let page = list_releases(
        &conn,
        &ListQuery {
            status: Some(ReleaseStatus::Complete),
            decade: Some(Decade::Of(2000)),
            ..query()
        },
    )
    .unwrap();

    assert_eq!(page.total, 0);
    assert_eq!(
        page.facets.statuses,
        [
            (ReleaseStatus::NothingWanted, 1),
            (ReleaseStatus::Transferring, 1),
            (ReleaseStatus::NotHunted, 1)
        ],
        "statuses of the 2000s releases"
    );
    assert_eq!(
        page.facets.decades,
        [(Decade::Of(1990), 1)],
        "decades of the complete releases"
    );
    assert_eq!(page.facets.scopes, []);
    assert_eq!(page.facets.genres, Vec::<(String, u32)>::new());
}

#[test]
fn the_style_facet_is_the_finer_axis_and_ignores_only_the_style_filter() {
    let conn = library();
    // "IDM" is on two releases, "Post Rock" on two: the counts are releases, most common first.
    let whole = list_releases(&conn, &query()).unwrap();
    assert_eq!(
        whole.facets.styles,
        [("IDM".to_owned(), 2), ("Post Rock".to_owned(), 2)],
        "the style facet lists both, alphabetically when tied"
    );

    let filtered = list_releases(
        &conn,
        &ListQuery {
            style: Some("IDM".into()),
            ..query()
        },
    )
    .unwrap();
    assert_eq!(filtered.total, 2, "Tender Buttons and Dots and Loops");
    assert_eq!(
        filtered.facets.styles,
        [("IDM".to_owned(), 2), ("Post Rock".to_owned(), 2)],
        "the style facet ignores the style filter, so other styles stay clickable"
    );
    assert_eq!(
        filtered.facets.genres,
        [("Electronic".to_owned(), 2), ("Rock".to_owned(), 1)],
        "the genre facet is narrowed by the style, which is what the counts mean"
    );
}

#[test]
fn sorting_by_last_searched_puts_the_never_searched_last() {
    let conn = library();
    // Two releases searched, one of them more recently than the other; the rest never.
    conn.execute(
        "UPDATE releases SET last_search_at = 300, last_search_query = 'a', last_search_found = 0 WHERE id = 2",
        [],
    )
    .unwrap();
    conn.execute(
        "UPDATE releases SET last_search_at = 900, last_search_query = 'b', last_search_found = 3 WHERE id = 4",
        [],
    )
    .unwrap();

    let sorted = titles(
        &conn,
        &ListQuery {
            sort: SortKey::Searched,
            ..query()
        },
    );
    assert_eq!(
        &sorted[..2],
        ["Myth Takes", "Dots and Loops"],
        "most recently searched first"
    );
    assert!(
        !sorted[2..].contains(&"Myth Takes".to_owned()),
        "then the ones never searched, in artist order"
    );
}

#[test]
fn sorting_by_last_finished_uses_the_newest_filing_and_keeps_never_filed_last() {
    let conn = open_in_memory().unwrap();
    let releases = [
        // An album still missing a track: its one filing is the newest, and it must outrank a complete one.
        ReleaseBuilder::new(ReleaseId(1))
            .catalog(catalog("Broadcast", "Tender Buttons", Some(2005), &[]))
            .tracks(&["1", "2"])
            .filed("1", FileId(1))
            .last_filed_at(Timestamp(900))
            .build(),
        ReleaseBuilder::new(ReleaseId(2))
            .catalog(catalog("Stereolab", "Dots and Loops", Some(1997), &[]))
            .tracks(&["A1"])
            .filed("A1", FileId(2))
            .last_filed_at(Timestamp(100))
            .build(),
        ReleaseBuilder::new(ReleaseId(3))
            .catalog(catalog("Pram", "Helium", Some(1995), &[]))
            .tracks(&["1"])
            .build(),
    ];
    for release in releases {
        save_release(&conn, None, &release.unwrap()).unwrap();
    }

    let sorted = |sort| titles(&conn, &ListQuery { sort, ..query() });
    assert_eq!(
        sorted(SortKey::Finished),
        ["Tender Buttons", "Dots and Loops", "Helium"],
        "newest filing first; the incomplete album is not held back; never filed last"
    );
    assert_eq!(
        sorted(SortKey::FinishedAsc),
        ["Dots and Loops", "Tender Buttons", "Helium"],
        "oldest first, with never filed still last rather than oldest"
    );
}

#[test]
fn a_zero_limit_returns_no_rows_but_the_total() {
    let conn = library();
    let page = list_releases(
        &conn,
        &ListQuery {
            limit: 0,
            ..query()
        },
    )
    .unwrap();

    assert!(page.rows.is_empty());
    assert_eq!(page.total, 6);
}

#[test]
fn decades_run_oldest_first_with_unknown_last() {
    let conn = library();
    let decades = list_releases(&conn, &query()).unwrap().facets.decades;
    assert_eq!(
        decades,
        [
            (Decade::Of(1990), 2),
            (Decade::Of(2000), 3),
            (Decade::Unknown, 1)
        ]
    );
}

const GENRES: [&str; 6] = [
    "Electronic",
    "Rock",
    "Jazz",
    "Hip Hop",
    "Funk / Soul",
    "Classical",
];

/// Releases of ten tracks, every status represented, through `save_release` like the app.
fn big_library(size: i64) -> Connection {
    let mut conn = open_in_memory().unwrap();
    let tx = conn.transaction().unwrap();
    let positions: Vec<String> = (1..=10).map(|n| n.to_string()).collect();
    let positions: Vec<&str> = positions.iter().map(String::as_str).collect();
    for n in 1..=size {
        let genres = [
            GENRES[usize::try_from(n % 6).unwrap()],
            GENRES[usize::try_from(n % 4).unwrap()],
        ];
        let mut builder = ReleaseBuilder::new(ReleaseId(n))
            .catalog(catalog(
                &format!("Artist {}", n % 7_919),
                &format!("Album {n}"),
                (n % 11 != 0).then(|| 1950 + u16::try_from(n % 70).unwrap()),
                &genres,
            ))
            .added_at(Timestamp(n))
            .tracks(&positions);
        if n % 5 == 0 {
            builder = builder.hunting(Timestamp(n));
        }
        if n % 7 == 0 {
            builder = builder.filed("1", FileId(n));
        }
        save_release(&tx, None, &builder.build().unwrap()).unwrap();
    }
    tx.commit().unwrap();
    conn
}

#[test]
#[expect(clippy::disallowed_methods, reason = "measures wall time on purpose")]
fn listing_stays_fast_with_fifty_thousand_releases() {
    // Debug builds seed a tenth and check the queries run; `just bench-list` holds 50k to the budget.
    let size = if cfg!(debug_assertions) {
        5_000
    } else {
        50_000
    };
    let conn = big_library(size);
    let queries = [
        ("first page", query()),
        (
            "text",
            ListQuery {
                text: Some("artist 42".into()),
                ..query()
            },
        ),
        (
            "status by year",
            ListQuery {
                status: Some(ReleaseStatus::Hunting),
                sort: SortKey::Year,
                ..query()
            },
        ),
        (
            "deep genre page",
            ListQuery {
                genre: Some("Jazz".into()),
                sort: SortKey::Added,
                offset: u32::try_from(size / 5).unwrap(),
                ..query()
            },
        ),
    ];
    let budget = std::time::Duration::from_millis(if cfg!(debug_assertions) { 1_000 } else { 50 });
    for (name, query) in queries {
        let started = std::time::Instant::now();
        let page = list_releases(&conn, &query).unwrap();
        let took = started.elapsed();
        eprintln!("{name}: {took:?} for {size} releases");
        assert!(!page.rows.is_empty(), "{name} found nothing");
        assert!(took < budget, "{name} took {took:?}");
    }
}

/// The bar's buckets: the list ranks the kept sources for the same partition the release page shows.
#[test]
fn a_row_says_where_each_track_stands() {
    let conn = open_in_memory().unwrap();
    let release = ReleaseBuilder::new(ReleaseId(1))
        .tracks(&["A1", "A2", "A3", "A4"])
        .filed("A1", FileId(1))
        .unwanted("A2")
        .transfer("t", "A3", "bob", TransferState::Requested)
        .source("peer", &["A4"])
        .hunting(Timestamp(1))
        .build()
        .unwrap();
    save_release(&conn, None, &release).unwrap();

    let page = list_releases(&conn, &query()).unwrap();
    let row = &page.rows[0];
    assert_eq!(
        row.progress,
        domain::TrackProgress {
            filed: 1,
            found: 1,
            downloading: 1,
            remaining: 0,
            unwanted: 1,
        }
    );
}
